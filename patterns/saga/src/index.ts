import type {
  EvalDataset,
  PatternSimulator,
} from "@system-design-patterns/core";
import {
  SimulationRunner,
  SimulationClock,
  applyFaultInjection,
  parseDataset,
  readNumberParam,
} from "@system-design-patterns/core";
import {
  OrderService,
  PaymentService,
  InventoryService,
  ShippingService,
} from "./nodes/saga-service.js";
import { SagaOrchestrator } from "./nodes/orchestrator.js";
import rawDataset from "./eval/scenarios.json" with { type: "json" };

export { name, description, metadata } from "./metadata.js";

export const evalDataset: EvalDataset = parseDataset(rawDataset, "saga");

export function createSimulator(): PatternSimulator {
  return {
    async run(scenario, emitter, options) {
      const seed = scenario.seed ?? Date.now();
      const realTime = scenario.realTime ?? false;
      const clock = new SimulationClock();

      const compensationRetries = Math.round(
        readNumberParam(scenario.patternParams, "compensationRetries", 1, 0, 3),
      );
      const stepLatencyMs = readNumberParam(
        scenario.patternParams,
        "stepLatencyMs",
        80,
        10,
        500,
      );

      const order = new OrderService({ name: "order", role: "service", latencyMs: stepLatencyMs }, seed + 1, clock, realTime);
      const payment = new PaymentService({ name: "payment", role: "service", latencyMs: stepLatencyMs }, seed + 2, clock, realTime);
      const inventory = new InventoryService({ name: "inventory", role: "service", latencyMs: stepLatencyMs }, seed + 3, clock, realTime);
      const shipping = new ShippingService({ name: "shipping", role: "service", latencyMs: stepLatencyMs }, seed + 4, clock, realTime);

      const orchestrator = new SagaOrchestrator(
        {
          name: "orchestrator",
          compensationRetries,
          steps: [
            { name: "order", service: order },
            { name: "payment", service: payment },
            { name: "inventory", service: inventory },
            { name: "shipping", service: shipping },
          ],
        },
        seed + 5,
        clock,
        realTime,
      );

      const nodes = [orchestrator, order, payment, inventory, shipping];
      applyFaultInjection(nodes, scenario);

      return SimulationRunner.run({
        scenario: { ...scenario, seed },
        emitter,
        clock,
        signal: options?.signal,
        nodes,
        async processRequest(request, ctx) {
          ctx.emitter.emit({ type: "request_flow", from: "client", to: "orchestrator", requestId: request.id });
          const result = await orchestrator.run(request, ctx.emitter);
          return {
            result,
            path: orchestrator.consumeRequestPath(request.id),
          };
        },
        emitPatternMetrics(_metrics, em) {
          const completed = orchestrator.getSagaCompleted();
          const rolledBack = orchestrator.getSagaRolledBack();
          const compFailed = orchestrator.getSagaCompensationFailed();
          const total = completed + rolledBack + compFailed;
          if (total > 0) {
            em.emit({ type: "metric", name: "completion_rate", value: completed / total, unit: "ratio", node: "orchestrator" });
            em.emit({ type: "metric", name: "rollback_rate", value: rolledBack / total, unit: "ratio", node: "orchestrator" });
          }
          em.emit({
            type: "metric",
            name: "compensation_failures",
            value: orchestrator.getCompensationFailures(),
            unit: "count",
            node: "orchestrator",
          });
          if (orchestrator.getCompensationsExecuted() > 0) {
            em.emit({
              type: "metric",
              name: "avg_compensation_time_ms",
              value: orchestrator.getAvgCompensationMs(),
              unit: "ms",
              node: "orchestrator",
            });
          }
        },
      });
    },
  };
}
