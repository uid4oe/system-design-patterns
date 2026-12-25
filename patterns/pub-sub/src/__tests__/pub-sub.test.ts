import { describe, it, expect, vi } from "vitest";
import { SimulationClock, CollectingEmitter, runEval } from "@system-design-patterns/core";
import type { SimulationEvent } from "@system-design-patterns/core";
import { SubscriberNode } from "../nodes/subscriber.js";
import { BrokerNode } from "../nodes/broker.js";
import { createSimulator, evalDataset, metadata } from "../index.js";

type RequestFlow = Extract<SimulationEvent, { type: "request_flow" }>;

function makeRequest(id: string, topic = "orders") {
  return { id, payload: `event-${id}`, metadata: { topic } };
}

describe("BrokerNode", () => {
  it("fans out to all subscribers on the same topic concurrently", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();

    const sub1 = new SubscriberNode({ name: "s1", role: "subscriber", latencyMs: 100 }, 1, clock);
    const sub2 = new SubscriberNode({ name: "s2", role: "subscriber", latencyMs: 100 }, 2, clock);
    const sub3 = new SubscriberNode({ name: "s3", role: "subscriber", latencyMs: 100 }, 3, clock);

    const broker = new BrokerNode({ name: "broker" }, 10, clock);
    broker.subscribe("orders", sub1);
    broker.subscribe("orders", sub2);
    broker.subscribe("orders", sub3);

    const result = await clock.runScheduled(() => broker.run(makeRequest("r1"), emitter));

    expect(sub1.getMessagesReceived()).toBe(1);
    expect(sub2.getMessagesReceived()).toBe(1);
    expect(sub3.getMessagesReceived()).toBe(1);
    expect(broker.getTotalDeliveries()).toBe(3);
    expect(broker.getFailedDeliveries()).toBe(0);

    // Concurrent fan-out: broker (20ms) + max(100ms) < sequential sum (~320ms)
    expect(result.durationMs).toBeLessThan(200);

    const flows = emitter.events.filter(
      (e): e is RequestFlow => e.type === "request_flow" && e.from === "broker",
    );
    expect(flows).toHaveLength(3);
  });

  it("only delivers to subscribers of the matching topic", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();

    const orderSub = new SubscriberNode({ name: "order-sub", role: "subscriber", latencyMs: 0 }, 1, clock);
    const paymentSub = new SubscriberNode({ name: "payment-sub", role: "subscriber", latencyMs: 0 }, 2, clock);

    const broker = new BrokerNode({ name: "broker" }, 10, clock);
    broker.subscribe("orders", orderSub);
    broker.subscribe("payments", paymentSub);

    await broker.run(makeRequest("r1", "orders"), emitter);

    expect(orderSub.getMessagesReceived()).toBe(1);
    expect(paymentSub.getMessagesReceived()).toBe(0);
  });

  it("consumer group delivers to exactly one member via round-robin", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();

    const g1 = new SubscriberNode({ name: "g1", role: "subscriber", latencyMs: 0 }, 1, clock);
    const g2 = new SubscriberNode({ name: "g2", role: "subscriber", latencyMs: 0 }, 2, clock);
    const g3 = new SubscriberNode({ name: "g3", role: "subscriber", latencyMs: 0 }, 3, clock);

    const broker = new BrokerNode({ name: "broker" }, 10, clock);
    broker.subscribe("orders", g1, "worker-group");
    broker.subscribe("orders", g2, "worker-group");
    broker.subscribe("orders", g3, "worker-group");

    for (let i = 0; i < 6; i++) {
      await broker.run(makeRequest(`r${i}`), emitter);
    }

    expect(g1.getMessagesReceived()).toBe(2);
    expect(g2.getMessagesReceived()).toBe(2);
    expect(g3.getMessagesReceived()).toBe(2);
  });

  it("counts only successful deliveries in totalDeliveries and tracks failedDeliveries separately", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();

    const sub1 = new SubscriberNode({ name: "s1", role: "subscriber", latencyMs: 0 }, 1, clock);
    const sub2 = new SubscriberNode({ name: "s2", role: "subscriber", latencyMs: 0, failureRate: 1.0 }, 2, clock);

    const broker = new BrokerNode({ name: "broker" }, 10, clock);
    broker.subscribe("orders", sub1);
    broker.subscribe("orders", sub2);

    await broker.run(makeRequest("r1"), emitter);

    expect(broker.getTotalDeliveries()).toBe(1);
    expect(broker.getFailedDeliveries()).toBe(1);
    expect(broker.consumeDeliveredTargets("r1")).toEqual(["s1"]);
  });

  it("emits fan_out_count metric per message", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();

    const sub1 = new SubscriberNode({ name: "s1", role: "subscriber", latencyMs: 0 }, 1, clock);
    const sub2 = new SubscriberNode({ name: "s2", role: "subscriber", latencyMs: 0 }, 2, clock);

    const broker = new BrokerNode({ name: "broker" }, 10, clock);
    broker.subscribe("orders", sub1);
    broker.subscribe("orders", sub2);

    await broker.run(makeRequest("r1"), emitter);

    expect(emitter.getMetricValue("fan_out_count")).toBe(2);
  });

  it("delivers to zero subscribers for unknown topic", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();

    const broker = new BrokerNode({ name: "broker" }, 10, clock);

    const result = await broker.run(makeRequest("r1", "unknown"), emitter);

    expect(result.success).toBe(true);
    expect(result.output).toBe("delivered-0-failed-0");
  });
});

describe("Pub/Sub Simulator", () => {
  it("exports valid metadata and evalDataset", () => {
    expect(metadata.name).toBe("pub-sub");
    expect(metadata.displayName).toBe("Pub/Sub");
    expect(metadata.nodes).toHaveLength(5);
    expect(metadata.params.map((p) => p.key)).toEqual(["deliveryMode", "topicCount"]);
    expect(evalDataset.scenarios.length).toBeGreaterThan(0);
  });

  it("passes evalDataset via runEval including consumer-group and multi-topic scenarios", async () => {
    const scenarioNames = evalDataset.scenarios.map((s) => s.name);
    expect(scenarioNames).toContain("consumer_group_balancing");
    expect(scenarioNames).toContain("multi_topic_fanout");

    const result = await runEval({
      simulator: createSimulator(),
      dataset: evalDataset,
    });

    expect(result.scenarioScores.length).toBeGreaterThanOrEqual(4);
    expect(result.overallPassed).toBe(true);
    expect(result.overallScore).toBe(1);
  });

  it("is deterministic for the same seed", async () => {
    const scenario = {
      requestCount: 9,
      requestsPerSecond: 10,
      seed: 77,
      patternParams: { deliveryMode: "fan-out", topicCount: 3 },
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
    let tick = 50_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => ++tick);
    try {
      const scenario = {
        requestCount: 9,
        requestsPerSecond: 10,
        patternParams: { deliveryMode: "fan-out", topicCount: 3 },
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

  it("fans out all messages to all 3 subscribers", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      { requestCount: 5, requestsPerSecond: 100, seed: 42 },
      emitter,
    );

    expect(emitter.getMetricValue("sub-1_messages")).toBe(5);
    expect(emitter.getMetricValue("sub-2_messages")).toBe(5);
    expect(emitter.getMetricValue("sub-3_messages")).toBe(5);
    expect(emitter.getMetricValue("total_deliveries")).toBe(15);
    expect(emitter.getMetricValue("failed_deliveries")).toBe(0);
    expect(result.requestResults[0]?.path).toEqual([
      "publisher",
      "broker",
      "sub-1",
      "sub-2",
      "sub-3",
    ]);
  });

  it("gates broker on publisher failure without emitting publisher→broker or delivering", async () => {
    const emitter = new CollectingEmitter();
    const { result, metrics } = await createSimulator().run(
      {
        requestCount: 5,
        requestsPerSecond: 50,
        seed: 42,
        failureInjection: { nodeFailures: { publisher: 1.0 } },
      },
      emitter,
    );

    expect(metrics.errorCount).toBe(5);
    expect(emitter.getMetricValue("total_deliveries")).toBe(0);
    expect(emitter.getMetricValue("sub-1_messages")).toBe(0);

    const pubToBrokerFlows = emitter.events.filter(
      (e): e is RequestFlow =>
        e.type === "request_flow" && e.from === "publisher" && e.to === "broker",
    );
    expect(pubToBrokerFlows).toHaveLength(0);

    for (const r of result.requestResults) {
      expect(r.path).toEqual(["publisher"]);
    }
  });

  it("returns ['publisher', 'broker'] path when broker fails", async () => {
    const emitter = new CollectingEmitter();
    const { result } = await createSimulator().run(
      {
        requestCount: 4,
        requestsPerSecond: 50,
        seed: 10,
        failureInjection: { nodeFailures: { broker: 1.0 } },
      },
      emitter,
    );

    expect(emitter.getMetricValue("total_deliveries")).toBe(0);
    for (const r of result.requestResults) {
      expect(r.success).toBe(false);
      expect(r.path).toEqual(["publisher", "broker"]);
    }
  });

  it("supports consumer-group delivery mode with single-subscriber paths", async () => {
    const emitter = new CollectingEmitter();
    const { result } = await createSimulator().run(
      {
        requestCount: 6,
        requestsPerSecond: 50,
        seed: 42,
        concurrency: 1,
        patternParams: { deliveryMode: "consumer-group", topicCount: 1 },
      },
      emitter,
    );

    expect(emitter.getMetricValue("total_deliveries")).toBe(6);
    expect(emitter.getMetricValue("sub-1_messages")).toBe(2);
    expect(emitter.getMetricValue("sub-2_messages")).toBe(2);
    expect(emitter.getMetricValue("sub-3_messages")).toBe(2);

    for (const r of result.requestResults) {
      expect(r.path).toHaveLength(3);
      expect(r.path[0]).toBe("publisher");
      expect(r.path[1]).toBe("broker");
    }
  });

  it("routes across multiple topics when topicCount > 1", async () => {
    const emitter = new CollectingEmitter();
    await createSimulator().run(
      {
        requestCount: 6,
        requestsPerSecond: 50,
        seed: 42,
        patternParams: { deliveryMode: "fan-out", topicCount: 3 },
      },
      emitter,
    );

    const pubLabels = new Set(
      emitter.events
        .filter(
          (e): e is RequestFlow =>
            e.type === "request_flow" && e.from === "publisher" && e.to === "broker",
        )
        .map((e) => e.label),
    );

    expect(pubLabels).toEqual(new Set(["orders", "payments", "notifications"]));
    // 6 messages x 2 subscribers per topic = 12 total deliveries
    expect(emitter.getMetricValue("total_deliveries")).toBe(12);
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

  it("handles subscriber failure — other subscribers still receive and failed deliveries are counted separately", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    const { result } = await simulator.run(
      {
        requestCount: 5,
        requestsPerSecond: 100,
        seed: 42,
        failureInjection: { nodeFailures: { "sub-2": 1.0 } },
      },
      emitter,
    );

    expect(emitter.getMetricValue("sub-1_messages")).toBe(5);
    expect(emitter.getMetricValue("sub-2_messages")).toBe(0);
    expect(emitter.getMetricValue("sub-3_messages")).toBe(5);
    expect(emitter.getMetricValue("total_deliveries")).toBe(10);
    expect(emitter.getMetricValue("failed_deliveries")).toBe(5);

    for (const r of result.requestResults) {
      expect(r.path).toEqual(["publisher", "broker", "sub-1", "sub-3"]);
    }

    const sub2Errors = emitter.events.filter(
      (e) => e.type === "error" && e.node === "sub-2",
    );
    expect(sub2Errors.length).toBeGreaterThan(0);
  });

  it("handles partitions and AbortSignal cleanly", async () => {
    const emPart = new CollectingEmitter();
    const partRun = await createSimulator().run(
      {
        requestCount: 3,
        requestsPerSecond: 50,
        seed: 1,
        failureInjection: { partitions: [["publisher", "broker"]] },
      },
      emPart,
    );

    expect(partRun.metrics.errorCount).toBe(3);
    expect(emPart.getMetricValue("total_deliveries")).toBe(0);
    expect(partRun.result.requestResults[0]?.path).toEqual(["publisher"]);

    const controller = new AbortController();
    controller.abort();
    const emAbort = new CollectingEmitter();
    const abortRun = await createSimulator().run(
      { requestCount: 10, requestsPerSecond: 5, seed: 1 },
      emAbort,
      { signal: controller.signal },
    );
    expect(abortRun.result.aborted).toBe(true);
    expect(abortRun.result.requestResults).toHaveLength(0);
  });
});
