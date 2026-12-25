import { Router } from "express";
import { dirname, relative, resolve, sep } from "node:path";
import { existsSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  SimulationAbortedError,
  isPlainObject,
  runEval,
} from "@system-design-patterns/core";
import type { EvalDataset } from "@system-design-patterns/core";
import { loadDataset } from "@system-design-patterns/core/node";
import {
  DEFAULT_MAX_CONCURRENT_RUNS,
  DEFAULT_MAX_RUN_DURATION_MS,
  SERVER_SCENARIO_BOUNDS,
} from "./patterns.js";
import type { LoadedPattern, RouteExecutionOptions } from "./patterns.js";

const MAX_DATASET_FILE_BYTES = 256 * 1024;

function computeRepoRoot(): string {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  const rawRoot = resolve(currentDir, "../../..");
  try {
    return realpathSync(rawRoot);
  } catch {
    return rawRoot;
  }
}

const DEFAULT_REPO_ROOT = computeRepoRoot();

function withTrailingSep(dir: string): string {
  return dir.endsWith(sep) ? dir : `${dir}${sep}`;
}

type PathResolution =
  | { ok: true; path: string; label: string }
  | { ok: false; status: 400 | 404; error: string };

function resolveConfinedDatasetPath(
  repoRoot: string,
  patternsRoot: string,
  rawPath: unknown,
): PathResolution {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0 || rawPath.includes("\0")) {
    return {
      ok: false,
      status: 400,
      error: "Invalid datasetPath: must be a non-empty string inside patterns/",
    };
  }

  const patternsPrefix = withTrailingSep(patternsRoot);
  const candidate = resolve(repoRoot, rawPath);

  if (!candidate.startsWith(patternsPrefix)) {
    return {
      ok: false,
      status: 400,
      error: "Invalid datasetPath: path must stay within patterns/",
    };
  }

  if (!candidate.toLowerCase().endsWith(".json")) {
    return {
      ok: false,
      status: 400,
      error: "Invalid datasetPath: must reference a .json file inside patterns/",
    };
  }

  if (!existsSync(candidate)) {
    return {
      ok: false,
      status: 404,
      error: "Eval dataset not found",
    };
  }

  let realPatternsRoot = patternsRoot;
  let realCandidate = candidate;
  try {
    realPatternsRoot = realpathSync(patternsRoot);
    realCandidate = realpathSync(candidate);
  } catch {
    return {
      ok: false,
      status: 404,
      error: "Eval dataset not found",
    };
  }

  if (!realCandidate.startsWith(withTrailingSep(realPatternsRoot))) {
    return {
      ok: false,
      status: 400,
      error: "Invalid datasetPath: path must stay within patterns/",
    };
  }

  if (!realCandidate.toLowerCase().endsWith(".json")) {
    return {
      ok: false,
      status: 400,
      error: "Invalid datasetPath: must reference a .json file inside patterns/",
    };
  }

  let stat;
  try {
    stat = statSync(realCandidate);
  } catch {
    return {
      ok: false,
      status: 404,
      error: "Eval dataset not found",
    };
  }

  if (!stat.isFile()) {
    return {
      ok: false,
      status: 400,
      error: "Invalid datasetPath: must reference a regular .json file",
    };
  }

  if (stat.size > MAX_DATASET_FILE_BYTES) {
    return {
      ok: false,
      status: 400,
      error: `Invalid datasetPath: dataset file exceeds maximum size (${MAX_DATASET_FILE_BYTES} bytes)`,
    };
  }

  const relInsidePatterns = relative(realPatternsRoot, realCandidate);
  return {
    ok: true,
    path: realCandidate,
    label: relInsidePatterns ? `patterns/${relInsidePatterns}` : "patterns",
  };
}

function isNotFoundError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "ENOENT"
  );
}

export function createEvalRoutes(
  patterns: Map<string, LoadedPattern>,
  repoRoot = DEFAULT_REPO_ROOT,
  activeControllers?: Set<AbortController>,
  options: RouteExecutionOptions = {},
): Router {
  const router = Router();
  const patternsRoot = resolve(repoRoot, "patterns");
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

  router.post("/:name/run", async (req, res) => {
    const { name } = req.params;
    const pattern = name ? patterns.get(name) : undefined;

    if (!pattern) {
      res.status(404).json({ error: `Pattern "${name ?? ""}" not found` });
      return;
    }

    if (controllers.size >= maxConcurrentRuns) {
      res
        .status(503)
        .json({ error: "Server busy: too many active evaluations" });
      return;
    }

    const body = isPlainObject(req.body) ? req.body : undefined;
    const rawDatasetPath = body?.["datasetPath"];

    let dataset: EvalDataset;

    if (rawDatasetPath !== undefined) {
      const resolved = resolveConfinedDatasetPath(repoRoot, patternsRoot, rawDatasetPath);
      if (!resolved.ok) {
        res.status(resolved.status).json({ error: resolved.error });
        return;
      }
      try {
        dataset = loadDataset(resolved.path, {
          bounds: SERVER_SCENARIO_BOUNDS,
          sourceLabel: resolved.label,
        });
      } catch (err) {
        if (isNotFoundError(err)) {
          res.status(404).json({ error: "Eval dataset not found" });
          return;
        }
        const isInvalidDataset =
          err instanceof Error &&
          (err.message.startsWith("Invalid dataset") ||
            err.message.startsWith("Invalid scenario") ||
            err.message.startsWith("Invalid criteria"));
        res.status(400).json({
          error: isInvalidDataset
            ? err.message
            : `Failed to load eval dataset "${resolved.label}"`,
        });
        return;
      }
    } else if (pattern.evalDataset) {
      dataset = pattern.evalDataset;
    } else {
      const fallbackRelPath = resolve(patternsRoot, name, "src/eval/scenarios.json");
      const resolved = resolveConfinedDatasetPath(repoRoot, patternsRoot, fallbackRelPath);
      if (!resolved.ok) {
        res.status(resolved.status).json({ error: resolved.error });
        return;
      }
      try {
        dataset = loadDataset(resolved.path, {
          bounds: SERVER_SCENARIO_BOUNDS,
          sourceLabel: resolved.label,
        });
      } catch (err) {
        if (isNotFoundError(err)) {
          res.status(404).json({ error: "Eval dataset not found" });
          return;
        }
        res.status(500).json({ error: `Failed to load eval dataset "${resolved.label}"` });
        return;
      }
    }

    if (res.destroyed || res.writableEnded) {
      return;
    }

    let timedOut = false;
    const controller = new AbortController();
    controllers.add(controller);

    const runTimer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, maxRunDurationMs);
    if (typeof runTimer.unref === "function") {
      runTimer.unref();
    }

    const onDisconnect = () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    };
    req.on("aborted", onDisconnect);
    res.on("close", onDisconnect);

    try {
      const result = await runEval({
        simulator: pattern.createSimulator(),
        dataset,
        signal: controller.signal,
      });
      if (!res.writableEnded && !res.destroyed) {
        res.json(result);
      }
    } catch (err) {
      if (controller.signal.aborted) {
        if (!res.writableEnded && !res.destroyed) {
          if (!res.headersSent) {
            if (timedOut) {
              res.status(504).json({ error: "Evaluation timed out" });
            } else {
              res.status(503).json({ error: "Server shutting down" });
            }
          } else {
            res.end();
          }
        }
        return;
      }
      if (!res.writableEnded && !res.destroyed) {
        if (err instanceof SimulationAbortedError) {
          res.status(500).json({ error: "Eval aborted" });
          return;
        }
        const detail = err instanceof Error ? err.message : String(err);
        console.error(`Eval error for pattern "${name}":`, detail);
        res.status(500).json({ error: "Internal server error" });
      }
    } finally {
      clearTimeout(runTimer);
      controllers.delete(controller);
      req.off("aborted", onDisconnect);
      res.off("close", onDisconnect);
    }
  });

  return router;
}
