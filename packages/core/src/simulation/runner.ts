import type { SimulationEmitter, AggregateMetrics } from "../stream/types.js";
import type { ScenarioConfig, RequestResult, SimulationResult } from "./types.js";
import type { BaseNode } from "../node/base-node.js";
import type { NodeResult, SimulationRequest } from "../node/types.js";
import { SeededRandom } from "./random.js";
import { SimulationClock, SimulationAbortedError } from "./clock.js";
import { MetricCollector } from "../eval/metrics.js";

export interface SimulationContext {
  seed: number;
  realTime: boolean;
  random: SeededRandom;
  clock: SimulationClock;
  collector: MetricCollector;
  emitter: SimulationEmitter;
  scenario: ScenarioConfig;
  signal?: AbortSignal;
}

/**
 * Handles simulation lifecycle: input validation, request pacing, concurrent
 * discrete-event scheduling, metric snapshots, cancellation, and finalization.
 */
export class SimulationRunner {
  static async run(params: {
    scenario: ScenarioConfig;
    emitter: SimulationEmitter;
    nodes: BaseNode[];
    /** Pass the same clock used by nodes to keep virtual time synchronized. */
    clock?: SimulationClock;
    /** Number of requests to fire concurrently per batch. Default 1 (sequential). */
    concurrency?: number;
    /**
     * Request arrival scheduling mode:
     * - "batch" (default): fires batches of `concurrency` requests concurrently.
     * - "open-loop": launches requests on inter-arrival intervals (1000/rps) so
     *   slow downstream calls naturally overlap with subsequent arrivals.
     */
    arrivalMode?: "batch" | "open-loop";
    /** Optional abort signal to cancel an in-flight simulation cleanly. */
    signal?: AbortSignal;
    processRequest: (
      request: SimulationRequest,
      ctx: SimulationContext,
    ) => Promise<{ result: NodeResult; path: string[] }>;
    emitPatternMetrics?: (
      metrics: AggregateMetrics,
      emitter: SimulationEmitter,
    ) => void;
  }): Promise<{ result: SimulationResult; metrics: AggregateMetrics }> {
    const {
      scenario,
      emitter,
      nodes,
      processRequest,
      emitPatternMetrics,
      signal,
      arrivalMode = "batch",
    } = params;

    if (!Number.isFinite(scenario.requestCount) || scenario.requestCount < 0) {
      throw new RangeError(`Invalid requestCount: ${scenario.requestCount}`);
    }
    if (!Number.isFinite(scenario.requestsPerSecond) || scenario.requestsPerSecond <= 0) {
      throw new RangeError(`Invalid requestsPerSecond: ${scenario.requestsPerSecond}`);
    }

    const requestCount = Math.floor(scenario.requestCount);
    const rawConcurrency = scenario.concurrency ?? params.concurrency ?? 1;
    const concurrency = Number.isFinite(rawConcurrency)
      ? Math.max(1, Math.floor(rawConcurrency))
      : 1;

    const intervalMs = 1000 / scenario.requestsPerSecond;
    const maxBatchFactor =
      arrivalMode === "open-loop" || concurrency <= 1
        ? 1
        : Math.min(concurrency, Math.max(1, requestCount));
    if (!Number.isFinite(intervalMs) || !Number.isFinite(intervalMs * maxBatchFactor * 1.2)) {
      throw new RangeError(
        `Invalid requestsPerSecond: ${scenario.requestsPerSecond} (produces non-finite interval)`,
      );
    }

    const seed = scenario.seed ?? Date.now();
    const realTime = scenario.realTime ?? false;
    const random = new SeededRandom(seed);
    const clock = params.clock ?? new SimulationClock();
    const collector = new MetricCollector();
    const requestResults: RequestResult[] = [];
    let aborted = false;

    const ctx: SimulationContext = {
      seed,
      realTime,
      random,
      clock,
      collector,
      emitter,
      scenario,
      signal,
    };

    for (const node of nodes) {
      node.emitStart(emitter);
    }

    collector.start(clock.now());
    const startTime = clock.now();

    try {
      await clock.runScheduled(async () => {
        if (arrivalMode === "open-loop") {
          const inFlight: Promise<void>[] = [];
          const snapshotStride = Math.max(1, Math.min(concurrency, 4));
          let completed = 0;

          try {
            for (let i = 0; i < requestCount; i++) {
              if (signal?.aborted) {
                throw new SimulationAbortedError();
              }
              if (i > 0) {
                const jitter = random.between(0.8, 1.2);
                await clock.delay(Math.round(intervalMs * jitter), realTime, signal);
              }
              const request = makeRequest(i);
              const task = processOne(request, ctx, processRequest, emitter)
                .then(({ result, path }) => {
                  if (signal?.aborted) return;
                  recordResult(collector, requestResults, request.id, result, path);
                  completed++;
                  if (completed % snapshotStride === 0 || completed === requestCount) {
                    collector.emitSnapshot(emitter, clock.now());
                  }
                })
                .catch((err) => {
                  if (!(err instanceof SimulationAbortedError)) {
                    throw err;
                  }
                });
              inFlight.push(task);
            }

            await Promise.all(inFlight);
          } finally {
            await Promise.allSettled(inFlight);
          }
        } else if (concurrency <= 1) {
          for (let i = 0; i < requestCount; i++) {
            if (signal?.aborted) {
              throw new SimulationAbortedError();
            }
            const request = makeRequest(i);

            if (i > 0) {
              const jitter = random.between(0.8, 1.2);
              await clock.delay(Math.round(intervalMs * jitter), realTime, signal);
            }

            const { result, path } = await processOne(request, ctx, processRequest, emitter);
            recordResult(collector, requestResults, request.id, result, path);
            collector.emitSnapshot(emitter, clock.now());
          }
        } else {
          let reqIndex = 0;
          let batchNum = 0;
          let prevBatchSize = concurrency;

          while (reqIndex < requestCount) {
            if (signal?.aborted) {
              throw new SimulationAbortedError();
            }
            const batchSize = Math.min(concurrency, requestCount - reqIndex);
            const batch: SimulationRequest[] = [];

            for (let j = 0; j < batchSize; j++) {
              batch.push(makeRequest(reqIndex + j));
            }

            if (batchNum > 0) {
              const jitter = random.between(0.8, 1.2);
              await clock.delay(Math.round(intervalMs * prevBatchSize * jitter), realTime, signal);
            }

            const batchResults = await Promise.all(
              batch.map((request) => processOne(request, ctx, processRequest, emitter)),
            );

            for (let j = 0; j < batchResults.length; j++) {
              const br = batchResults[j];
              const req = batch[j];
              if (br && req) {
                recordResult(collector, requestResults, req.id, br.result, br.path);
              }
            }

            collector.emitSnapshot(emitter, clock.now());
            prevBatchSize = batchSize;
            reqIndex += batchSize;
            batchNum++;
          }
        }
      }, signal);
    } catch (err) {
      if (err instanceof SimulationAbortedError) {
        aborted = true;
      } else {
        throw err;
      }
    }

    collector.stop(clock.now());
    const totalDurationMs = Math.max(0, clock.now() - startTime);
    const metrics = collector.getAggregateMetrics();

    if (!aborted) {
      emitter.emit({
        type: "metric",
        name: "error_rate",
        value: metrics.totalRequests > 0 ? metrics.errorCount / metrics.totalRequests : 0,
        unit: "ratio",
      });

      emitPatternMetrics?.(metrics, emitter);

      for (const node of nodes) {
        node.emitEnd(emitter, totalDurationMs);
      }

      emitter.emit({ type: "done", totalDurationMs, aggregateMetrics: metrics });
    }

    return {
      result: {
        totalDurationMs,
        requestResults,
        seed,
        ...(aborted ? { aborted: true } : {}),
      },
      metrics,
    };
  }
}

function makeRequest(index: number): SimulationRequest {
  return {
    id: `req-${index + 1}`,
    payload: `request-${index + 1}`,
    metadata: { index },
  };
}

async function processOne(
  request: SimulationRequest,
  ctx: SimulationContext,
  processRequest: (req: SimulationRequest, ctx: SimulationContext) => Promise<{ result: NodeResult; path: string[] }>,
  emitter: SimulationEmitter,
): Promise<{ result: NodeResult; path: string[] }> {
  try {
    return await processRequest(request, ctx);
  } catch (err) {
    if (err instanceof SimulationAbortedError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : String(err);
    emitter.emit({ type: "error", node: "system", message, recoverable: false });
    return {
      result: {
        output: "error",
        durationMs: 0,
        success: false,
        metrics: { requestsHandled: 0, errorsCount: 1, avgLatencyMs: 0 },
      },
      path: [],
    };
  }
}

function recordResult(
  collector: MetricCollector,
  results: RequestResult[],
  requestId: string,
  result: NodeResult,
  path: string[],
): void {
  collector.recordLatency(result.durationMs);
  if (result.success) {
    collector.recordSuccess();
  } else {
    collector.recordError();
  }
  results.push({
    requestId,
    success: result.success,
    latencyMs: result.durationMs,
    path,
    error: result.success ? undefined : result.output,
  });
}
