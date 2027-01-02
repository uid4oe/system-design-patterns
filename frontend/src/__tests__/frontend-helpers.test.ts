import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PATTERN_CONTENT, PATTERN_CONTENT_LIST } from "../data/pattern-content.ts";
import { LOCAL_PATTERNS, getPatternMetadata } from "../engine/local-registry.ts";
import { buildInitialState } from "../engine/playback.ts";
import {
  formatCustomMetricLabel,
  formatCustomMetricValue,
} from "../engine/metrics-format.ts";
import { formatSimulationEventLine as formatEvent } from "../engine/event-export.ts";
import {
  formatScenarioParamBadge,
  pluralizeUnit,
} from "../engine/scenario-utils.ts";
import { filterPatternMatrix } from "../components/PatternMatrix.tsx";
import {
  SIMULATION_NODE_WIDTH,
  computeDefaultPositions,
  formatNodeEvent,
  resolveConvergingTargetHandles,
} from "../components/TopologyView.tsx";
import { formatEdgeDisplayLabel } from "../components/PacketEdge.tsx";
import { MetricsPanel } from "../components/MetricsPanel.tsx";
import {
  MetricsCharts,
  buildPolylinePoints,
  finiteMax,
  formatChartValue,
  formatErrorPct,
  pickPrimaryPatternSeries,
  stepChartKeyboardIndex,
} from "../components/MetricsCharts.tsx";
import {
  EventLog,
  EventLogList,
  computeEventFilterCounts,
  filterEvents,
  shouldRestoreAutoScrollPin,
} from "../components/EventLog.tsx";
import {
  ComparisonPanel,
  computeMetricDelta,
  getCustomMetricDirection,
} from "../components/ComparisonPanel.tsx";
import { EvalPanel } from "../components/EvalPanel.tsx";
import {
  ScenarioBadges,
  buildScenarioBadges,
} from "../components/ScenarioBadges.tsx";
import type { EvalResult, RunSnapshot, SimulationEvent } from "../types.ts";

const ALL_PATTERN_NAMES = LOCAL_PATTERNS.map((p) => p.name);

describe("PatternMatrix filterPatternMatrix", () => {
  it("returns all 7 patterns when category is 'all' and query is blank", () => {
    expect(filterPatternMatrix(PATTERN_CONTENT_LIST, "all", "")).toHaveLength(7);
    expect(filterPatternMatrix(PATTERN_CONTENT_LIST, "all", "   ")).toHaveLength(7);
  });

  it("filters cleanly across resilience, traffic-messaging, and data-transactions", () => {
    expect(
      filterPatternMatrix(PATTERN_CONTENT_LIST, "resilience", "").map((p) => p.name),
    ).toEqual(["circuit-breaker", "bulkhead"]);
    expect(
      filterPatternMatrix(PATTERN_CONTENT_LIST, "traffic-messaging", "").map((p) => p.name),
    ).toEqual(["load-balancer", "pub-sub", "rate-limiter"]);
    expect(
      filterPatternMatrix(PATTERN_CONTENT_LIST, "data-transactions", "").map((p) => p.name),
    ).toEqual(["saga", "cqrs"]);
  });

  it("matches case-insensitive search queries across use cases, trade-offs, and failure modes", () => {
    expect(
      filterPatternMatrix(PATTERN_CONTENT_LIST, "all", "KAFKA").map((p) => p.name),
    ).toContain("pub-sub");
    expect(
      filterPatternMatrix(PATTERN_CONTENT_LIST, "data-transactions", "compensating").map(
        (p) => p.name,
      ),
    ).toEqual(["saga"]);
    expect(
      filterPatternMatrix(PATTERN_CONTENT_LIST, "all", "noisy-neighbor").map((p) => p.name),
    ).toEqual(["bulkhead"]);
    expect(filterPatternMatrix(PATTERN_CONTENT_LIST, "resilience", "kafka")).toHaveLength(0);
  });
});

describe("TopologyView computeDefaultPositions", () => {
  it.each(ALL_PATTERN_NAMES)(
    "computes finite non-overlapping coordinates for %s",
    (patternName) => {
      const nodeWidth = SIMULATION_NODE_WIDTH;
      const nodeHeight = 82;
      const initial = buildInitialState(getPatternMetadata(patternName));
      const positions = computeDefaultPositions(initial.nodes);

      for (const node of initial.nodes) {
        const pos = positions[node.id];
        expect(pos).toBeDefined();
        expect(Number.isFinite(pos!.x)).toBe(true);
        expect(Number.isFinite(pos!.y)).toBe(true);
      }

      for (let i = 0; i < initial.nodes.length; i++) {
        const a = initial.nodes[i]!;
        const pa = positions[a.id]!;
        for (let j = i + 1; j < initial.nodes.length; j++) {
          const b = initial.nodes[j]!;
          const pb = positions[b.id]!;
          const overlapsX = Math.abs(pa.x - pb.x) < nodeWidth;
          const overlapsY = Math.abs(pa.y - pb.y) < nodeHeight;
          expect(
            overlapsX && overlapsY,
            `Nodes "${a.id}" and "${b.id}" crowd/overlap in ${patternName}`,
          ).toBe(false);
        }
      }
    },
  );

  it("enforces >= 310px hub-to-spoke X corridors and >= 108px spoke Y gaps for Saga, LB, and Pub/Sub", () => {
    const sagaPos = computeDefaultPositions(
      buildInitialState(getPatternMetadata("saga")).nodes,
    );
    expect(sagaPos["order"]!.x - sagaPos["orchestrator"]!.x).toBeGreaterThanOrEqual(310);
    expect(sagaPos["payment"]!.y - sagaPos["order"]!.y).toBeGreaterThanOrEqual(108);

    const lbPos = computeDefaultPositions(
      buildInitialState(getPatternMetadata("load-balancer")).nodes,
    );
    expect(lbPos["backend-1"]!.x - lbPos["lb"]!.x).toBeGreaterThanOrEqual(310);
    expect(lbPos["backend-2"]!.y - lbPos["backend-1"]!.y).toBeGreaterThanOrEqual(108);

    const pubSubPos = computeDefaultPositions(
      buildInitialState(getPatternMetadata("pub-sub")).nodes,
    );
    expect(pubSubPos["sub-1"]!.x - pubSubPos["broker"]!.x).toBeGreaterThanOrEqual(310);
    expect(pubSubPos["sub-2"]!.y - pubSubPos["sub-1"]!.y).toBeGreaterThanOrEqual(108);
  });

  it("vertically centers the compact client pill (+12px) relative to standard service/coordinator cards", () => {
    const cbPos = computeDefaultPositions(
      buildInitialState(getPatternMetadata("circuit-breaker")).nodes,
    );
    expect(cbPos["client"]!.y - cbPos["breaker"]!.y).toBe(12);

    const sagaPos = computeDefaultPositions(
      buildInitialState(getPatternMetadata("saga")).nodes,
    );
    expect(sagaPos["client"]!.y - sagaPos["orchestrator"]!.y).toBe(12);

    const bulkheadPos = computeDefaultPositions(
      buildInitialState(getPatternMetadata("bulkhead")).nodes,
    );
    expect(bulkheadPos["client"]!.y - bulkheadPos["gateway"]!.y).toBe(12);

    const cqrsPos = computeDefaultPositions(
      buildInitialState(getPatternMetadata("cqrs")).nodes,
    );
    expect(cqrsPos["client"]!.y - cqrsPos["read-model"]!.y).toBe(12);
  });

  it("maintains widened horizontal corridors across CQRS, Bulkhead, Linear, Hub-and-Spoke, and Pub/Sub", () => {
    const cqrsPos = computeDefaultPositions(
      buildInitialState(getPatternMetadata("cqrs")).nodes,
    );
    expect(cqrsPos["event-store"]!.x - cqrsPos["command-svc"]!.x).toBeGreaterThanOrEqual(275);
    expect(cqrsPos["projector"]!.x - cqrsPos["event-store"]!.x).toBeGreaterThanOrEqual(275);
    expect(cqrsPos["read-model"]!.x - cqrsPos["projector"]!.x).toBeGreaterThanOrEqual(275);

    const bulkheadPos = computeDefaultPositions(
      buildInitialState(getPatternMetadata("bulkhead")).nodes,
    );
    expect(bulkheadPos["pool-a"]!.x - bulkheadPos["gateway"]!.x).toBeGreaterThanOrEqual(285);
    expect(bulkheadPos["service-a"]!.x - bulkheadPos["pool-a"]!.x).toBeGreaterThanOrEqual(275);

    const cbPos = computeDefaultPositions(
      buildInitialState(getPatternMetadata("circuit-breaker")).nodes,
    );
    expect(cbPos["backend"]!.x - cbPos["breaker"]!.x).toBeGreaterThanOrEqual(260);

    const sagaPos = computeDefaultPositions(
      buildInitialState(getPatternMetadata("saga")).nodes,
    );
    expect(sagaPos["order"]!.x - sagaPos["orchestrator"]!.x).toBeGreaterThanOrEqual(350);

    const pubSubPos = computeDefaultPositions(
      buildInitialState(getPatternMetadata("pub-sub")).nodes,
    );
    expect(pubSubPos["sub-1"]!.x - pubSubPos["broker"]!.x).toBeGreaterThanOrEqual(330);
  });

  it("compacts verbose PacketEdge labels and keeps every horizontal corridor wide enough at 192px fixed node width", () => {
    expect(SIMULATION_NODE_WIDTH).toBe(192);
    expect(formatEdgeDisplayLabel("least-connections")).toBe("least-conn");
    expect(formatEdgeDisplayLabel("consistent-hash")).toBe("hash-ring");
    expect(formatEdgeDisplayLabel("compensate-retry")).toBe("comp-retry");
    expect(formatEdgeDisplayLabel("health-probe")).toBe("probe");
    expect(formatEdgeDisplayLabel("notifications")).toBe("notify");
    expect(formatEdgeDisplayLabel("round-robin")).toBe("round-robin");
    expect(formatEdgeDisplayLabel("compensate")).toBe("compensate");
    expect(formatEdgeDisplayLabel(undefined)).toBeUndefined();

    const CLIENT_MAX_WIDTH = 96;
    const ARROWHEAD_PX = 9;
    const worstCasePillByPattern: Record<string, string> = {
      saga: `${formatEdgeDisplayLabel("compensate-retry")} · 99`,
      "load-balancer": `${formatEdgeDisplayLabel("least-connections")} · 99`,
      "pub-sub": `${formatEdgeDisplayLabel("notifications")} · 99`,
      cqrs: "project · 99",
      bulkhead: "service-a · 99",
      "circuit-breaker": "probe · 99",
      "rate-limiter": "99",
    };

    for (const patternName of ALL_PATTERN_NAMES) {
      const initial = buildInitialState(getPatternMetadata(patternName));
      const positions = computeDefaultPositions(initial.nodes);
      const pillText = worstCasePillByPattern[patternName] ?? "99";
      const estimatedPillWidth = Math.min(118, pillText.length * 6.0 + 14);

      for (const edge of initial.edges) {
        const fromPos = positions[edge.from];
        const toPos = positions[edge.to];
        expect(fromPos).toBeDefined();
        expect(toPos).toBeDefined();
        if (!fromPos || !toPos) continue;

        const sourceRight =
          fromPos.x + (edge.from === "client" ? CLIENT_MAX_WIDTH : SIMULATION_NODE_WIDTH);
        const dx = toPos.x - sourceRight;
        const dy = Math.abs(toPos.y - fromPos.y);

        expect(
          dx,
          `Corridor ${edge.from}->${edge.to} in ${patternName} is too narrow (${dx}px)`,
        ).toBeGreaterThanOrEqual(105);

        if (dy > 20 && dx > 105) {
          const approachSpan = dx * (1 - 0.24) - ARROWHEAD_PX;
          expect(
            approachSpan,
            `Stepped fan-out approach ${edge.from}->${edge.to} in ${patternName} (${approachSpan.toFixed(1)}px) crowds "${pillText}"`,
          ).toBeGreaterThanOrEqual(estimatedPillWidth);
        } else {
          expect(
            dx - ARROWHEAD_PX,
            `Straight corridor ${edge.from}->${edge.to} in ${patternName} crowds "${pillText}"`,
          ).toBeGreaterThanOrEqual(estimatedPillWidth);
        }
      }
    }
  });

  it("assigns dedicated top and bottom target handles to converging CQRS read-model edges without altering other patterns", () => {
    const cqrsInitial = buildInitialState(getPatternMetadata("cqrs"));
    const cqrsPositions = computeDefaultPositions(cqrsInitial.nodes);
    const cqrsHandles = resolveConvergingTargetHandles(
      cqrsInitial.edges,
      cqrsPositions,
    );

    expect(cqrsHandles.handleByEdgeKey.get("projector->read-model")).toBe("target-top");
    expect(cqrsHandles.handleByEdgeKey.get("query-svc->read-model")).toBe("target-bottom");
    expect(cqrsHandles.topHandleNodes.has("read-model")).toBe(true);
    expect(cqrsHandles.bottomHandleNodes.has("read-model")).toBe(true);

    for (const patternName of ALL_PATTERN_NAMES) {
      if (patternName === "cqrs") continue;
      const initial = buildInitialState(getPatternMetadata(patternName));
      const handles = resolveConvergingTargetHandles(
        initial.edges,
        computeDefaultPositions(initial.nodes),
      );
      expect(handles.handleByEdgeKey.size).toBe(0);
    }
  });
});

describe("ArchitectureDiagram widened corridors", () => {
  it("keeps >= 84px horizontal corridors in CQRS, Load Balancer, and Pub/Sub SVG diagrams", () => {
    const nodeById = (pattern: string, id: string) =>
      PATTERN_CONTENT[pattern]!.architectureDiagram.nodes.find((n) => n.id === id)!;

    const cqrsCmd = nodeById("cqrs", "command-svc");
    const cqrsStore = nodeById("cqrs", "event-store");
    const cqrsProj = nodeById("cqrs", "projector");
    expect(cqrsStore.x - (cqrsCmd.x + cqrsCmd.width)).toBeGreaterThanOrEqual(84);
    expect(cqrsProj.x - (cqrsStore.x + cqrsStore.width)).toBeGreaterThanOrEqual(84);

    const lbClient = nodeById("load-balancer", "client");
    const lbNode = nodeById("load-balancer", "lb");
    expect(lbNode.x - (lbClient.x + lbClient.width)).toBeGreaterThanOrEqual(84);

    const psBroker = nodeById("pub-sub", "broker");
    const psSub2 = nodeById("pub-sub", "sub-2");
    expect(psSub2.x - (psBroker.x + psBroker.width)).toBeGreaterThanOrEqual(140);
  });
});

describe("MetricsPanel & MetricsCharts helpers", () => {
  it("formats custom metric labels and falls back to Title Case without underscores", () => {
    expect(formatCustomMetricLabel("completion_count")).toBe("Completed Sagas");
    expect(formatCustomMetricLabel("rollback_count")).toBe("Rolled Back");
    expect(formatCustomMetricLabel("stale_reads")).toBe("Stale Count");
    expect(formatCustomMetricLabel("pool-a_accepted")).toBe("Pool-A Acc");
    expect(formatCustomMetricLabel("backend-3_requests")).toBe("BE-3 Req");
    expect(formatCustomMetricLabel("sub-2_messages")).toBe("Sub-2 Msg");
    expect(formatCustomMetricLabel("custom_new_metric")).toBe("Custom New Metric");
    expect(formatCustomMetricLabel("constructor")).toBe("Constructor");
    expect(formatCustomMetricLabel("toString")).toBe("ToString");
    expect(formatCustomMetricLabel("__proto__")).toBe(" Proto ");
  });

  it("formats custom metric values accurately across ratio, boolean, ms, integer, float, and non-finite inputs", () => {
    expect(formatCustomMetricValue({ value: 0.754, unit: "ratio" })).toBe("75%");
    expect(formatCustomMetricValue({ value: 1, unit: "boolean" })).toBe("Yes");
    expect(formatCustomMetricValue({ value: 0, unit: "boolean" })).toBe("No");
    expect(formatCustomMetricValue({ value: 142.7, unit: "ms" })).toBe("143ms");
    expect(formatCustomMetricValue({ value: 7, unit: "count" })).toBe("7");
    expect(formatCustomMetricValue({ value: 1.2345, unit: "requests" })).toBe("1.23");
    expect(formatCustomMetricValue({ value: Number.NaN, unit: "ratio" })).toBe("—");
    expect(formatCustomMetricValue({ value: Number.POSITIVE_INFINITY, unit: "ms" })).toBe("—");
    expect(formatCustomMetricValue({ value: Number.NEGATIVE_INFINITY, unit: "boolean" })).toBe("—");
    expect(formatCustomMetricValue({ value: Number.NaN, unit: "count" })).toBe("—");
  });

  it("steps chart keyboard index with clamping on shrunk series, Home/End, and Escape clear", () => {
    // Regression guard: activeIndex=19 when series shrinks to pointCount=3 must step to 1, not freeze at 2.
    expect(stepChartKeyboardIndex(19, 3, "ArrowLeft")).toEqual({
      nextIndex: 1,
      handled: true,
    });
    expect(stepChartKeyboardIndex(19, 3, "ArrowRight")).toEqual({
      nextIndex: 2,
      handled: true,
    });
    expect(stepChartKeyboardIndex(null, 4, "ArrowLeft")).toEqual({
      nextIndex: 3,
      handled: true,
    });
    expect(stepChartKeyboardIndex(null, 4, "ArrowRight")).toEqual({
      nextIndex: 0,
      handled: true,
    });
    expect(stepChartKeyboardIndex(2, 4, "Home")).toEqual({
      nextIndex: 0,
      handled: true,
    });
    expect(stepChartKeyboardIndex(0, 4, "End")).toEqual({
      nextIndex: 3,
      handled: true,
    });
    expect(stepChartKeyboardIndex(2, 4, "Escape")).toEqual({
      nextIndex: null,
      handled: true,
    });
    expect(stepChartKeyboardIndex(null, 4, "Escape")).toEqual({
      nextIndex: null,
      handled: false,
    });
    expect(stepChartKeyboardIndex(null, 0, "Escape")).toEqual({
      nextIndex: null,
      handled: false,
    });
    expect(stepChartKeyboardIndex(null, 0, "ArrowLeft")).toEqual({
      nextIndex: null,
      handled: false,
    });
    expect(stepChartKeyboardIndex(1, 4, "Tab")).toEqual({
      nextIndex: 1,
      handled: false,
    });
  });

  it("scales asPercent primaryMax beyond 100% when ratio exceeds 1.0 and formats fractional throughput", () => {
    const markup = renderToStaticMarkup(
      createElement(MetricsCharts, {
        patternName: "rate-limiter",
        latencySeries: [{ step: 1, p50: 12, p99: 28 }],
        rateSeries: [{ step: 1, throughput: 12.333333333, errorRate: 0 }],
        patternSeries: {
          bucket_level: [0.8, 1.5],
        },
      }),
    );

    expect(markup).toContain("150%");
    expect(markup).toContain("12.3 rps");
    expect(markup).not.toContain("12.333333333");
    expect(markup).not.toContain("NaN");
  });

  it("builds SVG polyline points cleanly for empty, single, and multi-point series", () => {
    expect(buildPolylinePoints([], 180, 54, 4, 6)).toBe("");

    const single = buildPolylinePoints([50], 180, 54, 4, 6, 100);
    expect(single.split(" ")).toHaveLength(2);

    const multi = buildPolylinePoints([0, 50, 100], 180, 54, 4, 6, 100);
    const pts = multi.split(" ");
    expect(pts).toHaveLength(3);
    expect(pts[0]).toBe("4.0,48.0");
    expect(pts[2]).toBe("176.0,6.0");

    const sanitized = buildPolylinePoints(
      [Number.NaN, 50, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
      180,
      58,
      2,
      14,
      100,
      5,
    );
    expect(sanitized).not.toContain("NaN");
    expect(sanitized).not.toContain("Infinity");
    expect(sanitized.split(" ")).toHaveLength(4);
    expect(sanitized.split(" ")[0]).toBe("2.0,53.0");
  });

  it("picks primary pattern series including Bulkhead pool-a_rejected and fallback series", () => {
    const bulkheadFallback = pickPrimaryPatternSeries("bulkhead", {
      "pool-a_rejected": [1, 3, 5],
    });
    expect(bulkheadFallback?.config.key).toBe("pool-a_rejected");
    expect(bulkheadFallback?.values).toEqual([1, 3, 5]);

    const rl = pickPrimaryPatternSeries("rate-limiter", {
      bucket_level: [1, 0.4, 0],
    });
    expect(rl?.config.key).toBe("bucket_level");
    expect(rl?.values).toEqual([100, 40, 0]);

    const unknown = pickPrimaryPatternSeries("unknown", { my_metric: [2, 4] });
    expect(unknown?.config.key).toBe("my_metric");
    expect(pickPrimaryPatternSeries("unknown", {})).toBeNull();
  });

  it("formats chart values and error percentages cleanly", () => {
    expect(formatChartValue(42, "ms")).toBe("42ms");
    expect(formatChartValue(3.46, "%")).toBe("3.5%");
    expect(formatChartValue(Number.NaN, "ms")).toBe("0ms");
    expect(formatErrorPct(0)).toBe("0%");
    expect(formatErrorPct(14.28)).toBe("14.3%");
    expect(formatErrorPct(25)).toBe("25%");
    expect(formatErrorPct(Number.NaN)).toBe("0%");
  });

  it("computes finiteMax safely when series contains NaN or Infinity", () => {
    expect(finiteMax([], 10)).toBe(10);
    expect(finiteMax([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY], 10)).toBe(10);
    expect(finiteMax([Number.NaN, 25, Number.POSITIVE_INFINITY, 12], 10)).toBe(25);
    expect(finiteMax([3, 7], 10)).toBe(10);
    expect(finiteMax([Number.NaN], Number.NaN)).toBe(0);
  });

  it("sanitizes NaN and Infinity in pickPrimaryPatternSeries percent series and MetricsCharts markup", () => {
    const rl = pickPrimaryPatternSeries("rate-limiter", {
      bucket_level: [Number.NaN, 0.5, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
    });
    expect(rl?.values).toEqual([0, 50, 0, 0]);

    const markup = renderToStaticMarkup(
      createElement(MetricsCharts, {
        patternName: "rate-limiter",
        latencySeries: [
          { step: 1, p50: Number.NaN, p99: Number.POSITIVE_INFINITY },
        ],
        rateSeries: [
          { step: 1, throughput: Number.POSITIVE_INFINITY, errorRate: Number.NaN },
        ],
        patternSeries: {
          bucket_level: [Number.NaN, Number.POSITIVE_INFINITY],
        },
      }),
    );

    expect(markup).not.toContain("NaN");
    expect(markup).not.toContain("Infinity");
    expect(markup).toContain("10ms");
    expect(markup).toContain("5rps");
    expect(markup).toContain("p50 0");
    expect(markup).toContain("p99 0ms");
    expect(markup).toContain("0 rps");
    expect(markup).toContain("0%");
    expect(markup).toContain("sm:grid-cols-2 xl:grid-cols-3");
    expect(markup).not.toContain("sm:grid-cols-3");
    expect(markup).not.toContain("text-[var(--color-text-tertiary)]/75");
    expect(markup).not.toContain("text-red-700/80");
  });

  it("preserves WCAG AA solid contrast on Rate/Err axis labels and matches grid columns to visible charts", () => {
    const zeroErrMarkup = renderToStaticMarkup(
      createElement(MetricsCharts, {
        patternName: "circuit-breaker",
        latencySeries: [{ step: 1, p50: 30, p99: 45 }],
        rateSeries: [{ step: 1, throughput: 8, errorRate: 0 }],
        patternSeries: {},
      }),
    );
    expect(zeroErrMarkup).not.toContain("NaN");
    expect(zeroErrMarkup).not.toContain("Infinity");
    expect(zeroErrMarkup).toContain("sm:grid-cols-2");
    expect(zeroErrMarkup).not.toContain("xl:grid-cols-3");
    expect(zeroErrMarkup).toContain("text-[var(--color-text-tertiary)]");
    expect(zeroErrMarkup).not.toContain("text-[var(--color-text-tertiary)]/75");
    expect(zeroErrMarkup).not.toContain("text-red-700");
    expect(zeroErrMarkup).toContain("border-color:var(--chart-emerald)");

    const nonZeroErrMarkup = renderToStaticMarkup(
      createElement(MetricsCharts, {
        patternName: "circuit-breaker",
        latencySeries: [{ step: 1, p50: 30, p99: 45 }],
        rateSeries: [{ step: 1, throughput: 8, errorRate: 14.3 }],
        patternSeries: {},
      }),
    );
    expect(nonZeroErrMarkup).not.toContain("NaN");
    expect(nonZeroErrMarkup).not.toContain("Infinity");
    expect(nonZeroErrMarkup).toContain("text-red-700");
    expect(nonZeroErrMarkup).not.toContain("text-red-700/80");
    expect(nonZeroErrMarkup).toContain("14.3%");
    expect(nonZeroErrMarkup).toContain("border-color:var(--chart-red)");

    const singleChartMarkup = renderToStaticMarkup(
      createElement(MetricsCharts, {
        patternName: "rate-limiter",
        latencySeries: [],
        rateSeries: [],
        patternSeries: { bucket_level: [1, 0.5] },
      }),
    );
    expect(singleChartMarkup).toContain("grid-cols-1");
    expect(singleChartMarkup).not.toContain("sm:grid-cols-2");
    expect(singleChartMarkup).not.toContain("xl:grid-cols-3");
  });

  it("renders MetricsPanel placeholders while starting, explicit ok/err labels, and all 3 Bulkhead pool pills", () => {
    const startingMarkup = renderToStaticMarkup(
      createElement(MetricsPanel, {
        patternName: "circuit-breaker",
        metrics: null,
        customMetrics: {},
        latencySeries: [],
        rateSeries: [],
        patternSeries: {},
        isRunning: true,
        recoverableFaults: 0,
      }),
    );
    expect(startingMarkup).toContain("—");
    expect(startingMarkup).not.toContain("p50 0ms");
    expect(startingMarkup).not.toContain("0.0% err");

    const bulkheadMarkup = renderToStaticMarkup(
      createElement(MetricsPanel, {
        patternName: "bulkhead",
        metrics: {
          totalRequests: 18,
          successCount: 14,
          errorCount: 4,
          p50LatencyMs: 105,
          p99LatencyMs: 460,
          throughputRps: 18,
        },
        customMetrics: {
          "pool-a_utilization": { value: 1, unit: "ratio" },
          "pool-b_utilization": { value: 0.5, unit: "ratio" },
          "pool-c_utilization": { value: 0.5, unit: "ratio" },
          "pool-a_accepted": { value: 6, unit: "count" },
          "pool-b_accepted": { value: 4, unit: "count" },
          "pool-c_accepted": { value: 4, unit: "count" },
          "pool-a_rejected": { value: 4, unit: "count" },
          "pool-b_rejected": { value: 0, unit: "count" },
          "pool-c_rejected": { value: 0, unit: "count" },
        },
        latencySeries: [{ step: 1, p50: 105, p99: 460 }],
        rateSeries: [{ step: 1, throughput: 18, errorRate: 22.2 }],
        patternSeries: { "pool-a_utilization": [1] },
        isRunning: false,
        recoverableFaults: 4,
      }),
    );
    expect(bulkheadMarkup).toContain("14 ok");
    expect(bulkheadMarkup).toContain("4 err");
    expect(bulkheadMarkup).toContain("Pool-A Rej");
    expect(bulkheadMarkup).toContain("Pool-B Rej");
    expect(bulkheadMarkup).toContain("Pool-C Rej");
    expect(bulkheadMarkup).toContain("Pool-C Util");
    expect(bulkheadMarkup).toContain("+3 more");
    expect(bulkheadMarkup).not.toContain('aria-live="polite" class="flex items-center');
  });

  it("displays all 6 pills for Load Balancer (BE-1..4 Req) and Pub/Sub (Sub-1..3 Msg), and guards non-finite aggregate metrics", () => {
    const lbMarkup = renderToStaticMarkup(
      createElement(MetricsPanel, {
        patternName: "load-balancer",
        metrics: {
          totalRequests: 40,
          successCount: 40,
          errorCount: 0,
          p50LatencyMs: 25.4,
          p99LatencyMs: 52.8,
          throughputRps: 12.3333333333,
        },
        customMetrics: {
          healthy_backends: { value: 4, unit: "count" },
          request_spread_stddev: { value: 0.5, unit: "requests" },
          "backend-1_requests": { value: 10, unit: "count" },
          "backend-2_requests": { value: 10, unit: "count" },
          "backend-3_requests": { value: 10, unit: "count" },
          "backend-4_requests": { value: 10, unit: "count" },
        },
        latencySeries: [],
        rateSeries: [],
        patternSeries: {},
        isRunning: false,
        recoverableFaults: 0,
      }),
    );
    expect(lbMarkup).toContain("BE-1 Req");
    expect(lbMarkup).toContain("BE-4 Req");
    expect(lbMarkup).toContain("12.333 rps");
    expect(lbMarkup).not.toContain("12.3333333333");
    expect(lbMarkup).not.toContain(" more");

    const pubSubMarkup = renderToStaticMarkup(
      createElement(MetricsPanel, {
        patternName: "pub-sub",
        metrics: {
          totalRequests: 12,
          successCount: 12,
          errorCount: 0,
          p50LatencyMs: Number.NaN,
          p99LatencyMs: Number.POSITIVE_INFINITY,
          throughputRps: Number.NaN,
        },
        customMetrics: {
          total_deliveries: { value: 36, unit: "count" },
          failed_deliveries: { value: 0, unit: "count" },
          fan_out_count: { value: 3, unit: "count" },
          "sub-1_messages": { value: 12, unit: "count" },
          "sub-2_messages": { value: 12, unit: "count" },
          "sub-3_messages": { value: 12, unit: "count" },
        },
        latencySeries: [],
        rateSeries: [],
        patternSeries: {},
        isRunning: false,
        recoverableFaults: 0,
      }),
    );
    expect(pubSubMarkup).toContain("Sub-1 Msg");
    expect(pubSubMarkup).toContain("Sub-3 Msg");
    expect(pubSubMarkup).toContain("p50 —");
    expect(pubSubMarkup).toContain("p99 —");
    expect(pubSubMarkup).toContain("— rps");
    expect(pubSubMarkup).not.toContain("NaN");
    expect(pubSubMarkup).not.toContain("Infinity");
    expect(pubSubMarkup).not.toContain(" more");
  });

  it("announces live recoverable faults while running, stays silent when stopped, and reflects Baseline A pin state", () => {
    const sampleMetrics = {
      totalRequests: 5,
      successCount: 0,
      errorCount: 5,
      p50LatencyMs: 318,
      p99LatencyMs: 333,
      throughputRps: 1.9,
    };

    const stoppedWithFaultMarkup = renderToStaticMarkup(
      createElement(MetricsPanel, {
        patternName: "saga",
        metrics: sampleMetrics,
        customMetrics: {},
        latencySeries: [{ step: 1, p50: 318, p99: 333 }],
        rateSeries: [{ step: 1, throughput: 1.9, errorRate: 100 }],
        patternSeries: {},
        isRunning: false,
        recoverableFaults: 5,
        lastFaultMessage: "network partition between orchestrator and inventory",
        canPinBaseline: true,
        isBaselinePinned: false,
        onPinBaseline: () => {},
      }),
    );
    expect(stoppedWithFaultMarkup).not.toContain("Recoverable fault:");
    expect(stoppedWithFaultMarkup).toContain("text-amber-800");
    expect(stoppedWithFaultMarkup).not.toContain("text-amber-700");
    expect(stoppedWithFaultMarkup).toContain("Pin Baseline A");
    expect(stoppedWithFaultMarkup).toContain(
      'title="Pin this completed run as Baseline (A) for side-by-side comparison"',
    );
    expect(stoppedWithFaultMarkup).not.toContain("aria-pressed");

    const pinnedMarkup = renderToStaticMarkup(
      createElement(MetricsPanel, {
        patternName: "saga",
        metrics: sampleMetrics,
        customMetrics: {},
        latencySeries: [{ step: 1, p50: 318, p99: 333 }],
        rateSeries: [{ step: 1, throughput: 1.9, errorRate: 100 }],
        patternSeries: {},
        isRunning: false,
        recoverableFaults: 0,
        lastFaultMessage: null,
        canPinBaseline: true,
        isBaselinePinned: true,
        onPinBaseline: () => {},
      }),
    );
    expect(pinnedMarkup).toContain("Pinned as A");
    expect(pinnedMarkup).toContain(
      'title="Current run is pinned as Baseline (A) for side-by-side comparison"',
    );
    expect(pinnedMarkup).not.toContain("Pin Baseline A");
    expect(pinnedMarkup).not.toContain("aria-pressed");

    const runningFaultMarkup = renderToStaticMarkup(
      createElement(MetricsPanel, {
        patternName: "saga",
        metrics: sampleMetrics,
        customMetrics: {},
        latencySeries: [{ step: 1, p50: 318, p99: 333 }],
        rateSeries: [{ step: 1, throughput: 1.9, errorRate: 100 }],
        patternSeries: {},
        isRunning: true,
        recoverableFaults: 1,
        lastFaultMessage: "network partition between orchestrator and inventory",
      }),
    );
    expect(runningFaultMarkup).toContain(
      "Recoverable fault: network partition between orchestrator and inventory",
    );
  });
});

describe("EventLog & Node Inspector formatting", () => {
  it("rounds metric ratios in EventLog and humanizes metric units in Node Inspector", () => {
    const ratioEvent = {
      type: "metric" as const,
      name: "accept_ratio",
      value: 0.8888888888888888,
      unit: "ratio",
      node: "limiter",
    };
    const fullRatioEvent = {
      type: "metric" as const,
      name: "rollback_rate",
      value: 1,
      unit: "ratio",
      node: "orchestrator",
    };
    const countEvent = {
      type: "metric" as const,
      name: "compensation_failures",
      value: 0,
      unit: "count",
      node: "orchestrator",
    };
    const msEvent = {
      type: "metric" as const,
      name: "avg_compensation_time_ms",
      value: 153.24,
      unit: "ms",
      node: "orchestrator",
    };
    const deliveriesEvent = {
      type: "metric" as const,
      name: "fan_out_count",
      value: 3,
      unit: "deliveries",
      node: "broker",
    };

    expect(formatEvent(ratioEvent)).toBe("accept_ratio (limiter): 0.889 ratio");
    expect(formatNodeEvent(ratioEvent)).toBe("accept_ratio = 88.9%");
    expect(formatNodeEvent(fullRatioEvent)).toBe("rollback_rate = 100%");
    expect(formatNodeEvent(countEvent)).toBe("compensation_failures = 0");
    expect(formatNodeEvent(msEvent)).toBe("avg_compensation_time_ms = 153.2 ms");
    expect(formatNodeEvent(deliveriesEvent)).toBe("fan_out_count = 3 deliveries");
  });

  it("formats non-metric simulation events clearly for both EventLog and Node Inspector", () => {
    const flow = {
      type: "request_flow" as const,
      from: "orchestrator",
      to: "payment",
      requestId: "req-4",
      label: "compensate",
    };
    expect(formatEvent(flow)).toContain("orchestrator → payment [req-4]");
    expect(formatEvent(flow)).toContain("compensate");
    expect(formatNodeEvent(flow)).toContain("(compensate)");

    const fatalErr = {
      type: "error" as const,
      node: "orchestrator",
      message: "compensation failed",
      recoverable: false,
    };
    expect(formatEvent(fatalErr)).toBe("orchestrator: compensation failed (fatal)");
  });

  it("filters events across all 5 filters + search with 1-based steps and computes filter counts", () => {
    const sampleEvents: SimulationEvent[] = [
      { type: "node_start", node: "breaker", role: "circuit-breaker", state: "closed" },
      { type: "request_flow", from: "client", to: "breaker", requestId: "req-1" },
      { type: "processing", node: "backend", detail: "handling", requestId: "req-1" },
      { type: "error", node: "backend", message: "injected failure", recoverable: true },
      {
        type: "node_state_change",
        node: "breaker",
        from: "closed",
        to: "open",
        reason: "threshold reached",
      },
      { type: "metric", name: "fast_fail_count", value: 3, unit: "count", node: "breaker" },
      {
        type: "node_end",
        node: "backend",
        durationMs: 160,
        metrics: { requestsHandled: 5, avgLatencyMs: 32, errorsCount: 3 },
      },
      {
        type: "done",
        totalDurationMs: 420,
        aggregateMetrics: {
          totalRequests: 5,
          successCount: 2,
          errorCount: 3,
          p50LatencyMs: 30,
          p99LatencyMs: 45,
          throughputRps: 10,
        },
      },
    ];

    expect(computeEventFilterCounts(sampleEvents)).toEqual({
      all: 8,
      flows: 2,
      states: 3,
      metrics: 2,
      errors: 1,
    });

    expect(filterEvents(sampleEvents, "all", "").map((e) => e.step)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);
    expect(filterEvents(sampleEvents, "flows", "").map((e) => e.step)).toEqual([2, 3]);
    expect(filterEvents(sampleEvents, "states", "").map((e) => e.step)).toEqual([1, 5, 7]);
    expect(filterEvents(sampleEvents, "metrics", "").map((e) => e.step)).toEqual([6, 8]);
    expect(filterEvents(sampleEvents, "errors", "").map((e) => e.step)).toEqual([4]);
    expect(filterEvents(sampleEvents, "all", "REQ-1").map((e) => e.step)).toEqual([2, 3]);
    expect(filterEvents(sampleEvents, "errors", "breaker")).toEqual([]);
  });

  it("renders EventLog SSR markup with filter chip counts, #step seek buttons, activeStep highlight, Copy/JSON, and Clear filters empty state", () => {
    const sampleEvents: SimulationEvent[] = [
      { type: "node_start", node: "orchestrator", role: "coordinator", state: "active" },
      { type: "request_flow", from: "client", to: "orchestrator", requestId: "req-1" },
      { type: "error", node: "inventory", message: "out of stock", recoverable: true },
    ];

    const markup = renderToStaticMarkup(
      createElement(EventLog, {
        events: sampleEvents,
        patternName: "saga",
        activeStep: 2,
        onSeekStep: () => {},
      }),
    );

    expect(markup).toContain("All (3)");
    expect(markup).toContain("Flows (1)");
    expect(markup).toContain("States (1)");
    expect(markup).toContain("Metrics (0)");
    expect(markup).toContain("Errors (1)");
    expect(markup).toMatch(
      /<div class="[^"]*overflow-x-auto[^"]*px-1 py-1 -my-1[^"]*" role="radiogroup" aria-label="Filter event log">/,
    );
    expect(markup).toContain("#1");
    expect(markup).toContain("#2");
    expect(markup).toContain("#3");
    expect(markup).toContain('aria-current="step"');
    expect(markup).toContain('title="Jump timeline to step #2"');
    expect(markup).toContain("focus-visible:ring-inset");
    expect(markup).toContain("ring-1 ring-inset ring-blue-200/80");
    expect(markup).toContain("Copy");
    expect(markup).toContain("JSON");

    const readOnlyActiveMarkup = renderToStaticMarkup(
      createElement(EventLog, {
        events: sampleEvents,
        patternName: "saga",
        activeStep: 2,
      }),
    );
    expect(readOnlyActiveMarkup).toContain("ring-1 ring-inset ring-blue-200/80");

    const emptyMarkup = renderToStaticMarkup(
      createElement(EventLogList, {
        visibleEvents: [],
        isTruncated: false,
        totalFiltered: 0,
        onClearFilters: () => {},
      }),
    );
    expect(emptyMarkup).toContain("No events match the current filter.");
    expect(emptyMarkup).toContain("Clear filters");
  });

  it("restores auto-scroll pin on empty reset, Replay jump, and step-back seek while preserving scroll on append or unchanged length", () => {
    expect(shouldRestoreAutoScrollPin(6, 7)).toBe(false);
    expect(shouldRestoreAutoScrollPin(45, 0)).toBe(true);
    expect(shouldRestoreAutoScrollPin(45, 8)).toBe(true);
    expect(shouldRestoreAutoScrollPin(126, 124)).toBe(true);
    expect(shouldRestoreAutoScrollPin(10, 10)).toBe(false);
    expect(shouldRestoreAutoScrollPin(0, 0)).toBe(true);
    expect(shouldRestoreAutoScrollPin(0, 5)).toBe(false);
  });
});

describe("ComparisonPanel polarity & delta helpers", () => {
  it("assigns domain-accurate polarities to pattern custom metrics", () => {
    expect(getCustomMetricDirection("rollback_rate")).toBe("lower-better");
    expect(getCustomMetricDirection("stale_read_ratio")).toBe("lower-better");
    expect(getCustomMetricDirection("projection_lag_ms")).toBe("lower-better");
    expect(getCustomMetricDirection("compensation_failures")).toBe("lower-better");
    expect(getCustomMetricDirection("failed_deliveries")).toBe("lower-better");
    expect(getCustomMetricDirection("pool-a_rejected")).toBe("lower-better");

    expect(getCustomMetricDirection("completion_rate")).toBe("higher-better");
    expect(getCustomMetricDirection("accept_ratio")).toBe("higher-better");
    expect(getCustomMetricDirection("healthy_backends")).toBe("higher-better");
    expect(getCustomMetricDirection("recovery_detected")).toBe("higher-better");
    expect(getCustomMetricDirection("pool-b_accepted")).toBe("higher-better");

    expect(getCustomMetricDirection("write_count")).toBe("neutral");
  });

  it("computes delta sentiments accurately for lower-better, higher-better, and neutral", () => {
    expect(computeMetricDelta(100, 40, "lower-better")).toEqual({
      diff: -60,
      sentiment: "better",
    });
    expect(computeMetricDelta(40, 100, "lower-better")).toEqual({
      diff: 60,
      sentiment: "worse",
    });
    expect(computeMetricDelta(60, 90, "higher-better")).toEqual({
      diff: 30,
      sentiment: "better",
    });
    expect(computeMetricDelta(90, 60, "higher-better")).toEqual({
      diff: -30,
      sentiment: "worse",
    });
    expect(computeMetricDelta(10, 20, "neutral")).toEqual({
      diff: 10,
      sentiment: "neutral",
    });
    expect(computeMetricDelta(5, 5, "lower-better")).toEqual({
      diff: 0,
      sentiment: "neutral",
    });
    expect(computeMetricDelta(Number.NaN, 10, "higher-better")).toEqual({
      diff: 0,
      sentiment: "neutral",
    });
    expect(computeMetricDelta(10, Number.POSITIVE_INFINITY, "lower-better")).toEqual({
      diff: 0,
      sentiment: "neutral",
    });
    expect(computeMetricDelta(Number.NEGATIVE_INFINITY, 0, "lower-better")).toEqual({
      diff: 0,
      sentiment: "neutral",
    });
  });

  it("renders sub-0.1 deltas without signed zeros, readable boolean deltas, rounded ms parity, and pp deltas on mismatched totals", () => {
    const baseSnapshot: RunSnapshot = {
      id: 1,
      label: "Run A",
      patternName: "circuit-breaker",
      scenario: {
        requestCount: 10,
        requestsPerSecond: 5,
        seed: 1,
      },
      metrics: {
        totalRequests: 10,
        successCount: 10,
        errorCount: 0,
        p50LatencyMs: 30,
        p99LatencyMs: 45,
        throughputRps: 5,
      },
      customMetrics: {
        request_spread_stddev: { value: 1.0, unit: "requests" },
        recovery_detected: { value: 0, unit: "boolean" },
        avg_compensation_time_ms: { value: 142.6, unit: "ms" },
        consecutive_failures: { value: 0, unit: "count" },
      },
      timestamp: 1000,
    };

    const currentSnapshot: RunSnapshot = {
      id: 2,
      label: "Run B",
      patternName: "circuit-breaker",
      scenario: {
        requestCount: 20,
        requestsPerSecond: 5,
        seed: 2,
        failureInjection: { nodeFailures: { backend: 0.6 } },
      },
      metrics: {
        totalRequests: 20,
        successCount: 12,
        errorCount: 8,
        p50LatencyMs: 30,
        p99LatencyMs: 45,
        throughputRps: 4.97,
      },
      customMetrics: {
        request_spread_stddev: { value: 1.03, unit: "requests" },
        recovery_detected: { value: 1, unit: "boolean" },
        avg_compensation_time_ms: { value: 143.3, unit: "ms" },
        consecutive_failures: { value: 0.002, unit: "count" },
      },
      timestamp: 2000,
    };

    const markup = renderToStaticMarkup(
      createElement(ComparisonPanel, {
        patternName: "circuit-breaker",
        metadata: getPatternMetadata("circuit-breaker"),
        baseline: baseSnapshot,
        current: currentSnapshot,
        onPinCurrent: () => {},
        onSwap: () => {},
        onClearBaseline: () => {},
        onCompareFirstTwoPresets: async () => {},
        hasTwoPresets: true,
      }),
    );

    // Sub-0.1 deltas never render signed zero (+0.0 / -0.0)
    expect(markup).not.toMatch(/[+-]0\.0(?!\d)/);
    expect(markup).toContain("+0.03");
    expect(markup).toContain("-0.03 rps");
    expect(markup).toContain("Consec Fail");
    expect(markup).toContain('text-[var(--color-text-secondary)]">0</span>');

    // Boolean recovery_detected renders readable "No → Yes (improved)" instead of +1
    expect(markup).toContain("No → Yes");
    expect(markup).toContain(" (improved)");

    // Rounded ms custom metric parity: 142.6ms -> 143ms vs 143.3ms -> 143ms => 0ms delta
    expect(markup).toContain("143ms");
    expect(markup).not.toContain("+0.7ms");

    // Mismatched totals: 10/10 (100%) vs 12/20 (60%) is -40 pp (regressed), NEVER +2 (improved)
    expect(markup).toContain("10/10");
    expect(markup).toContain("12/20");
    expect(markup).toContain("-40 pp");
    expect(markup).not.toContain("+2<span");

    // Config diff strip + Copy MD / Export JSON actions
    expect(markup).toContain("Requests:");
    expect(markup).toContain("Fault: backend:");
    expect(markup).toContain("60%");
    expect(markup).toContain("Copy MD");
    expect(markup).toContain("Export JSON");

    // Reverse direction: Yes → No regression + -0.03 improvement (never -0.0)
    const reverseMarkup = renderToStaticMarkup(
      createElement(ComparisonPanel, {
        patternName: "circuit-breaker",
        metadata: getPatternMetadata("circuit-breaker"),
        baseline: currentSnapshot,
        current: baseSnapshot,
        onPinCurrent: () => {},
        onSwap: () => {},
        onClearBaseline: () => {},
        onCompareFirstTwoPresets: async () => {},
        hasTwoPresets: true,
      }),
    );
    expect(reverseMarkup).not.toMatch(/[+-]0\.0(?!\d)/);
    expect(reverseMarkup).toContain("-0.03");
    expect(reverseMarkup).toContain("Yes → No");
    expect(reverseMarkup).toContain(" (regressed)");

    // Identical-run guidance + Same boolean delta
    const identicalMarkup = renderToStaticMarkup(
      createElement(ComparisonPanel, {
        patternName: "circuit-breaker",
        metadata: getPatternMetadata("circuit-breaker"),
        baseline: baseSnapshot,
        current: { ...baseSnapshot, id: 3, label: "Run A copy" },
        onPinCurrent: () => {},
        onSwap: () => {},
        onClearBaseline: () => {},
        onCompareFirstTwoPresets: async () => {},
        hasTwoPresets: true,
      }),
    );
    expect(identicalMarkup).toContain(
      "Baseline A and Current B use identical parameters — adjust settings or faults in Simulate and run again to compare.",
    );
    expect(identicalMarkup).toContain("Same");
  });

  it("renders em-dash cells and deltas instead of 0ms / 0% / +100 pp when aggregate or custom metrics are non-finite", () => {
    const nonFiniteBaseline: RunSnapshot = {
      id: 1,
      label: "Corrupt Baseline",
      patternName: "circuit-breaker",
      scenario: {
        requestCount: 10,
        requestsPerSecond: 5,
        seed: 1,
      },
      metrics: {
        totalRequests: Number.NaN,
        successCount: 10,
        errorCount: Number.POSITIVE_INFINITY,
        p50LatencyMs: Number.NaN,
        p99LatencyMs: Number.POSITIVE_INFINITY,
        throughputRps: Number.NEGATIVE_INFINITY,
      },
      customMetrics: {
        fast_fail_ratio: { value: Number.NaN, unit: "ratio" },
        recovery_detected: { value: Number.NaN, unit: "boolean" },
      },
      timestamp: 1000,
    };

    const healthyCurrent: RunSnapshot = {
      id: 2,
      label: "Healthy Current",
      patternName: "circuit-breaker",
      scenario: {
        requestCount: 10,
        requestsPerSecond: 5,
        seed: 2,
      },
      metrics: {
        totalRequests: 10,
        successCount: 10,
        errorCount: 0,
        p50LatencyMs: 50,
        p99LatencyMs: 90,
        throughputRps: 5,
      },
      customMetrics: {
        fast_fail_ratio: { value: 0.4, unit: "ratio" },
        recovery_detected: { value: 1, unit: "boolean" },
      },
      timestamp: 2000,
    };

    const markup = renderToStaticMarkup(
      createElement(ComparisonPanel, {
        patternName: "circuit-breaker",
        metadata: getPatternMetadata("circuit-breaker"),
        baseline: nonFiniteBaseline,
        current: healthyCurrent,
        onPinCurrent: () => {},
        onSwap: () => {},
        onClearBaseline: () => {},
        onCompareFirstTwoPresets: async () => {},
        hasTwoPresets: false,
      }),
    );

    const extractRow = (label: string): string => {
      const start = markup.indexOf(`>${label}</td>`);
      expect(start).toBeGreaterThan(-1);
      const end = markup.indexOf("</tr>", start);
      return markup.slice(start, end);
    };

    const p50Row = extractRow("p50 Latency");
    expect(p50Row).toContain(">—</td>");
    expect(p50Row).toContain(">50ms</td>");
    expect(p50Row).toContain('text-[var(--color-text-tertiary)]">—</span>');
    expect(p50Row).not.toContain(">0ms<");

    const p99Row = extractRow("p99 Latency");
    expect(p99Row).toContain(">—</td>");
    expect(p99Row).toContain(">90ms</td>");
    expect(p99Row).toContain('text-[var(--color-text-tertiary)]">—</span>');
    expect(p99Row).not.toContain(">0ms<");

    const errorRateRow = extractRow("Error Rate");
    expect(errorRateRow).toContain(">—</td>");
    expect(errorRateRow).toContain(">0.0%</td>");
    expect(errorRateRow).toContain('text-[var(--color-text-tertiary)]">—</span>');
    expect(errorRateRow).not.toContain(">0%<");

    const throughputRow = extractRow("Throughput");
    expect(throughputRow).toContain(">—</td>");
    expect(throughputRow).toContain(">5 rps</td>");
    expect(throughputRow).toContain('text-[var(--color-text-tertiary)]">—</span>');
    expect(throughputRow).not.toContain(">0 rps<");

    const succeededRow = extractRow("Succeeded / Total");
    expect(succeededRow).toContain(">—</td>");
    expect(succeededRow).toContain(">10/10</td>");
    expect(succeededRow).toContain('text-[var(--color-text-tertiary)]">—</span>');
    expect(succeededRow).not.toContain("+100 pp");
    expect(succeededRow).not.toContain(">0</span>");

    const fastFailRow = extractRow("Fast-Fail");
    expect(fastFailRow).toContain(">—</td>");
    expect(fastFailRow).toContain(">40%</td>");
    expect(fastFailRow).toContain('text-[var(--color-text-tertiary)]">—</span>');

    const recoveredRow = extractRow("Recovered");
    expect(recoveredRow).toContain(">—</td>");
    expect(recoveredRow).toContain(">Yes</td>");
    expect(recoveredRow).toContain('text-[var(--color-text-tertiary)]">—</span>');

    expect(markup).not.toContain("NaN");
    expect(markup).not.toContain("Infinity");
  });
});

describe("EvalPanel lifted cache, export actions & scenario badges", () => {
  it("renders lifted cachedResult banner with Copy MD and Export JSON actions", () => {
    const cachedResult: EvalResult = {
      datasetName: "saga-eval",
      overallPassed: true,
      overallScore: 1,
      scenarioScores: [
        {
          scenarioName: "happy_path",
          passed: true,
          criteriaResults: [
            {
              name: "error_rate",
              actual: 0,
              threshold: 0.01,
              comparator: "lt",
              passed: true,
            },
          ],
        },
        {
          scenarioName: "inventory_failure_50pct",
          passed: true,
          criteriaResults: [
            {
              name: "rollback_rate",
              actual: 0.45,
              threshold: 0.1,
              comparator: "gt",
              passed: true,
            },
          ],
        },
      ],
    };

    const markup = renderToStaticMarkup(
      createElement(EvalPanel, {
        patternName: "saga",
        engineMode: "browser",
        onLoadScenarioInLab: () => {},
        cachedResult,
        cachedExecutedMode: "browser",
        cachedElapsedMs: 14,
      }),
    );

    expect(markup).toContain("Passed");
    expect(markup).toContain("2 / 2 scenarios passed");
    expect(markup).toContain("100%");
    expect(markup).toContain("locally in browser in 14ms");
    expect(markup).toContain("Copy MD");
    expect(markup).toContain("Export JSON");
  });

  it("builds concise scenario badges for load, seed, faults, latency, partitions, and non-default params", () => {
    const cqrsMeta = getPatternMetadata("cqrs");
    const cqrsBadges = buildScenarioBadges(
      {
        requestCount: 30,
        requestsPerSecond: 15,
        seed: 7,
        patternParams: {
          writeRatio: 0.5,
          projectionLagMs: 300,
          asyncProjection: true,
        },
      },
      cqrsMeta,
      { includeSeed: true, skipDefaultParams: true },
    );
    expect(cqrsBadges.map((b) => b.label)).toEqual([
      "seed 7",
      "Projection Lag: 300 ms",
    ]);

    const learnBadges = buildScenarioBadges(
      {
        requestCount: 30,
        requestsPerSecond: 15,
        seed: 7,
        patternParams: {
          writeRatio: 0.5,
          projectionLagMs: 300,
        },
      },
      cqrsMeta,
      { includeLoad: true },
    );
    expect(learnBadges.map((b) => b.label)).toEqual([
      "30 req · 15 rps",
      "Write Ratio: 0.5",
      "Projection Lag: 300 ms",
    ]);

    const sagaMeta = getPatternMetadata("saga");
    const faultMarkup = renderToStaticMarkup(
      createElement(ScenarioBadges, {
        config: {
          requestCount: 20,
          requestsPerSecond: 10,
          seed: 2,
          failureInjection: {
            nodeFailures: { inventory: 0.5 },
            networkLatency: { payment: 250 },
            partitions: [["orchestrator", "inventory"]],
          },
        },
        metadata: sagaMeta,
        includeSeed: true,
        skipDefaultParams: true,
      }),
    );
    expect(faultMarkup).toContain("seed 2");
    expect(faultMarkup).toContain("inventory 50% fail");
    expect(faultMarkup).toContain("payment 250ms");
    expect(faultMarkup).toContain("orchestrator");
    expect(faultMarkup).toContain("partitioned from");
    expect(faultMarkup).toContain("inventory");
    expect(faultMarkup).not.toContain("✂");
  });
});

describe("ConfigCard pluralizeUnit & LearnView formatScenarioParamBadge", () => {
  it("singularizes units when count is 1 and preserves plurals otherwise", () => {
    expect(pluralizeUnit(1, "probes")).toBe("probe");
    expect(pluralizeUnit(2, "probes")).toBe("probes");
    expect(pluralizeUnit(1, "failures")).toBe("failure");
    expect(pluralizeUnit(3, "failures")).toBe("failures");
    expect(pluralizeUnit(1, "nodes")).toBe("node");
    expect(pluralizeUnit(4, "nodes")).toBe("nodes");
    expect(pluralizeUnit(1, "slots")).toBe("slot");
    expect(pluralizeUnit(1, "tokens")).toBe("token");
    expect(pluralizeUnit(1, "ms")).toBe("ms");
    expect(pluralizeUnit(0, "probes")).toBe("probes");
  });

  it("formats patternParams badges into human-readable labels, units, and option titles", () => {
    const sagaMeta = getPatternMetadata("saga");
    expect(formatScenarioParamBadge("compensationRetries", 1, sagaMeta)).toBe(
      "Compensation Retries: 1",
    );
    expect(formatScenarioParamBadge("stepLatencyMs", 80, sagaMeta)).toBe(
      "Step Latency: 80 ms",
    );

    const pubSubMeta = getPatternMetadata("pub-sub");
    expect(formatScenarioParamBadge("deliveryMode", "fan-out", pubSubMeta)).toBe(
      "Delivery Mode: Fan-out",
    );
    expect(formatScenarioParamBadge("deliveryMode", "consumer-group", pubSubMeta)).toBe(
      "Delivery Mode: Consumer Group",
    );

    const cqrsMeta = getPatternMetadata("cqrs");
    expect(formatScenarioParamBadge("asyncProjection", true, cqrsMeta)).toBe(
      "Async Projection: On",
    );
    expect(formatScenarioParamBadge("asyncProjection", false, cqrsMeta)).toBe(
      "Async Projection: Off",
    );

    const cbMeta = getPatternMetadata("circuit-breaker");
    expect(formatScenarioParamBadge("halfOpenMaxProbes", 1, cbMeta)).toBe(
      "Half-Open Probes: 1 probe",
    );
    expect(formatScenarioParamBadge("failureThreshold", 2, cbMeta)).toBe(
      "Failure Threshold: 2 failures",
    );

    expect(formatScenarioParamBadge("unknownKey", 42, cbMeta)).toBe("unknownKey: 42");
  });
});
