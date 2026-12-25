import dotenv from "dotenv";
import express from "express";
import type { Express, RequestHandler } from "express";
import cors from "cors";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PatternModule } from "@system-design-patterns/core";
import * as sagaPattern from "@system-design-patterns/saga";
import * as cqrsPattern from "@system-design-patterns/cqrs";
import * as loadBalancerPattern from "@system-design-patterns/load-balancer";
import * as pubSubPattern from "@system-design-patterns/pub-sub";
import * as circuitBreakerPattern from "@system-design-patterns/circuit-breaker";
import * as bulkheadPattern from "@system-design-patterns/bulkhead";
import * as rateLimiterPattern from "@system-design-patterns/rate-limiter";
import {
  DEFAULT_MAX_CONCURRENT_RUNS,
  DEFAULT_MAX_RUN_DURATION_MS,
  createPatternRoutes,
} from "./routes/patterns.js";
import type { LoadedPattern } from "./routes/patterns.js";
import { createEvalRoutes } from "./routes/evals.js";
import { requestLogger } from "./middleware/request-logger.js";
import { createRateLimiter } from "./middleware/rate-limiter.js";

/**
 * Load `.env` files from the current working directory and repository root
 * without overriding already-set process environment variables.
 */
export function loadEnv(
  cwd = process.cwd(),
  repoRoot = resolve(import.meta.dirname, "../.."),
): void {
  const candidates = [resolve(cwd, ".env"), resolve(repoRoot, ".env")];
  const seen = new Set<string>();
  for (const envPath of candidates) {
    if (seen.has(envPath)) continue;
    seen.add(envPath);
    dotenv.config({ path: envPath, override: false });
  }
}

loadEnv();

const PATTERN_MODULES: readonly PatternModule[] = [
  sagaPattern,
  cqrsPattern,
  loadBalancerPattern,
  pubSubPattern,
  circuitBreakerPattern,
  bulkheadPattern,
  rateLimiterPattern,
];

/** Build the pattern registry from statically imported workspace packages. */
export function loadPatterns(): Map<string, LoadedPattern> {
  return new Map<string, LoadedPattern>(
    PATTERN_MODULES.map((mod) => [mod.name, mod]),
  );
}

/** Parse and validate SERVER_PORT (default 3001; integer in 1..65535). */
export function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") {
    return 3001;
  }
  const port = Number(raw.trim());
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new RangeError(
      `Invalid SERVER_PORT "${raw}": must be an integer between 1 and 65535`,
    );
  }
  return port;
}

/** Abort all tracked in-flight request controllers (for graceful shutdown). */
export function abortActiveStreams(
  activeControllers: Set<AbortController>,
): number {
  const controllers = Array.from(activeControllers);
  activeControllers.clear();
  for (const controller of controllers) {
    controller.abort();
  }
  return controllers.length;
}

/** Validate and parse CORS origin configuration (single or comma-separated http/https origins). */
export function parseCorsOrigin(
  raw: string | undefined,
  allowWildcard = false,
): string | string[] {
  if (raw === undefined || raw.trim() === "") {
    return "http://localhost:3000";
  }

  const entries = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (entries.length === 0) {
    throw new RangeError(
      "Invalid FRONTEND_URL: must specify at least one valid http or https origin",
    );
  }

  const origins: string[] = [];
  for (const entry of entries) {
    if (entry === "*") {
      if (allowWildcard && entries.length === 1) {
        return "*";
      }
      throw new RangeError(
        'Invalid FRONTEND_URL: wildcard "*" origin is disallowed unless explicitly configured',
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(entry);
    } catch {
      throw new RangeError(
        `Invalid FRONTEND_URL "${entry}": must be a valid http or https origin`,
      );
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new RangeError(
        `Invalid FRONTEND_URL "${entry}": protocol must be http: or https:`,
      );
    }

    if (
      parsed.username !== "" ||
      parsed.password !== "" ||
      (parsed.pathname !== "" && parsed.pathname !== "/") ||
      parsed.search !== "" ||
      parsed.hash !== ""
    ) {
      throw new RangeError(
        `Invalid FRONTEND_URL "${entry}": must be a bare origin without credentials, path, query, or fragment`,
      );
    }

    if (!origins.includes(parsed.origin)) {
      origins.push(parsed.origin);
    }
  }

  return origins.length === 1 ? origins[0]! : origins;
}

export interface CreateAppOptions {
  frontendUrl?: string;
  allowWildcardCors?: boolean;
  rateLimitMiddleware?: RequestHandler;
  trustProxy?: boolean;
  activeControllers?: Set<AbortController>;
  maxConcurrentRuns?: number;
  maxRunDurationMs?: number;
}

/** Construct the Express application with routes, middleware, and error handling. */
export function createApp(
  patterns: Map<string, LoadedPattern>,
  options: CreateAppOptions = {},
): Express {
  const app = express();
  app.disable("x-powered-by");

  const corsOrigin = parseCorsOrigin(
    options.frontendUrl ?? process.env["FRONTEND_URL"],
    options.allowWildcardCors ?? false,
  );
  const limiter =
    options.rateLimitMiddleware ??
    createRateLimiter(
      options.trustProxy !== undefined ? { trustProxy: options.trustProxy } : {},
    );
  const activeControllers = options.activeControllers ?? new Set<AbortController>();
  const executionOptions = {
    maxConcurrentRuns: options.maxConcurrentRuns ?? DEFAULT_MAX_CONCURRENT_RUNS,
    maxRunDurationMs: options.maxRunDurationMs ?? DEFAULT_MAX_RUN_DURATION_MS,
  };

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    );
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; frame-ancestors 'none'",
    );
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.use(
    cors({
      origin: corsOrigin,
      methods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["Content-Type"],
      credentials: false,
    }),
  );
  app.use(express.json({ limit: "64kb" }));
  app.use(requestLogger);

  app.get("/api/health", (_req, res) => {
    if (patterns.size === 0) {
      res.status(503).json({ status: "degraded", patterns: 0 });
      return;
    }
    res.status(200).json({ status: "ok", patterns: patterns.size });
  });

  app.use(
    "/api/patterns",
    limiter,
    createPatternRoutes(patterns, activeControllers, executionOptions),
  );
  app.use(
    "/api/evals",
    limiter,
    createEvalRoutes(patterns, undefined, activeControllers, executionOptions),
  );

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  app.use(
    (
      err: Error & { status?: number; statusCode?: number; type?: string },
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      if (
        err.type === "entity.too.large" ||
        err.status === 413 ||
        err.statusCode === 413
      ) {
        res.status(413).json({ error: "Request payload too large" });
        return;
      }
      if (
        err instanceof SyntaxError &&
        (err.status === 400 || err.statusCode === 400)
      ) {
        res.status(400).json({ error: "Invalid JSON body" });
        return;
      }
      console.error("Unhandled error:", err.message);
      res.status(500).json({ error: "Internal server error" });
    },
  );

  return app;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const selfPath = fileURLToPath(import.meta.url);
  try {
    return realpathSync(resolve(entry)) === realpathSync(selfPath);
  } catch {
    return resolve(entry) === selfPath;
  }
}

function startServer(): void {
  const port = parsePort(process.env["SERVER_PORT"]);
  const patterns = loadPatterns();
  console.log(`Loaded ${patterns.size} patterns`);

  const activeControllers = new Set<AbortController>();
  const app = createApp(patterns, { activeControllers });
  const server = app.listen(port, () => {
    console.log(`Server listening on http://localhost:${port}`);
  });
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;

  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}, shutting down gracefully...`);

    const forceTimer = setTimeout(() => {
      console.error("Forced shutdown after timeout");
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    server.close((err) => {
      clearTimeout(forceTimer);
      if (err) {
        console.error("Error closing server:", err.message);
        process.exit(1);
      }
      process.exit(0);
    });
    abortActiveStreams(activeControllers);
    server.closeIdleConnections?.();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

if (isMainModule()) {
  startServer();
}
