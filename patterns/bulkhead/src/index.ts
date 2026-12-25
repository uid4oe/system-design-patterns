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
import { ServiceNode } from "./nodes/service.js";
import { PoolNode } from "./nodes/pool.js";
import { GatewayNode } from "./nodes/gateway.js";

export { name, description, metadata } from "./metadata.js";

const POOL_ROUTING_MODES = ["round-robin", "weighted-a"] as const;
const ROUND_ROBIN_SCHEDULE = ["service-a", "service-b", "service-c"] as const;
const WEIGHTED_A_SCHEDULE = [
  "service-a",
  "service-b",
  "service-a",
  "service-c",
  "service-a",
] as const;

export const evalDataset: EvalDataset = parseDataset(rawDataset, "bulkhead");

export function createSimulator(): PatternSimulator {
  return {
    async run(scenario, emitter, options) {
      const seed = scenario.seed ?? Date.now();
      const realTime = scenario.realTime ?? false;
      const clock = new SimulationClock();

      const maxConcurrency = Math.round(
        readNumberParam(scenario.patternParams, "maxConcurrency", 3, 1, 10),
      );
      const poolRouting = readStringParam(
        scenario.patternParams,
        "poolRouting",
        POOL_ROUTING_MODES,
        "round-robin",
      );

      const serviceA = new ServiceNode({ name: "service-a", role: "backend-service", latencyMs: 150 }, seed + 1, clock, realTime);
      const serviceB = new ServiceNode({ name: "service-b", role: "backend-service", latencyMs: 100 }, seed + 2, clock, realTime);
      const serviceC = new ServiceNode({ name: "service-c", role: "backend-service", latencyMs: 80 }, seed + 3, clock, realTime);

      const poolA = new PoolNode({ name: "pool-a", maxConcurrency, service: serviceA }, seed + 4, clock, realTime);
      const poolB = new PoolNode({ name: "pool-b", maxConcurrency, service: serviceB }, seed + 5, clock, realTime);
      const poolC = new PoolNode({ name: "pool-c", maxConcurrency, service: serviceC }, seed + 6, clock, realTime);

      const pools = new Map([["service-a", poolA], ["service-b", poolB], ["service-c", poolC]]);
      const gateway = new GatewayNode({ name: "gateway", pools }, seed + 7, clock, realTime);
      const nodes = [gateway, poolA, poolB, poolC, serviceA, serviceB, serviceC];

      applyFaultInjection(nodes, scenario);

      const schedule = poolRouting === "weighted-a" ? WEIGHTED_A_SCHEDULE : ROUND_ROBIN_SCHEDULE;

      return SimulationRunner.run({
        scenario: { ...scenario, seed },
        emitter,
        clock,
        concurrency: metadata.defaultConcurrency,
        arrivalMode: "open-loop",
        signal: options?.signal,
        nodes,
        async processRequest(request, ctx) {
          const rawIndex = request.metadata?.["index"];
          const index = typeof rawIndex === "number" ? rawIndex : 0;
          const targetService = schedule[index % schedule.length] ?? "service-a";
          const req = { ...request, metadata: { ...request.metadata, service: targetService } };

          ctx.emitter.emit({
            type: "request_flow",
            from: "client",
            to: "gateway",
            requestId: request.id,
            label: targetService,
          });

          const path = ["gateway"];
          const reqEmitter = createPathTrackingEmitter(ctx.emitter, path, request.id);

          const result = await gateway.run(req, reqEmitter);
          return { result, path };
        },
        emitPatternMetrics(_metrics, em) {
          em.emit({ type: "metric", name: "pool-a_accepted", value: poolA.getTotalAccepted(), unit: "count", node: "pool-a" });
          em.emit({ type: "metric", name: "pool-b_accepted", value: poolB.getTotalAccepted(), unit: "count", node: "pool-b" });
          em.emit({ type: "metric", name: "pool-c_accepted", value: poolC.getTotalAccepted(), unit: "count", node: "pool-c" });
          em.emit({ type: "metric", name: "pool-a_rejected", value: poolA.getTotalRejected(), unit: "count", node: "pool-a" });
          em.emit({ type: "metric", name: "pool-b_rejected", value: poolB.getTotalRejected(), unit: "count", node: "pool-b" });
          em.emit({ type: "metric", name: "pool-c_rejected", value: poolC.getTotalRejected(), unit: "count", node: "pool-c" });
        },
      });
    },
  };
}
