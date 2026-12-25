import { BaseNode } from "@system-design-patterns/core";
import type {
  NodeResult,
  SimulationClock,
  SimulationEmitter,
  SimulationRequest,
} from "@system-design-patterns/core";
import { BackendNode } from "./backend.js";

type BreakerState = "closed" | "open" | "half-open";

const VALID_BREAKER_STATES = new Set<string>(["closed", "open", "half-open"]);

function isBreakerState(s: string): s is BreakerState {
  return VALID_BREAKER_STATES.has(s);
}

interface CircuitBreakerConfig {
  name: string;
  failureThreshold: number;
  cooldownMs: number;
  halfOpenMaxProbes: number;
  backend: BackendNode;
}

export class CircuitBreakerNode extends BaseNode {
  private consecutiveFailures = 0;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly halfOpenMaxProbes: number;
  private openedAtMs = 0;
  private epoch = 0;
  private halfOpenProbesStarted = 0;
  private halfOpenSuccesses = 0;
  private readonly backend: BackendNode;
  private rejectedCount = 0;

  constructor(config: CircuitBreakerConfig, seed = 0, clock?: SimulationClock, realTime = false) {
    super(
      { name: config.name, role: "circuit-breaker", initialState: "closed", latencyMs: 0 },
      seed,
      clock,
      realTime,
    );
    this.failureThreshold = config.failureThreshold;
    this.cooldownMs = config.cooldownMs;
    this.halfOpenMaxProbes = config.halfOpenMaxProbes;
    this.backend = config.backend;
  }

  private getBreakerState(): BreakerState {
    if (!isBreakerState(this.state)) {
      throw new Error(
        `Invalid breaker state: "${this.state}". Expected one of: closed, open, half-open`,
      );
    }
    return this.state;
  }

  protected async process(
    request: SimulationRequest,
    emitter: SimulationEmitter,
  ): Promise<NodeResult> {
    if (this.getBreakerState() === "open") {
      const elapsed = this.clock.now() - this.openedAtMs;
      if (elapsed >= this.cooldownMs) {
        this.epoch++;
        this.halfOpenProbesStarted = 0;
        this.halfOpenSuccesses = 0;
        this.setState("half-open", `cooldown expired (${elapsed}ms)`, emitter);
      }
    }

    switch (this.getBreakerState()) {
      case "closed":
        return this.handleClosed(request, emitter);
      case "open":
        return this.handleOpen(request, emitter);
      case "half-open":
        return this.handleHalfOpen(request, emitter);
    }
  }

  private async callBackend(
    request: SimulationRequest,
    emitter: SimulationEmitter,
    label?: string,
  ): Promise<NodeResult> {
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
      ...(label ? { label } : {}),
    });

    return this.backend.run(request, emitter);
  }

  private async handleClosed(
    request: SimulationRequest,
    emitter: SimulationEmitter,
  ): Promise<NodeResult> {
    const startEpoch = this.epoch;

    emitter.emit({
      type: "processing",
      node: this.name,
      requestId: request.id,
      detail: "forwarding — circuit closed",
    });

    const result = await this.callBackend(request, emitter);

    // Ignore completions from requests that started before a state transition.
    if (this.getBreakerState() === "closed" && this.epoch === startEpoch) {
      if (!result.success) {
        this.consecutiveFailures++;
        if (this.consecutiveFailures >= this.failureThreshold) {
          this.epoch++;
          this.openedAtMs = this.clock.now();
          this.setState(
            "open",
            `error threshold exceeded (${this.consecutiveFailures}/${this.failureThreshold})`,
            emitter,
          );
          emitter.emit({
            type: "metric",
            name: "consecutive_failures",
            value: this.consecutiveFailures,
            unit: "count",
            node: this.name,
          });
        }
      } else {
        this.consecutiveFailures = 0;
      }
    }

    return result;
  }

  private handleOpen(
    request: SimulationRequest,
    emitter: SimulationEmitter,
  ): NodeResult {
    this.rejectedCount++;
    emitter.emit({
      type: "processing",
      node: this.name,
      requestId: request.id,
      detail: "rejecting — circuit open (fast-fail)",
    });
    emitter.emit({
      type: "metric",
      name: "fast_fail_count",
      value: this.rejectedCount,
      unit: "count",
      node: this.name,
    });

    return {
      output: "circuit-open-rejected",
      durationMs: 0,
      success: false,
      metrics: this.getMetrics(),
    };
  }

  private async handleHalfOpen(
    request: SimulationRequest,
    emitter: SimulationEmitter,
  ): Promise<NodeResult> {
    if (this.halfOpenProbesStarted >= this.halfOpenMaxProbes) {
      return this.handleOpen(request, emitter);
    }

    const probeEpoch = this.epoch;
    this.halfOpenProbesStarted++;

    emitter.emit({
      type: "processing",
      node: this.name,
      requestId: request.id,
      detail: `probing — half-open (probe ${this.halfOpenProbesStarted}/${this.halfOpenMaxProbes})`,
    });

    const result = await this.callBackend(request, emitter, "probe");

    if (this.getBreakerState() === "half-open" && this.epoch === probeEpoch) {
      if (result.success) {
        this.halfOpenSuccesses++;
        if (this.halfOpenSuccesses >= this.halfOpenMaxProbes) {
          this.epoch++;
          this.consecutiveFailures = 0;
          this.halfOpenProbesStarted = 0;
          this.halfOpenSuccesses = 0;
          this.setState("closed", "probe succeeded", emitter);
          emitter.emit({
            type: "metric",
            name: "recovery_detected",
            value: 1,
            unit: "boolean",
            node: this.name,
          });
        }
      } else {
        this.epoch++;
        this.openedAtMs = this.clock.now();
        this.halfOpenProbesStarted = 0;
        this.halfOpenSuccesses = 0;
        this.setState("open", "probe failed", emitter);
      }
    }

    return result;
  }

  getRejectedCount(): number {
    return this.rejectedCount;
  }

  getConsecutiveFailures(): number {
    return this.consecutiveFailures;
  }

  getOpenedAtMs(): number {
    return this.openedAtMs;
  }
}
