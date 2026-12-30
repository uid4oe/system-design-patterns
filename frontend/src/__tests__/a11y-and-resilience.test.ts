import { describe, it, expect, vi, afterEach } from "vitest";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ErrorBoundary } from "../components/ErrorBoundary.tsx";
import { resolveInitialScenarioSelection, safeHistoryUpdate } from "../App.tsx";
import { decodeUrlState } from "../engine/url-state.ts";
import { AppHeader } from "../components/AppHeader.tsx";
import {
  TimelinePlaybackBar,
  WorkbenchToolbar,
} from "../components/WorkbenchToolbar.tsx";
import { FaultInjectionDrawer } from "../components/FaultInjectionDrawer.tsx";
import { ShortcutsDialog } from "../components/ShortcutsDialog.tsx";
import { PatternSelector } from "../components/PatternSelector.tsx";
import { PatternMatrix } from "../components/PatternMatrix.tsx";
import { MetricsCharts, pickPrimaryPatternSeries } from "../components/MetricsCharts.tsx";
import { ComparisonPanel } from "../components/ComparisonPanel.tsx";
import { EvalPanel } from "../components/EvalPanel.tsx";
import { ScenarioBadges } from "../components/ScenarioBadges.tsx";
import { ArchitectureDiagram } from "../components/ArchitectureDiagram.tsx";
import { CollapsibleSection } from "../components/CollapsibleSection.tsx";
import { EventLog } from "../components/EventLog.tsx";
import { isEvalResult } from "../engine/eval-validation.ts";
import { getPatternMetadata } from "../engine/local-registry.ts";
import { PATTERN_CONTENT } from "../data/pattern-content.ts";
import type { EvalResult, RunSnapshot } from "../types.ts";

function findButtonByText(
  node: ReactNode,
  text: string,
): ReactElement<{ onClick?: () => void; children?: ReactNode }> | null {
  if (!node) return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButtonByText(child, text);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<{ onClick?: () => void; children?: ReactNode }>(node)) {
    return null;
  }
  if (node.type === "button" && node.props.children === text) {
    return node;
  }
  return findButtonByText(node.props.children, text);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ErrorBoundary isolation and recovery", () => {
  it("renders children normally when no error has occurred", () => {
    const markup = renderToStaticMarkup(
      createElement(
        ErrorBoundary,
        { sectionName: "Topology Canvas" },
        createElement("div", null, "Healthy content"),
      ),
    );
    expect(markup).toContain("Healthy content");
    expect(markup).not.toContain('role="alert"');
  });

  it("captures render errors via getDerivedStateFromError, renders accessible role=alert fallback without raw stacks, recovers on Try again, and resets on resetKeys change", () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const onReset = vi.fn();

    const boundary = new ErrorBoundary({
      sectionName: "Topology Canvas",
      resetKeys: ["saga", "simulate"],
      onReset,
      children: createElement("div", null, "Recovered child"),
    });

    const setStateCalls: Array<Partial<{ hasError: boolean }>> = [];
    boundary.setState = vi.fn((update) => {
      const next =
        typeof update === "function"
          ? update(boundary.state, boundary.props)
          : update;
      if (next) {
        setStateCalls.push(next);
        boundary.state = { ...boundary.state, ...next };
      }
    }) as typeof boundary.setState;

    const derived = ErrorBoundary.getDerivedStateFromError();
    expect(derived).toEqual({ hasError: true });
    boundary.state = derived;

    const secretError = new Error("SensitiveInternalCrashToken");
    secretError.stack = "Error: SensitiveInternalCrashToken\n    at internalSecretFrame";
    boundary.componentDidCatch(secretError, { componentStack: "\n    in BrokenPanel" });
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);

    const fallbackTree = boundary.render();
    const fallbackMarkup = renderToStaticMarkup(fallbackTree as ReactElement);

    expect(fallbackMarkup).toContain('role="alert"');
    expect(fallbackMarkup).toContain("Topology Canvas failed to render");
    expect(fallbackMarkup).toContain("Try again");
    expect(fallbackMarkup).toContain("Reload page");
    expect(fallbackMarkup).not.toContain("SensitiveInternalCrashToken");
    expect(fallbackMarkup).not.toContain("internalSecretFrame");

    // Clicking "Try again" clears error state and invokes onReset
    const tryAgainButton = findButtonByText(fallbackTree, "Try again");
    expect(tryAgainButton).not.toBeNull();
    tryAgainButton?.props.onClick?.();
    expect(setStateCalls).toEqual([{ hasError: false }]);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(boundary.state.hasError).toBe(false);

    // Put boundary back into error state and verify resetKeys lifecycle
    boundary.state = { hasError: true };
    setStateCalls.length = 0;

    // Identical resetKeys must NOT clear error state
    boundary.componentDidUpdate({
      ...boundary.props,
      resetKeys: ["saga", "simulate"],
    });
    expect(setStateCalls).toHaveLength(0);
    expect(boundary.state.hasError).toBe(true);

    // Changed resetKeys MUST reset error state
    boundary.componentDidUpdate({
      ...boundary.props,
      resetKeys: ["cqrs", "simulate"],
    });
    expect(setStateCalls).toEqual([{ hasError: false }]);
    expect(boundary.state.hasError).toBe(false);
  });
});

describe("safeHistoryUpdate resilience", () => {
  it("normalizes leading double slashes and invokes pushState/replaceState safely", () => {
    const pushState = vi.fn();
    const replaceState = vi.fn();
    vi.stubGlobal("window", { history: { pushState, replaceState } });

    expect(safeHistoryUpdate("pushState", "//lab?pattern=saga")).toBe(true);
    expect(pushState).toHaveBeenCalledWith(null, "", "/lab?pattern=saga");

    expect(safeHistoryUpdate("replaceState", "///?view=overview#top")).toBe(true);
    expect(replaceState).toHaveBeenCalledWith(null, "", "/?view=overview#top");
  });

  it("catches SecurityError without throwing and returns false when history is unavailable", () => {
    const securityErr = new Error("SecurityError: blocked in sandboxed origin");
    securityErr.name = "SecurityError";
    vi.stubGlobal("window", {
      history: {
        pushState: vi.fn(() => {
          throw securityErr;
        }),
        replaceState: vi.fn(() => {
          throw securityErr;
        }),
      },
    });

    expect(safeHistoryUpdate("pushState", "/?pattern=saga")).toBe(false);
    expect(safeHistoryUpdate("replaceState", "/?pattern=saga")).toBe(false);

    vi.stubGlobal("window", undefined);
    expect(safeHistoryUpdate("replaceState", "/?pattern=saga")).toBe(false);
  });

  it("auto-selects signature scenario on bare URLs while preserving Defaults Share ?autorun=1 URLs", () => {
    const validPatterns = ["saga", "cqrs", "circuit-breaker"];
    const bareUrl = decodeUrlState("", validPatterns, getPatternMetadata);
    const bareSel = resolveInitialScenarioSelection(bareUrl, true);
    expect(bareSel.isAutoDefault).toBe(true);
    expect(bareSel.presetId).toBe("saga-rollback-partition");
    expect(bareSel.config).not.toBeNull();

    const defaultsShareUrl = decodeUrlState(
      "?pattern=saga&autorun=1",
      validPatterns,
      getPatternMetadata,
    );
    const defaultsShareSel = resolveInitialScenarioSelection(defaultsShareUrl, true);
    expect(defaultsShareSel).toEqual({
      presetId: null,
      config: null,
      isAutoDefault: false,
    });
  });
});

describe("EvalPanel isEvalResult runtime validator", () => {
  it("accepts valid results including missing criteria with null actuals and rejects malformed payloads", () => {
    const valid: EvalResult = {
      datasetName: "saga-eval",
      overallPassed: true,
      overallScore: 0.9,
      scenarioScores: [
        {
          scenarioName: "happy_path",
          passed: true,
          criteriaResults: [
            {
              name: "error_rate",
              passed: true,
              actual: 0,
              threshold: 0.05,
              comparator: "lt",
            },
          ],
        },
      ],
    };
    expect(isEvalResult(valid)).toBe(true);

    expect(
      isEvalResult({
        ...valid,
        scenarioScores: [
          {
            scenarioName: "missing_case",
            passed: false,
            criteriaResults: [
              {
                name: "metric_x",
                passed: false,
                actual: null,
                threshold: 1,
                comparator: "eq",
                missing: true,
              },
            ],
          },
        ],
      }),
    ).toBe(true);

    expect(isEvalResult(null)).toBe(false);
    expect(isEvalResult("invalid")).toBe(false);
    expect(isEvalResult({ ...valid, overallScore: Number.NaN })).toBe(false);
    expect(isEvalResult({ ...valid, datasetName: "   " })).toBe(false);
    expect(
      isEvalResult({
        ...valid,
        scenarioScores: [
          {
            scenarioName: "bad_op",
            passed: true,
            criteriaResults: [
              {
                name: "error_rate",
                passed: true,
                actual: 0,
                threshold: 0.05,
                comparator: "gte",
              },
            ],
          },
        ],
      }),
    ).toBe(false);
  });
});

describe("SSR ARIA landmarks, roles, Label-in-Name, and live-region contracts", () => {
  it("renders AppHeader with Primary view nav, external GitHub rel/label, and mobile aria-controls", () => {
    const markup = renderToStaticMarkup(
      createElement(AppHeader, {
        appView: "lab",
        mobileView: "lab",
        effectiveMode: "browser",
        isComputing: false,
        onChangeAppView: () => {},
        onChangeMobileView: () => {},
        onChangeEngineMode: () => {},
        onOpenShortcuts: () => {},
      }),
    );

    expect(markup).toContain('<nav aria-label="Primary view"');
    const labPrimaryNav = markup.match(/<nav aria-label="Primary view"[\s\S]*?<\/nav>/)?.[0];
    expect(labPrimaryNav).toBeDefined();
    expect(labPrimaryNav).not.toContain("aria-pressed");
    expect(markup).toContain('aria-current="page"');
    expect(markup).toMatch(/aria-current="page"[^>]*>Lab</);
    expect(markup).not.toMatch(/aria-current="page"[^>]*>Overview</);
    expect(markup).toContain('rel="noopener noreferrer"');
    expect(markup).toContain('aria-label="GitHub repository (opens in new tab)"');
    expect(markup).toContain('aria-controls="panel-learn"');
    expect(markup).toContain('aria-controls="panel-workbench"');

    const overviewMarkup = renderToStaticMarkup(
      createElement(AppHeader, {
        appView: "overview",
        mobileView: "lab",
        effectiveMode: "browser",
        isComputing: false,
        onChangeAppView: () => {},
        onChangeMobileView: () => {},
        onChangeEngineMode: () => {},
        onOpenShortcuts: () => {},
      }),
    );
    const overviewPrimaryNav = overviewMarkup.match(
      /<nav aria-label="Primary view"[\s\S]*?<\/nav>/,
    )?.[0];
    expect(overviewPrimaryNav).toBeDefined();
    expect(overviewPrimaryNav).not.toContain("aria-pressed");
    expect(overviewMarkup).toMatch(/aria-current="page"[^>]*>Overview</);
    expect(overviewMarkup).not.toMatch(/aria-current="page"[^>]*>Lab</);
  });

  it("renders WorkbenchToolbar tablist, speed radiogroup, Share Label-in-Name, and #timeline-scrubber marker", () => {
    const toolbarMarkup = renderToStaticMarkup(
      createElement(WorkbenchToolbar, {
        selectedPattern: "saga",
        workbenchTab: "simulate",
        onSelectTab: () => {},
        hasBaseline: false,
        speed: 1,
        onSelectSpeed: () => {},
        getShareUrl: () => "https://example.test/?pattern=saga",
      }),
    );

    expect(toolbarMarkup).toContain('role="tablist"');
    expect(toolbarMarkup).toContain('role="tab"');
    expect(toolbarMarkup).toContain('aria-controls="wb-panel-simulate"');
    expect(toolbarMarkup).not.toContain('aria-controls="wb-panel-compare"');
    expect(toolbarMarkup).not.toContain('aria-controls="wb-panel-evals"');
    expect(toolbarMarkup).toContain('role="radiogroup" aria-label="Playback speed"');
    expect(toolbarMarkup).toContain('role="radio"');
    expect(toolbarMarkup).toContain('aria-checked="true"');
    expect(toolbarMarkup).toContain('aria-label="Share — copy link"');

    const barMarkup = renderToStaticMarkup(
      createElement(TimelinePlaybackBar, {
        cursor: 3,
        totalSteps: 10,
        isPlaying: false,
        scrubberText: "Step 3 of 10",
        onStepBack: () => {},
        onPlay: () => {},
        onPause: () => {},
        onStepForward: () => {},
        onReplay: () => {},
        onSeek: () => {},
      }),
    );
    expect(barMarkup).toContain('id="timeline-scrubber"');
    expect(barMarkup).toContain('data-timeline-scrubber="true"');
    expect(barMarkup).toContain(">Play<");

    const completedBarMarkup = renderToStaticMarkup(
      createElement(TimelinePlaybackBar, {
        cursor: 10,
        totalSteps: 10,
        isPlaying: false,
        isComplete: true,
        scrubberText: "Step 10 of 10",
        onStepBack: () => {},
        onPlay: () => {},
        onPause: () => {},
        onStepForward: () => {},
        onReplay: () => {},
        onSeek: () => {},
      }),
    );
    expect(completedBarMarkup).toContain('aria-label="Play again — replay simulation from step 0"');
    expect(completedBarMarkup).toContain(">Play again<");

    const playingBarMarkup = renderToStaticMarkup(
      createElement(TimelinePlaybackBar, {
        cursor: 4,
        totalSteps: 10,
        isPlaying: true,
        scrubberText: "Step 4 of 10",
        onStepBack: () => {},
        onPlay: () => {},
        onPause: () => {},
        onStepForward: () => {},
        onReplay: () => {},
        onSeek: () => {},
      }),
    );
    expect(playingBarMarkup).toContain('aria-label="Pause playback"');
    expect(playingBarMarkup).toContain(">Pause<");
  });

  it("renders FaultInjectionDrawer with numeric bounds, aria-labels, partition aria-pressed, and Done Label-in-Name", () => {
    const sagaMeta = getPatternMetadata("saga")!;
    const injectableNodes = sagaMeta.nodes.filter((n) => n.injectable !== false);
    const markup = renderToStaticMarkup(
      createElement(FaultInjectionDrawer, {
        baseId: "cfg-test",
        injectableNodes,
        partitionableLinks: [["inventory", "orchestrator"]],
        nodeFailures: { inventory: "50" },
        networkLatency: { payment: "250" },
        partitions: [["inventory", "orchestrator"]],
        activeFaultCount: 3,
        isComputing: false,
        onClearFaults: () => {},
        onClose: () => {},
        onNodeFailureChange: () => {},
        onNodeFailureBlur: () => {},
        onNetworkLatencyChange: () => {},
        onNetworkLatencyBlur: () => {},
        onTogglePartition: () => {},
      }),
    );

    expect(markup).toContain('aria-label="Done — close fault injection panel"');
    expect(markup).toContain('min="0" max="100" step="5"');
    expect(markup).toContain('step="25"');
    expect(markup).toContain('aria-label="inventory failure rate percent"');
    expect(markup).toContain('aria-pressed="true"');
    expect(markup).toContain('aria-label="Partition link between inventory and orchestrator"');
    expect(markup).not.toContain("placeholder:text-[var(--color-text-tertiary)]/75");
  });

  it("renders ShortcutsDialog with SC 2.1.4 single-key shortcuts switch reflecting checked state", () => {
    const enabledMarkup = renderToStaticMarkup(
      createElement(ShortcutsDialog, {
        open: true,
        onClose: () => {},
        shortcutsEnabled: true,
      }),
    );
    expect(enabledMarkup).toContain('role="switch"');
    expect(enabledMarkup).toContain('aria-checked="true"');
    expect(enabledMarkup).toContain("Single-key shortcuts");

    const disabledMarkup = renderToStaticMarkup(
      createElement(ShortcutsDialog, {
        open: true,
        onClose: () => {},
        shortcutsEnabled: false,
      }),
    );
    expect(disabledMarkup).toContain('aria-checked="false"');
  });

  it("renders PatternSelector nav landmark and PatternMatrix category radiogroup + accessible count", () => {
    const selectorMarkup = renderToStaticMarkup(
      createElement(PatternSelector, {
        selected: "circuit-breaker",
        onSelect: () => {},
      }),
    );
    expect(selectorMarkup).toContain('<nav aria-label="Patterns"');

    const matrixMarkup = renderToStaticMarkup(
      createElement(PatternMatrix, {
        onOpenLab: () => {},
        onTryExperiment: () => {},
      }),
    );
    expect(matrixMarkup).toContain('role="radiogroup" aria-label="Filter patterns by category"');
    expect(matrixMarkup).toContain('role="radio"');
    expect(matrixMarkup).toContain('<span class="sr-only"> patterns shown</span>');
    expect(matrixMarkup).toContain('aria-label="Pattern comparison matrix table"');
    expect(matrixMarkup).not.toContain("hover:brightness-110");
  });

  it("renders MetricsCharts with role=region, non-duplicated SVG ARIA, and Object.hasOwn prototype safety", () => {
    expect(pickPrimaryPatternSeries("constructor", {})).toBeNull();
    expect(pickPrimaryPatternSeries("toString", {})).toBeNull();

    const markup = renderToStaticMarkup(
      createElement(MetricsCharts, {
        id: "charts-1",
        patternName: "circuit-breaker",
        latencySeries: [{ step: 1, p50: 25, p99: 60 }],
        rateSeries: [{ step: 1, throughput: 8, errorRate: 0 }],
        patternSeries: { fast_fail_count: [0, 3] },
      }),
    );

    expect(markup).toContain('id="charts-1" role="region"');
    expect(markup).toContain('aria-label="Live metrics charts"');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).not.toContain('role="img"');
    expect(markup).toContain("aria-describedby=");
  });

  it("renders ComparisonPanel, EvalPanel, EventLog, ArchitectureDiagram, and CollapsibleSection a11y contracts", () => {
    const sampleSnap: RunSnapshot = {
      id: 1,
      label: "Run A",
      patternName: "circuit-breaker",
      scenario: { requestCount: 10, requestsPerSecond: 5, seed: 1 },
      metrics: {
        totalRequests: 10,
        successCount: 10,
        errorCount: 0,
        p50LatencyMs: Number.NaN,
        p99LatencyMs: 40,
        throughputRps: 5,
      },
      customMetrics: {},
      timestamp: 1000,
    };
    const compMarkup = renderToStaticMarkup(
      createElement(ComparisonPanel, {
        patternName: "circuit-breaker",
        metadata: getPatternMetadata("circuit-breaker"),
        baseline: sampleSnap,
        current: {
          ...sampleSnap,
          id: 2,
          scenario: { requestCount: 20, requestsPerSecond: 5, seed: 2 },
        },
        onPinCurrent: () => {},
        onSwap: () => {},
        onClearBaseline: () => {},
        onCompareFirstTwoPresets: async () => {},
        hasTwoPresets: true,
      }),
    );
    expect(compMarkup).toContain('role="status" aria-live="polite"');
    expect(compMarkup).toContain(
      'role="region" aria-label="Configuration differences between Baseline A and Current B"',
    );
    expect(compMarkup).toContain('tabindex="0" role="region" aria-label="Metric comparison table"');
    expect(compMarkup).not.toContain("text-slate-400");

    const evalMarkup = renderToStaticMarkup(
      createElement(EvalPanel, {
        patternName: "saga",
        engineMode: "browser",
        onLoadScenarioInLab: () => {},
        cachedResult: {
          datasetName: "saga-eval",
          overallPassed: true,
          overallScore: 1,
          scenarioScores: [],
        },
      }),
    );
    expect(evalMarkup).toContain('role="status" aria-live="polite"');
    expect(evalMarkup).not.toContain('aria-live="polite" class="rounded-xl border');

    const badgeMarkup = renderToStaticMarkup(
      createElement(ScenarioBadges, {
        config: {
          requestCount: 10,
          requestsPerSecond: 5,
          failureInjection: { partitions: [["orchestrator", "inventory"]] },
        },
        metadata: getPatternMetadata("saga"),
        includeSeed: true,
        skipDefaultParams: true,
      }),
    );
    expect(badgeMarkup).toContain('<span class="sr-only">partitioned from</span>');
    expect(badgeMarkup).not.toContain("✂");

    const eventLogMarkup = renderToStaticMarkup(
      createElement(EventLog, {
        events: [{ type: "node_start", node: "breaker", role: "circuit-breaker" }],
        patternName: "circuit-breaker",
        activeStep: 1,
        onSeekStep: () => {},
      }),
    );
    expect(eventLogMarkup).toContain('role="radiogroup" aria-label="Filter event log"');
    expect(eventLogMarkup).toContain('aria-label="Copy — copy filtered events"');
    expect(eventLogMarkup).toContain("focus-visible:ring-2 focus-visible:ring-inset");

    const archMarkup = renderToStaticMarkup(
      createElement(ArchitectureDiagram, {
        spec: PATTERN_CONTENT["circuit-breaker"]!.architectureDiagram,
      }),
    );
    expect(archMarkup).toContain('tabindex="0" role="region"');
    expect(archMarkup).toContain('stroke="#b45309"');

    const collapsedMarkup = renderToStaticMarkup(
      createElement(CollapsibleSection, {
        title: "Details",
        icon: createElement("span", null, "i"),
        defaultOpen: false,
        children: createElement("p", null, "Hidden"),
      }),
    );
    expect(collapsedMarkup).not.toContain("aria-controls=");

    const expandedMarkup = renderToStaticMarkup(
      createElement(CollapsibleSection, {
        title: "Details",
        icon: createElement("span", null, "i"),
        defaultOpen: true,
        children: createElement("p", null, "Visible"),
      }),
    );
    expect(expandedMarkup).toContain("aria-controls=");
  });
});
