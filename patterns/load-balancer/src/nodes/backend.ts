import { SimpleNode } from "@system-design-patterns/core";
import type { NodeResult, SimulationRequest } from "@system-design-patterns/core";

/**
 * Backend instance exposing active in-flight connection counts from BaseNode
 * for the least-connections algorithm.
 */
export class LBBackendNode extends SimpleNode {
  protected async handleRequest(request: SimulationRequest): Promise<NodeResult> {
    return {
      output: `processed-by-${this.name}-${request.id}`,
      durationMs: 0,
      success: true,
      metrics: this.getMetrics(),
    };
  }

  protected getProcessingDetail(request: SimulationRequest): string {
    return `handling ${request.id} (${this.getActiveRequests()} active)`;
  }

  getActiveConnections(): number {
    return this.getActiveRequests();
  }
}
