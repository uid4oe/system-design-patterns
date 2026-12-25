import { describe, it, expect } from "vitest";
import { BaseNode } from "../node/base-node.js";
import { SimulationClock } from "../simulation/clock.js";
import type { SimulationEmitter, SimulationEvent } from "../stream/types.js";
import type { NodeResult, SimulationRequest } from "../node/types.js";

class TestNode extends BaseNode {
  protected async process(
    request: SimulationRequest,
    _emitter: SimulationEmitter,
  ): Promise<NodeResult> {
    return {
      output: `processed-${request.id}`,
      durationMs: 0,
      success: true,
      metrics: this.getMetrics(),
    };
  }
}

class ThrowingNode extends BaseNode {
  protected async process(): Promise<NodeResult> {
    throw new Error("intentional failure");
  }
}

function createEmitter(): { emitter: SimulationEmitter; events: SimulationEvent[] } {
  const events: SimulationEvent[] = [];
  return {
    emitter: { emit: (event: SimulationEvent) => events.push(event) },
    events,
  };
}

function createRequest(id = "req-1"): SimulationRequest {
  return { id, payload: "test" };
}

describe("BaseNode", () => {
  it("processes requests successfully", async () => {
    const node = new TestNode({ name: "test", role: "tester", latencyMs: 0 });
    const { emitter } = createEmitter();

    const result = await node.run(createRequest(), emitter);

    expect(result.success).toBe(true);
    expect(result.output).toBe("processed-req-1");
  });

  it("emits node_start via emitStart()", () => {
    const node = new TestNode({ name: "test", role: "tester" });
    const { emitter, events } = createEmitter();

    node.emitStart(emitter);

    expect(events[0]).toEqual({
      type: "node_start",
      node: "test",
      role: "tester",
      state: "idle",
    });
  });

  it("tracks metrics across multiple requests with correct averages", async () => {
    const node = new TestNode({ name: "test", role: "tester", latencyMs: 0 });
    const { emitter } = createEmitter();

    await node.run(createRequest("r1"), emitter);
    await node.run(createRequest("r2"), emitter);
    await node.run(createRequest("r3"), emitter);

    const metrics = node.getMetrics();
    expect(metrics.requestsHandled).toBe(3);
    expect(metrics.errorsCount).toBe(0);
    // avgLatencyMs should be defined and non-negative
    expect(metrics.avgLatencyMs).toBeGreaterThanOrEqual(0);
  });

  it("tracks errors separately from successes", async () => {
    const node = new ThrowingNode({ name: "err", role: "tester", latencyMs: 0 });
    const { emitter } = createEmitter();

    await node.run(createRequest("r1"), emitter);
    await node.run(createRequest("r2"), emitter);

    const metrics = node.getMetrics();
    expect(metrics.requestsHandled).toBe(2);
    expect(metrics.errorsCount).toBe(2);
  });

  it("rejects requests when capacity is exceeded", async () => {
    const node = new TestNode({ name: "test", role: "tester", capacity: 0, latencyMs: 0 });
    const { emitter, events } = createEmitter();

    const result = await node.run(createRequest(), emitter);

    expect(result.success).toBe(false);
    expect(result.output).toBe("rejected-capacity");
    expect(events.some((e) => e.type === "error" && e.message.includes("capacity"))).toBe(true);
  });

  it("handles thrown errors gracefully", async () => {
    const node = new ThrowingNode({ name: "thrower", role: "tester", latencyMs: 0 });
    const { emitter, events } = createEmitter();

    const result = await node.run(createRequest(), emitter);

    expect(result.success).toBe(false);
    expect(events.some((e) => e.type === "error" && e.message === "intentional failure")).toBe(true);
  });

  it("emits node_state_change on setState()", () => {
    const node = new TestNode({ name: "test", role: "tester", initialState: "closed" });
    const { emitter, events } = createEmitter();

    // Access protected method via subclass
    (node as unknown as { setState: (s: string, r: string, e: SimulationEmitter) => void })
      .setState("open", "threshold exceeded", emitter);

    expect(events[0]).toEqual({
      type: "node_state_change",
      node: "test",
      from: "closed",
      to: "open",
      reason: "threshold exceeded",
    });
  });

  it("simulates failures based on failure rate", async () => {
    const node = new TestNode({ name: "test", role: "tester", failureRate: 1.0, latencyMs: 0 });
    const { emitter } = createEmitter();

    const result = await node.run(createRequest(), emitter);

    expect(result.success).toBe(false);
    expect(result.output).toBe("failure");
  });

  it("setFailureRate() updates failure behavior", async () => {
    const node = new TestNode({ name: "test", role: "tester", failureRate: 0, latencyMs: 0 });
    const { emitter } = createEmitter();

    const result1 = await node.run(createRequest("r1"), emitter);
    expect(result1.success).toBe(true);

    node.setFailureRate(1.0);
    const result2 = await node.run(createRequest("r2"), emitter);
    expect(result2.success).toBe(false);
  });

  it("isHealthy() reflects state", () => {
    const node = new TestNode({ name: "test", role: "tester", initialState: "healthy" });
    expect(node.isHealthy()).toBe(true);

    const failedNode = new TestNode({ name: "test", role: "tester", initialState: "failed" });
    expect(failedNode.isHealthy()).toBe(false);
  });

  it("resetMetrics() clears all counters", async () => {
    const node = new TestNode({ name: "test", role: "tester", latencyMs: 0 });
    const { emitter } = createEmitter();

    await node.run(createRequest("r1"), emitter);
    await node.run(createRequest("r2"), emitter);

    let metrics = node.getMetrics();
    expect(metrics.requestsHandled).toBe(2);

    node.resetMetrics();
    metrics = node.getMetrics();
    expect(metrics.requestsHandled).toBe(0);
    expect(metrics.errorsCount).toBe(0);
    expect(metrics.avgLatencyMs).toBe(0);
  });

  it("uses SimulationClock for latency instead of real setTimeout", async () => {
    // With default latencyMs=50, simulation should complete near-instantly
    // because SimulationClock.delay() doesn't pause real time by default
    const node = new TestNode({ name: "test", role: "tester", latencyMs: 1000 });
    const { emitter } = createEmitter();

    const before = Date.now();
    await node.run(createRequest(), emitter);
    const elapsed = Date.now() - before;

    // Should complete in <100ms despite 1000ms configured latency
    // because SimulationClock uses virtual time, not real time
    expect(elapsed).toBeLessThan(100);
  });

  it("increments errorsCount when process() returns success=false", async () => {
    class SoftFailNode extends BaseNode {
      protected async process(): Promise<NodeResult> {
        return { output: "rejected", durationMs: 0, success: false, metrics: this.getMetrics() };
      }
    }
    const node = new SoftFailNode({ name: "soft-fail", role: "tester", latencyMs: 0 });
    const { emitter } = createEmitter();

    const result = await node.run(createRequest(), emitter);
    expect(result.success).toBe(false);
    expect(node.getMetrics().requestsHandled).toBe(1);
    expect(node.getMetrics().errorsCount).toBe(1);
  });

  it("increments requestsHandled alongside errorsCount on capacity rejection", async () => {
    const node = new TestNode({ name: "capped", role: "tester", capacity: 0, latencyMs: 0 });
    const { emitter } = createEmitter();

    await node.run(createRequest(), emitter);
    const metrics = node.getMetrics();
    expect(metrics.requestsHandled).toBe(1);
    expect(metrics.errorsCount).toBe(1);
    expect(metrics.errorsCount).toBeLessThanOrEqual(metrics.requestsHandled);
  });

  it("updates state and emits event via transitionState()", () => {
    const node = new TestNode({ name: "peer", role: "backend", initialState: "idle" });
    const { emitter, events } = createEmitter();

    node.transitionState("failed", "health check failed", emitter);
    expect(node.getState()).toBe("failed");
    expect(node.isHealthy()).toBe(false);
    expect(events[0]).toEqual({
      type: "node_state_change",
      node: "peer",
      from: "idle",
      to: "failed",
      reason: "health check failed",
    });
  });

  it("throws RangeError for negative, NaN, or infinite capacity", () => {
    for (const badCapacity of [-1, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(
        () => new TestNode({ name: "bad-cap", role: "tester", capacity: badCapacity }),
      ).toThrow(RangeError);
    }
  });

  it("sanitizes NaN and Infinity failureRate and latencyMs in constructor", async () => {
    for (const badFailureRate of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const clock = new SimulationClock();
      const node = new TestNode(
        { name: "sanitized-fail", role: "tester", failureRate: badFailureRate, latencyMs: 0 },
        1,
        clock,
      );
      const { emitter } = createEmitter();
      const result = await node.run(createRequest("r1"), emitter);
      expect(result.success).toBe(true);
    }

    const clampedFailNode = new TestNode(
      { name: "clamped-fail", role: "tester", failureRate: 2.5, latencyMs: 0 },
      1,
    );
    expect((await clampedFailNode.run(createRequest("r1"), createEmitter().emitter)).success).toBe(false);

    for (const badLatency of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const clock = new SimulationClock();
      const node = new TestNode(
        { name: "sanitized-lat", role: "tester", failureRate: 0, latencyMs: badLatency },
        1,
        clock,
      );
      const { emitter } = createEmitter();
      const result = await node.run(createRequest("r1"), emitter);
      expect(result.success).toBe(true);
      // Falls back to default 50ms latency (with 0.8..1.2 jitter => 40..60ms).
      expect(result.durationMs).toBeGreaterThanOrEqual(40);
      expect(result.durationMs).toBeLessThanOrEqual(60);
    }

    const negLatClock = new SimulationClock();
    const negLatNode = new TestNode(
      { name: "neg-lat", role: "tester", failureRate: 0, latencyMs: -25 },
      1,
      negLatClock,
    );
    const negRes = await negLatNode.run(createRequest("r1"), createEmitter().emitter);
    expect(negRes.success).toBe(true);
    expect(negRes.durationMs).toBe(0);
  });

  it("enforces positive finite capacity under concurrent virtual-clock scheduling", async () => {
    const clock = new SimulationClock();
    const node = new TestNode(
      { name: "single-slot", role: "tester", capacity: 1, latencyMs: 100 },
      1,
      clock,
    );
    const { emitter, events } = createEmitter();

    let firstResult!: NodeResult;
    let secondResult!: NodeResult;

    await clock.runScheduled(async () => {
      const first = node.run(createRequest("r1"), emitter);
      await clock.delay(20);
      secondResult = await node.run(createRequest("r2"), emitter);
      firstResult = await first;
    });

    expect(firstResult.success).toBe(true);
    expect(secondResult.success).toBe(false);
    expect(secondResult.output).toBe("rejected-capacity");
    expect(events.some((e) => e.type === "error" && e.message.includes("capacity exceeded (1/1)"))).toBe(true);
  });
});
