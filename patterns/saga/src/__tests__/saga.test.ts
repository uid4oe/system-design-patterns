import { describe, it, expect, vi } from "vitest";
import { SimulationClock, CollectingEmitter, runEval } from "@system-design-patterns/core";
import type { SimulationEvent } from "@system-design-patterns/core";
import {
  OrderService,
  PaymentService,
  InventoryService,
  ShippingService,
} from "../nodes/saga-service.js";
import { SagaOrchestrator } from "../nodes/orchestrator.js";
import { createSimulator, evalDataset, metadata } from "../index.js";

type StateChange = Extract<SimulationEvent, { type: "node_state_change" }>;
type RequestFlow = Extract<SimulationEvent, { type: "request_flow" }>;
type ErrorEvent = Extract<SimulationEvent, { type: "error" }>;

function createTestSetup(
  failures: Record<string, number> = {},
  options: { compensationRetries?: number; latencyMs?: number } = {},
) {
  const clock = new SimulationClock();
  const emitter = new CollectingEmitter();
  const latencyMs = options.latencyMs ?? 0;

  const order = new OrderService(
    { name: "order", role: "service", latencyMs }, 42, clock,
  );
  const payment = new PaymentService(
    { name: "payment", role: "service", latencyMs }, 43, clock,
  );
  const inventory = new InventoryService(
    { name: "inventory", role: "service", latencyMs }, 44, clock,
  );
  const shipping = new ShippingService(
    { name: "shipping", role: "service", latencyMs }, 45, clock,
  );

  if (failures["order"] !== undefined) order.setFailureRate(failures["order"]);
  if (failures["payment"] !== undefined) payment.setFailureRate(failures["payment"]);
  if (failures["inventory"] !== undefined) inventory.setFailureRate(failures["inventory"]);
  if (failures["shipping"] !== undefined) shipping.setFailureRate(failures["shipping"]);

  const orchestrator = new SagaOrchestrator(
    {
      name: "orchestrator",
      compensationRetries: options.compensationRetries ?? 1,
      steps: [
        { name: "order", service: order },
        { name: "payment", service: payment },
        { name: "inventory", service: inventory },
        { name: "shipping", service: shipping },
      ],
    },
    46,
    clock,
  );

  return { clock, emitter, orchestrator, order, payment, inventory, shipping };
}

function makeRequest(id: string) {
  return { id, payload: "test" };
}

function getTransitions(emitter: CollectingEmitter): string[] {
  return emitter.events
    .filter((e): e is StateChange => e.type === "node_state_change")
    .map((e) => `${e.from}→${e.to}`);
}

function getFlows(emitter: CollectingEmitter): string[] {
  return emitter.events
    .filter((e): e is RequestFlow => e.type === "request_flow")
    .map((e) => `${e.from}→${e.to}${e.label ? ` [${e.label}]` : ""}`);
}

describe("SagaOrchestrator", () => {
  it("completes all 4 steps on happy path", async () => {
    const { emitter, orchestrator } = createTestSetup();

    const result = await orchestrator.run(makeRequest("r1"), emitter);

    expect(result.success).toBe(true);
    expect(result.output).toBe("saga-completed");

    const flows = getFlows(emitter);
    expect(flows).toContain("orchestrator→order");
    expect(flows).toContain("orchestrator→payment");
    expect(flows).toContain("orchestrator→inventory");
    expect(flows).toContain("orchestrator→shipping");
  });

  it("follows exact state path: executing each step then completed then idle", async () => {
    const { emitter, orchestrator } = createTestSetup();
    await orchestrator.run(makeRequest("r1"), emitter);

    const transitions = getTransitions(emitter);
    expect(transitions).toEqual([
      "idle→executing-order",
      "executing-order→executing-payment",
      "executing-payment→executing-inventory",
      "executing-inventory→executing-shipping",
      "executing-shipping→completed",
      "completed→idle",
    ]);
  });

  it("rolls back on inventory failure: compensates payment then order", async () => {
    const { emitter, orchestrator } = createTestSetup({ inventory: 1.0 });

    const result = await orchestrator.run(makeRequest("r1"), emitter);

    expect(result.success).toBe(false);
    expect(result.output).toBe("saga-rolled-back-at-inventory");

    const compensateFlows = getFlows(emitter).filter((f) => f.includes("[compensate]"));
    expect(compensateFlows).toEqual([
      "orchestrator→payment [compensate]",
      "orchestrator→order [compensate]",
    ]);
    expect(orchestrator.consumeRequestPath("r1")).toEqual([
      "orchestrator",
      "order",
      "payment",
      "inventory",
      "payment",
      "order",
    ]);
  });

  it("rolls back on payment failure: only compensates order", async () => {
    const { emitter, orchestrator } = createTestSetup({ payment: 1.0 });

    const result = await orchestrator.run(makeRequest("r1"), emitter);

    expect(result.success).toBe(false);
    expect(result.output).toBe("saga-rolled-back-at-payment");

    const compensateFlows = getFlows(emitter).filter((f) => f.includes("[compensate]"));
    expect(compensateFlows).toEqual([
      "orchestrator→order [compensate]",
    ]);
  });

  it("no compensation on first step failure and does not dilute avg compensation time", async () => {
    const { emitter, orchestrator, order, payment } = createTestSetup(
      { order: 1.0 },
      { latencyMs: 50 },
    );

    const result = await orchestrator.run(makeRequest("r1"), emitter);

    expect(result.success).toBe(false);
    expect(result.output).toBe("saga-rolled-back-at-order");

    const compensateFlows = getFlows(emitter).filter((f) => f.includes("[compensate]"));
    expect(compensateFlows).toHaveLength(0);
    expect(orchestrator.getCompensationsExecuted()).toBe(0);
    expect(orchestrator.getAvgCompensationMs()).toBe(0);
    expect(orchestrator.consumeRequestPath("r1")).toEqual(["orchestrator", "order"]);

    // Subsequent failure at step 2 executes 1 compensation; avg must not be divided by 2 rollbacks
    order.setFailureRate(0);
    payment.setFailureRate(1.0);
    await orchestrator.run(makeRequest("r2"), emitter);

    expect(orchestrator.getSagaRolledBack()).toBe(2);
    expect(orchestrator.getCompensationsExecuted()).toBe(1);
    expect(orchestrator.getAvgCompensationMs()).toBeGreaterThanOrEqual(40);
  });

  it("follows compensation state path and resets to idle after rolled-back", async () => {
    const { emitter, orchestrator } = createTestSetup({ shipping: 1.0 });
    await orchestrator.run(makeRequest("r1"), emitter);
    await orchestrator.run(makeRequest("r2"), emitter);

    const transitions = getTransitions(emitter);
    expect(transitions.slice(0, 10)).toEqual([
      "idle→executing-order",
      "executing-order→executing-payment",
      "executing-payment→executing-inventory",
      "executing-inventory→executing-shipping",
      "executing-shipping→compensating",
      "compensating→compensating-inventory",
      "compensating-inventory→compensating-payment",
      "compensating-payment→compensating-order",
      "compensating-order→rolled-back",
      "rolled-back→idle",
    ]);
    expect(transitions[10]).toBe("idle→executing-order");
  });

  it("handles compensation failure with retries and transitions to compensation-failed", async () => {
    const { emitter, orchestrator, order, inventory } = createTestSetup(
      {},
      { compensationRetries: 2 },
    );

    // Let forward steps succeed up to inventory (which fails), then fail order compensation
    inventory.setFailureRate(1.0);
    const originalCompensate = order.compensate.bind(order);
    let compCalls = 0;
    order.compensate = async (req, em) => {
      compCalls++;
      order.setFailureRate(1.0);
      return originalCompensate(req, em);
    };

    const result = await orchestrator.run(makeRequest("r1"), emitter);

    expect(result.success).toBe(false);
    expect(result.output).toBe("saga-compensation-failed-at-inventory");
    expect(compCalls).toBe(3);
    expect(orchestrator.getCompensationFailures()).toBe(1);
    expect(orchestrator.getSagaCompensationFailed()).toBe(1);
    expect(orchestrator.getSagaRolledBack()).toBe(0);

    const transitions = getTransitions(emitter);
    expect(transitions).toContain("compensating-order→compensation-failed");
    expect(transitions).toContain("compensation-failed→idle");
    expect(transitions).not.toContain("compensating-order→rolled-back");

    const fatalErrors = emitter.events.filter(
      (e): e is ErrorEvent => e.type === "error" && !e.recoverable,
    );
    expect(fatalErrors.length).toBeGreaterThan(0);
    expect(emitter.getMetricValue("compensation_failures")).toBe(1);
  });

  it("recovers transient compensation failure via retry", async () => {
    const { emitter, orchestrator, order } = createTestSetup(
      { payment: 1.0 },
      { compensationRetries: 1 },
    );

    const originalCompensate = order.compensate.bind(order);
    let compCalls = 0;
    order.compensate = async (req, em) => {
      compCalls++;
      order.setFailureRate(compCalls === 1 ? 1.0 : 0);
      return originalCompensate(req, em);
    };

    const result = await orchestrator.run(makeRequest("r1"), emitter);

    expect(result.success).toBe(false);
    expect(result.output).toBe("saga-rolled-back-at-payment");
    expect(compCalls).toBe(2);
    expect(orchestrator.getCompensationFailures()).toBe(0);
    expect(orchestrator.getSagaRolledBack()).toBe(1);

    const flows = getFlows(emitter);
    expect(flows).toContain("orchestrator→order [compensate]");
    expect(flows).toContain("orchestrator→order [compensate-retry]");
  });

  it("tracks completion and rollback counts", async () => {
    const { emitter, orchestrator } = createTestSetup({ inventory: 1.0 });

    await orchestrator.run(makeRequest("r1"), emitter);
    await orchestrator.run(makeRequest("r2"), emitter);

    expect(orchestrator.getSagaRolledBack()).toBe(2);
    expect(orchestrator.getSagaCompleted()).toBe(0);
  });

  it("emits rollback_count metric on failure", async () => {
    const { emitter, orchestrator } = createTestSetup({ payment: 1.0 });
    await orchestrator.run(makeRequest("r1"), emitter);

    expect(emitter.getMetricValue("rollback_count")).toBe(1);
  });
});

describe("Saga Simulator", () => {
  it("exports valid metadata and evalDataset", () => {
    expect(metadata.name).toBe("saga");
    expect(metadata.displayName).toBe("Saga");
    expect(metadata.nodes).toHaveLength(5);
    expect(metadata.params.map((p) => p.key)).toEqual([
      "compensationRetries",
      "stepLatencyMs",
    ]);
    expect(evalDataset.scenarios.length).toBeGreaterThan(0);
  });

  it("passes evalDataset via runEval", async () => {
    const result = await runEval({
      simulator: createSimulator(),
      dataset: evalDataset,
    });

    expect(result.overallPassed).toBe(true);
    expect(result.overallScore).toBe(1);
  });

  it("is deterministic for the same seed", async () => {
    const scenario = {
      requestCount: 12,
      requestsPerSecond: 10,
      seed: 123,
      failureInjection: { nodeFailures: { inventory: 0.5 } },
      patternParams: { compensationRetries: 1, stepLatencyMs: 60 },
    };

    const em1 = new CollectingEmitter();
    const em2 = new CollectingEmitter();
    const run1 = await createSimulator().run(scenario, em1);
    const run2 = await createSimulator().run(scenario, em2);

    expect(run1.metrics).toEqual(run2.metrics);
    expect(run1.result.requestResults).toEqual(run2.result.requestResults);
    expect(em1.events).toEqual(em2.events);
  });

  it("reproduces omitted-seed runs byte-for-byte via result.seed", async () => {
    let tick = 70_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => ++tick);
    try {
      const scenario = {
        requestCount: 12,
        requestsPerSecond: 10,
        failureInjection: { nodeFailures: { inventory: 0.5 } },
        patternParams: { compensationRetries: 1, stepLatencyMs: 60 },
      };
      const em1 = new CollectingEmitter();
      const run1 = await createSimulator().run(scenario, em1);
      expect(run1.result.seed).toBeDefined();

      const em2 = new CollectingEmitter();
      const run2 = await createSimulator().run({ ...scenario, seed: run1.result.seed }, em2);

      expect(run2.metrics).toEqual(run1.metrics);
      expect(run2.result.requestResults).toEqual(run1.result.requestResults);
      expect(em2.events).toEqual(em1.events);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("happy path: all succeed with full path", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      { requestCount: 5, requestsPerSecond: 100, seed: 42 },
      emitter,
    );

    const metrics = emitter.getAggregateMetrics();
    expect(metrics?.errorCount).toBe(0);
    expect(metrics?.successCount).toBe(5);
    expect(result.requestResults[0]?.path).toEqual([
      "orchestrator",
      "order",
      "payment",
      "inventory",
      "shipping",
    ]);
  });

  it("failure triggers compensation flows and returns accurate forward + compensated path", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      {
        requestCount: 10,
        requestsPerSecond: 100,
        seed: 42,
        failureInjection: { nodeFailures: { inventory: 1.0 } },
      },
      emitter,
    );

    const metrics = emitter.getAggregateMetrics();
    expect(metrics?.errorCount).toBe(10);

    const compensateFlows = emitter.events.filter(
      (e): e is RequestFlow => e.type === "request_flow" && e.label === "compensate",
    );
    expect(compensateFlows.length).toBeGreaterThan(0);

    for (const req of result.requestResults) {
      expect(req.path).toEqual([
        "orchestrator",
        "order",
        "payment",
        "inventory",
        "payment",
        "order",
      ]);
    }
  });

  it("does not emit avg_compensation_time_ms when only step 1 fails", async () => {
    const emitter = new CollectingEmitter();
    await createSimulator().run(
      {
        requestCount: 5,
        requestsPerSecond: 50,
        seed: 7,
        failureInjection: { nodeFailures: { order: 1.0 } },
      },
      emitter,
    );

    expect(emitter.getMetricValue("avg_compensation_time_ms")).toBeUndefined();
  });

  it("applies stepLatencyMs, networkLatency, and partitions fault injection", async () => {
    const emFast = new CollectingEmitter();
    const fast = await createSimulator().run(
      {
        requestCount: 4,
        requestsPerSecond: 50,
        seed: 10,
        patternParams: { stepLatencyMs: 20 },
      },
      emFast,
    );

    const emSlow = new CollectingEmitter();
    const slow = await createSimulator().run(
      {
        requestCount: 4,
        requestsPerSecond: 50,
        seed: 10,
        patternParams: { stepLatencyMs: 20 },
        failureInjection: { networkLatency: { payment: 300 } },
      },
      emSlow,
    );

    expect(slow.metrics.p50LatencyMs).toBeGreaterThan(fast.metrics.p50LatencyMs + 150);

    const emPart = new CollectingEmitter();
    const part = await createSimulator().run(
      {
        requestCount: 3,
        requestsPerSecond: 50,
        seed: 10,
        failureInjection: { partitions: [["orchestrator", "shipping"]] },
      },
      emPart,
    );

    expect(part.metrics.errorCount).toBe(3);
    expect(part.result.requestResults[0]?.path).toEqual([
      "orchestrator",
      "order",
      "payment",
      "inventory",
      "shipping",
      "inventory",
      "payment",
      "order",
    ]);
  });

  it("forwards AbortSignal to stop in-flight runs cleanly", async () => {
    const controller = new AbortController();
    controller.abort();
    const emitter = new CollectingEmitter();

    const { result } = await createSimulator().run(
      { requestCount: 10, requestsPerSecond: 5, seed: 1 },
      emitter,
      { signal: controller.signal },
    );

    expect(result.aborted).toBe(true);
    expect(result.requestResults).toHaveLength(0);
  });

  it("emits proper event envelope", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      { requestCount: 3, requestsPerSecond: 100, seed: 1 },
      emitter,
    );

    const firstFive = emitter.events.slice(0, 5);
    expect(firstFive.every((e) => e.type === "node_start")).toBe(true);

    const last = emitter.events[emitter.events.length - 1];
    expect(last?.type).toBe("done");
  });

  it("emits completion_rate, rollback_rate, and compensation_failures metrics", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      {
        requestCount: 10,
        requestsPerSecond: 100,
        seed: 42,
        failureInjection: { nodeFailures: { shipping: 1.0 } },
      },
      emitter,
    );

    expect(emitter.getMetricValue("rollback_rate")).toBe(1.0);
    expect(emitter.getMetricValue("compensation_failures")).toBe(0);
    expect(emitter.getMetricValue("avg_compensation_time_ms")).toBeGreaterThan(0);
  });
});
