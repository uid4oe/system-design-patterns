import { describe, it, expect, vi } from "vitest";
import {
  SimulationClock,
  CollectingEmitter,
  runEval,
} from "@system-design-patterns/core";
import type { SimulationEvent } from "@system-design-patterns/core";
import { LBBackendNode } from "../nodes/backend.js";
import { LoadBalancerNode } from "../nodes/load-balancer.js";
import {
  createSimulator,
  evalDataset,
  metadata,
  name,
} from "../index.js";

type RequestFlow = Extract<SimulationEvent, { type: "request_flow" }>;
type StateChange = Extract<SimulationEvent, { type: "node_state_change" }>;
type ErrorEvent = Extract<SimulationEvent, { type: "error" }>;

function createBackends(clock: SimulationClock, count = 4, latencyMs = 0) {
  return Array.from({ length: count }, (_, i) =>
    new LBBackendNode(
      { name: `backend-${i + 1}`, role: "backend-instance", initialState: "healthy", latencyMs },
      42 + i,
      clock,
    ),
  );
}

function makeRequest(id: string) {
  return { id, payload: "test" };
}

describe("LBBackendNode", () => {
  it("delegates getActiveConnections to BaseNode active request count while in flight", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const backend = new LBBackendNode(
      { name: "backend-1", role: "backend-instance", initialState: "healthy", latencyMs: 100 },
      1,
      clock,
    );

    let observedWhileInFlight = 0;
    await clock.runScheduled(async () => {
      const p1 = backend.run(makeRequest("r1"), emitter);
      const p2 = backend.run(makeRequest("r2"), emitter);
      await clock.delay(20);
      observedWhileInFlight = backend.getActiveConnections();
      await Promise.all([p1, p2]);
    });

    expect(observedWhileInFlight).toBe(2);
    expect(backend.getActiveConnections()).toBe(0);
  });
});

describe("LoadBalancerNode", () => {
  it("round-robin distributes evenly across backends", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const backends = createBackends(clock);
    const lb = new LoadBalancerNode(
      { name: "lb", algorithm: "round-robin", backends },
      50,
      clock,
    );

    for (let i = 0; i < 8; i++) {
      await lb.run(makeRequest(`r${i}`), emitter);
    }

    const counts = lb.getRequestCounts();
    expect(counts.get("backend-1")).toBe(2);
    expect(counts.get("backend-2")).toBe(2);
    expect(counts.get("backend-3")).toBe(2);
    expect(counts.get("backend-4")).toBe(2);
  });

  it("detects unhealthy backend after consecutive failures, syncs isHealthy(), and stops routing to it", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const backends = createBackends(clock);
    const backend3 = backends[2];
    expect(backend3).toBeDefined();
    backend3?.setFailureRate(1.0);

    const lb = new LoadBalancerNode(
      { name: "lb", algorithm: "round-robin", backends, failureThreshold: 2 },
      50,
      clock,
    );

    for (let i = 0; i < 12; i++) {
      await lb.run(makeRequest(`r${i}`), emitter);
    }

    expect(lb.getUnhealthyBackends().has("backend-3")).toBe(true);
    expect(backend3?.isHealthy()).toBe(false);

    const counts = lb.getRequestCounts();
    expect(counts.get("backend-3")).toBe(2);

    const otherTotal =
      (counts.get("backend-1") ?? 0) +
      (counts.get("backend-2") ?? 0) +
      (counts.get("backend-4") ?? 0);
    expect(otherTotal).toBe(10);
  });

  it("emits node_state_change when backend marked unhealthy", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const backends = createBackends(clock);
    backends[0]?.setFailureRate(1.0);

    const lb = new LoadBalancerNode(
      { name: "lb", algorithm: "round-robin", backends, failureThreshold: 2 },
      50,
      clock,
    );

    for (let i = 0; i < 8; i++) {
      await lb.run(makeRequest(`r${i}`), emitter);
    }

    const stateChanges = emitter.events
      .filter((e): e is StateChange => e.type === "node_state_change")
      .filter((e) => e.node === "backend-1");

    expect(stateChanges.length).toBeGreaterThan(0);
    expect(stateChanges.some((e) => e.to === "failed")).toBe(true);
  });

  it("probes and recovers unhealthy backend after recoveryCooldownMs", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const backends = createBackends(clock, 3);
    const backend2 = backends[1];
    expect(backend2).toBeDefined();
    backend2?.setFailureRate(1.0);

    const lb = new LoadBalancerNode(
      {
        name: "lb",
        algorithm: "round-robin",
        backends,
        failureThreshold: 2,
        recoveryCooldownMs: 2000,
      },
      50,
      clock,
    );

    // Trip backend-2 unhealthy
    for (let i = 0; i < 6; i++) {
      await lb.run(makeRequest(`fail-${i}`), emitter);
    }
    expect(lb.getUnhealthyBackends().has("backend-2")).toBe(true);
    expect(backend2?.isHealthy()).toBe(false);

    // Before cooldown expires, backend-2 stays excluded
    clock.advance(1000);
    await lb.run(makeRequest("still-down"), emitter);
    expect(lb.getUnhealthyBackends().has("backend-2")).toBe(true);

    // Fix backend-2 and wait past cooldown
    backend2?.setFailureRate(0);
    clock.advance(1500);
    const probeRes = await lb.run(makeRequest("probe-ok"), emitter);
    expect(probeRes.success).toBe(true);
    expect(lb.getUnhealthyBackends().has("backend-2")).toBe(false);
    expect(backend2?.isHealthy()).toBe(true);

    const transitions = emitter.events
      .filter((e): e is StateChange => e.type === "node_state_change" && e.node === "backend-2")
      .map((e) => `${e.from}→${e.to}`);
    expect(transitions).toEqual(["healthy→failed", "failed→healthy"]);
  });

  it("resets cooldown and keeps backend failed if recovery probe fails", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const backends = createBackends(clock, 2);
    const backend1 = backends[0];
    backend1?.setFailureRate(1.0);

    const lb = new LoadBalancerNode(
      {
        name: "lb",
        algorithm: "round-robin",
        backends,
        failureThreshold: 1,
        recoveryCooldownMs: 1000,
      },
      50,
      clock,
    );

    await lb.run(makeRequest("r1"), emitter);
    expect(backend1?.isHealthy()).toBe(false);

    clock.advance(1000);
    const failedProbe = await lb.run(makeRequest("r2"), emitter);
    expect(failedProbe.success).toBe(false);
    expect(backend1?.isHealthy()).toBe(false);
    expect(lb.getUnhealthyBackends().has("backend-1")).toBe(true);

    // Next immediate request should go to healthy backend-2, not backend-1
    const nextRes = await lb.run(makeRequest("r3"), emitter);
    expect(nextRes.success).toBe(true);
    expect(nextRes.output).toContain("backend-2");
  });

  it("consistent-hash routes same ID and same metadata.hashKey to same backend", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const backends = createBackends(clock);
    const lb = new LoadBalancerNode(
      { name: "lb", algorithm: "consistent-hash", backends },
      50,
      clock,
    );

    await lb.run(makeRequest("same-key"), emitter);
    await lb.run(makeRequest("same-key"), emitter);
    await lb.run({ id: "req-a", payload: "test", metadata: { hashKey: "tenant-42" } }, emitter);
    await lb.run({ id: "req-b", payload: "test", metadata: { hashKey: "tenant-42" } }, emitter);

    const flows = emitter.events.filter(
      (e): e is RequestFlow => e.type === "request_flow" && e.from === "lb",
    );
    expect(flows[0]?.to).toBe(flows[1]?.to);
    expect(flows[2]?.to).toBe(flows[3]?.to);
  });

  it("consistent-hash ring preserves keys on unaffected backends when one backend fails", async () => {
    const clock = new SimulationClock();
    const emitterBefore = new CollectingEmitter();
    const backends = createBackends(clock, 4);
    const lb = new LoadBalancerNode(
      {
        name: "lb",
        algorithm: "consistent-hash",
        backends,
        failureThreshold: 1,
        recoveryCooldownMs: 60000,
      },
      50,
      clock,
    );

    const keys = Array.from({ length: 120 }, (_, i) => `tenant-key-${i}`);
    const beforeMap = new Map<string, string>();
    for (const key of keys) {
      await lb.run(makeRequest(key), emitterBefore);
      const flow = emitterBefore.events
        .filter((e): e is RequestFlow => e.type === "request_flow" && e.from === "lb" && e.requestId === key)
        .at(-1);
      if (flow) beforeMap.set(key, flow.to);
    }

    // All 4 backends should own a healthy slice of keys
    const ownedCounts = new Map<string, number>();
    for (const b of beforeMap.values()) {
      ownedCounts.set(b, (ownedCounts.get(b) ?? 0) + 1);
    }
    expect(ownedCounts.size).toBe(4);

    // Fail backend-3 by sending a key mapped to backend-3 while failureRate=1.0
    const keyOnBackend3 = keys.find((k) => beforeMap.get(k) === "backend-3");
    expect(keyOnBackend3).toBeDefined();
    backends[2]?.setFailureRate(1.0);
    await lb.run(makeRequest(keyOnBackend3 ?? "fallback"), emitterBefore);
    expect(lb.getUnhealthyBackends().has("backend-3")).toBe(true);

    // Re-route all keys: 0 keys originally on backend-1/2/4 should move!
    const emitterAfter = new CollectingEmitter();
    let movedHealthyKeys = 0;
    let remappedFailedKeys = 0;
    for (const key of keys) {
      await lb.run(makeRequest(key), emitterAfter);
      const flow = emitterAfter.events
        .filter((e): e is RequestFlow => e.type === "request_flow" && e.from === "lb" && e.requestId === key)
        .at(-1);
      const prev = beforeMap.get(key);
      if (prev === "backend-3") {
        expect(flow?.to).not.toBe("backend-3");
        remappedFailedKeys++;
      } else if (flow?.to !== prev) {
        movedHealthyKeys++;
      }
    }

    expect(remappedFailedKeys).toBeGreaterThan(0);
    expect(movedHealthyKeys).toBe(0);
  });

  it("emits request_flow with algorithm label", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const backends = createBackends(clock);
    const lb = new LoadBalancerNode(
      { name: "lb", algorithm: "round-robin", backends },
      50,
      clock,
    );

    await lb.run(makeRequest("r1"), emitter);

    const flows = emitter.events.filter(
      (e): e is RequestFlow => e.type === "request_flow" && e.from === "lb",
    );
    expect(flows[0]?.label).toBe("round-robin");
  });

  it("returns unrecoverable error when configured with zero backends", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const lb = new LoadBalancerNode(
      { name: "lb", algorithm: "round-robin", backends: [] },
      50,
      clock,
    );

    const result = await lb.run(makeRequest("r1"), emitter);
    expect(result.success).toBe(false);
    expect(result.output).toBe("no-backend");

    const errorEvents = emitter.events.filter(
      (e): e is ErrorEvent => e.type === "error" && e.node === "lb",
    );
    expect(errorEvents).toHaveLength(1);
    expect(errorEvents[0]?.message).toBe("no healthy backends available");
    expect(errorEvents[0]?.recoverable).toBe(false);
  });

  it("returns recoverable error when all configured backends are temporarily unhealthy", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const backends = createBackends(clock, 2);
    backends[0]?.setFailureRate(1.0);
    backends[1]?.setFailureRate(1.0);

    const lb = new LoadBalancerNode(
      { name: "lb", algorithm: "round-robin", backends, failureThreshold: 1 },
      50,
      clock,
    );

    await lb.run(makeRequest("r1"), emitter);
    await lb.run(makeRequest("r2"), emitter);

    const result = await lb.run(makeRequest("r3"), emitter);
    expect(result.success).toBe(false);
    expect(result.output).toBe("no-backend");

    const exhaustionErrors = emitter.events.filter(
      (e): e is ErrorEvent =>
        e.type === "error" && e.node === "lb" && e.message === "no healthy backends available",
    );
    expect(exhaustionErrors).toHaveLength(1);
    expect(exhaustionErrors[0]?.recoverable).toBe(true);
  });
});

describe("Load Balancer Simulator", () => {
  it("exports metadata and evalDataset matching the pattern contract", () => {
    expect(name).toBe("load-balancer");
    expect(metadata.name).toBe("load-balancer");
    expect(metadata.displayName).toBe("Load Balancer");
    expect(metadata.params.map((p) => p.key)).toEqual([
      "algorithm",
      "failureThreshold",
      "recoveryCooldownMs",
    ]);
    expect(evalDataset.name).toBe("load-balancer-eval");
  });

  it("distributes requests across all backends and records exact backend names in path", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      { requestCount: 20, requestsPerSecond: 100, seed: 42 },
      emitter,
    );

    const metrics = emitter.getAggregateMetrics();
    expect(metrics?.successCount).toBe(20);

    const validBackends = new Set(["backend-1", "backend-2", "backend-3", "backend-4"]);
    for (const r of result.requestResults) {
      expect(r.path).toHaveLength(2);
      expect(r.path[0]).toBe("lb");
      expect(validBackends.has(r.path[1] ?? "")).toBe(true);
    }

    for (let i = 1; i <= 4; i++) {
      const count = emitter.getMetricValue(`backend-${i}_requests`);
      expect(count).toBeGreaterThan(0);
    }
  });

  it("routes fewer requests to a slow backend under least-connections", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      {
        requestCount: 40,
        requestsPerSecond: 20,
        seed: 3,
        failureInjection: { networkLatency: { "backend-1": 500 } },
        patternParams: { algorithm: "least-connections" },
      },
      emitter,
    );

    const slowCount = emitter.getMetricValue("backend-1_requests") ?? 0;
    const fastAvg =
      ((emitter.getMetricValue("backend-2_requests") ?? 0) +
        (emitter.getMetricValue("backend-3_requests") ?? 0) +
        (emitter.getMetricValue("backend-4_requests") ?? 0)) /
      3;

    expect(slowCount).toBeLessThan(fastAvg);
    expect(slowCount).toBeLessThan(8);
  });

  it("emits request_spread_stddev metric", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      { requestCount: 20, requestsPerSecond: 100, seed: 42 },
      emitter,
    );

    const stddev = emitter.getMetricValue("request_spread_stddev");
    expect(stddev).toBeDefined();
    expect(stddev).toBeLessThan(2);
  });

  it("handles backend failure — ejects failed backend and preserves exact path on failed requests", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      {
        requestCount: 20,
        requestsPerSecond: 10,
        seed: 42,
        failureInjection: { nodeFailures: { "backend-3": 1.0 } },
        patternParams: { failureThreshold: 2 },
      },
      emitter,
    );

    const metrics = emitter.getAggregateMetrics();
    expect(metrics?.errorCount).toBe(2);
    expect(metrics?.successCount).toBe(18);

    const failed = result.requestResults.filter((r) => !r.success);
    expect(failed).toHaveLength(2);
    for (const r of failed) {
      expect(r.path).toEqual(["lb", "backend-3"]);
    }
  });

  it("enforces network partitions between lb and a backend", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      {
        requestCount: 16,
        requestsPerSecond: 10,
        seed: 12,
        failureInjection: { partitions: [["lb", "backend-2"]] },
        patternParams: { failureThreshold: 2 },
      },
      emitter,
    );

    const partitioned = result.requestResults.filter((r) => r.error === "partitioned");
    expect(partitioned).toHaveLength(2);
    for (const r of partitioned) {
      expect(r.path).toEqual(["lb"]);
    }
    expect(result.requestResults.filter((r) => r.success)).toHaveLength(14);
  });

  it("is deterministic for identical seeds", async () => {
    const scenario = {
      requestCount: 30,
      requestsPerSecond: 20,
      seed: 77,
      failureInjection: { networkLatency: { "backend-1": 400 } },
      patternParams: { algorithm: "least-connections" },
    };

    const e1 = new CollectingEmitter();
    const e2 = new CollectingEmitter();
    const r1 = await createSimulator().run(scenario, e1);
    const r2 = await createSimulator().run(scenario, e2);

    expect(r1.metrics).toEqual(r2.metrics);
    expect(e1.events).toEqual(e2.events);
  });

  it("reproduces omitted-seed runs byte-for-byte via result.seed", async () => {
    let tick = 30_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => ++tick);
    try {
      const scenario = {
        requestCount: 30,
        requestsPerSecond: 20,
        failureInjection: { networkLatency: { "backend-1": 400 } },
        patternParams: { algorithm: "least-connections" },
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

  it("emits proper event envelope", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      { requestCount: 5, requestsPerSecond: 100, seed: 1 },
      emitter,
    );

    const firstFive = emitter.events.slice(0, 5);
    expect(firstFive.every((e) => e.type === "node_start")).toBe(true);

    const last = emitter.events[emitter.events.length - 1];
    expect(last?.type).toBe("done");
  });
});
