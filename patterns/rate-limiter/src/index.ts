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
} from "@system-design-patterns/core";
import rawDataset from "./eval/scenarios.json" with { type: "json" };
import { metadata } from "./metadata.js";
import { BackendNode } from "./nodes/backend.js";
import { RateLimiterNode } from "./nodes/rate-limiter.js";

export { name, description, metadata } from "./metadata.js";

export const evalDataset: EvalDataset = parseDataset(rawDataset, "rate-limiter");

export function createSimulator(): PatternSimulator {
  return {
    async run(scenario, emitter, options) {
      const seed = scenario.seed ?? Date.now();
      const realTime = scenario.realTime ?? false;
      const clock = new SimulationClock();

      const maxTokens = Math.round(
        readNumberParam(scenario.patternParams, "maxTokens", 5, 1, 50),
      );
      const refillRate = readNumberParam(
        scenario.patternParams,
        "refillRate",
        3,
        1,
        50,
      );

      const backend = new BackendNode(
        { name: "backend", role: "service", latencyMs: 50 },
        seed + 1,
        clock,
        realTime,
      );
      const limiter = new RateLimiterNode(
        { name: "limiter", maxTokens, refillRate, backend },
        seed + 2,
        clock,
        realTime,
      );

      const nodes = [limiter, backend];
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
            to: "limiter",
            requestId: request.id,
          });

          const path = ["limiter"];
          const reqEmitter = createPathTrackingEmitter(ctx.emitter, path, request.id);

          const result = await limiter.run(request, reqEmitter);
          return { result, path };
        },
        emitPatternMetrics(_metrics, em) {
          const accepted = limiter.getAccepted();
          const rejected = limiter.getRejected();
          em.emit({ type: "metric", name: "total_accepted", value: accepted, unit: "count", node: "limiter" });
          em.emit({ type: "metric", name: "total_rejected", value: rejected, unit: "count", node: "limiter" });
          em.emit({
            type: "metric",
            name: "accept_ratio",
            value: accepted / Math.max(1, accepted + rejected),
            unit: "ratio",
            node: "limiter",
          });
        },
      });
    },
  };
}
