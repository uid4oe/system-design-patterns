import { describe, it, expect, vi } from "vitest";
import {
  SimulationClock,
  SimulationAbortedError,
  CollectingEmitter,
  runEval,
} from "@system-design-patterns/core";
import type { SimulationEvent } from "@system-design-patterns/core";
import { ServiceNode } from "../nodes/service.js";
import { PoolNode } from "../nodes/pool.js";
import { GatewayNode } from "../nodes/gateway.js";
import {
  createSimulator,
  evalDataset,
  metadata,
  name,
} from "../index.js";

type MetricEvent = Extract<SimulationEvent, { type: "metric" }>;
type StateChange = Extract<SimulationEvent, { type: "node_state_change" }>;

function makeRequest(id: string, service = "service-a") {
  return { id, payload: "test", metadata: { service } };
}

describe("PoolNode", () => {
  it("accepts requests within capacity", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const service = new ServiceNode(
      { name: "svc", role: "backend-service", latencyMs: 0 },
      1,
      clock,
    );
    const pool = new PoolNode(
      { name: "pool", maxConcurrency: 5, service },
      2,
      clock,
    );

    const result = await pool.run(makeRequest("r1"), emitter);
    expect(result.success).toBe(true);
    expect(pool.getTotalAccepted()).toBe(1);
    expect(pool.getTotalRejected()).toBe(0);
  });

  it("emits utilization metric on both acquire and release", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const service = new ServiceNode(
      { name: "svc", role: "backend-service", latencyMs: 0 },
      1,
      clock,
    );
    const pool = new PoolNode(
      { name: "pool", maxConcurrency: 10, service },
      2,
      clock,
    );

    await pool.run(makeRequest("r1"), emitter);

    const utilEvents = emitter.events
      .filter((e): e is MetricEvent => e.type === "metric" && e.name === "pool_utilization")
      .map((e) => e.value);

    expect(utilEvents).toEqual([0.1, 0]);
  });

  it("synchronizes internal state on exhaustion and recovery", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const service = new ServiceNode(
      { name: "svc", role: "backend-service", latencyMs: 100 },
      1,
      clock,
    );
    const pool = new PoolNode(
      { name: "pool", maxConcurrency: 1, service },
      2,
      clock,
    );

    await clock.runScheduled(async () => {
      const first = pool.run(makeRequest("r1"), emitter);
      await clock.delay(20);
      expect(pool.getState()).toBe("active");

      const second = await pool.run(makeRequest("r2"), emitter);
      expect(second.success).toBe(false);
      expect(second.output).toBe("rejected-by-pool");
      expect(pool.getState()).toBe("degraded");

      const firstRes = await first;
      expect(firstRes.success).toBe(true);
      expect(pool.getState()).toBe("active");
    });

    const transitions = emitter.events
      .filter((e): e is StateChange => e.type === "node_state_change" && e.node === "pool")
      .map((e) => `${e.from}→${e.to}`);
    expect(transitions).toEqual(["active→degraded", "degraded→active"]);
  });

  it("blocks requests when partitioned from its service", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const service = new ServiceNode(
      { name: "svc", role: "backend-service", latencyMs: 0 },
      1,
      clock,
    );
    const pool = new PoolNode(
      { name: "pool", maxConcurrency: 3, service },
      2,
      clock,
    );
    pool.setPartitionedPeers(["svc"]);

    const result = await pool.run(makeRequest("r1"), emitter);
    expect(result.success).toBe(false);
    expect(result.output).toBe("partitioned-by-pool");
    expect(service.getMetrics().requestsHandled).toBe(0);
  });

  it("emits zero post-abort utilization or state_change events when aborted mid-execution", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const controller = new AbortController();
    const service = new ServiceNode(
      { name: "svc", role: "backend-service", latencyMs: 200 },
      1,
      clock,
    );
    const pool = new PoolNode(
      { name: "pool", maxConcurrency: 1, service },
      2,
      clock,
    );

    let eventCountAtAbort = 0;

    await expect(
      clock.runScheduled(async () => {
        const first = pool.run(makeRequest("r1"), emitter);
        await clock.delay(20);

        // Saturate pool so it enters degraded state before aborting.
        const rejected = await pool.run(makeRequest("r2"), emitter);
        expect(rejected.success).toBe(false);
        expect(pool.getState()).toBe("degraded");

        eventCountAtAbort = emitter.events.length;
        controller.abort();
        await first;
      }, controller.signal),
    ).rejects.toThrow(SimulationAbortedError);

    const postAbortEvents = emitter.events.slice(eventCountAtAbort);
    expect(
      postAbortEvents.filter(
        (e) =>
          (e.type === "metric" && e.name === "pool_utilization") ||
          e.type === "node_state_change",
      ),
    ).toHaveLength(0);
    expect(pool.getState()).toBe("degraded");
    expect(pool.getActiveRequests()).toBe(0);
  });
});

describe("GatewayNode", () => {
  it("routes to correct pool based on service metadata", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();

    const svcA = new ServiceNode({ name: "svc-a", role: "backend-service", latencyMs: 0 }, 1, clock);
    const svcB = new ServiceNode({ name: "svc-b", role: "backend-service", latencyMs: 0 }, 2, clock);

    const poolA = new PoolNode({ name: "pool-a", maxConcurrency: 10, service: svcA }, 3, clock);
    const poolB = new PoolNode({ name: "pool-b", maxConcurrency: 10, service: svcB }, 4, clock);

    const gateway = new GatewayNode(
      {
        name: "gw",
        pools: new Map([["svc-a", poolA], ["svc-b", poolB]]),
      },
      5,
      clock,
    );

    await gateway.run(makeRequest("r1", "svc-a"), emitter);
    await gateway.run(makeRequest("r2", "svc-b"), emitter);

    expect(poolA.getTotalAccepted()).toBe(1);
    expect(poolB.getTotalAccepted()).toBe(1);
  });

  it("blocks routing when partitioned from target pool or service", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();

    const svcA = new ServiceNode({ name: "svc-a", role: "backend-service", latencyMs: 0 }, 1, clock);
    const poolA = new PoolNode({ name: "pool-a", maxConcurrency: 3, service: svcA }, 2, clock);
    const gateway = new GatewayNode(
      { name: "gw", pools: new Map([["svc-a", poolA]]) },
      3,
      clock,
    );
    gateway.setPartitionedPeers(["pool-a"]);

    const res = await gateway.run(makeRequest("r1", "svc-a"), emitter);
    expect(res.success).toBe(false);
    expect(poolA.getTotalAccepted()).toBe(0);
  });
});

describe("Bulkhead Simulator", () => {
  it("exports metadata and evalDataset matching the pattern contract", () => {
    expect(name).toBe("bulkhead");
    expect(metadata.name).toBe("bulkhead");
    expect(metadata.displayName).toBe("Bulkhead");
    expect(metadata.params.map((p) => p.key)).toEqual(["maxConcurrency", "poolRouting"]);
    expect(evalDataset.name).toBe("bulkhead-eval");
  });

  it("distributes requests across all pools under normal load", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      { requestCount: 15, requestsPerSecond: 10, seed: 42 },
      emitter,
    );

    const metrics = emitter.getAggregateMetrics();
    expect(metrics?.totalRequests).toBe(15);
    expect(metrics?.errorCount).toBe(0);
    expect(emitter.getMetricValue("pool-a_accepted")).toBe(5);
    expect(emitter.getMetricValue("pool-b_accepted")).toBe(5);
    expect(emitter.getMetricValue("pool-c_accepted")).toBe(5);
  });

  it("exhausts pool-a under slow service-a while isolating pool-b and pool-c, omitting targetService on rejection paths", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      {
        requestCount: 36,
        requestsPerSecond: 24,
        seed: 2,
        failureInjection: { networkLatency: { "service-a": 450 } },
      },
      emitter,
    );

    expect(emitter.getMetricValue("pool-a_rejected")).toBeGreaterThan(0);
    expect(emitter.getMetricValue("pool-b_rejected")).toBe(0);
    expect(emitter.getMetricValue("pool-c_rejected")).toBe(0);

    const rejected = result.requestResults.filter((r) => r.error === "rejected-by-pool-a");
    expect(rejected.length).toBeGreaterThan(0);
    for (const r of rejected) {
      expect(r.path).toEqual(["gateway", "pool-a"]);
    }

    const acceptedA = result.requestResults.filter(
      (r) => r.success && r.path.includes("pool-a"),
    );
    expect(acceptedA.length).toBeGreaterThan(0);
    for (const r of acceptedA) {
      expect(r.path).toEqual(["gateway", "pool-a", "service-a"]);
    }
  });

  it("honors weighted-a poolRouting and custom maxConcurrency", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      {
        requestCount: 30,
        requestsPerSecond: 25,
        seed: 7,
        patternParams: { maxConcurrency: 2, poolRouting: "weighted-a" },
      },
      emitter,
    );

    const aTotal =
      (emitter.getMetricValue("pool-a_accepted") ?? 0) +
      (emitter.getMetricValue("pool-a_rejected") ?? 0);
    const bTotal =
      (emitter.getMetricValue("pool-b_accepted") ?? 0) +
      (emitter.getMetricValue("pool-b_rejected") ?? 0);
    expect(aTotal).toBe(18);
    expect(bTotal).toBe(6);
    expect(emitter.getMetricValue("pool-a_rejected")).toBeGreaterThan(0);
    expect(emitter.getMetricValue("pool-b_rejected")).toBe(0);
    expect(emitter.getMetricValue("pool-c_rejected")).toBe(0);
  });

  it("service-a failure doesn't affect pool-b or pool-c", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      {
        requestCount: 15,
        requestsPerSecond: 12,
        seed: 42,
        failureInjection: { nodeFailures: { "service-a": 1.0 } },
      },
      emitter,
    );

    expect(emitter.getMetricValue("pool-b_rejected")).toBe(0);
    expect(emitter.getMetricValue("pool-c_rejected")).toBe(0);

    const metrics = emitter.getAggregateMetrics();
    expect(metrics?.errorCount).toBe(5);
    expect(metrics?.successCount).toBe(10);
  });

  it("enforces network partitions between pool and service", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      {
        requestCount: 9,
        requestsPerSecond: 6,
        seed: 10,
        failureInjection: { partitions: [["pool-a", "service-a"]] },
      },
      emitter,
    );

    const partitioned = result.requestResults.filter((r) => r.error === "partitioned-by-pool-a");
    expect(partitioned).toHaveLength(3);
    for (const r of partitioned) {
      expect(r.path).toEqual(["gateway", "pool-a"]);
    }
    expect(result.requestResults.filter((r) => r.success)).toHaveLength(6);
  });

  it("is deterministic for identical seeds", async () => {
    const scenario = {
      requestCount: 24,
      requestsPerSecond: 24,
      seed: 99,
      failureInjection: { networkLatency: { "service-a": 450 } },
    };

    const e1 = new CollectingEmitter();
    const e2 = new CollectingEmitter();
    const r1 = await createSimulator().run(scenario, e1);
    const r2 = await createSimulator().run(scenario, e2);

    expect(r1.metrics).toEqual(r2.metrics);
    expect(e1.events).toEqual(e2.events);
  });

  it("reproduces omitted-seed runs byte-for-byte via result.seed", async () => {
    let tick = 10_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => ++tick);
    try {
      const scenario = {
        requestCount: 24,
        requestsPerSecond: 24,
        failureInjection: { networkLatency: { "service-a": 450 } },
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

  it("emits unified pool-a_rejected metric (never pool-a_rejections) both live and at end-of-run", async () => {
    const emitter = new CollectingEmitter();
    await createSimulator().run(
      {
        requestCount: 36,
        requestsPerSecond: 24,
        seed: 2,
        failureInjection: { networkLatency: { "service-a": 450 } },
      },
      emitter,
    );

    const legacyRejections = emitter.events.filter(
      (e): e is MetricEvent => e.type === "metric" && e.name.endsWith("_rejections"),
    );
    expect(legacyRejections).toHaveLength(0);

    const rejectedEvents = emitter.events.filter(
      (e): e is MetricEvent => e.type === "metric" && e.name === "pool-a_rejected",
    );
    // Live emissions during saturation plus final summary emission
    expect(rejectedEvents.length).toBeGreaterThan(1);
    const values = rejectedEvents.map((e) => e.value);
    expect(values[0]).toBe(1);
    for (let i = 1; i < values.length; i++) {
      expect(values[i]!).toBeGreaterThanOrEqual(values[i - 1]!);
    }
    expect(values[values.length - 1]).toBe(emitter.getMetricValue("pool-a_rejected"));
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
      { requestCount: 6, requestsPerSecond: 10, seed: 1 },
      emitter,
    );

    const firstSeven = emitter.events.slice(0, 7);
    expect(firstSeven.every((e) => e.type === "node_start")).toBe(true);

    const last = emitter.events[emitter.events.length - 1];
    expect(last?.type).toBe("done");
  });
});
