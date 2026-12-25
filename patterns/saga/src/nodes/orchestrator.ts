import { BaseNode } from "@system-design-patterns/core";
import type {
  NodeResult,
  SimulationRequest,
  SimulationEmitter,
  SimulationClock,
} from "@system-design-patterns/core";
import type { SagaService } from "./saga-service.js";

interface SagaStep {
  name: string;
  service: SagaService;
}

interface SagaOrchestratorConfig {
  name: string;
  steps: SagaStep[];
  compensationRetries?: number;
}

export class SagaOrchestrator extends BaseNode {
  private readonly steps: SagaStep[];
  private readonly compensationRetries: number;
  private sagaCompleted = 0;
  private sagaRolledBack = 0;
  private sagaCompensationFailed = 0;
  private compensationsExecuted = 0;
  private compensationFailures = 0;
  private totalCompensationMs = 0;
  private readonly requestPaths = new Map<string, string[]>();

  constructor(config: SagaOrchestratorConfig, seed = 0, clock?: SimulationClock, realTime = false) {
    super(
      { name: config.name, role: "saga-orchestrator", initialState: "idle", latencyMs: 0 },
      seed,
      clock,
      realTime,
    );
    this.steps = config.steps;
    const rawRetries = config.compensationRetries ?? 1;
    this.compensationRetries = Number.isFinite(rawRetries)
      ? Math.max(0, Math.min(3, Math.round(rawRetries)))
      : 1;
  }

  protected async process(
    request: SimulationRequest,
    emitter: SimulationEmitter,
  ): Promise<NodeResult> {
    const completedSteps: SagaStep[] = [];
    const path: string[] = [this.name];
    this.requestPaths.set(request.id, path);

    for (const step of this.steps) {
      this.setState(`executing-${step.name}`, `starting step: ${step.name}`, emitter);
      path.push(step.name);

      const result = await this.invokeStep(step, request, emitter);

      if (!result.success) {
        if (completedSteps.length === 0) {
          this.sagaRolledBack++;
          emitter.emit({
            type: "metric",
            name: "rollback_count",
            value: this.sagaRolledBack,
            unit: "count",
            node: this.name,
          });
          this.setState("rolled-back", `step ${step.name} failed with no steps to compensate`, emitter);
          this.setState("idle", "ready for next saga", emitter);

          return {
            output: `saga-rolled-back-at-${step.name}`,
            durationMs: 0,
            success: false,
            metrics: this.getMetrics(),
          };
        }

        this.setState("compensating", `step ${step.name} failed: ${result.output}`, emitter);

        const compensationStart = this.clock.now();
        const failedSteps = await this.compensate(completedSteps, request, emitter, path);
        this.totalCompensationMs += this.clock.now() - compensationStart;
        this.compensationsExecuted++;

        if (failedSteps.length > 0) {
          this.sagaCompensationFailed++;
          emitter.emit({
            type: "error",
            node: this.name,
            message: `compensation failed for step(s): ${failedSteps.join(", ")}`,
            recoverable: false,
          });
          emitter.emit({
            type: "metric",
            name: "compensation_failures",
            value: this.compensationFailures,
            unit: "count",
            node: this.name,
          });
          this.setState(
            "compensation-failed",
            `compensation failed for ${failedSteps.join(", ")}`,
            emitter,
          );
          this.setState("idle", "ready for next saga", emitter);

          return {
            output: `saga-compensation-failed-at-${step.name}`,
            durationMs: 0,
            success: false,
            metrics: this.getMetrics(),
          };
        }

        this.sagaRolledBack++;
        emitter.emit({
          type: "metric",
          name: "rollback_count",
          value: this.sagaRolledBack,
          unit: "count",
          node: this.name,
        });
        this.setState("rolled-back", `compensated ${completedSteps.length} steps`, emitter);
        this.setState("idle", "ready for next saga", emitter);

        return {
          output: `saga-rolled-back-at-${step.name}`,
          durationMs: 0,
          success: false,
          metrics: this.getMetrics(),
        };
      }

      completedSteps.push(step);
    }

    this.sagaCompleted++;
    this.setState("completed", "all steps succeeded", emitter);

    emitter.emit({
      type: "metric",
      name: "completion_count",
      value: this.sagaCompleted,
      unit: "count",
      node: this.name,
    });

    this.setState("idle", "ready for next saga", emitter);

    return {
      output: "saga-completed",
      durationMs: 0,
      success: true,
      metrics: this.getMetrics(),
    };
  }

  private async invokeStep(
    step: SagaStep,
    request: SimulationRequest,
    emitter: SimulationEmitter,
  ): Promise<NodeResult> {
    if (this.isPartitionedFrom(step.name)) {
      return this.partitionFailure(step.name, emitter);
    }

    emitter.emit({
      type: "request_flow",
      from: this.name,
      to: step.name,
      requestId: request.id,
    });

    return step.service.run(request, emitter);
  }

  private async compensate(
    completedSteps: SagaStep[],
    request: SimulationRequest,
    emitter: SimulationEmitter,
    path: string[],
  ): Promise<string[]> {
    const failedSteps: string[] = [];

    for (const step of [...completedSteps].reverse()) {
      this.setState(`compensating-${step.name}`, `compensating: ${step.name}`, emitter);
      path.push(step.name);

      let compensated = false;
      for (let attempt = 0; attempt <= this.compensationRetries; attempt++) {
        if (attempt > 0) {
          emitter.emit({
            type: "processing",
            node: this.name,
            requestId: request.id,
            detail: `retrying compensation for ${step.name} (attempt ${attempt + 1}/${this.compensationRetries + 1})`,
          });
        }

        const compResult = this.isPartitionedFrom(step.name)
          ? this.partitionFailure(step.name, emitter)
          : await this.invokeCompensation(step, request, emitter, attempt);

        if (compResult.success) {
          compensated = true;
          break;
        }
      }

      if (!compensated) {
        this.compensationFailures++;
        failedSteps.push(step.name);
        emitter.emit({
          type: "error",
          node: step.name,
          message: `compensation failed after ${this.compensationRetries + 1} attempt(s)`,
          recoverable: false,
        });
      }
    }

    return failedSteps;
  }

  private async invokeCompensation(
    step: SagaStep,
    request: SimulationRequest,
    emitter: SimulationEmitter,
    attempt: number,
  ): Promise<NodeResult> {
    emitter.emit({
      type: "request_flow",
      from: this.name,
      to: step.name,
      requestId: request.id,
      label: attempt === 0 ? "compensate" : "compensate-retry",
    });

    return step.service.compensate(request, emitter);
  }

  private partitionFailure(stepName: string, emitter: SimulationEmitter): NodeResult {
    emitter.emit({
      type: "error",
      node: stepName,
      message: `network partition between ${this.name} and ${stepName}`,
      recoverable: true,
    });
    return {
      output: "network-partition",
      durationMs: 0,
      success: false,
      metrics: this.getMetrics(),
    };
  }

  consumeRequestPath(requestId: string): string[] {
    const path = this.requestPaths.get(requestId);
    if (path) {
      this.requestPaths.delete(requestId);
      return path;
    }
    return [this.name];
  }

  getSagaCompleted(): number {
    return this.sagaCompleted;
  }

  getSagaRolledBack(): number {
    return this.sagaRolledBack;
  }

  getSagaCompensationFailed(): number {
    return this.sagaCompensationFailed;
  }

  getCompensationsExecuted(): number {
    return this.compensationsExecuted;
  }

  getCompensationFailures(): number {
    return this.compensationFailures;
  }

  getAvgCompensationMs(): number {
    return this.compensationsExecuted > 0
      ? this.totalCompensationMs / this.compensationsExecuted
      : 0;
  }
}
