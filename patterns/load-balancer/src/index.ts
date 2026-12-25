import type {
  EvalDataset,
  PatternSimulator,
} from "@system-design-patterns/core";
import {
  SimulationRunner,
  SimulationClock,
  applyFaultInjection,
  createPathTrackingEmitter,
  parseDataset,
  readNumberParam,
  readStringParam,
} from "@system-design-patterns/core";
import rawDataset from "./eval/scenarios.json" with { type: "json" };
import { metadata } from "./metadata.js";
import { LBBackendNode } from "./nodes/backend.js";
import { LoadBalancerNode } from "./nodes/load-balancer.js";
import type { LBAlgorithm } from "./nodes/load-balancer.js";

export { name, description, metadata } from "./metadata.js";

const ALGORITHMS: readonly LBAlgorithm[] = [
  "round-robin",
  "least-connections",
  "consistent-hash",
];

export const evalDataset: EvalDataset = parseDataset(rawDataset, "load-balancer");

export function createSimulator(): PatternSimulator {
  return {
    async run(scenario, emitter, options) {
      const seed = scenario.seed ?? Date.now();
      const realTime = scenario.realTime ?? false;
      const clock = new SimulationClock();

      const algorithm = readStringParam(
        scenario.patternParams,
        "algorithm",
        ALGORITHMS,
        "round-robin",
      );
      const failureThreshold = Math.round(
        readNumberParam(scenario.patternParams, "failureThreshold", 3, 1, 10),
      );
      const recoveryCooldownMs = Math.round(
        readNumberParam(scenario.patternParams, "recoveryCooldownMs", 4000, 500, 20000),
      );

      const backends = [
        new LBBackendNode({ name: "backend-1", role: "backend-instance", initialState: "healthy", latencyMs: 100 }, seed + 1, clock, realTime),
        new LBBackendNode({ name: "backend-2", role: "backend-instance", initialState: "healthy", latencyMs: 100 }, seed + 2, clock, realTime),
        new LBBackendNode({ name: "backend-3", role: "backend-instance", initialState: "healthy", latencyMs: 100 }, seed + 3, clock, realTime),
        new LBBackendNode({ name: "backend-4", role: "backend-instance", initialState: "healthy", latencyMs: 100 }, seed + 4, clock, realTime),
      ];

      const lb = new LoadBalancerNode(
        {
          name: "lb",
          algorithm,
          backends,
          failureThreshold,
          recoveryCooldownMs,
        },
        seed + 5,
        clock,
        realTime,
      );

      const nodes = [lb, ...backends];
      applyFaultInjection(nodes, scenario);

      return SimulationRunner.run({
        scenario: { ...scenario, seed },
        emitter,
        clock,
        concurrency: metadata.defaultConcurrency,
        arrivalMode: "open-loop",
        signal: options?.signal,
        nodes,
        async processRequest(request, ctx) {
          ctx.emitter.emit({
            type: "request_flow",
            from: "client",
            to: "lb",
            requestId: request.id,
          });

          const path = ["lb"];
          const reqEmitter = createPathTrackingEmitter(ctx.emitter, path, request.id);

          const result = await lb.run(request, reqEmitter);
          return { result, path };
        },
        emitPatternMetrics(_metrics, em) {
          const counts = lb.getRequestCounts();
          const values = backends.map((b) => counts.get(b.name) ?? 0);
          if (values.length > 0) {
            const mean = values.reduce((a, b) => a + b, 0) / values.length;
            const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
            em.emit({
              type: "metric",
              name: "request_spread_stddev",
              value: Math.round(Math.sqrt(variance) * 100) / 100,
              unit: "requests",
              node: "lb",
            });
            for (const b of backends) {
              em.emit({
                type: "metric",
                name: `${b.name}_requests`,
                value: counts.get(b.name) ?? 0,
                unit: "count",
                node: b.name,
              });
            }
          }
        },
      });
    },
  };
}
