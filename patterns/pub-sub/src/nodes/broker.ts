import { BaseNode } from "@system-design-patterns/core";
import type {
  NodeResult,
  SimulationRequest,
  SimulationEmitter,
  SimulationClock,
} from "@system-design-patterns/core";
import type { SubscriberNode } from "./subscriber.js";

interface Subscription {
  subscriber: SubscriberNode;
  topic: string;
  group?: string;
}

interface BrokerConfig {
  name: string;
}

/**
 * Message broker that manages topic subscriptions and delivers messages.
 * Supports concurrent fan-out (all subscribers get every message) and
 * consumer groups (each message delivered to one member via round-robin).
 */
export class BrokerNode extends BaseNode {
  private readonly subscriptions: Subscription[] = [];
  private readonly groupRoundRobin = new Map<string, number>();
  private readonly deliveredByRequest = new Map<string, string[]>();
  private totalDeliveries = 0;
  private failedDeliveries = 0;

  constructor(config: BrokerConfig, seed = 0, clock?: SimulationClock, realTime = false) {
    super(
      { name: config.name, role: "message-broker", initialState: "active", latencyMs: 20 },
      seed,
      clock,
      realTime,
    );
  }

  /** Register a subscriber for a topic, optionally in a consumer group. */
  subscribe(topic: string, subscriber: SubscriberNode, group?: string): void {
    this.subscriptions.push({ subscriber, topic, group });
  }

  protected async process(
    request: SimulationRequest,
    emitter: SimulationEmitter,
  ): Promise<NodeResult> {
    const rawTopic = request.metadata?.["topic"];
    const topic = typeof rawTopic === "string" ? rawTopic : "default";
    const targets = this.resolveTargets(topic);

    emitter.emit({
      type: "processing",
      node: this.name,
      requestId: request.id,
      detail: `routing to ${targets.length} subscriber(s) on topic: ${topic}`,
    });

    const deliveryOutcomes = await Promise.all(
      targets.map(async (target) => {
        if (this.isPartitionedFrom(target.name)) {
          emitter.emit({
            type: "error",
            node: target.name,
            message: `network partition between ${this.name} and ${target.name}`,
            recoverable: true,
          });
          return { name: target.name, success: false };
        }

        emitter.emit({
          type: "request_flow",
          from: this.name,
          to: target.name,
          requestId: request.id,
          label: topic,
        });
        const result = await target.run(request, emitter);
        return { name: target.name, success: result.success };
      }),
    );

    const deliveredTargets: string[] = [];
    let failed = 0;
    for (const outcome of deliveryOutcomes) {
      if (outcome.success) {
        this.totalDeliveries++;
        deliveredTargets.push(outcome.name);
      } else {
        this.failedDeliveries++;
        failed++;
      }
    }

    this.deliveredByRequest.set(request.id, deliveredTargets);

    const delivered = deliveredTargets.length;
    emitter.emit({
      type: "metric",
      name: "fan_out_count",
      value: delivered,
      unit: "deliveries",
      node: this.name,
    });

    const allFailed = targets.length > 0 && delivered === 0;
    return {
      output: `delivered-${delivered}-failed-${failed}`,
      durationMs: 0,
      success: !allFailed,
      metrics: this.getMetrics(),
    };
  }

  /**
   * Resolve delivery targets for a topic:
   * - Individual subscribers: all get the message
   * - Consumer group members: one member per group (round-robin)
   */
  private resolveTargets(topic: string): SubscriberNode[] {
    const topicSubs = this.subscriptions.filter((s) => s.topic === topic);
    const targets: SubscriberNode[] = [];
    const groupsSeen = new Set<string>();

    for (const sub of topicSubs) {
      if (!sub.group) {
        targets.push(sub.subscriber);
      } else if (!groupsSeen.has(sub.group)) {
        groupsSeen.add(sub.group);
        const groupMembers = topicSubs.filter((s) => s.group === sub.group);
        const key = `${topic}:${sub.group}`;
        const idx = this.groupRoundRobin.get(key) ?? 0;
        const member = groupMembers[idx % groupMembers.length];
        if (member) {
          targets.push(member.subscriber);
          this.groupRoundRobin.set(key, idx + 1);
        }
      }
    }

    return targets;
  }

  consumeDeliveredTargets(requestId: string): string[] {
    const targets = this.deliveredByRequest.get(requestId);
    if (targets) {
      this.deliveredByRequest.delete(requestId);
      return targets;
    }
    return [];
  }

  getTotalDeliveries(): number {
    return this.totalDeliveries;
  }

  getFailedDeliveries(): number {
    return this.failedDeliveries;
  }
}
