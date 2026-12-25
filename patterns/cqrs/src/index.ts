import type {
  EvalDataset,
  NodeResult,
  PatternSimulator,
  SimulationEmitter,
} from "@system-design-patterns/core";
import {
  SimulationRunner,
  SimulationClock,
  SeededRandom,
  applyFaultInjection,
  parseDataset,
  readBooleanParam,
  readNumberParam,
} from "@system-design-patterns/core";
import { CommandService } from "./nodes/command-service.js";
import { EventStoreNode } from "./nodes/event-store.js";
import { ProjectorNode } from "./nodes/projector.js";
import { ReadModelNode } from "./nodes/read-model.js";
import { QueryService } from "./nodes/query-service.js";
import rawDataset from "./eval/scenarios.json" with { type: "json" };

export { name, description, metadata } from "./metadata.js";

export const evalDataset: EvalDataset = parseDataset(rawDataset, "cqrs");

function partitionFailure(
  from: string,
  to: string,
  emitter: SimulationEmitter,
  durationMs: number,
): NodeResult {
  emitter.emit({
    type: "error",
    node: to,
    message: `network partition between ${from} and ${to}`,
    recoverable: true,
  });
  return {
    output: "network-partition",
    durationMs,
    success: false,
    metrics: { requestsHandled: 0, errorsCount: 1, avgLatencyMs: 0 },
  };
}

export function createSimulator(): PatternSimulator {
  return {
    async run(scenario, emitter, options) {
      const seed = scenario.seed ?? Date.now();
      const realTime = scenario.realTime ?? false;
      const clock = new SimulationClock();
      const writeRatioRandom = new SeededRandom(seed + 100);

      const writeRatio = readNumberParam(scenario.patternParams, "writeRatio", 0.5, 0.1, 0.9);
      const projectionLagMs = readNumberParam(scenario.patternParams, "projectionLagMs", 120, 0, 1000);
      const asyncProjection = readBooleanParam(scenario.patternParams, "asyncProjection", true);
      const rawInjectedProjectorLatency = scenario.failureInjection?.networkLatency?.["projector"];
      const effectiveProjectorLatency =
        typeof rawInjectedProjectorLatency === "number" && Number.isFinite(rawInjectedProjectorLatency)
          ? Math.max(0, rawInjectedProjectorLatency)
          : projectionLagMs;
      const useAsyncProjection = asyncProjection && effectiveProjectorLatency > 0;

      const commandService = new CommandService({ name: "command-svc", role: "command-handler", latencyMs: 150 }, seed + 1, clock, realTime);
      const eventStore = new EventStoreNode({ name: "event-store", role: "event-store", latencyMs: 100 }, seed + 2, clock, realTime);
      const projector = new ProjectorNode({ name: "projector", role: "projector", latencyMs: projectionLagMs }, seed + 3, clock, realTime);
      const readModel = new ReadModelNode({ name: "read-model", role: "read-model", latencyMs: 20 }, seed + 4, clock, realTime);
      const queryService = new QueryService({ name: "query-svc", role: "query-handler", latencyMs: 30 }, seed + 5, clock, realTime);

      const nodes = [commandService, eventStore, projector, readModel, queryService];
      applyFaultInjection(nodes, scenario);

      let writeCount = 0;
      let readCount = 0;
      let successfulReads = 0;
      let staleReads = 0;

      return SimulationRunner.run({
        scenario: { ...scenario, seed },
        emitter,
        clock,
        signal: options?.signal,
        arrivalMode: useAsyncProjection ? "open-loop" : "batch",
        nodes,
        async processRequest(request, ctx) {
          const isWrite = writeRatioRandom.chance(writeRatio);

          if (isWrite) {
            writeCount++;
            const req = { ...request, payload: `write-${writeCount}`, metadata: { type: "write" } };
            ctx.emitter.emit({ type: "request_flow", from: "client", to: "command-svc", requestId: request.id, label: "write" });
            const cmdResult = await commandService.run(req, ctx.emitter);

            if (!cmdResult.success) {
              return { result: cmdResult, path: ["command-svc"] };
            }

            if (commandService.isPartitionedFrom("event-store")) {
              return {
                result: partitionFailure("command-svc", "event-store", ctx.emitter, cmdResult.durationMs),
                path: ["command-svc"],
              };
            }

            ctx.emitter.emit({ type: "request_flow", from: "command-svc", to: "event-store", requestId: request.id });
            const storeResult = await eventStore.run(req, ctx.emitter);

            if (!storeResult.success) {
              return {
                result: { ...storeResult, durationMs: cmdResult.durationMs + storeResult.durationMs },
                path: ["command-svc", "event-store"],
              };
            }

            const appendedEvent = eventStore.consumeEventForRequest(req.id);

            if (useAsyncProjection) {
              ctx.clock.spawn(async () => {
                if (ctx.signal?.aborted) return;
                if (eventStore.isPartitionedFrom("projector")) {
                  partitionFailure("event-store", "projector", ctx.emitter, 0);
                  return;
                }
                ctx.emitter.emit({ type: "request_flow", from: "event-store", to: "projector", requestId: request.id });
                const projResult = await projector.run(req, ctx.emitter);
                if (!projResult.success || ctx.signal?.aborted) return;
                if (projector.isPartitionedFrom("read-model")) {
                  partitionFailure("projector", "read-model", ctx.emitter, 0);
                  return;
                }
                ctx.emitter.emit({ type: "request_flow", from: "projector", to: "read-model", requestId: request.id, label: "project" });
                if (appendedEvent) {
                  readModel.project(appendedEvent, clock.now(), ctx.emitter);
                }
              });

              return {
                result: { ...storeResult, durationMs: cmdResult.durationMs + storeResult.durationMs },
                path: ["command-svc", "event-store"],
              };
            }

            if (eventStore.isPartitionedFrom("projector")) {
              return {
                result: partitionFailure(
                  "event-store",
                  "projector",
                  ctx.emitter,
                  cmdResult.durationMs + storeResult.durationMs,
                ),
                path: ["command-svc", "event-store"],
              };
            }

            ctx.emitter.emit({ type: "request_flow", from: "event-store", to: "projector", requestId: request.id });
            const projResult = await projector.run(req, ctx.emitter);

            if (!projResult.success) {
              return {
                result: {
                  ...projResult,
                  durationMs: cmdResult.durationMs + storeResult.durationMs + projResult.durationMs,
                },
                path: ["command-svc", "event-store", "projector"],
              };
            }

            if (projector.isPartitionedFrom("read-model")) {
              return {
                result: partitionFailure(
                  "projector",
                  "read-model",
                  ctx.emitter,
                  cmdResult.durationMs + storeResult.durationMs + projResult.durationMs,
                ),
                path: ["command-svc", "event-store", "projector"],
              };
            }

            ctx.emitter.emit({ type: "request_flow", from: "projector", to: "read-model", requestId: request.id, label: "project" });
            if (appendedEvent) {
              readModel.project(appendedEvent, clock.now(), ctx.emitter);
            }

            return {
              result: {
                ...projResult,
                durationMs: cmdResult.durationMs + storeResult.durationMs + projResult.durationMs,
              },
              path: ["command-svc", "event-store", "projector", "read-model"],
            };
          } else {
            readCount++;
            const req = { ...request, payload: `read-${readCount}`, metadata: { type: "read" } };
            ctx.emitter.emit({ type: "request_flow", from: "client", to: "query-svc", requestId: request.id, label: "read" });
            const queryResult = await queryService.run(req, ctx.emitter);

            if (!queryResult.success) {
              return { result: queryResult, path: ["query-svc"] };
            }

            if (queryService.isPartitionedFrom("read-model")) {
              return {
                result: partitionFailure("query-svc", "read-model", ctx.emitter, queryResult.durationMs),
                path: ["query-svc"],
              };
            }

            ctx.emitter.emit({ type: "request_flow", from: "query-svc", to: "read-model", requestId: request.id });
            const readResult = await readModel.run(req, ctx.emitter);

            if (readResult.success) {
              successfulReads++;
              const latestWrittenSequence = eventStore.getLatestSequence();
              if (readModel.getLastProjectedSequence() < latestWrittenSequence) {
                staleReads++;
                ctx.emitter.emit({
                  type: "metric",
                  name: "stale_reads",
                  value: staleReads,
                  unit: "count",
                  node: "read-model",
                });
              }
            }

            return {
              result: { ...readResult, durationMs: queryResult.durationMs + readResult.durationMs },
              path: ["query-svc", "read-model"],
            };
          }
        },
        emitPatternMetrics(_metrics, em: SimulationEmitter) {
          em.emit({ type: "metric", name: "write_count", value: writeCount, unit: "count" });
          em.emit({ type: "metric", name: "read_count", value: readCount, unit: "count" });
          em.emit({ type: "metric", name: "write_ratio", value: writeCount / Math.max(1, writeCount + readCount), unit: "ratio" });
          em.emit({ type: "metric", name: "stale_reads", value: staleReads, unit: "count", node: "read-model" });
          em.emit({
            type: "metric",
            name: "stale_read_ratio",
            value: successfulReads > 0 ? staleReads / successfulReads : 0,
            unit: "ratio",
            node: "read-model",
          });
          em.emit({ type: "metric", name: "projection_lag_ms", value: readModel.getProjectionLagMs(), unit: "ms", node: "read-model" });
          em.emit({ type: "metric", name: "event_store_size", value: eventStore.getEventCount(), unit: "events", node: "event-store" });
        },
      });
    },
  };
}
