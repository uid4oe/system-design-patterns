import { BaseNode } from "@system-design-patterns/core";
import type {
  NodeResult,
  SimulationClock,
  SimulationEmitter,
  SimulationRequest,
} from "@system-design-patterns/core";
import type { BackendNode } from "./backend.js";

interface RateLimiterConfig {
  name: string;
  maxTokens: number;
  refillRate: number; // tokens per second
  backend: BackendNode;
}

/**
 * Token bucket rate limiter. Tokens refill at a steady rate, each
 * request consumes one token. Requests without tokens are rejected.
 * Allows bursts up to bucket capacity, then enforces steady-state rate.
 */
export class RateLimiterNode extends BaseNode {
  private tokens: number;
  private readonly maxTokens: number;
  private readonly refillRate: number;
  private lastRefillTime: number;
  private readonly backend: BackendNode;
  private accepted = 0;
  private rejected = 0;

  constructor(config: RateLimiterConfig, seed = 0, clock?: SimulationClock, realTime = false) {
    super(
      { name: config.name, role: "rate-limiter", initialState: "active", latencyMs: 5 },
      seed,
      clock,
      realTime,
    );
    this.maxTokens = config.maxTokens;
    this.tokens = config.maxTokens;
    this.refillRate = config.refillRate;
    this.lastRefillTime = this.clock.now();
    this.backend = config.backend;
  }

  protected async process(
    request: SimulationRequest,
    emitter: SimulationEmitter,
  ): Promise<NodeResult> {
    this.refillTokens();

    if (this.tokens >= 1) {
      this.tokens--;
      this.accepted++;

      if (this.getState() === "degraded") {
        this.setState("active", "tokens refilled — accepting requests", emitter);
      }

      emitter.emit({
        type: "processing",
        node: this.name,
        requestId: request.id,
        detail: `accepted (${Math.floor(this.tokens)}/${this.maxTokens} tokens)`,
      });
      this.emitBucketLevel(emitter);
      this.emitAcceptRatio(emitter);

      if (this.isPartitionedFrom(this.backend.name)) {
        emitter.emit({
          type: "error",
          node: this.name,
          message: `network partition between ${this.name} and ${this.backend.name}`,
          recoverable: true,
        });
        return {
          output: "partitioned",
          durationMs: 0,
          success: false,
          metrics: this.getMetrics(),
        };
      }

      emitter.emit({
        type: "request_flow",
        from: this.name,
        to: this.backend.name,
        requestId: request.id,
      });

      return this.backend.run(request, emitter);
    }

    this.rejected++;

    if (this.getState() !== "degraded") {
      this.setState("degraded", "bucket empty — throttling requests", emitter);
    }

    emitter.emit({
      type: "processing",
      node: this.name,
      requestId: request.id,
      detail: `rejected — bucket empty (${Math.floor(this.tokens)}/${this.maxTokens})`,
    });
    this.emitBucketLevel(emitter);
    emitter.emit({
      type: "error",
      node: this.name,
      message: "rate limit exceeded",
      recoverable: true,
    });
    this.emitAcceptRatio(emitter);

    return {
      output: "rate-limited",
      durationMs: 0,
      success: false,
      metrics: this.getMetrics(),
    };
  }

  private emitAcceptRatio(emitter: SimulationEmitter): void {
    const total = this.accepted + this.rejected;
    const ratio = total > 0 ? Math.round((this.accepted / total) * 100) / 100 : 1;
    emitter.emit({
      type: "metric",
      name: "accept_ratio",
      value: ratio,
      unit: "ratio",
      node: this.name,
    });
  }

  private emitBucketLevel(emitter: SimulationEmitter): void {
    const level =
      this.maxTokens > 0
        ? Math.round((this.tokens / this.maxTokens) * 100) / 100
        : 0;
    emitter.emit({
      type: "metric",
      name: "bucket_level",
      value: level,
      unit: "ratio",
      node: this.name,
    });
  }

  private refillTokens(): void {
    const now = this.clock.now();
    const elapsedSec = (now - this.lastRefillTime) / 1000;
    if (elapsedSec > 0) {
      const newTokens = elapsedSec * this.refillRate;
      this.tokens = Math.min(this.maxTokens, this.tokens + newTokens);
      this.lastRefillTime = now;
    }
  }

  getAccepted(): number {
    return this.accepted;
  }

  getRejected(): number {
    return this.rejected;
  }

  getBucketLevel(): number {
    return this.tokens;
  }
}
