import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReactFlowProvider, type NodeProps } from "@xyflow/react";
import { PATTERN_CONTENT, PATTERN_CONTENT_LIST } from "../data/pattern-content.ts";
import { LOCAL_PATTERNS, getPatternMetadata } from "../engine/local-registry.ts";
import { pluralizeUnit } from "../engine/scenario-utils.ts";
import { buildDefaultScenarioConfig } from "../engine/url-state.ts";
import {
  ConfigCard,
  buildScenarioFromForm,
  deriveFormState,
  isScenarioModifiedFromDefaults,
  type FormState,
} from "../components/ConfigCard.tsx";
import { PatternMatrix, filterPatternMatrix } from "../components/PatternMatrix.tsx";
import { CollapsibleSection } from "../components/CollapsibleSection.tsx";
import { LearnView } from "../components/LearnView.tsx";
import { MetricsCharts } from "../components/MetricsCharts.tsx";
import { PatternSelector } from "../components/PatternSelector.tsx";
import { ShortcutsDialog } from "../components/ShortcutsDialog.tsx";
import {
  SimulationNodeComponent,
  isEdgePartitioned,
  type SimulationNodeData,
} from "../components/TopologyView.tsx";
import { WorkbenchToolbar } from "../components/WorkbenchToolbar.tsx";

describe("ConfigCard form derivation, sanitization, and default detection", () => {
  it("strips non-injectable nodes, unknown params, invalid selects, and clamps bounds in deriveFormState", () => {
    const sagaMeta = getPatternMetadata("saga")!;
    const form = deriveFormState(sagaMeta, {
      requestCount: 999,
      requestsPerSecond: 0,
      concurrency: 50,
      seed: -10,
      patternParams: {
        compensationRetries: 99,
        stepLatencyMs: 5,
        foreignParam: "nope",
      },
      failureInjection: {
        nodeFailures: {
          orchestrator: 1,
          payment: 0.5,
          ghost: 0.8,
        },
        networkLatency: {
          orchestrator: 400,
          payment: 5000,
          order: 0,
          shipping: -25,
        },
        partitions: [
          ["inventory", "orchestrator"],
          ["order", "shipping"],
          ["client", "orchestrator"],
        ],
      },
    });

    expect(form.requestCount).toBe("500");
    expect(form.requestsPerSecond).toBe("1");
    expect(form.concurrency).toBe("20");
    expect(form.seed).toBe("0");
    expect(form.patternParams).toEqual({
      compensationRetries: 3,
      stepLatencyMs: 10,
    });
    expect("foreignParam" in form.patternParams).toBe(false);
    expect(form.nodeFailures).toEqual({ payment: "50" });
    expect(form.networkLatency).toEqual({ payment: "2000" });
    expect(form.partitions).toEqual([["inventory", "orchestrator"]]);

    const cbMeta = getPatternMetadata("circuit-breaker")!;
    const cbForm = deriveFormState(cbMeta, {
      requestCount: 12,
      requestsPerSecond: 6,
      failureInjection: {
        nodeFailures: { breaker: 1, backend: 0.75 },
        networkLatency: { breaker: 300, backend: 120 },
      },
    });
    expect(cbForm.nodeFailures).toEqual({ backend: "75" });
    expect(cbForm.networkLatency).toEqual({ backend: "120" });

    const lbMeta = getPatternMetadata("load-balancer")!;
    const lbForm = deriveFormState(lbMeta, {
      requestCount: 12,
      requestsPerSecond: 6,
      patternParams: {
        algorithm: "invalid-strategy",
        failureThreshold: -4,
      },
    });
    expect(lbForm.patternParams["algorithm"]).toBe("round-robin");
    expect(lbForm.patternParams["failureThreshold"]).toBe(1);
  });

  it("sanitizes non-injectable faults, unknown params, unset latency '', and clamped 1..2000 latency in buildScenarioFromForm", () => {
    const sagaMeta = getPatternMetadata("saga")!;
    const dirtyForm: FormState = {
      requestCount: "20",
      requestsPerSecond: "10",
      concurrency: "2",
      seed: "42",
      patternParams: {
        compensationRetries: 2,
        stepLatencyMs: 9999,
        rogueKey: true,
      },
      nodeFailures: {
        orchestrator: "100",
        payment: "50",
        order: "0",
        unknownNode: "80",
      },
      networkLatency: {
        orchestrator: "600",
        payment: "",
        order: "0",
        inventory: "1",
        shipping: "5000",
      },
      partitions: [
        ["shipping", "orchestrator"],
        ["order", "payment"],
      ],
    };

    const scenario = buildScenarioFromForm(dirtyForm, sagaMeta);
    expect(scenario.patternParams).toEqual({
      compensationRetries: 2,
      stepLatencyMs: 500,
    });
    expect(scenario.failureInjection).toEqual({
      nodeFailures: { payment: 0.5 },
      networkLatency: { inventory: 1, shipping: 2000 },
      partitions: [["orchestrator", "shipping"]],
    });

    const cleanForm: FormState = {
      requestCount: "12",
      requestsPerSecond: "6",
      concurrency: "1",
      seed: "42",
      patternParams: { compensationRetries: 1, stepLatencyMs: 80 },
      nodeFailures: { orchestrator: "100", payment: "" },
      networkLatency: { payment: "", order: "0" },
      partitions: [],
    };
    const cleanScenario = buildScenarioFromForm(cleanForm, sagaMeta);
    expect(cleanScenario.failureInjection).toBeUndefined();

    const cqrsMeta = getPatternMetadata("cqrs")!;
    const cqrsScenario = buildScenarioFromForm(
      deriveFormState(cqrsMeta, {
        requestCount: 12,
        requestsPerSecond: 6,
        patternParams: {
          writeRatio: 0.34,
          asyncProjection: false,
          bogusKey: 99,
        },
      }),
      cqrsMeta,
    );
    expect(cqrsScenario.patternParams?.["writeRatio"]).toBe(0.3);
    expect(cqrsScenario.patternParams?.["asyncProjection"]).toBe(false);
    expect("bogusKey" in (cqrsScenario.patternParams ?? {})).toBe(false);
  });

  it("detects defaults vs modified scenarios accurately across all patterns", () => {
    for (const pattern of LOCAL_PATTERNS) {
      const defaults = buildDefaultScenarioConfig(pattern.metadata);
      expect(
        isScenarioModifiedFromDefaults(defaults, pattern.metadata),
        `Default config for ${pattern.name} should not be marked modified`,
      ).toBe(false);
    }

    const sagaMeta = getPatternMetadata("saga")!;
    const sagaDefaults = buildDefaultScenarioConfig(sagaMeta);

    expect(
      isScenarioModifiedFromDefaults(
        {
          ...sagaDefaults,
          patternParams: { ...sagaDefaults.patternParams, unknownParam: 123 },
          failureInjection: {
            nodeFailures: { orchestrator: 1, payment: 0 },
            networkLatency: { orchestrator: 500, payment: 0 },
            partitions: [["order", "shipping"]],
          },
        },
        sagaMeta,
      ),
    ).toBe(false);

    expect(
      isScenarioModifiedFromDefaults({ ...sagaDefaults, requestCount: 25 }, sagaMeta),
    ).toBe(true);
    expect(
      isScenarioModifiedFromDefaults({ ...sagaDefaults, seed: 101 }, sagaMeta),
    ).toBe(true);
    expect(
      isScenarioModifiedFromDefaults(
        {
          ...sagaDefaults,
          patternParams: { ...sagaDefaults.patternParams, compensationRetries: 3 },
        },
        sagaMeta,
      ),
    ).toBe(true);
    expect(
      isScenarioModifiedFromDefaults(
        {
          ...sagaDefaults,
          failureInjection: { networkLatency: { payment: 350 } },
        },
        sagaMeta,
      ),
    ).toBe(true);
    expect(
      isScenarioModifiedFromDefaults(
        {
          ...sagaDefaults,
          failureInjection: { partitions: [["inventory", "orchestrator"]] },
        },
        sagaMeta,
      ),
    ).toBe(true);
  });

  it("singularizes tokens/s when count is 1 and preserves tokens/s otherwise", () => {
    expect(pluralizeUnit(1, "tokens/s")).toBe("token/s");
    expect(pluralizeUnit(3, "tokens/s")).toBe("tokens/s");
    expect(pluralizeUnit(0, "tokens/s")).toBe("tokens/s");
  });

  it("renders ConfigCard as a noValidate form with submit Run, disabled idle Reset, and conditional Defaults action", () => {
    const sagaMeta = getPatternMetadata("saga")!;
    const defaultMarkup = renderToStaticMarkup(
      createElement(ConfigCard, {
        isComputing: false,
        isRunning: false,
        hasRun: false,
        metadata: sagaMeta,
        initialConfig: null,
        presetConfig: null,
        presetVersion: 0,
        onRun: () => {},
        onReset: () => {},
      }),
    );

    expect(defaultMarkup).toContain("<form ");
    expect(defaultMarkup).toMatch(/<form\b[^>]*\bnovalidate=""/i);
    expect(defaultMarkup).toContain('type="submit"');
    expect(defaultMarkup).toContain('disabled="" title="No simulation run to reset"');
    expect(defaultMarkup).not.toContain(">Defaults<");

    const modifiedMarkup = renderToStaticMarkup(
      createElement(ConfigCard, {
        isComputing: false,
        isRunning: false,
        hasRun: true,
        metadata: sagaMeta,
        initialConfig: {
          ...buildDefaultScenarioConfig(sagaMeta),
          requestCount: 30,
        },
        presetConfig: null,
        presetVersion: 0,
        onRun: () => {},
        onReset: () => {},
      }),
    );

    expect(modifiedMarkup).toContain(">Defaults<");
    expect(modifiedMarkup).toContain('aria-label="Defaults — restore default configuration"');
    expect(modifiedMarkup).not.toContain('title="No simulation run to reset"');

    const computingMarkup = renderToStaticMarkup(
      createElement(ConfigCard, {
        isComputing: true,
        isRunning: true,
        hasRun: true,
        metadata: sagaMeta,
        initialConfig: null,
        presetConfig: null,
        presetVersion: 0,
        onRun: () => {},
        onReset: () => {},
      }),
    );
    expect(computingMarkup).toContain('aria-label="Running simulation"');
    expect(computingMarkup).toContain("Running");
  });
});

describe("PatternMatrix search upgrades and computing guard", () => {
  it("matches complementary pairs by display name including circuit breaker and pub/sub", () => {
    const cbMatches = filterPatternMatrix(
      PATTERN_CONTENT_LIST,
      "all",
      "circuit breaker",
    ).map((p) => p.name);
    expect(cbMatches).toContain("circuit-breaker");
    expect(cbMatches).toContain("saga");
    expect(cbMatches).toContain("load-balancer");
    expect(cbMatches).toContain("bulkhead");
    expect(cbMatches).toContain("rate-limiter");

    const pubSubMatches = filterPatternMatrix(
      PATTERN_CONTENT_LIST,
      "all",
      "pub/sub",
    ).map((p) => p.name);
    expect(pubSubMatches).toContain("pub-sub");
    expect(pubSubMatches).toContain("saga");
    expect(pubSubMatches).toContain("cqrs");
  });

  it("supports multi-word tokenized queries across pattern fields", () => {
    expect(
      filterPatternMatrix(PATTERN_CONTENT_LIST, "all", "saga partition").map(
        (p) => p.name,
      ),
    ).toEqual(["saga"]);
    expect(
      filterPatternMatrix(PATTERN_CONTENT_LIST, "all", "token bucket 429").map(
        (p) => p.name,
      ),
    ).toEqual(["rate-limiter"]);
  });

  it("disables matrix launch buttons when isComputing is true", () => {
    const markup = renderToStaticMarkup(
      createElement(PatternMatrix, {
        onOpenLab: () => {},
        onTryExperiment: () => {},
        isComputing: true,
      }),
    );

    expect(markup).toContain("disabled");
    expect(markup).toContain("Run Experiment");
    expect(markup).toContain("Try Experiment");
    expect(markup).toContain("Open Lab");
    expect(markup).toContain('role="radiogroup"');
    expect(markup).toContain('role="radio"');
    expect(markup).toContain('aria-checked="true"');
    expect(markup).toContain('aria-label="Run Experiment:');
    expect(markup).toContain('aria-label="Try Experiment:');
    expect(markup).toContain('aria-label="Open Lab:');
  });
});

describe("TopologyView isEdgePartitioned and handle DOM order", () => {
  it("matches both [a, b] and [b, a] partition directions and handles empty inputs", () => {
    const partitions: [string, string][] = [["inventory", "orchestrator"]];

    expect(isEdgePartitioned("inventory", "orchestrator", partitions)).toBe(true);
    expect(isEdgePartitioned("orchestrator", "inventory", partitions)).toBe(true);
    expect(isEdgePartitioned("orchestrator", "payment", partitions)).toBe(false);
    expect(isEdgePartitioned("orchestrator", "inventory", [])).toBe(false);
    expect(isEdgePartitioned("orchestrator", "inventory", undefined)).toBe(false);
  });

  it("renders all four React Flow handles after .sdp-node-card closes so node cards never clip handle dots", () => {
    const nodeData: SimulationNodeData = {
      id: "read-model",
      role: "CQRS read replica",
      state: "active",
      rawState: "active",
      statusLabel: "ACTIVE",
      isActiveTarget: true,
      isSelected: false,
      isPartitionedTarget: false,
      reducedMotion: false,
      hasTargetHandle: true,
      hasTopTargetHandle: true,
      hasBottomTargetHandle: true,
      hasSourceHandle: true,
      metrics: { requests: 12, avgLatencyMs: 24, errors: 0 },
    };

    const nodeProps = {
      id: "read-model",
      data: nodeData as unknown as Record<string, unknown>,
      type: "simulation",
      selected: false,
      isConnectable: false,
      zIndex: 0,
      positionAbsoluteX: 0,
      positionAbsoluteY: 0,
      dragging: false,
      draggable: true,
      selectable: true,
      deletable: false,
    } as NodeProps;

    const markup = renderToStaticMarkup(
      createElement(
        ReactFlowProvider,
        null,
        createElement(SimulationNodeComponent, nodeProps),
      ),
    );

    const cardStart = markup.indexOf('class="sdp-node-card"');
    const firstHandle = markup.indexOf("react-flow__handle");
    expect(cardStart).toBeGreaterThan(-1);
    expect(firstHandle).toBeGreaterThan(cardStart);

    // Every handle must be a sibling rendered after .sdp-node-card closes (balanced <div> count === 0)
    const firstHandleTagStart = markup.lastIndexOf("<div", firstHandle);
    const cardMarkup = markup.slice(0, firstHandleTagStart);
    expect(cardMarkup.endsWith("</div>")).toBe(true);
    const openDivs = (cardMarkup.match(/<div\b/g) ?? []).length;
    const closeDivs = (cardMarkup.match(/<\/div>/g) ?? []).length;
    expect(openDivs).toBe(closeDivs);

    const handlesMarkup = markup.slice(firstHandleTagStart);
    const handles = handlesMarkup.match(/class="[^"]*react-flow__handle[^"]*"/g) ?? [];
    expect(handles).toHaveLength(4);
    expect(handlesMarkup).toContain('data-handlepos="left"');
    expect(handlesMarkup).toContain('data-handlepos="top"');
    expect(handlesMarkup).toContain('data-handlepos="bottom"');
    expect(handlesMarkup).toContain('data-handlepos="right"');
  });
});

describe("Accessible focus rings, LearnView runStatus pills, and ShortcutsDialog scope", () => {
  it("renders CollapsibleSection trigger with inset focus-visible ring classes", () => {
    const markup = renderToStaticMarkup(
      createElement(CollapsibleSection, {
        title: "Architecture",
        icon: createElement("span", null, "icon"),
        children: createElement("p", null, "Body"),
      }),
    );

    expect(markup).toContain("focus-visible:outline-none");
    expect(markup).toContain("focus-visible:ring-2");
    expect(markup).toContain("focus-visible:ring-inset");
  });

  it("renders LearnView experiment buttons with inset focus ring, aria-pressed, and runStatus pills", () => {
    const sagaFirstScenarioId = PATTERN_CONTENT["saga"]!.suggestedScenarios[0]!.id;

    const statusCases = [
      { runStatus: "idle" as const, expected: "Loaded" },
      { runStatus: "running" as const, expected: "Running" },
      { runStatus: "paused" as const, expected: "Paused" },
      { runStatus: "complete" as const, expected: "Completed" },
    ];

    for (const { runStatus, expected } of statusCases) {
      const markup = renderToStaticMarkup(
        createElement(LearnView, {
          selectedPattern: "saga",
          activeScenarioId: sagaFirstScenarioId,
          runStatus,
          onTryScenario: () => {},
          isComputing: false,
        }),
      );

      expect(markup).toContain("focus-visible:ring-inset");
      expect(markup).toContain('aria-pressed="true"');
      expect(markup).toContain('aria-pressed="false"');
      expect(markup).toContain(`>${expected}<`);
      expect(markup).toContain("sdp-experiment-card-active");
      expect(markup).not.toContain("ring-blue-500/20");
      expect(markup).not.toContain("dark:ring-blue-400/25");
      expect(markup).toContain("motion-safe:group-hover:scale-105");
      expect(markup).not.toMatch(/(?<!motion-safe:)group-hover:scale-105/);
    }

    const defaultStatusMarkup = renderToStaticMarkup(
      createElement(LearnView, {
        selectedPattern: "saga",
        activeScenarioId: sagaFirstScenarioId,
        onTryScenario: () => {},
        isComputing: false,
      }),
    );
    expect(defaultStatusMarkup).toContain(">Loaded<");
  });

  it("renders PatternSelector nav landmark with currentColor spinner, WorkbenchToolbar active badge, MetricsCharts hover border ownership, and ShortcutsDialog", () => {
    const selectorMarkup = renderToStaticMarkup(
      createElement(PatternSelector, {
        selected: "saga",
        onSelect: () => {},
        isRunning: true,
      }),
    );
    expect(selectorMarkup).toContain('<nav aria-label="Patterns"');
    expect(selectorMarkup).toContain('data-arrow-nav="true"');
    expect(selectorMarkup).toContain("px-1.5 py-1");
    expect(selectorMarkup).toContain("sdp-spinner");
    expect(selectorMarkup).toContain("border-t-current");
    expect(selectorMarkup).not.toContain("border-t-white");

    const toolbarMarkup = renderToStaticMarkup(
      createElement(WorkbenchToolbar, {
        selectedPattern: "saga",
        workbenchTab: "compare",
        onSelectTab: () => {},
        hasBaseline: true,
        speed: 1,
        onSelectSpeed: () => {},
        getShareUrl: () => "https://example.test",
      }),
    );
    expect(toolbarMarkup).toContain("sdp-tab-badge");

    const chartsMarkup = renderToStaticMarkup(
      createElement(MetricsCharts, {
        patternName: "rate-limiter",
        latencySeries: [{ step: 1, p50: 12, p99: 28 }],
        rateSeries: [{ step: 1, throughput: 10, errorRate: 5 }],
        patternSeries: { bucket_level: [1, 0.5] },
      }),
    );
    const chartCardClasses =
      chartsMarkup.match(/class="sdp-chart-card[^"]*"/g) ?? [];
    expect(chartCardClasses.length).toBe(3);
    for (const cls of chartCardClasses) {
      expect(cls).not.toContain("border-[var(--color-border-light)]");
    }
    expect(chartsMarkup).toContain("<linearGradient");
    expect(chartsMarkup).toContain("<polygon");

    const shortcutsMarkup = renderToStaticMarkup(
      createElement(ShortcutsDialog, {
        open: true,
        onClose: () => {},
        shortcutsEnabled: true,
      }),
    );
    expect(shortcutsMarkup).toContain("(Simulate)");
    expect(shortcutsMarkup).toContain('role="switch"');
    expect(shortcutsMarkup).toContain("Single-key shortcuts");
  });
});
