import type {
  EvalDataset,
  PatternSimulator,
} from "@system-design-patterns/core";
import {
  SimulationRunner,
  SimulationClock,
  applyFaultInjection,
  parseDataset,
  readNumberParam,
  readStringParam,
} from "@system-design-patterns/core";
import { metadata } from "./metadata.js";
import { PublisherNode } from "./nodes/publisher.js";
import { SubscriberNode } from "./nodes/subscriber.js";
import { BrokerNode } from "./nodes/broker.js";
import rawDataset from "./eval/scenarios.json" with { type: "json" };

export { name, description, metadata } from "./metadata.js";

const ALL_TOPICS = ["orders", "payments", "notifications"] as const;
const DELIVERY_MODES = ["fan-out", "consumer-group"] as const;

export const evalDataset: EvalDataset = parseDataset(rawDataset, "pub-sub");

function registerSubscriptions(
  broker: BrokerNode,
  subscribers: readonly [SubscriberNode, SubscriberNode, SubscriberNode],
  topicCount: number,
  deliveryMode: (typeof DELIVERY_MODES)[number],
): void {
  const [sub1, sub2, sub3] = subscribers;
  const groupFor = (topic: string) =>
    deliveryMode === "consumer-group" ? `${topic}-group` : undefined;

  if (topicCount === 1) {
    const group = groupFor("orders");
    broker.subscribe("orders", sub1, group);
    broker.subscribe("orders", sub2, group);
    broker.subscribe("orders", sub3, group);
    return;
  }

  const ordersGroup = groupFor("orders");
  broker.subscribe("orders", sub1, ordersGroup);
  broker.subscribe("orders", sub2, ordersGroup);

  const paymentsGroup = groupFor("payments");
  broker.subscribe("payments", sub2, paymentsGroup);
  broker.subscribe("payments", sub3, paymentsGroup);

  if (topicCount >= 3) {
    const notificationsGroup = groupFor("notifications");
    broker.subscribe("notifications", sub1, notificationsGroup);
    broker.subscribe("notifications", sub3, notificationsGroup);
  }
}

export function createSimulator(): PatternSimulator {
  return {
    async run(scenario, emitter, options) {
      const seed = scenario.seed ?? Date.now();
      const realTime = scenario.realTime ?? false;
      const clock = new SimulationClock();

      const deliveryMode = readStringParam(
        scenario.patternParams,
        "deliveryMode",
        DELIVERY_MODES,
        "fan-out",
      );
      const topicCount = Math.round(
        readNumberParam(scenario.patternParams, "topicCount", 1, 1, 3),
      );
      const activeTopics = ALL_TOPICS.slice(0, topicCount);

      const publisher = new PublisherNode({ name: "publisher", role: "publisher", latencyMs: 30 }, "orders", seed + 1, clock, realTime);
      const broker = new BrokerNode({ name: "broker" }, seed + 2, clock, realTime);
      const sub1 = new SubscriberNode({ name: "sub-1", role: "subscriber", latencyMs: 80 }, seed + 3, clock, realTime);
      const sub2 = new SubscriberNode({ name: "sub-2", role: "subscriber", latencyMs: 100 }, seed + 4, clock, realTime);
      const sub3 = new SubscriberNode({ name: "sub-3", role: "subscriber", latencyMs: 60 }, seed + 5, clock, realTime);

      registerSubscriptions(broker, [sub1, sub2, sub3], topicCount, deliveryMode);

      const nodes = [publisher, broker, sub1, sub2, sub3];
      applyFaultInjection(nodes, scenario);

      return SimulationRunner.run({
        scenario: { ...scenario, seed },
        emitter,
        clock,
        signal: options?.signal,
        concurrency: metadata.defaultConcurrency,
        nodes,
        async processRequest(request, ctx) {
          const rawIndex = request.metadata?.["index"];
          const index = typeof rawIndex === "number" ? rawIndex : 0;
          const topic = activeTopics[index % activeTopics.length] ?? "orders";
          const req = {
            ...request,
            payload: `${topic}-event-${request.id}`,
            metadata: { ...request.metadata, topic },
          };

          const pubResult = await publisher.run(req, ctx.emitter);
          if (!pubResult.success) {
            return {
              result: pubResult,
              path: ["publisher"],
            };
          }

          if (publisher.isPartitionedFrom("broker")) {
            ctx.emitter.emit({
              type: "error",
              node: "broker",
              message: "network partition between publisher and broker",
              recoverable: true,
            });
            return {
              result: {
                output: "network-partition",
                durationMs: pubResult.durationMs,
                success: false,
                metrics: { requestsHandled: 0, errorsCount: 1, avgLatencyMs: 0 },
              },
              path: ["publisher"],
            };
          }

          ctx.emitter.emit({
            type: "request_flow",
            from: "publisher",
            to: "broker",
            requestId: request.id,
            label: topic,
          });
          const brokerResult = await broker.run(req, ctx.emitter);
          const deliveredSubs = broker.consumeDeliveredTargets(request.id);

          return {
            result: {
              ...brokerResult,
              durationMs: pubResult.durationMs + brokerResult.durationMs,
            },
            path: ["publisher", "broker", ...deliveredSubs],
          };
        },
        emitPatternMetrics(_metrics, em) {
          em.emit({ type: "metric", name: "total_deliveries", value: broker.getTotalDeliveries(), unit: "count", node: "broker" });
          em.emit({ type: "metric", name: "failed_deliveries", value: broker.getFailedDeliveries(), unit: "count", node: "broker" });
          em.emit({ type: "metric", name: "sub-1_messages", value: sub1.getMessagesReceived(), unit: "count", node: "sub-1" });
          em.emit({ type: "metric", name: "sub-2_messages", value: sub2.getMessagesReceived(), unit: "count", node: "sub-2" });
          em.emit({ type: "metric", name: "sub-3_messages", value: sub3.getMessagesReceived(), unit: "count", node: "sub-3" });
        },
      });
    },
  };
}
