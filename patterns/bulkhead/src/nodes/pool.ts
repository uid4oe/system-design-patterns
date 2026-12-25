import { BaseNode, SimulationAbortedError } from "@system-design-patterns/core";
import type {
  NodeResult,
  SimulationRequest,
  SimulationEmitter,
  SimulationClock,
} from "@system-design-patterns/core";
import type { ServiceNode } from "./service.js";

interface PoolConfig {
  name: string;
  maxConcurrency: number;
  service: ServiceNode;
}

/**
 * Thread pool with fixed capacity. Rejects requests when all slots
 * are occupied, preventing one overloaded service from consuming
 * resources meant for others.
 */
export class PoolNode extends BaseNode {
  private activeCount = 0;
  private readonly maxConcurrency: number;
  private readonly service: ServiceNode;
  private totalAccepted = 0;
  private totalRejected = 0;

  constructor(config: PoolConfig, seed = 0, clock?: SimulationClock, realTime = false) {
    super(
      { name: config.name, role: "thread-pool", initialState: "active", latencyMs: 5 },
      seed,
      clock,
      realTime,
    );
    this.maxConcurrency = config.maxConcurrency;
    this.service = config.service;
  }

  protected async process(
    request: SimulationRequest,
    emitter: SimulationEmitter,
  ): Promise<NodeResult> {
    if (this.activeCount >= this.maxConcurrency) {
      this.totalRejected++;
      emitter.emit({
        type: "error",
        node: this.name,
        message: `pool exhausted (${this.activeCount}/${this.maxConcurrency})`,
        recoverable: true,
      });
      if (this.getState() !== "degraded") {
        this.setState("degraded", "capacity full — rejecting requests", emitter);
      }
      emitter.emit({
        type: "metric",
        name: `${this.name}_rejected`,
        value: this.totalRejected,
        unit: "count",
        node: this.name,
      });
      return {
        output: `rejected-by-${this.name}`,
        durationMs: 0,
        success: false,
        metrics: this.getMetrics(),
      };
    }

    this.activeCount++;
    this.totalAccepted++;

    emitter.emit({
      type: "processing",
      node: this.name,
      requestId: request.id,
      detail: `slot ${this.activeCount}/${this.maxConcurrency} occupied`,
    });
    this.emitUtilization(emitter);

    let aborted = false;
    try {
      if (this.isPartitionedFrom(this.service.name)) {
        emitter.emit({
          type: "error",
          node: this.name,
          message: `network partition between ${this.name} and ${this.service.name}`,
          recoverable: true,
        });
        return {
          output: `partitioned-by-${this.name}`,
          durationMs: 0,
          success: false,
          metrics: this.getMetrics(),
        };
      }

      emitter.emit({
        type: "request_flow",
        from: this.name,
        to: this.service.name,
        requestId: request.id,
      });
      return await this.service.run(request, emitter);
    } catch (err) {
      if (err instanceof SimulationAbortedError) {
        aborted = true;
      }
      throw err;
    } finally {
      this.activeCount--;
      if (!aborted) {
        this.emitUtilization(emitter);
        if (this.getState() === "degraded" && this.activeCount < this.maxConcurrency) {
          this.setState(
            "active",
            `capacity available (${this.activeCount}/${this.maxConcurrency})`,
            emitter,
          );
        }
      }
    }
  }

  private emitUtilization(emitter: SimulationEmitter): void {
    const ratio =
      this.maxConcurrency > 0
        ? Math.round((this.activeCount / this.maxConcurrency) * 100) / 100
        : 1;
    emitter.emit({
      type: "metric",
      name: `${this.name}_utilization`,
      value: ratio,
      unit: "ratio",
      node: this.name,
    });
  }

  getServiceName(): string {
    return this.service.name;
  }

  getTotalAccepted(): number {
    return this.totalAccepted;
  }

  getTotalRejected(): number {
    return this.totalRejected;
  }
}
