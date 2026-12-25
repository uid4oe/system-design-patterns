import { describe, it, expect, vi } from "vitest";
import {
  SimulationClock,
  CollectingEmitter,
  runEval,
} from "@system-design-patterns/core";
import type { SimulationEvent } from "@system-design-patterns/core";
import { BackendNode } from "../nodes/backend.js";
import { CircuitBreakerNode } from "../nodes/circuit-breaker.js";
import {
  createSimulator,
  evalDataset,
  metadata,
  name,
} from "../index.js";

type StateChange = Extract<SimulationEvent, { type: "node_state_change" }>;

function createTestSetup(
  backendFailureRate = 0,
  overrides?: {
    failureThreshold?: number;
    cooldownMs?: number;
    halfOpenMaxProbes?: number;
    backendLatencyMs?: number;
  },
) {
  const clock = new SimulationClock();
  const emitter = new CollectingEmitter();

  const backend = new BackendNode(
    { name: "backend", role: "service", latencyMs: overrides?.backendLatencyMs ?? 0 },
    42,
    clock,
  );
  backend.setFailureRate(backendFailureRate);

  const breaker = new CircuitBreakerNode(
    {
      name: "breaker",
      failureThreshold: overrides?.failureThreshold ?? 3,
      cooldownMs: overrides?.cooldownMs ?? 5000,
      halfOpenMaxProbes: overrides?.halfOpenMaxProbes ?? 1,
      backend,
    },
    42,
    clock,
  );

  return { clock, emitter, backend, breaker };
}

function makeRequest(id: string) {
  return { id, payload: "test" };
}

function getTransitionPath(emitter: CollectingEmitter): string[] {
  return emitter.events
    .filter((e): e is StateChange => e.type === "node_state_change")
    .map((e) => `${e.from}→${e.to}`);
}

describe("CircuitBreakerNode", () => {
  it("forwards requests when closed — emits processing, request_flow, then backend processes", async () => {
    const { emitter, breaker } = createTestSetup();

    const result = await breaker.run(makeRequest("r1"), emitter);

    expect(result.success).toBe(true);
    expect(result.output).toBe("processed-r1");

    const relevantEvents = emitter.events.filter(
      (e) => e.type === "processing" || e.type === "request_flow",
    );
    expect(relevantEvents.length).toBeGreaterThanOrEqual(2);

    const processingEvent = relevantEvents.find(
      (e) => e.type === "processing" && "detail" in e && e.detail.includes("circuit closed"),
    );
    expect(processingEvent).toBeDefined();

    const flowEvent = relevantEvents.find(
      (e) =>
        e.type === "request_flow" &&
        "from" in e &&
        e.from === "breaker" &&
        "to" in e &&
        e.to === "backend",
    );
    expect(flowEvent).toBeDefined();
  });

  it("no state changes on successful requests (stays closed)", async () => {
    const { emitter, breaker } = createTestSetup();

    for (let i = 0; i < 5; i++) {
      await breaker.run(makeRequest(`r${i}`), emitter);
    }

    expect(getTransitionPath(emitter)).toHaveLength(0);
  });

  it("transitions closed→open after exactly failureThreshold consecutive failures", async () => {
    const { emitter, breaker } = createTestSetup(1.0);

    await breaker.run(makeRequest("r0"), emitter);
    await breaker.run(makeRequest("r1"), emitter);
    expect(getTransitionPath(emitter)).toHaveLength(0);

    await breaker.run(makeRequest("r2"), emitter);
    expect(getTransitionPath(emitter)).toEqual(["closed→open"]);
    expect(breaker.getRejectedCount()).toBe(0);
  });

  it("resets failure counter on success (no transition after mixed results)", async () => {
    const { emitter, breaker, backend } = createTestSetup(1.0);

    await breaker.run(makeRequest("r0"), emitter);
    await breaker.run(makeRequest("r1"), emitter);

    backend.setFailureRate(0);
    await breaker.run(makeRequest("r2"), emitter);

    backend.setFailureRate(1.0);
    await breaker.run(makeRequest("r3"), emitter);
    await breaker.run(makeRequest("r4"), emitter);

    expect(getTransitionPath(emitter)).toHaveLength(0);
  });

  it("fast-fails with circuit-open-rejected when open and tracks rejectedCount", async () => {
    const { emitter, breaker } = createTestSetup(1.0);

    for (let i = 0; i < 3; i++) {
      await breaker.run(makeRequest(`r${i}`), emitter);
    }

    const result = await breaker.run(makeRequest("r-rejected"), emitter);

    expect(result.success).toBe(false);
    expect(result.output).toBe("circuit-open-rejected");
    expect(breaker.getRejectedCount()).toBe(1);

    const flowsAfterOpen = emitter.events.filter(
      (e) => e.type === "request_flow" && "requestId" in e && e.requestId === "r-rejected",
    );
    expect(flowsAfterOpen).toHaveLength(0);
  });

  it("stays open before cooldown expires", async () => {
    const { clock, emitter, breaker } = createTestSetup(1.0);

    for (let i = 0; i < 3; i++) {
      await breaker.run(makeRequest(`r${i}`), emitter);
    }

    clock.advance(4000);
    const result = await breaker.run(makeRequest("r-still-open"), emitter);
    expect(result.output).toBe("circuit-open-rejected");
    expect(getTransitionPath(emitter)).toEqual(["closed→open"]);
  });

  it("follows exact path: closed→open→half-open→open on failed probe", async () => {
    const { clock, emitter, breaker } = createTestSetup(1.0);

    for (let i = 0; i < 3; i++) {
      await breaker.run(makeRequest(`r${i}`), emitter);
    }

    clock.advance(6000);
    await breaker.run(makeRequest("r-probe"), emitter);

    expect(getTransitionPath(emitter)).toEqual([
      "closed→open",
      "open→half-open",
      "half-open→open",
    ]);
  });

  it("follows full recovery path: closed→open→half-open→closed", async () => {
    const { clock, emitter, breaker, backend } = createTestSetup(1.0);

    for (let i = 0; i < 3; i++) {
      await breaker.run(makeRequest(`r${i}`), emitter);
    }

    clock.advance(6000);
    backend.setFailureRate(0);
    const result = await breaker.run(makeRequest("r-probe"), emitter);

    expect(result.success).toBe(true);
    expect(getTransitionPath(emitter)).toEqual([
      "closed→open",
      "open→half-open",
      "half-open→closed",
    ]);
  });

  it("emits recovery_detected metric only on successful probe", async () => {
    const { clock, emitter, breaker, backend } = createTestSetup(1.0);

    for (let i = 0; i < 3; i++) {
      await breaker.run(makeRequest(`r${i}`), emitter);
    }

    clock.advance(6000);
    await breaker.run(makeRequest("r-fail-probe"), emitter);
    expect(emitter.getMetricValue("recovery_detected")).toBeUndefined();

    clock.advance(6000);
    backend.setFailureRate(0);
    await breaker.run(makeRequest("r-ok-probe"), emitter);
    expect(emitter.getMetricValue("recovery_detected")).toBe(1);
  });

  it("emits fast_fail_count metric incrementally in open state", async () => {
    const { emitter, breaker } = createTestSetup(1.0);

    for (let i = 0; i < 3; i++) {
      await breaker.run(makeRequest(`r${i}`), emitter);
    }

    for (let i = 0; i < 3; i++) {
      await breaker.run(makeRequest(`open-${i}`), emitter);
    }

    const fastFailMetrics = emitter.events.filter(
      (e) => e.type === "metric" && e.name === "fast_fail_count",
    );
    expect(fastFailMetrics).toHaveLength(3);
    const values = fastFailMetrics.map((e) => (e.type === "metric" ? e.value : 0));
    expect(values).toEqual([1, 2, 3]);
  });

  it("guards concurrent closed-state failures from double-opening or overwriting openedAtMs", async () => {
    const { clock, emitter, backend, breaker } = createTestSetup(1.0, {
      failureThreshold: 1,
      cooldownMs: 3000,
      backendLatencyMs: 50,
    });

    await clock.runScheduled(async () => {
      const p1 = breaker.run(makeRequest("r1"), emitter);
      await clock.delay(30);
      backend.setLatencyMs(100);
      const p2 = breaker.run(makeRequest("r2"), emitter);
      await Promise.all([p1, p2]);
    });

    expect(getTransitionPath(emitter)).toEqual(["closed→open"]);
    // openedAtMs must stay at r1's completion time (~50ms), not r2's later failure (~130ms).
    expect(breaker.getOpenedAtMs()).toBeLessThan(100);
  });

  it("does not reset consecutiveFailures when an earlier closed-state success completes after opening", async () => {
    const { clock, emitter, backend, breaker } = createTestSetup(0, {
      failureThreshold: 1,
      cooldownMs: 3000,
      backendLatencyMs: 100,
    });

    await clock.runScheduled(async () => {
      // Slow succeeding request starts while closed
      const slowOk = breaker.run(makeRequest("slow-ok"), emitter);
      await clock.delay(10);

      // Fast failing request finishes first and opens the breaker
      backend.setFailureRate(1.0);
      backend.setLatencyMs(10);
      const fastFail = breaker.run(makeRequest("fast-fail"), emitter);

      await Promise.all([slowOk, fastFail]);
    });

    expect(breaker.getState()).toBe("open");
    expect(breaker.getConsecutiveFailures()).toBe(1);
    expect(getTransitionPath(emitter)).toEqual(["closed→open"]);
  });

  it("prevents a late-finishing half-open probe from closing a breaker re-opened by an earlier failed probe", async () => {
    const { clock, emitter, backend, breaker } = createTestSetup(1.0, {
      failureThreshold: 1,
      cooldownMs: 1000,
      halfOpenMaxProbes: 2,
      backendLatencyMs: 0,
    });

    // Trip open at t=0
    await breaker.run(makeRequest("trip"), emitter);
    expect(breaker.getState()).toBe("open");

    clock.advance(1000);

    await clock.runScheduled(async () => {
      // Probe 1 will succeed slowly (100ms)
      backend.setFailureRate(0);
      backend.setLatencyMs(100);
      const slowProbe = breaker.run(makeRequest("probe-slow-ok"), emitter);

      await clock.delay(10);

      // Probe 2 fails fast (10ms) and re-opens the breaker before probe 1 finishes
      backend.setFailureRate(1.0);
      backend.setLatencyMs(10);
      const fastFailProbe = breaker.run(makeRequest("probe-fast-fail"), emitter);

      await Promise.all([slowProbe, fastFailProbe]);
    });

    expect(breaker.getState()).toBe("open");
    expect(getTransitionPath(emitter)).toEqual([
      "closed→open",
      "open→half-open",
      "half-open→open",
    ]);
    expect(emitter.getMetricValue("recovery_detected")).toBeUndefined();
  });

  it("requires halfOpenMaxProbes consecutive successful probes before closing", async () => {
    const { clock, emitter, backend, breaker } = createTestSetup(1.0, {
      failureThreshold: 1,
      cooldownMs: 1000,
      halfOpenMaxProbes: 2,
    });

    await breaker.run(makeRequest("trip"), emitter);
    clock.advance(1000);
    backend.setFailureRate(0);

    await breaker.run(makeRequest("p1"), emitter);
    expect(breaker.getState()).toBe("half-open");

    await breaker.run(makeRequest("p2"), emitter);
    expect(breaker.getState()).toBe("closed");
    expect(getTransitionPath(emitter)).toEqual([
      "closed→open",
      "open→half-open",
      "half-open→closed",
    ]);
  });
});

describe("Circuit Breaker Simulator", () => {
  it("exports metadata and evalDataset matching the pattern contract", () => {
    expect(name).toBe("circuit-breaker");
    expect(metadata.name).toBe("circuit-breaker");
    expect(metadata.displayName).toBe("Circuit Breaker");
    expect(metadata.params.map((p) => p.key)).toEqual([
      "failureThreshold",
      "cooldownMs",
      "halfOpenMaxProbes",
    ]);
    expect(evalDataset.name).toBe("circuit-breaker-eval");
  });

  it("healthy traffic: zero errors, all successes, full path includes backend", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      { requestCount: 10, requestsPerSecond: 100, seed: 42 },
      emitter,
    );

    const metrics = emitter.getAggregateMetrics();
    expect(metrics?.errorCount).toBe(0);
    expect(metrics?.successCount).toBe(10);
    expect(metrics?.totalRequests).toBe(10);
    expect(emitter.getMetricValue("fast_fail_ratio")).toBe(0);

    for (const r of result.requestResults) {
      expect(r.path).toEqual(["breaker", "backend"]);
    }

    const stateChanges = emitter.events.filter((e) => e.type === "node_state_change");
    expect(stateChanges).toHaveLength(0);
  });

  it("emits true fast_fail_ratio based on rejectedCount rather than total errorCount", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    // Send exactly failureThreshold (3) requests sequentially: all 3 reach backend and fail, 0 fast-fails.
    const { result } = await simulator.run(
      {
        requestCount: 3,
        requestsPerSecond: 10,
        concurrency: 1,
        seed: 42,
        failureInjection: { nodeFailures: { backend: 1.0 } },
        patternParams: { failureThreshold: 3, cooldownMs: 5000 },
      },
      emitter,
    );

    expect(emitter.getMetricValue("error_rate")).toBe(1);
    expect(emitter.getMetricValue("fast_fail_ratio")).toBe(0);

    // Every request reached backend despite failing.
    for (const r of result.requestResults) {
      expect(r.success).toBe(false);
      expect(r.path).toEqual(["breaker", "backend"]);
    }
  });

  it("100% backend failure triggers breaker, fast-fails, and separates backend vs fast-fail paths", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      {
        requestCount: 20,
        requestsPerSecond: 100,
        concurrency: 1,
        seed: 42,
        failureInjection: { nodeFailures: { backend: 1.0 } },
        patternParams: { failureThreshold: 3, cooldownMs: 10000 },
      },
      emitter,
    );

    const metrics = emitter.getAggregateMetrics();
    expect(metrics?.errorCount).toBe(20);
    expect(metrics?.successCount).toBe(0);
    expect(emitter.getMetricValue("fast_fail_ratio")).toBe(17 / 20);

    const reachedBackend = result.requestResults.filter(
      (r) => r.path.length === 2 && r.path[1] === "backend",
    );
    const fastFailed = result.requestResults.filter(
      (r) => r.error === "circuit-open-rejected",
    );
    expect(reachedBackend).toHaveLength(3);
    expect(fastFailed).toHaveLength(17);
    for (const r of fastFailed) {
      expect(r.path).toEqual(["breaker"]);
    }

    const stateChanges = getTransitionPath(emitter);
    expect(stateChanges).toContain("closed→open");
  });

  it("honors custom patternParams for failureThreshold and cooldownMs", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      {
        requestCount: 10,
        requestsPerSecond: 5,
        concurrency: 1,
        seed: 7,
        failureInjection: { nodeFailures: { backend: 1.0 } },
        patternParams: { failureThreshold: 1, cooldownMs: 300, halfOpenMaxProbes: 1 },
      },
      emitter,
    );

    const transitions = getTransitionPath(emitter);
    expect(transitions[0]).toBe("closed→open");
    expect(transitions).toContain("open→half-open");
  });

  it("enforces network partitions between breaker and backend", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      {
        requestCount: 6,
        requestsPerSecond: 10,
        concurrency: 1,
        seed: 5,
        failureInjection: { partitions: [["breaker", "backend"]] },
        patternParams: { failureThreshold: 2, cooldownMs: 5000 },
      },
      emitter,
    );

    expect(result.requestResults.every((r) => !r.success)).toBe(true);
    expect(result.requestResults.every((r) => r.path.length === 1 && r.path[0] === "breaker")).toBe(true);
    expect(getTransitionPath(emitter)).toEqual(["closed→open"]);
    expect(emitter.getMetricValue("fast_fail_ratio")).toBe(4 / 6);
  });

  it("is deterministic for identical seeds", async () => {
    const scenario = {
      requestCount: 30,
      requestsPerSecond: 10,
      seed: 123,
      failureInjection: { nodeFailures: { backend: 0.5 } },
    };

    const e1 = new CollectingEmitter();
    const e2 = new CollectingEmitter();
    const r1 = await createSimulator().run(scenario, e1);
    const r2 = await createSimulator().run(scenario, e2);

    expect(r1.metrics).toEqual(r2.metrics);
    expect(e1.events).toEqual(e2.events);
  });

  it("reproduces omitted-seed runs byte-for-byte via result.seed", async () => {
    let tick = 60_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => ++tick);
    try {
      const scenario = {
        requestCount: 30,
        requestsPerSecond: 10,
        failureInjection: { nodeFailures: { backend: 0.5 } },
      };
      const e1 = new CollectingEmitter();
      const r1 = await createSimulator().run(scenario, e1);
      expect(r1.result.seed).toBeDefined();

      const e2 = new CollectingEmitter();
      const r2 = await createSimulator().run({ ...scenario, seed: r1.result.seed }, e2);

      expect(r2.metrics).toEqual(r1.metrics);
      expect(r2.result.requestResults).toEqual(r1.result.requestResults);
      expect(e2.events).toEqual(e1.events);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("forwards abort signal cleanly", async () => {
    const controller = new AbortController();
    controller.abort();
    const emitter = new CollectingEmitter();

    const { result } = await createSimulator().run(
      { requestCount: 10, requestsPerSecond: 10, seed: 1 },
      emitter,
      { signal: controller.signal },
    );

    expect(result.aborted).toBe(true);
  });

  it("passes full eval dataset via runEval", async () => {
    const evalResult = await runEval({
      simulator: createSimulator(),
      dataset: evalDataset,
    });

    expect(evalResult.overallPassed).toBe(true);
    expect(evalResult.overallScore).toBe(1);
  });

  it("event envelope: starts with node_start, ends with done", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      { requestCount: 5, requestsPerSecond: 100, seed: 1 },
      emitter,
    );

    const firstTwo = emitter.events.slice(0, 2);
    expect(firstTwo.every((e) => e.type === "node_start")).toBe(true);
    const nodeNames = firstTwo
      .filter((e): e is Extract<SimulationEvent, { type: "node_start" }> => e.type === "node_start")
      .map((e) => e.node);
    expect(nodeNames).toContain("breaker");
    expect(nodeNames).toContain("backend");

    const last = emitter.events[emitter.events.length - 1];
    expect(last?.type).toBe("done");

    const lastFour = emitter.events.slice(-4, -1);
    expect(lastFour.every((e) => e.type === "node_end" || e.type === "metric")).toBe(true);
  });

  it("emits error_rate metric in done event", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      {
        requestCount: 10,
        requestsPerSecond: 100,
        seed: 42,
        failureInjection: { nodeFailures: { backend: 1.0 } },
      },
      emitter,
    );

    const errorRate = emitter.getMetricValue("error_rate");
    expect(errorRate).toBe(1.0);
  });
});
