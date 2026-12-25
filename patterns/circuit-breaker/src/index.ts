import type {
  AggregateMetrics,
  EvalDataset,
  PatternSimulator,
  SimulationEmitter,
} from "@system-design-patterns/core";
import {
  SimulationRunner,
  SimulationClock,
  applyFaultInjection,
  createPathTrackingEmitter,
  parseDataset,
  readNumberParam,
} from "@system-design-patterns/core";
import rawDataset from "./eval/scenarios.json" with { type: "json" };
import { metadata } from "./metadata.js";
import { BackendNode } from "./nodes/backend.js";
import { CircuitBreakerNode } from "./nodes/circuit-breaker.js";

export { name, description, metadata } from "./metadata.js";

export const evalDataset: EvalDataset = parseDataset(rawDataset, "circuit-breaker");

export function createSimulator(): PatternSimulator {
  return {
    async run(scenario, emitter, options) {
      const seed = scenario.seed ?? Date.now();
      const realTime = scenario.realTime ?? false;
      const clock = new SimulationClock();

      const failureThreshold = Math.round(
        readNumberParam(scenario.patternParams, "failureThreshold", 3, 1, 10),
      );
      const cooldownMs = Math.round(
        readNumberParam(scenario.patternParams, "cooldownMs", 3000, 200, 15000),
      );
      const halfOpenMaxProbes = Math.round(
        readNumberParam(scenario.patternParams, "halfOpenMaxProbes", 1, 1, 5),
      );

      const backend = new BackendNode(
        { name: "backend", role: "service", latencyMs: 30 },
        seed + 1,
        clock,
        realTime,
      );
      const breaker = new CircuitBreakerNode(
        {
          name: "breaker",
          failureThreshold,
          cooldownMs,
          halfOpenMaxProbes,
          backend,
        },
        seed + 2,
        clock,
        realTime,
      );

      const nodes = [breaker, backend];
      applyFaultInjection(nodes, scenario);

      return SimulationRunner.run({
        scenario: { ...scenario, seed },
        emitter,
        clock,
        concurrency: metadata.defaultConcurrency,
        signal: options?.signal,
        nodes,
        async processRequest(request, ctx) {
          ctx.emitter.emit({
            type: "request_flow",
            from: "client",
            to: "breaker",
            requestId: request.id,
          });

          const path = ["breaker"];
          const reqEmitter = createPathTrackingEmitter(ctx.emitter, path, request.id);

          const result = await breaker.run(request, reqEmitter);
          return { result, path };
        },
        emitPatternMetrics(metrics: AggregateMetrics, em: SimulationEmitter) {
          if (metrics.totalRequests > 0) {
            em.emit({
              type: "metric",
              name: "fast_fail_ratio",
              value: breaker.getRejectedCount() / metrics.totalRequests,
              unit: "ratio",
              node: "breaker",
            });
          }
        },
      });
    },
  };
}
