import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { abortActiveStreams, loadPatterns } from "../index.js";
import { createEvalRoutes } from "../routes/evals.js";
import type { LoadedPattern } from "../routes/patterns.js";

const ALL_PATTERN_NAMES = [
  "saga",
  "cqrs",
  "load-balancer",
  "pub-sub",
  "circuit-breaker",
  "bulkhead",
  "rate-limiter",
] as const;

function createTestApp(
  patterns: Map<string, LoadedPattern>,
  repoRoot?: string,
  activeControllers?: Set<AbortController>,
) {
  const app = express();
  app.use(express.json());
  app.use("/api/evals", createEvalRoutes(patterns, repoRoot, activeControllers));
  return app;
}

function createRealPatterns(includeDataset = true): Map<string, LoadedPattern> {
  const loaded = loadPatterns();
  if (includeDataset) {
    return loaded;
  }
  const withoutDatasets = new Map<string, LoadedPattern>();
  for (const [key, pattern] of loaded.entries()) {
    withoutDatasets.set(key, {
      name: pattern.name,
      description: pattern.description,
      createSimulator: pattern.createSimulator,
      ...(pattern.metadata ? { metadata: pattern.metadata } : {}),
    });
  }
  return withoutDatasets;
}

describe("Eval routes", () => {
  it("runs eval using pattern.evalDataset directly and passes across all 7 patterns", async () => {
    const app = createTestApp(createRealPatterns(true));

    for (const patternName of ALL_PATTERN_NAMES) {
      const res = await request(app)
        .post(`/api/evals/${patternName}/run`)
        .send({});

      expect(res.status).toBe(200);
      expect(res.body.overallPassed).toBe(true);
      expect(res.body.overallScore).toBe(1);
    }
  });

  it("resolves fallback dataset independently of process.cwd()", async () => {
    const originalCwd = process.cwd();
    const tempDir = mkdtempSync(join(tmpdir(), "sdp-cwd-test-"));
    try {
      process.chdir(tempDir);
      const app = createTestApp(createRealPatterns(false));

      const res = await request(app)
        .post("/api/evals/saga/run")
        .send({});

      expect(res.status).toBe(200);
      expect(res.body.overallPassed).toBe(true);
    } finally {
      process.chdir(originalCwd);
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("accepts a confined datasetPath inside patterns/", async () => {
    const app = createTestApp(createRealPatterns(false));

    const res = await request(app)
      .post("/api/evals/saga/run")
      .send({ datasetPath: "patterns/saga/src/eval/scenarios.json" });

    expect(res.status).toBe(200);
    expect(res.body.datasetName).toBe("saga-eval");
    expect(res.body.overallPassed).toBe(true);
  });

  it("rejects path traversal and non-string datasetPath values with 400", async () => {
    const app = createTestApp(createRealPatterns(true));

    const maliciousInputs: unknown[] = [
      "../../etc/passwd",
      "/etc/passwd",
      "patterns/../package.json",
      "patterns/../../etc/hosts",
      "patterns-evil/scenarios.json",
      "",
      "   ",
      "patterns/saga/src/eval/scenarios.json\0.txt",
      123,
      ["patterns/saga/src/eval/scenarios.json"],
      { path: "patterns/saga/src/eval/scenarios.json" },
    ];

    for (const datasetPath of maliciousInputs) {
      const res = await request(app)
        .post("/api/evals/saga/run")
        .send({ datasetPath });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/Invalid datasetPath/);
    }
  });

  it("rejects symlink escaping patterns/ with 400", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "sdp-symlink-test-"));
    try {
      const patternsDir = join(tempRoot, "patterns", "saga", "src", "eval");
      mkdirSync(patternsDir, { recursive: true });
      const outsideFile = join(tempRoot, "secret.json");
      writeFileSync(outsideFile, JSON.stringify({ name: "leak", scenarios: [] }));
      const linkPath = join(patternsDir, "escape.json");
      symlinkSync(outsideFile, linkPath);

      const app = createTestApp(createRealPatterns(false), tempRoot);
      const res = await request(app)
        .post("/api/evals/saga/run")
        .send({ datasetPath: "patterns/saga/src/eval/escape.json" });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/Invalid datasetPath/);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("returns 404 for unknown pattern or missing dataset inside patterns/", async () => {
    const app = createTestApp(createRealPatterns(false));

    const unknownRes = await request(app)
      .post("/api/evals/nonexistent/run")
      .send({});
    expect(unknownRes.status).toBe(404);

    const missingFileRes = await request(app)
      .post("/api/evals/saga/run")
      .send({ datasetPath: "patterns/saga/src/eval/does-not-exist.json" });
    expect(missingFileRes.status).toBe(404);
  });

  it("does not leak absolute filesystem paths on invalid confined dataset errors", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "sdp-path-redact-"));
    try {
      const patternsDir = join(tempRoot, "patterns", "saga");
      mkdirSync(patternsDir, { recursive: true });
      writeFileSync(join(patternsDir, "package.json"), JSON.stringify({ name: "not-a-dataset" }));

      const app = createTestApp(createRealPatterns(false), tempRoot);

      const invalidJsonRes = await request(app)
        .post("/api/evals/saga/run")
        .send({ datasetPath: "patterns/saga/package.json" });
      expect(invalidJsonRes.status).toBe(400);
      expect(invalidJsonRes.body.error).not.toContain(tempRoot);

      const dirRes = await request(app)
        .post("/api/evals/saga/run")
        .send({ datasetPath: "patterns/saga" });
      expect(dirRes.status).toBe(400);
      expect(dirRes.body.error).not.toContain(tempRoot);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("creates a fresh simulator instance on every eval run", async () => {
    let createdCount = 0;
    const baseSaga = loadPatterns().get("saga");
    expect(baseSaga).toBeDefined();

    const tracked: LoadedPattern = {
      name: baseSaga!.name,
      description: baseSaga!.description,
      evalDataset: baseSaga!.evalDataset,
      createSimulator: () => {
        createdCount++;
        return baseSaga!.createSimulator();
      },
    };
    const app = createTestApp(new Map([["saga", tracked]]));

    const res1 = await request(app).post("/api/evals/saga/run").send({});
    const res2 = await request(app).post("/api/evals/saga/run").send({});

    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);
    expect(createdCount).toBe(2);
  });

  it("aborts in-flight eval when client disconnects mid-request and creates fresh simulator per run", async () => {
    let createdCount = 0;
    let observedSignal: AbortSignal | undefined;
    let resolveStarted!: () => void;
    const started = new Promise<void>((r) => {
      resolveStarted = r;
    });
    let resolveAborted!: () => void;
    const aborted = new Promise<void>((r) => {
      resolveAborted = r;
    });

    const slowEvalPattern: LoadedPattern = {
      name: "slow-eval",
      description: "slow eval pattern",
      evalDataset: {
        name: "slow-eval-dataset",
        scenarios: [
          {
            name: "s1",
            config: { requestCount: 1, requestsPerSecond: 1 },
            criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
          },
        ],
      },
      createSimulator: () => {
        createdCount++;
        return {
          async run(_scenario, _emitter, options) {
            observedSignal = options?.signal;
            resolveStarted();
            await new Promise<void>((resolve) => {
              if (options?.signal?.aborted) {
                resolveAborted();
                resolve();
                return;
              }
              options?.signal?.addEventListener(
                "abort",
                () => {
                  resolveAborted();
                  resolve();
                },
                { once: true },
              );
            });
            return {
              result: { totalDurationMs: 0, requestResults: [], aborted: true },
              metrics: {
                totalRequests: 0, successCount: 0, errorCount: 0,
                p50LatencyMs: 0, p99LatencyMs: 0, throughputRps: 0,
              },
            };
          },
        };
      },
    };

    const app = createTestApp(new Map([["slow-eval", slowEvalPattern]]));
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const body = JSON.stringify({});
      const clientReq = http.request({
        host: "127.0.0.1",
        port,
        path: "/api/evals/slow-eval/run",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
      });
      clientReq.on("error", () => {
        // Expected socket hangup after explicit destroy
      });
      clientReq.write(body);
      clientReq.end();

      await started;
      clientReq.destroy();
      await aborted;

      expect(observedSignal?.aborted).toBe(true);
      expect(createdCount).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("returns 500 instead of hanging if simulator aborts unexpectedly while client is connected", async () => {
    const unexpectedAbortPattern: LoadedPattern = {
      name: "aborting-eval",
      description: "returns aborted result without client disconnect",
      evalDataset: {
        name: "aborting-dataset",
        scenarios: [
          {
            name: "s1",
            config: { requestCount: 1, requestsPerSecond: 1 },
            criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
          },
        ],
      },
      createSimulator: () => ({
        async run() {
          return {
            result: { totalDurationMs: 0, requestResults: [], aborted: true },
            metrics: {
              totalRequests: 0, successCount: 0, errorCount: 0,
              p50LatencyMs: 0, p99LatencyMs: 0, throughputRps: 0,
            },
          };
        },
      }),
    };

    const app = createTestApp(new Map([["aborting-eval", unexpectedAbortPattern]]));
    const res = await request(app).post("/api/evals/aborting-eval/run").send({});

    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/Eval aborted/);
  });

  it("responds with HTTP 503 JSON when an active controller is aborted during graceful shutdown", async () => {
    let resolveStarted!: () => void;
    const started = new Promise<void>((r) => {
      resolveStarted = r;
    });

    const slowEvalPattern: LoadedPattern = {
      name: "shutdown-eval",
      description: "slow eval interrupted by server shutdown",
      evalDataset: {
        name: "shutdown-dataset",
        scenarios: [
          {
            name: "s1",
            config: { requestCount: 1, requestsPerSecond: 1 },
            criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
          },
        ],
      },
      createSimulator: () => ({
        async run(_scenario, _emitter, options) {
          resolveStarted();
          await new Promise<void>((resolve) => {
            if (options?.signal?.aborted) {
              resolve();
              return;
            }
            options?.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return {
            result: { totalDurationMs: 0, requestResults: [], aborted: true },
            metrics: {
              totalRequests: 0, successCount: 0, errorCount: 0,
              p50LatencyMs: 0, p99LatencyMs: 0, throughputRps: 0,
            },
          };
        },
      }),
    };

    const activeControllers = new Set<AbortController>();
    const app = createTestApp(
      new Map([["shutdown-eval", slowEvalPattern]]),
      undefined,
      activeControllers,
    );
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const responsePromise = fetch(
        `http://127.0.0.1:${port}/api/evals/shutdown-eval/run`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      await started;
      expect(activeControllers.size).toBe(1);

      const abortedCount = abortActiveStreams(activeControllers);
      expect(abortedCount).toBe(1);

      const res = await responsePromise;
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "Server shutting down" });
      expect(activeControllers.size).toBe(0);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("enforces .json suffix, regular file check, 256 KiB cap, and SERVER_SCENARIO_BOUNDS on confined datasets", async () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "sdp-eval-confine-"));
    try {
      const evalDir = join(tempRoot, "patterns", "saga", "src", "eval");
      mkdirSync(evalDir, { recursive: true });

      const tsFile = join(evalDir, "notes.txt");
      writeFileSync(tsFile, JSON.stringify({ name: "txt", scenarios: [] }));

      const symlinkToTxt = join(evalDir, "alias.json");
      symlinkSync(tsFile, symlinkToTxt);

      const dirNamedJson = join(evalDir, "folder.json");
      mkdirSync(dirNamedJson);

      const hugeFile = join(evalDir, "huge.json");
      writeFileSync(
        hugeFile,
        JSON.stringify({ name: "huge", padding: "x".repeat(260 * 1024), scenarios: [] }),
      );

      const unboundedScenarioFile = join(evalDir, "unbounded.json");
      writeFileSync(
        unboundedScenarioFile,
        JSON.stringify({
          name: "unbounded-eval",
          scenarios: [
            {
              name: "huge_count",
              config: { requestCount: 5000, requestsPerSecond: 10 },
              criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
            },
          ],
        }),
      );

      const app = createTestApp(createRealPatterns(false), tempRoot);

      const txtRes = await request(app)
        .post("/api/evals/saga/run")
        .send({ datasetPath: "patterns/saga/src/eval/notes.txt" });
      expect(txtRes.status).toBe(400);
      expect(txtRes.body.error).toMatch(/\.json/);

      const symlinkTxtRes = await request(app)
        .post("/api/evals/saga/run")
        .send({ datasetPath: "patterns/saga/src/eval/alias.json" });
      expect(symlinkTxtRes.status).toBe(400);
      expect(symlinkTxtRes.body.error).toMatch(/\.json/);

      const dirJsonRes = await request(app)
        .post("/api/evals/saga/run")
        .send({ datasetPath: "patterns/saga/src/eval/folder.json" });
      expect(dirJsonRes.status).toBe(400);
      expect(dirJsonRes.body.error).toMatch(/regular \.json file/);

      const hugeRes = await request(app)
        .post("/api/evals/saga/run")
        .send({ datasetPath: "patterns/saga/src/eval/huge.json" });
      expect(hugeRes.status).toBe(400);
      expect(hugeRes.body.error).toMatch(/exceeds maximum size/);

      const unboundedRes = await request(app)
        .post("/api/evals/saga/run")
        .send({ datasetPath: "patterns/saga/src/eval/unbounded.json" });
      expect(unboundedRes.status).toBe(400);
      expect(unboundedRes.body.error).toMatch(/requestCount/);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("redacts unexpected 500 internal errors and aborts slow evals with 504 on timeout", async () => {
    const throwingEvalPattern: LoadedPattern = {
      name: "throwing-eval",
      description: "throws internal error",
      evalDataset: {
        name: "throwing-dataset",
        scenarios: [
          {
            name: "s1",
            config: { requestCount: 1, requestsPerSecond: 1 },
            criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
          },
        ],
      },
      createSimulator: () => ({
        async run() {
          throw new Error("secret internal stack detail");
        },
      }),
    };

    const slowTimeoutPattern: LoadedPattern = {
      name: "timeout-eval",
      description: "exceeds maxRunDurationMs",
      evalDataset: {
        name: "timeout-dataset",
        scenarios: [
          {
            name: "s1",
            config: { requestCount: 1, requestsPerSecond: 1 },
            criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
          },
        ],
      },
      createSimulator: () => ({
        async run(_scenario, _emitter, options) {
          await new Promise<void>((resolve) => {
            if (options?.signal?.aborted) {
              resolve();
              return;
            }
            options?.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return {
            result: { totalDurationMs: 0, requestResults: [], aborted: true },
            metrics: {
              totalRequests: 0,
              successCount: 0,
              errorCount: 0,
              p50LatencyMs: 0,
              p99LatencyMs: 0,
              throughputRps: 0,
            },
          };
        },
      }),
    };

    const app = express();
    app.use(express.json());
    app.use(
      "/api/evals",
      createEvalRoutes(
        new Map([
          ["throwing-eval", throwingEvalPattern],
          ["timeout-eval", slowTimeoutPattern],
        ]),
        undefined,
        undefined,
        { maxRunDurationMs: 40 },
      ),
    );

    const errRes = await request(app).post("/api/evals/throwing-eval/run").send({});
    expect(errRes.status).toBe(500);
    expect(errRes.body).toEqual({ error: "Internal server error" });

    const timeoutRes = await request(app).post("/api/evals/timeout-eval/run").send({});
    expect(timeoutRes.status).toBe(504);
    expect(timeoutRes.body).toEqual({ error: "Evaluation timed out" });
  });
});
