import { describe, it, expect } from "vitest";
import {
  advanceSimulationState,
  applyTimelineOptions,
  buildInitialState,
  computeNextPlaybackStep,
  computePrevPlaybackStep,
  describeScenarioRun,
  formatMetricNumber,
  getEventDelayMs,
  mapNodeState,
  reduceEvent,
  reduceEventsUpTo,
} from "../engine/playback.ts";
import {
  getPatternMetadata,
  runLocalSimulation,
} from "../engine/local-registry.ts";
import type {
  PlaybackSpeed,
  ScenarioConfig,
  SimulationEvent,
  SimulationState,
} from "../types.ts";

describe("mapNodeState", () => {
  it("maps every simulator pattern state with crisp status labels", () => {
    expect(mapNodeState("closed")).toEqual({ state: "healthy", statusLabel: "CLOSED" });
    expect(mapNodeState("open")).toEqual({ state: "failed", statusLabel: "OPEN" });
    expect(mapNodeState("half-open")).toEqual({ state: "degraded", statusLabel: "HALF-OPEN" });
    expect(mapNodeState("healthy")).toEqual({ state: "healthy", statusLabel: "HEALTHY" });
    expect(mapNodeState("degraded")).toEqual({ state: "degraded", statusLabel: "DEGRADED" });
    expect(mapNodeState("failed")).toEqual({ state: "failed", statusLabel: "FAILED" });
    expect(mapNodeState("idle")).toEqual({ state: "idle", statusLabel: "IDLE" });
    expect(mapNodeState("active")).toEqual({ state: "active", statusLabel: "ACTIVE" });
    expect(mapNodeState("completed")).toEqual({ state: "healthy", statusLabel: "COMPLETED" });
    expect(mapNodeState("rolled-back")).toEqual({ state: "degraded", statusLabel: "ROLLED BACK" });
    expect(mapNodeState("compensation-failed")).toEqual({
      state: "failed",
      statusLabel: "COMP FAILED",
    });
    expect(mapNodeState("executing-payment")).toEqual({
      state: "active",
      statusLabel: "EXEC PAYMENT",
    });
    expect(mapNodeState("compensating")).toEqual({
      state: "degraded",
      statusLabel: "COMPENSATING",
    });
    expect(mapNodeState("compensating-order")).toEqual({
      state: "degraded",
      statusLabel: "COMP ORDER",
    });
  });
});

describe("buildInitialState", () => {
  it("pre-populates nodes, edges, and synthetic client node for client-facing patterns", () => {
    const cbMeta = getPatternMetadata("circuit-breaker");
    const state = buildInitialState(cbMeta);

    expect(state.nodes.map((n) => n.id)).toEqual(["client", "breaker", "backend"]);
    expect(state.edges.some((e) => e.from === "client" && e.to === "breaker")).toBe(true);
    expect(state.edges.some((e) => e.from === "breaker" && e.to === "backend")).toBe(true);
  });

  it("does not inject a synthetic client node for pub-sub", () => {
    const pubSubMeta = getPatternMetadata("pub-sub");
    const state = buildInitialState(pubSubMeta);

    expect(state.nodes.some((n) => n.id === "client")).toBe(false);
    expect(state.nodes.map((n) => n.id)).toEqual([
      "publisher",
      "broker",
      "sub-1",
      "sub-2",
      "sub-3",
    ]);
  });
});

describe("reduceEventsUpTo", () => {
  it("preserves open, degraded, failed, and compensation-failed states across node_end", () => {
    const events: SimulationEvent[] = [
      { type: "node_start", node: "breaker", role: "circuit-breaker", state: "closed" },
      { type: "node_start", node: "pool-a", role: "thread-pool", state: "active" },
      { type: "node_start", node: "orch", role: "saga-orchestrator", state: "idle" },
      {
        type: "node_state_change",
        node: "breaker",
        from: "closed",
        to: "open",
        reason: "threshold exceeded",
      },
      {
        type: "node_state_change",
        node: "pool-a",
        from: "active",
        to: "degraded",
        reason: "capacity full",
      },
      {
        type: "node_state_change",
        node: "orch",
        from: "compensating",
        to: "compensation-failed",
        reason: "retries exhausted",
      },
      {
        type: "node_end",
        node: "breaker",
        durationMs: 1000,
        metrics: { requestsHandled: 10, errorsCount: 8, avgLatencyMs: 5 },
      },
      {
        type: "node_end",
        node: "pool-a",
        durationMs: 1000,
        metrics: { requestsHandled: 10, errorsCount: 4, avgLatencyMs: 120 },
      },
      {
        type: "node_end",
        node: "orch",
        durationMs: 1000,
        metrics: { requestsHandled: 3, errorsCount: 3, avgLatencyMs: 250 },
      },
    ];

    const state = reduceEventsUpTo(events, events.length);
    const byId = new Map(state.nodes.map((n) => [n.id, n]));

    expect(byId.get("breaker")?.state).toBe("failed");
    expect(byId.get("breaker")?.statusLabel).toBe("OPEN");

    expect(byId.get("pool-a")?.state).toBe("degraded");
    expect(byId.get("pool-a")?.statusLabel).toBe("DEGRADED");

    expect(byId.get("orch")?.state).toBe("failed");
    expect(byId.get("orch")?.statusLabel).toBe("COMP FAILED");
  });

  it("retains edge labels, classifies compensation edges, tracks customMetrics & time-series, and separates faults", () => {
    const events: SimulationEvent[] = [
      { type: "node_start", node: "orchestrator", role: "saga-orchestrator", state: "idle" },
      { type: "node_start", node: "order", role: "service", state: "idle" },
      { type: "request_flow", from: "client", to: "orchestrator", requestId: "req-1" },
      {
        type: "request_flow",
        from: "orchestrator",
        to: "order",
        requestId: "req-1",
        label: "compensate",
      },
      { type: "error", node: "order", message: "simulated failure", recoverable: true },
      { type: "metric", name: "p50_latency_ms", value: 80, unit: "ms" },
      { type: "metric", name: "p99_latency_ms", value: 160, unit: "ms" },
      { type: "metric", name: "throughput_rps", value: 5.5, unit: "rps" },
      { type: "metric", name: "rollback_rate", value: 1, unit: "ratio", node: "orchestrator" },
      {
        type: "done",
        totalDurationMs: 400,
        aggregateMetrics: {
          totalRequests: 1,
          successCount: 0,
          errorCount: 1,
          p50LatencyMs: 80,
          p99LatencyMs: 160,
          throughputRps: 5.5,
        },
      },
    ];

    const state = reduceEventsUpTo(events, events.length, getPatternMetadata("saga"));

    const orderEdge = state.edges.find((e) => e.from === "orchestrator" && e.to === "order");
    expect(orderEdge?.label).toBe("compensate");
    expect(orderEdge?.kind).toBe("compensation");

    expect(state.customMetrics["rollback_rate"]).toEqual({
      value: 1,
      unit: "ratio",
      node: "orchestrator",
    });
    expect(state.latencySeries).toEqual([{ step: 1, p50: 80, p99: 160 }]);
    expect(state.rateSeries).toHaveLength(1);
    expect(state.patternSeries["rollback_rate"]).toEqual([1]);

    expect(state.fatalError).toBeNull();
    expect(state.recoverableFaults).toBe(1);
  });

  it("accurately counts Circuit Breaker fast-fail rejections in live mid-timeline errorCount before done", async () => {
    const meta = getPatternMetadata("circuit-breaker");
    const { events } = await runLocalSimulation("circuit-breaker", {
      requestCount: 10,
      requestsPerSecond: 10,
      concurrency: 1,
      seed: 42,
      failureInjection: { nodeFailures: { backend: 1.0 } },
      patternParams: { failureThreshold: 2, cooldownMs: 5000 },
    });

    // Find cursor right after the 5th fast_fail_count metric (strictly before done!)
    const fastFailIdx = events.findIndex(
      (ev) => ev.type === "metric" && ev.name === "fast_fail_count" && ev.value === 5,
    );
    expect(fastFailIdx).toBeGreaterThan(0);
    expect(fastFailIdx).toBeLessThan(events.length - 1);

    const midState = reduceEventsUpTo(events, fastFailIdx + 1, meta);
    // 2 backend failures + 5 fast-fail rejections = 7 errors, 0 false successes
    expect(midState.metrics?.totalRequests).toBe(7);
    expect(midState.metrics?.errorCount).toBe(7);
    expect(midState.metrics?.successCount).toBe(0);
  });

  it("advances live totalRequests when Pub/Sub publisher fails before emitting publisher -> broker flow", async () => {
    const meta = getPatternMetadata("pub-sub");
    const { events } = await runLocalSimulation("pub-sub", {
      requestCount: 4,
      requestsPerSecond: 5,
      seed: 42,
      failureInjection: { nodeFailures: { publisher: 1.0 } },
    });

    const firstErrIdx = events.findIndex((ev) => ev.type === "error" && ev.node === "publisher");
    expect(firstErrIdx).toBeGreaterThan(0);

    const afterFirstErr = reduceEventsUpTo(events, firstErrIdx + 1, meta);
    expect(afterFirstErr.metrics?.totalRequests).toBeGreaterThanOrEqual(1);
    expect(afterFirstErr.metrics?.errorCount).toBe(1);
    expect(afterFirstErr.metrics?.totalRequests).toBeGreaterThanOrEqual(
      afterFirstErr.metrics?.errorCount ?? 0,
    );
  });

  it("advances live totalRequests and errorCount across Pub/Sub publisher-broker partition errors before done", async () => {
    const meta = getPatternMetadata("pub-sub");
    const { events, metrics } = await runLocalSimulation("pub-sub", {
      requestCount: 5,
      requestsPerSecond: 5,
      seed: 42,
      failureInjection: { partitions: [["publisher", "broker"]] },
    });

    const partitionErrorIndices: number[] = [];
    events.forEach((ev, idx) => {
      if (
        ev.type === "error" &&
        ev.node === "broker" &&
        ev.message === "network partition between publisher and broker"
      ) {
        partitionErrorIndices.push(idx);
      }
    });

    expect(partitionErrorIndices).toHaveLength(5);

    partitionErrorIndices.forEach((errIdx, i) => {
      expect(errIdx).toBeLessThan(events.length - 1);
      const midState = reduceEventsUpTo(events, errIdx + 1, meta);
      expect(midState.metrics?.totalRequests).toBe(i + 1);
      expect(midState.metrics?.errorCount).toBe(i + 1);
      expect(midState.metrics?.successCount).toBe(0);
    });

    const finalState = reduceEventsUpTo(events, events.length, meta);
    expect(finalState.metrics).toEqual(metrics);
  });

  it("reconstructs real circuit-breaker outage run accurately and keeps breaker OPEN at end", async () => {
    const meta = getPatternMetadata("circuit-breaker");
    const { events, metrics } = await runLocalSimulation("circuit-breaker", {
      requestCount: 12,
      requestsPerSecond: 10,
      seed: 42,
      failureInjection: { nodeFailures: { backend: 1.0 } },
      patternParams: { failureThreshold: 2, cooldownMs: 5000 },
    });

    const finalState = reduceEventsUpTo(events, events.length, meta);
    const breaker = finalState.nodes.find((n) => n.id === "breaker");

    expect(breaker?.state).toBe("failed");
    expect(breaker?.statusLabel).toBe("OPEN");
    expect(finalState.fatalError).toBeNull();
    expect(finalState.metrics).toEqual(metrics);
    expect(finalState.customMetrics["fast_fail_ratio"]?.value).toBeGreaterThan(0);
    expect(finalState.latencySeries.length).toBeGreaterThan(0);
  });

  it("batches zero-delay events symmetrically in computeNextPlaybackStep and computePrevPlaybackStep", () => {
    const events: SimulationEvent[] = [
      { type: "node_start", node: "a", role: "service" },
      { type: "node_start", node: "b", role: "service" },
      { type: "request_flow", from: "client", to: "a", requestId: "req-1" },
      { type: "processing", node: "a", requestId: "req-1", detail: "work" },
      { type: "metric", name: "p50_latency_ms", value: 10, unit: "ms" },
      { type: "request_flow", from: "a", to: "b", requestId: "req-1" },
      { type: "metric", name: "p99_latency_ms", value: 20, unit: "ms" },
      {
        type: "done",
        totalDurationMs: 25,
        aggregateMetrics: {
          totalRequests: 1,
          successCount: 1,
          errorCount: 0,
          p50LatencyMs: 10,
          p99LatencyMs: 20,
          throughputRps: 40,
        },
      },
    ];

    // Forward walk: 0 -> 3 -> 4 -> 6 -> 8
    const forwardStops: number[] = [];
    let cursor = 0;
    while (cursor < events.length) {
      const step = computeNextPlaybackStep(events, cursor, 1);
      cursor = step.nextCursor;
      forwardStops.push(cursor);
    }
    expect(forwardStops).toEqual([3, 4, 6, 8]);

    // Backward walk: 8 -> 6 -> 4 -> 3 -> 0 (exact reverse symmetry!)
    const backwardStops: number[] = [];
    while (cursor > 0) {
      cursor = computePrevPlaybackStep(events, cursor, 1);
      backwardStops.push(cursor);
    }
    expect(backwardStops).toEqual([6, 4, 3, 0]);

    const instant = computeNextPlaybackStep(events, 0, "instant");
    expect(instant).toEqual({ nextCursor: events.length, delayMs: 0 });
  });

  it("scales event delays across playback speeds and returns 0 for instant/structural events", () => {
    const flowEv: SimulationEvent = {
      type: "request_flow",
      from: "client",
      to: "a",
      requestId: "r1",
    };
    const metricEv: SimulationEvent = {
      type: "metric",
      name: "p50_latency_ms",
      value: 10,
      unit: "ms",
    };
    const stateEv: SimulationEvent = {
      type: "node_state_change",
      node: "breaker",
      from: "closed",
      to: "open",
      reason: "threshold",
    };

    expect(getEventDelayMs(flowEv, "instant")).toBe(0);
    expect(getEventDelayMs(metricEv, 1)).toBe(0);
    expect(getEventDelayMs(flowEv, 0.5)).toBeGreaterThan(getEventDelayMs(flowEv, 1));
    expect(getEventDelayMs(flowEv, 1)).toBeGreaterThan(getEventDelayMs(flowEv, 4));
    expect(getEventDelayMs(stateEv, 1)).toBeGreaterThan(getEventDelayMs(flowEv, 1));
  });

  it("pins exact 1x calm playback event delays and zero-delay structural/instant invariants", () => {
    const requestFlow: SimulationEvent = {
      type: "request_flow",
      from: "client",
      to: "breaker",
      requestId: "req-1",
    };
    const processing: SimulationEvent = {
      type: "processing",
      node: "breaker",
      requestId: "req-1",
      detail: "checking state",
    };
    const nodeEnd: SimulationEvent = {
      type: "node_end",
      node: "breaker",
      durationMs: 100,
      metrics: { requestsHandled: 1, errorsCount: 0, avgLatencyMs: 30 },
    };
    const stateChange: SimulationEvent = {
      type: "node_state_change",
      node: "breaker",
      from: "closed",
      to: "open",
      reason: "threshold exceeded",
    };
    const errorEv: SimulationEvent = {
      type: "error",
      node: "backend",
      message: "simulated failure",
      recoverable: true,
    };
    const metricEv: SimulationEvent = {
      type: "metric",
      name: "p50_latency_ms",
      value: 30,
      unit: "ms",
    };
    const nodeStart: SimulationEvent = {
      type: "node_start",
      node: "breaker",
      role: "circuit-breaker",
    };
    const doneEv: SimulationEvent = {
      type: "done",
      totalDurationMs: 200,
      aggregateMetrics: {
        totalRequests: 1,
        successCount: 1,
        errorCount: 0,
        p50LatencyMs: 30,
        p99LatencyMs: 30,
        throughputRps: 5,
      },
    };
    const unknownEv = { type: "custom_unknown" } as unknown as SimulationEvent;

    expect(getEventDelayMs(requestFlow, 1)).toBe(340);
    expect(getEventDelayMs(processing, 1)).toBe(180);
    expect(getEventDelayMs(nodeEnd, 1)).toBe(150);
    expect(getEventDelayMs(stateChange, 1)).toBe(700);
    expect(getEventDelayMs(errorEv, 1)).toBe(520);
    expect(getEventDelayMs(unknownEv, 1)).toBe(220);

    expect(getEventDelayMs(metricEv, 1)).toBe(0);
    expect(getEventDelayMs(nodeStart, 1)).toBe(0);
    expect(getEventDelayMs(doneEv, 1)).toBe(0);

    for (const ev of [
      requestFlow,
      processing,
      nodeEnd,
      stateChange,
      errorEv,
      metricEv,
      nodeStart,
      doneEv,
      unknownEv,
    ]) {
      expect(getEventDelayMs(ev, "instant")).toBe(0);
    }

    // Exact scaled delays at 0.5x, 2x, and 4x
    expect(getEventDelayMs(requestFlow, 0.5)).toBe(680);
    expect(getEventDelayMs(processing, 0.5)).toBe(360);
    expect(getEventDelayMs(nodeEnd, 0.5)).toBe(300);
    expect(getEventDelayMs(stateChange, 0.5)).toBe(1400);
    expect(getEventDelayMs(errorEv, 0.5)).toBe(1040);
    expect(getEventDelayMs(unknownEv, 0.5)).toBe(440);

    expect(getEventDelayMs(requestFlow, 2)).toBe(170);
    expect(getEventDelayMs(processing, 2)).toBe(90);
    expect(getEventDelayMs(nodeEnd, 2)).toBe(75);
    expect(getEventDelayMs(stateChange, 2)).toBe(350);
    expect(getEventDelayMs(errorEv, 2)).toBe(260);
    expect(getEventDelayMs(unknownEv, 2)).toBe(110);

    expect(getEventDelayMs(requestFlow, 4)).toBe(85);
    expect(getEventDelayMs(processing, 4)).toBe(45);
    expect(getEventDelayMs(nodeEnd, 4)).toBe(38);
    expect(getEventDelayMs(stateChange, 4)).toBe(175);
    expect(getEventDelayMs(errorEv, 4)).toBe(130);
    expect(getEventDelayMs(unknownEv, 4)).toBe(55);

    for (const speed of [0.5, 2, 4] as const) {
      expect(getEventDelayMs(metricEv, speed)).toBe(0);
      expect(getEventDelayMs(nodeStart, speed)).toBe(0);
      expect(getEventDelayMs(doneEv, speed)).toBe(0);
    }

    // 20ms floor invariant: Math.max(20, Math.round(baseMs / speed))
    const fast16 = 16 as unknown as PlaybackSpeed;
    expect(getEventDelayMs(nodeEnd, fast16)).toBe(20);
    expect(getEventDelayMs(processing, fast16)).toBe(20);
    expect(getEventDelayMs(unknownEv, fast16)).toBe(20);
    expect(getEventDelayMs(requestFlow, fast16)).toBe(21);

    const fast100 = 100 as unknown as PlaybackSpeed;
    expect(getEventDelayMs(requestFlow, fast100)).toBe(20);
    expect(getEventDelayMs(processing, fast100)).toBe(20);
    expect(getEventDelayMs(nodeEnd, fast100)).toBe(20);
    expect(getEventDelayMs(stateChange, fast100)).toBe(20);
    expect(getEventDelayMs(errorEv, fast100)).toBe(20);
    expect(getEventDelayMs(unknownEv, fast100)).toBe(20);
    expect(getEventDelayMs(metricEv, fast100)).toBe(0);
    expect(getEventDelayMs(nodeStart, fast100)).toBe(0);
    expect(getEventDelayMs(doneEv, fast100)).toBe(0);
  });

  it("describes scenario runs cleanly including faults, latencies, partitions, and params", () => {
    expect(
      describeScenarioRun(
        { requestCount: 10, requestsPerSecond: 5 },
        "Custom Label",
      ),
    ).toBe("Custom Label");

    const summary = describeScenarioRun({
      requestCount: 12,
      requestsPerSecond: 8,
      failureInjection: {
        nodeFailures: { backend: 0.5 },
        networkLatency: { backend: 200 },
        partitions: [["orchestrator", "inventory"]],
      },
      patternParams: { failureThreshold: 2, cooldownMs: 1000, extra: 3 },
    });

    expect(summary).toContain("12 req @ 8 rps");
    expect(summary).toContain("backend 50% fail");
    expect(summary).toContain("backend 200ms");
    expect(summary).toContain("orchestrator ✂ inventory");
    expect(summary).toContain("failureThreshold=2");
  });

  it("formats metric floats cleanly without trailing noise", () => {
    expect(formatMetricNumber(0.8888888888888888)).toBe("0.889");
    expect(formatMetricNumber(1.5)).toBe("1.5");
    expect(formatMetricNumber(42)).toBe("42");
    expect(formatMetricNumber(Number.NaN)).toBe("0");
  });

  it("classifies partial node failures as DEGRADED and total node failures as FAILED on node_end", () => {
    const events: SimulationEvent[] = [
      { type: "node_start", node: "partial-svc", role: "service", state: "idle" },
      { type: "node_start", node: "dead-svc", role: "service", state: "idle" },
      { type: "error", node: "partial-svc", message: "simulated failure", recoverable: true },
      { type: "error", node: "dead-svc", message: "simulated failure", recoverable: true },
      {
        type: "node_end",
        node: "partial-svc",
        durationMs: 500,
        metrics: { requestsHandled: 5, errorsCount: 2, avgLatencyMs: 60 },
      },
      {
        type: "node_end",
        node: "dead-svc",
        durationMs: 500,
        metrics: { requestsHandled: 5, errorsCount: 5, avgLatencyMs: 60 },
      },
    ];

    const state = reduceEventsUpTo(events, events.length);
    const byId = new Map(state.nodes.map((n) => [n.id, n]));

    expect(byId.get("partial-svc")?.state).toBe("degraded");
    expect(byId.get("partial-svc")?.statusLabel).toBe("DEGRADED");

    expect(byId.get("dead-svc")?.state).toBe("failed");
    expect(byId.get("dead-svc")?.statusLabel).toBe("FAILED");
  });

  it("preserves FAULT state across node_end for partitioned nodes that received zero requests", async () => {
    const meta = getPatternMetadata("saga");
    const { events } = await runLocalSimulation("saga", {
      requestCount: 5,
      requestsPerSecond: 4,
      seed: 42,
      failureInjection: { partitions: [["orchestrator", "inventory"]] },
      patternParams: { compensationRetries: 1, stepLatencyMs: 80 },
    });

    const finalState = reduceEventsUpTo(events, events.length, meta);
    const byId = new Map(finalState.nodes.map((n) => [n.id, n]));

    expect(byId.get("inventory")?.state).toBe("degraded");
    expect(byId.get("inventory")?.statusLabel).toBe("FAULT");
    expect(byId.get("shipping")?.state).toBe("idle");
    expect(byId.get("shipping")?.statusLabel).toBe("IDLE");
    expect(byId.get("order")?.state).toBe("healthy");
    expect(byId.get("payment")?.state).toBe("healthy");
  });

  it("clamps live error count and rate to <= 100% when multiple node faults fire for one request", () => {
    const events: SimulationEvent[] = [
      { type: "node_start", node: "publisher", role: "publisher", state: "idle" },
      { type: "node_start", node: "broker", role: "message-broker", state: "idle" },
      { type: "node_start", node: "sub-1", role: "subscriber", state: "idle" },
      { type: "node_start", node: "sub-2", role: "subscriber", state: "idle" },
      { type: "request_flow", from: "publisher", to: "broker", requestId: "req-1" },
      { type: "error", node: "sub-1", message: "simulated failure", recoverable: true },
      { type: "error", node: "sub-2", message: "simulated failure", recoverable: true },
      { type: "metric", name: "p50_latency_ms", value: 25, unit: "ms" },
      { type: "metric", name: "p99_latency_ms", value: 25, unit: "ms" },
      { type: "metric", name: "throughput_rps", value: 5, unit: "rps" },
    ];

    const state = reduceEventsUpTo(events, events.length);
    expect(state.recoverableFaults).toBe(2);
    expect(state.metrics?.errorCount).toBeLessThanOrEqual(state.metrics?.totalRequests ?? 0);
    expect(state.rateSeries[0]?.errorRate).toBeLessThanOrEqual(100);
  });

  it("clamps out-of-range timeline cursors safely and handles computePrevPlaybackStep edge cases", () => {
    const events: SimulationEvent[] = [
      { type: "node_start", node: "a", role: "service" },
      { type: "node_start", node: "b", role: "service" },
    ];

    expect(reduceEventsUpTo(events, -5).events).toHaveLength(0);
    expect(reduceEventsUpTo(events, 999).events).toHaveLength(2);
    expect(computePrevPlaybackStep(events, 0, 1)).toBe(0);
    expect(computePrevPlaybackStep(events, 2, "instant")).toBe(0);
    expect(mapNodeState("custom-phase")).toEqual({
      state: "active",
      statusLabel: "CUSTOM-PHASE",
    });
  });

  it("keeps Pub/Sub fan-out mid-timeline totalRequests and errorCount accurate when sub-2 fails 100%", async () => {
    const meta = getPatternMetadata("pub-sub");
    const { events } = await runLocalSimulation("pub-sub", {
      requestCount: 6,
      requestsPerSecond: 4,
      seed: 42,
      failureInjection: { nodeFailures: { "sub-2": 1.0 } },
      patternParams: { deliveryMode: "fan-out", topicCount: 1 },
    });

    let sawSub2Fault = false;
    let sawTotalDeliveries = false;

    for (let cursor = 1; cursor <= events.length; cursor++) {
      const ev = events[cursor - 1];
      const snapshot = reduceEventsUpTo(events, cursor, meta);

      if (snapshot.metrics) {
        expect(snapshot.metrics.totalRequests).toBeLessThanOrEqual(6);
        expect(snapshot.metrics.errorCount).toBe(0);
      }

      if (ev?.type === "error" && ev.node === "sub-2") {
        sawSub2Fault = true;
        expect(snapshot.recoverableFaults).toBeGreaterThan(0);
        expect(snapshot.nodes.find((n) => n.id === "sub-2")?.statusLabel).toBe("FAULT");
      }

      if (ev?.type === "metric" && ev.name === "total_deliveries") {
        sawTotalDeliveries = true;
        expect(ev.value).toBe(12);
        expect(snapshot.metrics?.totalRequests).toBe(6);
      }
    }

    expect(sawSub2Fault).toBe(true);
    expect(sawTotalDeliveries).toBe(true);
  });

  it("clears active edge and node highlights when a fatal transport override interrupts a run", () => {
    const events: SimulationEvent[] = [
      { type: "node_start", node: "breaker", role: "circuit-breaker", state: "closed" },
      { type: "request_flow", from: "client", to: "breaker", requestId: "req-1" },
    ];

    const activeState = reduceEventsUpTo(events, events.length, undefined, {
      isRunning: true,
    });
    expect(activeState.activeEdgeKeys).toEqual(["client->breaker"]);
    expect(activeState.activeNodeIds).toEqual(["breaker"]);

    const interrupted = reduceEventsUpTo(events, events.length, undefined, {
      isRunning: false,
      fatalErrorOverride: "Simulation stream interrupted before completion",
    });
    expect(interrupted.fatalError).toBe("Simulation stream interrupted before completion");
    expect(interrupted.activeEdgeKeys).toEqual([]);
    expect(interrupted.activeNodeIds).toEqual([]);
    expect(interrupted.edges.every((e) => !e.active)).toBe(true);
  });

  it("keeps Rate Limiter mid-timeline metrics uncorrupted under backend 100% failure across every cursor", async () => {
    const meta = getPatternMetadata("rate-limiter");
    const scenario = {
      requestCount: 10,
      requestsPerSecond: 40,
      concurrency: 1,
      seed: 42,
      failureInjection: { nodeFailures: { backend: 1.0 } },
      patternParams: { maxTokens: 5, refillRate: 1 },
    };
    const { events, metrics } = await runLocalSimulation("rate-limiter", scenario);

    const errorRateIdx = events.findIndex(
      (ev) => ev.type === "metric" && ev.name === "error_rate",
    );
    expect(errorRateIdx).toBeGreaterThan(0);

    let sawTotalAccepted = false;
    let sawTotalRejected = false;

    for (let cursor = 1; cursor <= events.length; cursor++) {
      const ev = events[cursor - 1];
      const snapshot = reduceEventsUpTo(events, cursor, meta);

      if (snapshot.metrics) {
        expect(snapshot.metrics.totalRequests).toBeLessThanOrEqual(scenario.requestCount);
        expect(
          snapshot.metrics.successCount + snapshot.metrics.errorCount,
        ).toBe(snapshot.metrics.totalRequests);

        if (cursor > errorRateIdx) {
          expect(snapshot.metrics.totalRequests).toBe(scenario.requestCount);
          expect(snapshot.metrics.successCount).toBe(0);
          expect(snapshot.metrics.errorCount).toBe(scenario.requestCount);
        }
      }

      if (ev?.type === "metric" && ev.name === "total_accepted") {
        sawTotalAccepted = true;
        expect(ev.value).toBeGreaterThan(0);
        expect(snapshot.metrics?.totalRequests).toBe(scenario.requestCount);
        expect(snapshot.metrics?.successCount).toBe(0);
        expect(snapshot.metrics?.errorCount).toBe(scenario.requestCount);
      }

      if (ev?.type === "metric" && ev.name === "total_rejected") {
        sawTotalRejected = true;
        expect(ev.value).toBeGreaterThan(0);
        expect(snapshot.metrics?.totalRequests).toBe(scenario.requestCount);
        expect(snapshot.metrics?.successCount).toBe(0);
        expect(snapshot.metrics?.errorCount).toBe(scenario.requestCount);
      }
    }

    expect(sawTotalAccepted).toBe(true);
    expect(sawTotalRejected).toBe(true);
    expect(reduceEventsUpTo(events, events.length, meta).metrics).toEqual(metrics);
  });

  it("keeps Rate Limiter mid-timeline metrics uncorrupted under limiter-backend partition across every cursor", async () => {
    const meta = getPatternMetadata("rate-limiter");
    const scenario = {
      requestCount: 10,
      requestsPerSecond: 40,
      concurrency: 1,
      seed: 42,
      failureInjection: { partitions: [["backend", "limiter"]] },
      patternParams: { maxTokens: 5, refillRate: 1 },
    };
    const { events, metrics } = await runLocalSimulation("rate-limiter", scenario);

    const errorRateIdx = events.findIndex(
      (ev) => ev.type === "metric" && ev.name === "error_rate",
    );
    expect(errorRateIdx).toBeGreaterThan(0);

    let sawTotalAccepted = false;
    let sawTotalRejected = false;

    for (let cursor = 1; cursor <= events.length; cursor++) {
      const ev = events[cursor - 1];
      const snapshot = reduceEventsUpTo(events, cursor, meta);

      if (snapshot.metrics) {
        expect(snapshot.metrics.totalRequests).toBeLessThanOrEqual(scenario.requestCount);
        expect(
          snapshot.metrics.successCount + snapshot.metrics.errorCount,
        ).toBe(snapshot.metrics.totalRequests);

        if (cursor > errorRateIdx) {
          expect(snapshot.metrics.totalRequests).toBe(scenario.requestCount);
          expect(snapshot.metrics.successCount).toBe(0);
          expect(snapshot.metrics.errorCount).toBe(scenario.requestCount);
        }
      }

      if (ev?.type === "metric" && ev.name === "total_accepted") {
        sawTotalAccepted = true;
        expect(ev.value).toBeGreaterThan(0);
        expect(snapshot.metrics?.totalRequests).toBe(scenario.requestCount);
        expect(snapshot.metrics?.successCount).toBe(0);
        expect(snapshot.metrics?.errorCount).toBe(scenario.requestCount);
      }

      if (ev?.type === "metric" && ev.name === "total_rejected") {
        sawTotalRejected = true;
        expect(ev.value).toBeGreaterThan(0);
        expect(snapshot.metrics?.totalRequests).toBe(scenario.requestCount);
        expect(snapshot.metrics?.successCount).toBe(0);
        expect(snapshot.metrics?.errorCount).toBe(scenario.requestCount);
      }
    }

    expect(sawTotalAccepted).toBe(true);
    expect(sawTotalRejected).toBe(true);
    expect(reduceEventsUpTo(events, events.length, meta).metrics).toEqual(metrics);
  });

  it("tracks healthy Rate Limiter burst throttling accurately across every cursor", async () => {
    const meta = getPatternMetadata("rate-limiter");
    const scenario = {
      requestCount: 14,
      requestsPerSecond: 40,
      concurrency: 3,
      seed: 42,
      patternParams: { maxTokens: 5, refillRate: 3 },
    };
    const { events, metrics } = await runLocalSimulation("rate-limiter", scenario);

    for (let cursor = 1; cursor <= events.length; cursor++) {
      const snapshot = reduceEventsUpTo(events, cursor, meta);
      if (snapshot.metrics) {
        expect(snapshot.metrics.totalRequests).toBeLessThanOrEqual(scenario.requestCount);
        expect(
          snapshot.metrics.successCount + snapshot.metrics.errorCount,
        ).toBe(snapshot.metrics.totalRequests);
      }
    }

    const finalState = reduceEventsUpTo(events, events.length, meta);
    expect(finalState.metrics).toEqual(metrics);
    expect(finalState.metrics?.successCount).toBeGreaterThan(0);
    expect(finalState.metrics?.errorCount).toBeGreaterThan(0);
  });

  it("does not inflate totalRequests on synthetic total_rejected when totalRequests is 0", () => {
    const events: SimulationEvent[] = [
      { type: "metric", name: "total_rejected", value: 4, unit: "count", node: "limiter" },
    ];
    const state = reduceEventsUpTo(events, events.length);
    expect(state.metrics?.totalRequests).toBe(0);
    expect(state.metrics?.errorCount).toBe(4);
    expect(state.metrics?.successCount).toBe(0);
  });

  it("keeps Saga mid-timeline metrics consistent under compensation failures and rollbacks across every cursor", async () => {
    const meta = getPatternMetadata("saga");
    const scenario = {
      requestCount: 10,
      requestsPerSecond: 5,
      concurrency: 1,
      seed: 42,
      failureInjection: { nodeFailures: { inventory: 0.7, payment: 0.5 } },
      patternParams: { compensationRetries: 0, stepLatencyMs: 50 },
    };
    const { events, metrics } = await runLocalSimulation("saga", scenario);

    let sawRollback = false;
    let sawCompFailure = false;
    let sawCompletion = false;

    for (let cursor = 1; cursor <= events.length; cursor++) {
      const ev = events[cursor - 1];
      const snapshot = reduceEventsUpTo(events, cursor, meta);

      if (ev?.type === "metric" && ev.name === "rollback_count") sawRollback = true;
      if (ev?.type === "metric" && ev.name === "compensation_failures" && ev.value > 0) {
        sawCompFailure = true;
      }
      if (ev?.type === "metric" && ev.name === "completion_count") sawCompletion = true;

      if (snapshot.metrics) {
        expect(snapshot.metrics.totalRequests).toBeLessThanOrEqual(scenario.requestCount);
        expect(
          snapshot.metrics.successCount + snapshot.metrics.errorCount,
        ).toBeLessThanOrEqual(snapshot.metrics.totalRequests);

        const rolledBack = snapshot.customMetrics["rollback_count"]?.value ?? 0;
        const compFailures = snapshot.customMetrics["compensation_failures"]?.value ?? 0;
        expect(snapshot.metrics.errorCount).toBeGreaterThanOrEqual(
          rolledBack + compFailures,
        );
      }
    }

    expect(sawRollback).toBe(true);
    expect(sawCompFailure).toBe(true);
    expect(sawCompletion).toBe(true);
    expect(reduceEventsUpTo(events, events.length, meta).metrics).toEqual(metrics);
  });

  it("never lets Saga rollback_count erase prior compensation_failures or completion_count inflate totalRequests", () => {
    const events: SimulationEvent[] = [
      { type: "request_flow", from: "client", to: "orchestrator", requestId: "req-1" },
      { type: "error", node: "inventory", message: "simulated failure", recoverable: true },
      { type: "error", node: "payment", message: "compensation failed", recoverable: false },
      { type: "error", node: "orchestrator", message: "compensation failed for payment", recoverable: false },
      { type: "metric", name: "compensation_failures", value: 1, unit: "count", node: "orchestrator" },
      { type: "request_flow", from: "client", to: "orchestrator", requestId: "req-2" },
      { type: "error", node: "order", message: "simulated failure", recoverable: true },
      { type: "metric", name: "rollback_count", value: 1, unit: "count", node: "orchestrator" },
      { type: "request_flow", from: "client", to: "orchestrator", requestId: "req-3" },
      { type: "metric", name: "completion_count", value: 1, unit: "count", node: "orchestrator" },
    ];

    const afterRollback = reduceEventsUpTo(events, 8);
    expect(afterRollback.metrics?.totalRequests).toBe(2);
    expect(afterRollback.metrics?.errorCount).toBe(2);
    expect(afterRollback.metrics?.successCount).toBe(0);

    const afterCompletion = reduceEventsUpTo(events, 10);
    expect(afterCompletion.metrics?.totalRequests).toBe(3);
    expect(afterCompletion.metrics?.successCount).toBe(1);
    expect(afterCompletion.metrics?.errorCount).toBe(2);
  });

  it("guards NaN, negative, Infinity, and -Infinity cursors across timeline helpers", () => {
    const events: SimulationEvent[] = [
      { type: "node_start", node: "a", role: "service" },
      { type: "request_flow", from: "client", to: "a", requestId: "req-1" },
      { type: "processing", node: "a", requestId: "req-1", detail: "work" },
    ];

    for (const badCursor of [Number.NaN, -5, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(reduceEventsUpTo(events, badCursor).events).toHaveLength(0);
      expect(computeNextPlaybackStep(events, badCursor, 1)).toEqual({
        nextCursor: 2,
        delayMs: 340,
      });
      expect(computePrevPlaybackStep(events, badCursor, 1)).toBe(0);
    }
  });
});

function referenceReduceStepByStep(
  events: readonly SimulationEvent[],
  cursor: number,
  previewMetadata?: ReturnType<typeof getPatternMetadata>,
): SimulationState {
  let state = buildInitialState(previewMetadata);
  for (let i = 0; i < cursor; i++) {
    const event = events[i];
    if (!event) continue;
    if (event.type === "metric" && event.name === "p50_latency_ms") {
      state = {
        ...state,
        activeEdgeKeys: [],
        activeNodeIds: [],
        edges: state.edges.map((e) => ({ ...e, active: false })),
      };
    }
    state = reduceEvent(state, event);
  }
  return state;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const prop of Object.values(value as Record<string, unknown>)) {
      deepFreeze(prop);
    }
  }
  return value;
}

describe("advanceSimulationState & incremental reduction parity", () => {
  const PARITY_CASES: Array<{
    name: string;
    pattern: string;
    scenario: ScenarioConfig;
  }> = [
    {
      name: "Saga with compensation failures and rollbacks",
      pattern: "saga",
      scenario: {
        requestCount: 8,
        requestsPerSecond: 5,
        concurrency: 1,
        seed: 42,
        failureInjection: { nodeFailures: { inventory: 0.7, payment: 0.5 } },
        patternParams: { compensationRetries: 0, stepLatencyMs: 50 },
      },
    },
    {
      name: "Circuit Breaker outage, cooldown, and half-open probes",
      pattern: "circuit-breaker",
      scenario: {
        requestCount: 16,
        requestsPerSecond: 5,
        concurrency: 2,
        seed: 42,
        failureInjection: { nodeFailures: { backend: 0.5 } },
        patternParams: { failureThreshold: 2, cooldownMs: 800, halfOpenMaxProbes: 1 },
      },
    },
    {
      name: "CQRS async projection lag with event-store faults",
      pattern: "cqrs",
      scenario: {
        requestCount: 14,
        requestsPerSecond: 12,
        concurrency: 2,
        seed: 42,
        failureInjection: { nodeFailures: { "event-store": 0.4 } },
        patternParams: { writeRatio: 0.5, projectionLagMs: 300, asyncProjection: true },
      },
    },
    {
      name: "Pub/Sub fan-out with subscriber fault and partition",
      pattern: "pub-sub",
      scenario: {
        requestCount: 6,
        requestsPerSecond: 5,
        seed: 42,
        failureInjection: { nodeFailures: { "sub-2": 1.0 } },
        patternParams: { deliveryMode: "fan-out", topicCount: 1 },
      },
    },
    {
      name: "Bulkhead noisy-neighbor saturation",
      pattern: "bulkhead",
      scenario: {
        requestCount: 12,
        requestsPerSecond: 18,
        concurrency: 4,
        seed: 42,
        failureInjection: { networkLatency: { "service-a": 400 } },
        patternParams: { maxConcurrency: 2, poolRouting: "weighted-a" },
      },
    },
  ];

  it.each(PARITY_CASES)(
    "matches pure step-by-step reduceEvent at every cursor 0..N (forward, pause, backward seek, replay) for $name",
    async ({ pattern, scenario }) => {
      const meta = getPatternMetadata(pattern);
      const { events } = await runLocalSimulation(pattern, scenario);
      expect(events.length).toBeGreaterThan(20);

      // 1. Forward single-event incremental walk from 0..N with deep-frozen base states
      let incremental = deepFreeze(buildInitialState(meta));
      let reference = buildInitialState(meta);
      const checkpoints: SimulationState[] = [incremental];

      for (let cursor = 0; cursor <= events.length; cursor++) {
        if (cursor > 0) {
          const ev = events[cursor - 1]!;
          if (ev.type === "metric" && ev.name === "p50_latency_ms") {
            reference = {
              ...reference,
              activeEdgeKeys: [],
              activeNodeIds: [],
              edges: reference.edges.map((e) => ({ ...e, active: false })),
            };
          }
          reference = reduceEvent(reference, ev);
          incremental = deepFreeze(
            advanceSimulationState(incremental, events, cursor - 1, cursor),
          );
          if (cursor % 32 === 0) {
            checkpoints.push(incremental);
          }
        }

        const fullReduced = reduceEventsUpTo(events, cursor, meta);
        expect(incremental).toEqual(reference);
        expect(fullReduced).toEqual(reference);
      }

      // 2. Playback-stepped walk, pause, backward seek via checkpoints, and replay
      const stepStops: number[] = [];
      let cur = 0;
      let steppedState = buildInitialState(meta);
      while (cur < events.length) {
        const { nextCursor } = computeNextPlaybackStep(events, cur, 1);
        steppedState = advanceSimulationState(steppedState, events, cur, nextCursor);
        cur = nextCursor;
        stepStops.push(cur);
      }
      expect(steppedState).toEqual(referenceReduceStepByStep(events, events.length, meta));

      // Pause & scrub backward across multiple positions using nearest preceding checkpoint
      const midIdx = Math.floor(stepStops.length / 2);
      const scrubTargets = [
        stepStops[Math.max(0, stepStops.length - 3)] ?? 0,
        stepStops[midIdx] ?? 0,
        Math.min(events.length, 17),
        0,
        events.length,
        stepStops[0] ?? 0, // replay
      ];
      for (const target of scrubTargets) {
        const cpIdx = Math.min(Math.floor(target / 32), checkpoints.length - 1);
        const cpCursor = cpIdx * 32;
        const reconstructed = advanceSimulationState(
          checkpoints[cpIdx]!,
          events,
          cpCursor,
          target,
        );
        expect(reconstructed).toEqual(referenceReduceStepByStep(events, target, meta));
      }
    },
  );

  it("preserves object identity for untouched nodes, edges, and patternSeries entries on incremental advances", () => {
    const meta = getPatternMetadata("saga");
    const initial = deepFreeze(buildInitialState(meta));
    const events: SimulationEvent[] = [
      { type: "request_flow", from: "client", to: "orchestrator", requestId: "req-1" },
      { type: "processing", node: "orchestrator", requestId: "req-1", detail: "step 1" },
      { type: "metric", name: "completion_count", value: 1, unit: "count", node: "orchestrator" },
      { type: "metric", name: "rollback_count", value: 0, unit: "count", node: "orchestrator" },
    ];

    const afterFlow = deepFreeze(advanceSimulationState(initial, events, 0, 1));
    // Untouched sibling nodes keep exact reference identity
    for (const id of ["order", "payment", "inventory", "shipping"]) {
      expect(afterFlow.nodes.find((n) => n.id === id)).toBe(
        initial.nodes.find((n) => n.id === id),
      );
    }
    // Untouched edges keep exact reference identity
    expect(
      afterFlow.edges.find((e) => e.from === "orchestrator" && e.to === "shipping"),
    ).toBe(
      initial.edges.find((e) => e.from === "orchestrator" && e.to === "shipping"),
    );

    // Processing event touches only activeNodeIds — nodes & edges arrays keep exact identity
    const afterProcessing = deepFreeze(advanceSimulationState(afterFlow, events, 1, 2));
    expect(afterProcessing.nodes).toBe(afterFlow.nodes);
    expect(afterProcessing.edges).toBe(afterFlow.edges);

    // Metric event on rollback_count keeps completion_count series array identity intact
    const afterCompletion = deepFreeze(
      advanceSimulationState(afterProcessing, events, 2, 3),
    );
    const afterRollback = deepFreeze(
      advanceSimulationState(afterCompletion, events, 3, 4),
    );
    expect(afterRollback.patternSeries["completion_count"]).toBe(
      afterCompletion.patternSeries["completion_count"],
    );
  });

  it("handles zero-length ranges, option overlays, and unknown events cleanly", () => {
    const events: SimulationEvent[] = [
      { type: "node_start", node: "breaker", role: "circuit-breaker", state: "closed" },
      { type: "request_flow", from: "client", to: "breaker", requestId: "req-1" },
      { type: "unknown_custom" } as unknown as SimulationEvent,
    ];

    const base = deepFreeze(advanceSimulationState(buildInitialState(), events, 0, 2));
    // Zero-length range without options returns baseState reference unchanged
    expect(advanceSimulationState(base, events, 2, 2)).toBe(base);
    expect(advanceSimulationState(base, events, 2, 1)).toBe(base);

    // applyTimelineOptions no-op returns same reference; fatal override clears highlights immutably
    expect(applyTimelineOptions(base, { isRunning: false })).toBe(base);
    const interrupted = advanceSimulationState(base, events, 2, 2, {
      isRunning: false,
      fatalErrorOverride: "Transport error",
    });
    expect(interrupted.fatalError).toBe("Transport error");
    expect(interrupted.activeEdgeKeys).toEqual([]);
    expect(interrupted.edges.every((e) => !e.active)).toBe(true);
    expect(base.activeEdgeKeys).toEqual(["client->breaker"]);

    // Unknown event matches reduceEvent (not appended to state.events)
    const afterUnknown = advanceSimulationState(base, events, 2, 3);
    expect(afterUnknown).toEqual(reduceEvent(base, events[2]!));
    expect(afterUnknown.events).toHaveLength(2);

    // Sparse / undefined event entries preserve earlier handled events accurately
    const sparse = [
      events[0]!,
      undefined as unknown as SimulationEvent,
      events[1]!,
    ];
    const fromSparse = reduceEventsUpTo(sparse, sparse.length);
    expect(fromSparse).toEqual(referenceReduceStepByStep(sparse, sparse.length));
    expect(fromSparse.events).toEqual([events[0]!, events[1]!]);
  });

  it("ignores forbidden prototype keys in metrics and guards CLIENT_ENTRY_TARGETS against prototype lookups", () => {
    const protoEvents: SimulationEvent[] = [
      { type: "metric", name: "__proto__", value: 1, unit: "count" },
      { type: "metric", name: "constructor", value: 2, unit: "count" },
      { type: "metric", name: "prototype", value: 3, unit: "count" },
      { type: "metric", name: "toString", value: 4, unit: "count" },
      { type: "metric", name: "toString", value: 5, unit: "count" },
    ];

    const state = reduceEventsUpTo(protoEvents, protoEvents.length);
    expect(Object.hasOwn(state.customMetrics, "__proto__")).toBe(false);
    expect(Object.hasOwn(state.customMetrics, "constructor")).toBe(false);
    expect(Object.hasOwn(state.customMetrics, "prototype")).toBe(false);
    expect(Object.hasOwn(state.patternSeries, "__proto__")).toBe(false);
    expect(Object.hasOwn(state.patternSeries, "constructor")).toBe(false);
    expect(Object.hasOwn(state.patternSeries, "prototype")).toBe(false);
    expect(state.patternSeries["toString"]).toEqual([4, 5]);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();

    const protoMeta = {
      name: "constructor",
      displayName: "Proto Test",
      description: "test",
      defaultConcurrency: 1,
      params: [],
      nodes: [{ id: "svc", role: "service" }],
      edges: [],
    };
    const initial = buildInitialState(protoMeta);
    expect(initial.nodes.map((n) => n.id)).toEqual(["svc"]);
    expect(initial.edges).toEqual([]);
  });
});
