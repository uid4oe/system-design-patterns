import { describe, it, expect, vi } from "vitest";
import {
  SimulationClock,
  CollectingEmitter,
  runEval,
} from "@system-design-patterns/core";
import type { SimulationEvent } from "@system-design-patterns/core";
import { BackendNode } from "../nodes/backend.js";
import { RateLimiterNode } from "../nodes/rate-limiter.js";
import {
  createSimulator,
  evalDataset,
  metadata,
  name,
} from "../index.js";

type MetricEvent = Extract<SimulationEvent, { type: "metric" }>;
type StateChange = Extract<SimulationEvent, { type: "node_state_change" }>;

function createSetup(maxTokens = 20, refillRate = 10, startTimeMs = 0) {
  const clock = new SimulationClock();
  if (startTimeMs > 0) {
    clock.advance(startTimeMs);
  }
  const emitter = new CollectingEmitter();
  const backend = new BackendNode(
    { name: "backend", role: "service", latencyMs: 0 },
    1,
    clock,
  );
  const limiter = new RateLimiterNode(
    { name: "limiter", maxTokens, refillRate, backend },
    2,
    clock,
  );
  return { clock, emitter, backend, limiter };
}

function makeRequest(id: string) {
  return { id, payload: "test" };
}

describe("RateLimiterNode", () => {
  it("accepts requests when bucket has tokens", async () => {
    const { emitter, limiter } = createSetup();

    const result = await limiter.run(makeRequest("r1"), emitter);

    expect(result.success).toBe(true);
    expect(limiter.getAccepted()).toBe(1);
    expect(limiter.getRejected()).toBe(0);
  });

  it("rejects requests when bucket is empty", async () => {
    const { emitter, limiter } = createSetup(2, 0);

    await limiter.run(makeRequest("r1"), emitter);
    await limiter.run(makeRequest("r2"), emitter);

    const result = await limiter.run(makeRequest("r3"), emitter);

    expect(result.success).toBe(false);
    expect(result.output).toBe("rate-limited");
    expect(limiter.getRejected()).toBe(1);
  });

  it("accepts first maxTokens requests in a burst", async () => {
    const { emitter, limiter } = createSetup(5, 0);

    const results = [];
    for (let i = 0; i < 8; i++) {
      results.push(await limiter.run(makeRequest(`r${i}`), emitter));
    }

    const accepted = results.filter((r) => r.success).length;
    const rejected = results.filter((r) => !r.success).length;

    expect(accepted).toBe(5);
    expect(rejected).toBe(3);
  });

  it("refills tokens over time and starts cleanly on a non-zero clock", async () => {
    const { clock, emitter, limiter } = createSetup(3, 1, 5000);

    // Drain all 3 initial tokens at t ~5000..5015ms
    for (let i = 0; i < 3; i++) {
      const res = await limiter.run(makeRequest(`drain-${i}`), emitter);
      expect(res.success).toBe(true);
    }

    // Bucket is empty — immediate next request must be rejected
    const rejected = await limiter.run(makeRequest("r-rejected"), emitter);
    expect(rejected.success).toBe(false);

    // Advance 1 second from current virtual time -> 1 token refills
    clock.advance(1000);
    const recovered = await limiter.run(makeRequest("r-recovered"), emitter);
    expect(recovered.success).toBe(true);

    // Immediate next request should be rejected again (only 1 token refilled)
    const rejectedAgain = await limiter.run(makeRequest("r-rejected-2"), emitter);
    expect(rejectedAgain.success).toBe(false);
  });

  it("bucket never exceeds maxTokens", async () => {
    const { clock, emitter, limiter } = createSetup(10, 100);

    clock.advance(10000);

    const result = await limiter.run(makeRequest("r1"), emitter);
    expect(result.success).toBe(true);
    expect(limiter.getBucketLevel()).toBeLessThanOrEqual(10);
  });

  it("emits bucket_level metric on both accepted and rejected requests", async () => {
    const { emitter, limiter } = createSetup(2, 0);

    await limiter.run(makeRequest("r1"), emitter);
    await limiter.run(makeRequest("r2"), emitter);
    await limiter.run(makeRequest("r3"), emitter);

    const levels = emitter.events
      .filter((e): e is MetricEvent => e.type === "metric" && e.name === "bucket_level")
      .map((e) => e.value);

    expect(levels).toEqual([0.5, 0, 0]);
  });

  it("emits active→degraded on throttling and degraded→active when accepting again", async () => {
    const { clock, emitter, limiter } = createSetup(1, 2);

    await limiter.run(makeRequest("r1"), emitter);
    expect(limiter.getState()).toBe("active");

    // Two consecutive rejections should transition active→degraded only once
    await limiter.run(makeRequest("r2"), emitter);
    await limiter.run(makeRequest("r3"), emitter);
    expect(limiter.getState()).toBe("degraded");

    // Wait for refill, then accept again -> degraded→active
    clock.advance(1000);
    const ok = await limiter.run(makeRequest("r4"), emitter);
    expect(ok.success).toBe(true);
    expect(limiter.getState()).toBe("active");

    const transitions = emitter.events
      .filter((e): e is StateChange => e.type === "node_state_change" && e.node === "limiter")
      .map((e) => `${e.from}→${e.to}`);
    expect(transitions).toEqual(["active→degraded", "degraded→active"]);
  });

  it("emits live accept_ratio on both accepted and rejected traffic including recovery", async () => {
    const { clock, emitter, limiter } = createSetup(1, 2);

    await limiter.run(makeRequest("r1"), emitter); // accepted (1/1 = 1)
    await limiter.run(makeRequest("r2"), emitter); // rejected (1/2 = 0.5)
    clock.advance(1000);
    await limiter.run(makeRequest("r3"), emitter); // accepted after refill (2/3 = 0.67)

    const ratios = emitter.events
      .filter((e): e is MetricEvent => e.type === "metric" && e.name === "accept_ratio")
      .map((e) => e.value);

    expect(ratios).toEqual([1, 0.5, 0.67]);
  });
});

describe("Rate Limiter Simulator", () => {
  it("exports metadata and evalDataset matching the pattern contract", () => {
    expect(name).toBe("rate-limiter");
    expect(metadata.name).toBe("rate-limiter");
    expect(metadata.displayName).toBe("Rate Limiter");
    expect(metadata.params.map((p) => p.key)).toEqual(["maxTokens", "refillRate"]);
    expect(evalDataset.name).toBe("rate-limiter-eval");
  });

  it("under limit: all requests accepted", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      { requestCount: 10, requestsPerSecond: 2, seed: 42 },
      emitter,
    );

    const metrics = emitter.getAggregateMetrics();
    expect(metrics?.errorCount).toBe(0);
    expect(metrics?.successCount).toBe(10);
    for (const r of result.requestResults) {
      expect(r.path).toEqual(["limiter", "backend"]);
    }
  });

  it("burst: first batch accepted then rejections, with exact throttled paths", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      { requestCount: 40, requestsPerSecond: 200, seed: 42 },
      emitter,
    );

    const accepted = emitter.getMetricValue("total_accepted") ?? 0;
    const rejected = emitter.getMetricValue("total_rejected") ?? 0;
    const metrics = emitter.getAggregateMetrics();

    expect(accepted).toBeGreaterThan(3);
    expect(rejected).toBeGreaterThan(0);
    expect(metrics?.successCount).toBeGreaterThan(3);
    expect(metrics?.errorCount).toBeGreaterThan(0);
    expect((metrics?.successCount ?? 0) + (metrics?.errorCount ?? 0)).toBe(40);

    const throttled = result.requestResults.filter((r) => r.error === "rate-limited");
    expect(throttled.length).toBe(rejected);
    for (const r of throttled) {
      expect(r.path).toEqual(["limiter"]);
    }
  });

  it("returns [limiter, backend] path when limiter accepts a request whose backend fails", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      {
        requestCount: 5,
        requestsPerSecond: 2,
        seed: 7,
        failureInjection: { nodeFailures: { backend: 1.0 } },
      },
      emitter,
    );

    expect(emitter.getMetricValue("total_accepted")).toBe(5);
    expect(emitter.getMetricValue("total_rejected")).toBe(0);
    expect(result.requestResults).toHaveLength(5);
    for (const r of result.requestResults) {
      expect(r.success).toBe(false);
      expect(r.path).toEqual(["limiter", "backend"]);
    }
  });

  it("honors custom maxTokens and refillRate patternParams", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      {
        requestCount: 15,
        requestsPerSecond: 100,
        seed: 9,
        patternParams: { maxTokens: 10, refillRate: 1 },
      },
      emitter,
    );

    expect(emitter.getMetricValue("total_accepted")).toBe(10);
    expect(emitter.getMetricValue("total_rejected")).toBe(5);
  });

  it("enforces network partitions between limiter and backend", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      {
        requestCount: 4,
        requestsPerSecond: 2,
        seed: 5,
        failureInjection: { partitions: [["limiter", "backend"]] },
      },
      emitter,
    );

    expect(result.requestResults.every((r) => !r.success && r.error === "partitioned")).toBe(true);
    expect(result.requestResults.every((r) => r.path.length === 1 && r.path[0] === "limiter")).toBe(true);
  });

  it("is deterministic for identical seeds", async () => {
    const scenario = {
      requestCount: 30,
      requestsPerSecond: 40,
      seed: 55,
    };

    const e1 = new CollectingEmitter();
    const e2 = new CollectingEmitter();
    const r1 = await createSimulator().run(scenario, e1);
    const r2 = await createSimulator().run(scenario, e2);

    expect(r1.metrics).toEqual(r2.metrics);
    expect(e1.events).toEqual(e2.events);
  });

  it("reproduces omitted-seed runs byte-for-byte via result.seed", async () => {
    let tick = 40_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => ++tick);
    try {
      const scenario = {
        requestCount: 30,
        requestsPerSecond: 40,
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

    const firstTwo = emitter.events.slice(0, 2);
    expect(firstTwo.every((e) => e.type === "node_start")).toBe(true);

    const last = emitter.events[emitter.events.length - 1];
    expect(last?.type).toBe("done");
  });
});
