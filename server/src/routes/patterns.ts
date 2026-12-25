import { Router } from "express";
import { isPlainObject, validateScenarioConfig } from "@system-design-patterns/core";
import type {
  PatternMetadata,
  PatternModule,
  ScenarioBounds,
  ScenarioConfig,
} from "@system-design-patterns/core";
import { SSESimulationEmitter } from "../stream.js";

export type LoadedPattern = Pick<
  PatternModule,
  "name" | "description" | "createSimulator"
> &
  Partial<Pick<PatternModule, "metadata" | "evalDataset">>;

export interface RouteExecutionOptions {
  maxConcurrentRuns?: number;
  maxRunDurationMs?: number;
}

type ValidationResult =
  | { ok: true; scenario: ScenarioConfig }
  | { ok: false; error: string };

export const DEFAULT_MAX_CONCURRENT_RUNS = 32;
export const DEFAULT_MAX_RUN_DURATION_MS = 60_000;

export const SERVER_SCENARIO_BOUNDS: ScenarioBounds = {
  maxRequestCount: 1000,
  minRequestsPerSecond: 0.1,
  maxRequestsPerSecond: 500,
  maxConcurrency: 50,
  maxNetworkLatencyMs: 10_000,
};

/** Validate and normalize an incoming simulation scenario payload. */
export function validateScenario(raw: unknown): ValidationResult {
  const result = validateScenarioConfig(raw, SERVER_SCENARIO_BOUNDS);
  if (!result.ok) {
    return result;
  }
  return { ok: true, scenario: result.value };
}

function validatePatternNodeIds(
  scenario: ScenarioConfig,
  metadata?: PatternMetadata,
): string | null {
  const fi = scenario.failureInjection;
  if (!fi || !metadata || metadata.nodes.length === 0) {
    return null;
  }

  const knownNodes = new Set(metadata.nodes.map((node) => node.id));

  if (fi.nodeFailures) {
    for (const nodeId of Object.keys(fi.nodeFailures)) {
      if (!knownNodes.has(nodeId)) {
        return `Unknown node "${nodeId}" in failureInjection.nodeFailures`;
      }
    }
  }

  if (fi.networkLatency) {
    for (const nodeId of Object.keys(fi.networkLatency)) {
      if (!knownNodes.has(nodeId)) {
        return `Unknown node "${nodeId}" in failureInjection.networkLatency`;
      }
    }
  }

  if (fi.partitions) {
    for (const pair of fi.partitions) {
      for (const nodeId of pair) {
        if (!knownNodes.has(nodeId)) {
          return `Unknown node "${nodeId}" in failureInjection.partitions`;
        }
      }
    }
  }

  return null;
}

export function createPatternRoutes(
  patterns: Map<string, LoadedPattern>,
  activeControllers?: Set<AbortController>,
  options: RouteExecutionOptions = {},
): Router {
  const router = Router();
  const controllers = activeControllers ?? new Set<AbortController>();
  const maxConcurrentRuns =
    options.maxConcurrentRuns !== undefined &&
    Number.isInteger(options.maxConcurrentRuns) &&
    options.maxConcurrentRuns >= 1
      ? options.maxConcurrentRuns
      : DEFAULT_MAX_CONCURRENT_RUNS;
  const maxRunDurationMs =
    options.maxRunDurationMs !== undefined &&
    Number.isFinite(options.maxRunDurationMs) &&
    options.maxRunDurationMs > 0
      ? options.maxRunDurationMs
      : DEFAULT_MAX_RUN_DURATION_MS;

  router.get("/", (_req, res) => {
    const list = Array.from(patterns.values()).map((p) => ({
      name: p.name,
      description: p.description,
      ...(p.metadata ? { metadata: p.metadata } : {}),
    }));
    res.json(list);
  });

  router.post("/:name/run", async (req, res) => {
    const { name } = req.params;
    const pattern = name ? patterns.get(name) : undefined;

    if (!pattern) {
      res.status(404).json({ error: `Pattern "${name ?? ""}" not found` });
      return;
    }

    const body = isPlainObject(req.body) ? req.body : undefined;
    const validated = validateScenario(body?.["scenario"]);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const unknownNodeError = validatePatternNodeIds(
      validated.scenario,
      pattern.metadata,
    );
    if (unknownNodeError !== null) {
      res.status(400).json({ error: unknownNodeError });
      return;
    }

    if (controllers.size >= maxConcurrentRuns) {
      res
        .status(503)
        .json({ error: "Server busy: too many active simulations" });
      return;
    }

    const controller = new AbortController();
    controllers.add(controller);

    const runTimer = setTimeout(() => {
      controller.abort();
    }, maxRunDurationMs);
    if (typeof runTimer.unref === "function") {
      runTimer.unref();
    }

    const emitter = new SSESimulationEmitter(res, undefined, {
      onBackpressure: () => {
        controller.abort();
      },
    });

    const onDisconnect = () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    };
    const onAbort = () => {
      emitter.close();
    };
    req.on("aborted", onDisconnect);
    res.on("close", onDisconnect);
    controller.signal.addEventListener("abort", onAbort, { once: true });

    try {
      const simulator = pattern.createSimulator();
      await simulator.run(validated.scenario, emitter, {
        signal: controller.signal,
      });
    } catch (err) {
      if (!controller.signal.aborted) {
        const detail = err instanceof Error ? err.message : String(err);
        console.error(`Simulation error for pattern "${name}":`, detail);
        emitter.emit({
          type: "error",
          node: "system",
          message: "Simulation failed due to an internal error",
          recoverable: false,
        });
        emitter.emit({
          type: "done",
          totalDurationMs: 0,
          aggregateMetrics: {
            totalRequests: 0,
            successCount: 0,
            errorCount: 0,
            p50LatencyMs: 0,
            p99LatencyMs: 0,
            throughputRps: 0,
          },
        });
      }
    } finally {
      clearTimeout(runTimer);
      controllers.delete(controller);
      controller.signal.removeEventListener("abort", onAbort);
      req.off("aborted", onDisconnect);
      res.off("close", onDisconnect);
      emitter.close();
    }
  });

  return router;
}
