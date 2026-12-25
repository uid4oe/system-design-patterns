import { SimpleNode } from "@system-design-patterns/core";
import type {
  NodeConfig,
  NodeResult,
  SimulationClock,
  SimulationRequest,
} from "@system-design-patterns/core";

/**
 * Publisher sends messages to a topic via the broker.
 */
export class PublisherNode extends SimpleNode {
  private readonly topic: string;

  constructor(
    config: NodeConfig,
    topic: string,
    seed?: number,
    clock?: SimulationClock,
    realTime?: boolean,
  ) {
    super(config, seed, clock, realTime);
    this.topic = topic;
  }

  private resolveTopic(request: SimulationRequest): string {
    const rawTopic = request.metadata?.["topic"];
    return typeof rawTopic === "string" ? rawTopic : this.topic;
  }

  protected async handleRequest(request: SimulationRequest): Promise<NodeResult> {
    const topic = this.resolveTopic(request);
    return {
      output: `published-to-${topic}-${request.id}`,
      durationMs: 0,
      success: true,
      metrics: this.getMetrics(),
    };
  }

  protected getProcessingDetail(request: SimulationRequest): string {
    return `publishing to topic: ${this.resolveTopic(request)}`;
  }
}
