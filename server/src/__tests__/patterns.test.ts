import { describe, it, expect } from "vitest";
import express from "express";
import request from "supertest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createPatternRoutes, validateScenario } from "../routes/patterns.js";
import type { LoadedPattern } from "../routes/patterns.js";
import {
  abortActiveStreams,
  createApp as createServerApp,
  loadPatterns,
} from "../index.js";
import type { PatternMetadata, PatternSimulator } from "@system-design-patterns/core";

function createMockPattern(
  name: string,
  metadata?: PatternMetadata,
  onCreate?: () => void,
): LoadedPattern {
  const createSimulator = (): PatternSimulator => {
    onCreate?.();
    return {
      async run(_scenario, emitter) {
        emitter.emit({ type: "node_start", node: "test", role: "tester" });
        const metrics = {
          totalRequests: 1, successCount: 1, errorCount: 0,
          p50LatencyMs: 10, p99LatencyMs: 10, throughputRps: 100,
        };
        emitter.emit({ type: "done", totalDurationMs: 10, aggregateMetrics: metrics });
        return { result: { totalDurationMs: 10, requestResults: [] }, metrics };
      },
    };
  };
  return {
    name,
    description: `${name} pattern`,
    createSimulator,
    ...(metadata ? { metadata } : {}),
  };
}

function createTestApp(patterns: Map<string, LoadedPattern>) {
  const app = express();
  app.use(express.json());
  app.use("/api/patterns", createPatternRoutes(patterns));
  return app;
}

describe("validateScenario", () => {
  it("rejects NaN, Infinity, and out-of-bounds values", () => {
    expect(validateScenario({ requestCount: Number.NaN, requestsPerSecond: 5 }).ok).toBe(false);
    expect(validateScenario({ requestCount: Number.POSITIVE_INFINITY, requestsPerSecond: 5 }).ok).toBe(false);
    expect(validateScenario({ requestCount: 0, requestsPerSecond: 5 }).ok).toBe(false);
    expect(validateScenario({ requestCount: 1001, requestsPerSecond: 5 }).ok).toBe(false);
    expect(validateScenario({ requestCount: 10, requestsPerSecond: 0 }).ok).toBe(false);
    expect(validateScenario({ requestCount: 10, requestsPerSecond: 1e-308 }).ok).toBe(false);
    expect(validateScenario({ requestCount: 10, requestsPerSecond: 0.01 }).ok).toBe(false);
    expect(validateScenario({ requestCount: 10, requestsPerSecond: 0.099 }).ok).toBe(false);
    expect(validateScenario({ requestCount: 10, requestsPerSecond: 0.1 }).ok).toBe(true);
    expect(validateScenario({ requestCount: 10, requestsPerSecond: 501 }).ok).toBe(false);
    expect(validateScenario({ requestCount: 10, requestsPerSecond: Number.NaN }).ok).toBe(false);
    expect(validateScenario({ requestCount: 10, requestsPerSecond: 5, concurrency: 0 }).ok).toBe(false);
    expect(validateScenario({ requestCount: 10, requestsPerSecond: 5, concurrency: 51 }).ok).toBe(false);
    expect(validateScenario({ requestCount: 10, requestsPerSecond: 5, seed: Number.POSITIVE_INFINITY }).ok).toBe(false);
    expect(validateScenario({ requestCount: 10, requestsPerSecond: 5, realTime: "yes" }).ok).toBe(false);
    expect(
      validateScenario({
        requestCount: 10,
        requestsPerSecond: 5,
        failureInjection: { nodeFailures: { backend: 1.5 } },
      }).ok,
    ).toBe(false);
    expect(
      validateScenario({
        requestCount: 10,
        requestsPerSecond: 5,
        failureInjection: { networkLatency: { backend: -10 } },
      }).ok,
    ).toBe(false);
    expect(
      validateScenario({
        requestCount: 10,
        requestsPerSecond: 5,
        failureInjection: { networkLatency: { backend: 10_001 } },
      }).ok,
    ).toBe(false);
    expect(
      validateScenario({
        requestCount: 10,
        requestsPerSecond: 5,
        failureInjection: { networkLatency: { backend: 10_000 } },
      }).ok,
    ).toBe(true);
    expect(
      validateScenario({
        requestCount: 10,
        requestsPerSecond: 5,
        failureInjection: { partitions: [["a", 123]] },
      }).ok,
    ).toBe(false);
    expect(
      validateScenario({
        requestCount: 10,
        requestsPerSecond: 5,
        patternParams: { bad: Number.NaN },
      }).ok,
    ).toBe(false);
    expect(
      validateScenario({
        requestCount: 10,
        requestsPerSecond: 5,
        patternParams: { nested: { a: 1 } },
      }).ok,
    ).toBe(false);
  });

  it("accepts valid scenario with all optional fields", () => {
    const res = validateScenario({
      requestCount: 50,
      requestsPerSecond: 25,
      concurrency: 4,
      seed: 42,
      realTime: false,
      failureInjection: {
        nodeFailures: { inventory: 0.5 },
        networkLatency: { payment: 150 },
        partitions: [["orchestrator", "shipping"]],
      },
      patternParams: {
        compensationRetries: 2,
        deliveryMode: "fan-out",
        asyncProjection: true,
      },
    });
    expect(res.ok).toBe(true);
  });
});

describe("Pattern routes", () => {
  it("GET / returns list of patterns without metadata when absent", async () => {
    const patterns = new Map<string, LoadedPattern>();
    patterns.set("test", createMockPattern("test"));
    const app = createTestApp(patterns);

    const res = await request(app).get("/api/patterns");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ name: "test", description: "test pattern" }]);
  });

  it("GET / includes metadata when present on LoadedPattern", async () => {
    const meta: PatternMetadata = {
      name: "test",
      displayName: "Test Pattern",
      description: "test pattern",
      defaultConcurrency: 1,
      params: [],
      nodes: [{ id: "n1", role: "worker" }],
      edges: [],
    };
    const patterns = new Map<string, LoadedPattern>();
    patterns.set("test", createMockPattern("test", meta));
    const app = createTestApp(patterns);

    const res = await request(app).get("/api/patterns");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { name: "test", description: "test pattern", metadata: meta },
    ]);
  });

  it("createApp(loadPatterns()) exposes all 7 patterns with complete metadata and runs each via SSE", async () => {
    const app = createServerApp(loadPatterns(), {
      rateLimitMiddleware: (_req, _res, next) => next(),
    });
    const res = await request(app).get("/api/patterns");

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(7);

    const expectedDisplayNames: Record<string, string> = {
      saga: "Saga",
      cqrs: "CQRS",
      "load-balancer": "Load Balancer",
      "pub-sub": "Pub/Sub",
      "circuit-breaker": "Circuit Breaker",
      bulkhead: "Bulkhead",
      "rate-limiter": "Rate Limiter",
    };

    const byName = new Map<string, { name: string; description: string; metadata?: PatternMetadata }>(
      (res.body as Array<{ name: string; description: string; metadata?: PatternMetadata }>).map(
        (p) => [p.name, p],
      ),
    );

    for (const [patternName, displayName] of Object.entries(expectedDisplayNames)) {
      const entry = byName.get(patternName);
      expect(entry?.metadata?.displayName).toBe(displayName);
      expect(entry?.metadata?.nodes.length).toBeGreaterThan(0);
      expect(entry?.metadata?.edges.length).toBeGreaterThan(0);

      const runRes = await request(app)
        .post(`/api/patterns/${patternName}/run`)
        .send({ scenario: { requestCount: 3, requestsPerSecond: 10, seed: 1 } });
      expect(runRes.status).toBe(200);
      expect(runRes.headers["content-type"]).toContain("text/event-stream");
      expect(runRes.text).toContain('"type":"done"');
    }
  });

  it("GET / returns empty array when no patterns", async () => {
    const app = createTestApp(new Map());
    const res = await request(app).get("/api/patterns");

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it("POST /:name/run returns 404 for unknown pattern", async () => {
    const app = createTestApp(new Map());
    const res = await request(app)
      .post("/api/patterns/unknown/run")
      .send({ scenario: { requestCount: 10, requestsPerSecond: 5 } });

    expect(res.status).toBe(404);
  });

  it("POST /:name/run returns 400 for missing or invalid scenarios", async () => {
    const patterns = new Map<string, LoadedPattern>();
    patterns.set("test", createMockPattern("test"));
    const app = createTestApp(patterns);

    const invalidPayloads = [
      {},
      { scenario: { requestCount: -1, requestsPerSecond: 5 } },
      { scenario: { requestCount: 1001, requestsPerSecond: 5 } },
      { scenario: { requestCount: 10, requestsPerSecond: 0 } },
      { scenario: { requestCount: 10, requestsPerSecond: 501 } },
      { scenario: { requestCount: 10, requestsPerSecond: 5, concurrency: 51 } },
      { scenario: { requestCount: 10, requestsPerSecond: 5, failureInjection: { nodeFailures: { a: 2 } } } },
      { scenario: { requestCount: 10, requestsPerSecond: 5, failureInjection: { networkLatency: { a: 10_001 } } } },
      { scenario: { requestCount: 10, requestsPerSecond: 5, patternParams: { x: null } } },
    ];

    for (const payload of invalidPayloads) {
      const res = await request(app)
        .post("/api/patterns/test/run")
        .send(payload);
      expect(res.status).toBe(400);
      expect(typeof res.body.error).toBe("string");
    }
  });

  it("POST /:name/run streams SSE events and creates a fresh simulator per run", async () => {
    let createdCount = 0;
    const patterns = new Map<string, LoadedPattern>();
    patterns.set("test", createMockPattern("test", undefined, () => {
      createdCount++;
    }));
    const app = createTestApp(patterns);

    const res1 = await request(app)
      .post("/api/patterns/test/run")
      .send({ scenario: { requestCount: 1, requestsPerSecond: 1 } });

    expect(res1.headers["content-type"]).toContain("text/event-stream");
    expect(res1.text).toContain("node_start");
    expect(res1.text).toContain('"type":"done"');

    const res2 = await request(app)
      .post("/api/patterns/test/run")
      .send({ scenario: { requestCount: 1, requestsPerSecond: 1 } });

    expect(res2.status).toBe(200);
    expect(createdCount).toBe(2);
  });

  it("aborts in-flight simulation when client disconnects mid-stream", async () => {
    let observedSignal: AbortSignal | undefined;
    let resolveStarted!: () => void;
    const started = new Promise<void>((r) => {
      resolveStarted = r;
    });
    let resolveAborted!: () => void;
    const aborted = new Promise<void>((r) => {
      resolveAborted = r;
    });

    const slowPattern: LoadedPattern = {
      name: "slow",
      description: "slow simulation",
      createSimulator: () => ({
        async run(_scenario, emitter, options) {
          observedSignal = options?.signal;
          emitter.emit({ type: "node_start", node: "slow", role: "worker" });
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

          const metrics = {
            totalRequests: 0, successCount: 0, errorCount: 0,
            p50LatencyMs: 0, p99LatencyMs: 0, throughputRps: 0,
          };
          return { result: { totalDurationMs: 0, requestResults: [], aborted: true }, metrics };
        },
      }),
    };

    const patterns = new Map<string, LoadedPattern>([["slow", slowPattern]]);
    const app = createTestApp(patterns);
    const server = http.createServer(app);

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const body = JSON.stringify({ scenario: { requestCount: 10, requestsPerSecond: 1 } });
      const clientReq = http.request({
        host: "127.0.0.1",
        port,
        path: "/api/patterns/slow/run",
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
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("rejects tiny requestsPerSecond (1e-308 and 0.01) on POST /api/patterns/saga/run with HTTP 400", async () => {
    const app = createServerApp(loadPatterns(), {
      rateLimitMiddleware: (_req, _res, next) => next(),
    });

    for (const rps of [1e-308, 0.01]) {
      const res = await request(app)
        .post("/api/patterns/saga/run")
        .send({ scenario: { requestCount: 5, requestsPerSecond: rps, seed: 1 } });

      expect(res.status).toBe(400);
      expect(res.headers["content-type"]).toContain("application/json");
      expect(res.body.error).toMatch(/requestsPerSecond/);
    }
  });

  it("returns HTTP 413 JSON for payloads exceeding 64kb and HTTP 400 for malformed JSON", async () => {
    const app = createServerApp(loadPatterns(), {
      rateLimitMiddleware: (_req, _res, next) => next(),
    });

    const oversized = await request(app)
      .post("/api/patterns/saga/run")
      .send({
        scenario: {
          requestCount: 1,
          requestsPerSecond: 1,
          patternParams: { padding: "x".repeat(70 * 1024) },
        },
      });

    expect(oversized.status).toBe(413);
    expect(oversized.headers["content-type"]).toContain("application/json");
    expect(oversized.body).toEqual({ error: "Request payload too large" });

    const malformed = await request(app)
      .post("/api/patterns/saga/run")
      .set("Content-Type", "application/json")
      .send("{invalid-json");

    expect(malformed.status).toBe(400);
    expect(malformed.headers["content-type"]).toContain("application/json");
    expect(malformed.body).toEqual({ error: "Invalid JSON body" });
  });

  it("tracks active SSE controllers and aborts open streams cleanly on graceful shutdown", async () => {
    let observedSignal: AbortSignal | undefined;
    let resolveStarted!: () => void;
    const started = new Promise<void>((r) => {
      resolveStarted = r;
    });
    let resolveAborted!: () => void;
    const aborted = new Promise<void>((r) => {
      resolveAborted = r;
    });

    const hangingPattern: LoadedPattern = {
      name: "hanging",
      description: "long-running SSE stream",
      createSimulator: () => ({
        async run(_scenario, emitter, options) {
          observedSignal = options?.signal;
          emitter.emit({ type: "node_start", node: "worker", role: "worker" });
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
      }),
    };

    const activeControllers = new Set<AbortController>();
    const patterns = new Map<string, LoadedPattern>([
      ["hanging", hangingPattern],
      ["fast", createMockPattern("fast")],
    ]);
    const app = createServerApp(patterns, {
      rateLimitMiddleware: (_req, _res, next) => next(),
      activeControllers,
    });

    // Normal completed SSE request removes its controller automatically
    const fastRes = await request(app)
      .post("/api/patterns/fast/run")
      .send({ scenario: { requestCount: 1, requestsPerSecond: 1 } });
    expect(fastRes.status).toBe(200);
    expect(activeControllers.size).toBe(0);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    const responseEnded = new Promise<void>((resolve) => {
      const body = JSON.stringify({ scenario: { requestCount: 10, requestsPerSecond: 1 } });
      const clientReq = http.request(
        {
          host: "127.0.0.1",
          port,
          path: "/api/patterns/hanging/run",
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve());
          res.on("close", () => resolve());
        },
      );
      clientReq.on("error", () => resolve());
      clientReq.write(body);
      clientReq.end();
    });

    await started;
    expect(activeControllers.size).toBe(1);

    const serverClosed = new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    const abortedCount = abortActiveStreams(activeControllers);
    server.closeIdleConnections();

    expect(abortedCount).toBe(1);
    expect(activeControllers.size).toBe(0);

    await Promise.all([aborted, responseEnded, serverClosed]);
    expect(observedSignal?.aborted).toBe(true);
  });

  it("cross-validates failureInjection node IDs against pattern.metadata.nodes", async () => {
    const app = createServerApp(loadPatterns(), {
      rateLimitMiddleware: (_req, _res, next) => next(),
    });

    const badFail = await request(app)
      .post("/api/patterns/circuit-breaker/run")
      .send({
        scenario: {
          requestCount: 3,
          requestsPerSecond: 10,
          failureInjection: { nodeFailures: { nonexistent: 0.5 } },
        },
      });
    expect(badFail.status).toBe(400);
    expect(badFail.body.error).toMatch(/Unknown node "nonexistent"/);

    const badLatency = await request(app)
      .post("/api/patterns/circuit-breaker/run")
      .send({
        scenario: {
          requestCount: 3,
          requestsPerSecond: 10,
          failureInjection: { networkLatency: { ghost: 100 } },
        },
      });
    expect(badLatency.status).toBe(400);
    expect(badLatency.body.error).toMatch(/Unknown node "ghost"/);

    const badPartition = await request(app)
      .post("/api/patterns/circuit-breaker/run")
      .send({
        scenario: {
          requestCount: 3,
          requestsPerSecond: 10,
          failureInjection: { partitions: [["breaker", "unknown-peer"]] },
        },
      });
    expect(badPartition.status).toBe(400);
    expect(badPartition.body.error).toMatch(/Unknown node "unknown-peer"/);

    const validRes = await request(app)
      .post("/api/patterns/circuit-breaker/run")
      .send({
        scenario: {
          requestCount: 2,
          requestsPerSecond: 10,
          seed: 1,
          failureInjection: {
            nodeFailures: { backend: 0.5 },
            networkLatency: { backend: 50 },
            partitions: [["breaker", "backend"]],
          },
        },
      });
    expect(validRes.status).toBe(200);
    expect(validRes.text).toContain('"type":"done"');
  });

  it("aborts long-running pattern simulations after maxRunDurationMs and releases controller slot", async () => {
    let observedSignal: AbortSignal | undefined;
    const activeControllers = new Set<AbortController>();
    const stallingPattern: LoadedPattern = {
      name: "stalling",
      description: "never resolves unless aborted",
      createSimulator: () => ({
        async run(_scenario, emitter, options) {
          observedSignal = options?.signal;
          emitter.emit({ type: "node_start", node: "worker", role: "worker" });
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

    const app = createServerApp(new Map([["stalling", stallingPattern]]), {
      rateLimitMiddleware: (_req, _res, next) => next(),
      activeControllers,
      maxRunDurationMs: 40,
    });

    const res = await request(app)
      .post("/api/patterns/stalling/run")
      .send({ scenario: { requestCount: 1, requestsPerSecond: 1 } });

    expect(res.status).toBe(200);
    expect(observedSignal?.aborted).toBe(true);
    expect(activeControllers.size).toBe(0);
  });
});
