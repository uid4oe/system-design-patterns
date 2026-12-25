import { describe, it, expect } from "vitest";
import request from "supertest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createApp, loadPatterns, parseCorsOrigin } from "../index.js";
import type { LoadedPattern } from "../routes/patterns.js";

describe("parseCorsOrigin", () => {
  it("defaults to http://localhost:3000 when undefined or blank", () => {
    expect(parseCorsOrigin(undefined)).toBe("http://localhost:3000");
    expect(parseCorsOrigin("")).toBe("http://localhost:3000");
    expect(parseCorsOrigin("   ")).toBe("http://localhost:3000");
  });

  it("supports single and comma-separated valid http/https origins", () => {
    expect(parseCorsOrigin("https://app.example.com")).toBe("https://app.example.com");
    expect(parseCorsOrigin("https://app.example.com/")).toBe("https://app.example.com");
    expect(
      parseCorsOrigin("http://localhost:3000, https://demo.example.com:8443"),
    ).toEqual(["http://localhost:3000", "https://demo.example.com:8443"]);
  });

  it("disallows wildcard '*' unless explicitly allowed", () => {
    expect(() => parseCorsOrigin("*")).toThrow(RangeError);
    expect(() => parseCorsOrigin("*, http://localhost:3000", true)).toThrow(RangeError);
    expect(parseCorsOrigin("*", true)).toBe("*");
  });

  it("rejects non-http protocols, invalid URLs, credentials, paths, and queries", () => {
    for (const invalid of [
      "javascript:alert(1)",
      "ftp://files.example.com",
      "not-a-url",
      ",",
      "http://user:pass@localhost:3000",
      "https://example.com/path",
      "https://example.com/?q=1",
      "https://example.com/#frag",
    ]) {
      expect(() => parseCorsOrigin(invalid)).toThrow(RangeError);
    }
  });
});

describe("Server security headers, JSON 404, CORS, and shared concurrency caps", () => {
  it("disables x-powered-by and applies security headers across JSON and 404 responses", async () => {
    const app = createApp(loadPatterns(), {
      frontendUrl: "https://app.example.com",
      rateLimitMiddleware: (_req, _res, next) => next(),
    });

    const health = await request(app).get("/api/health");
    expect(health.status).toBe(200);
    expect(health.headers["x-powered-by"]).toBeUndefined();
    expect(health.headers["x-content-type-options"]).toBe("nosniff");
    expect(health.headers["x-frame-options"]).toBe("DENY");
    expect(health.headers["referrer-policy"]).toBe("no-referrer");
    expect(health.headers["permissions-policy"]).toBe(
      "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    );
    expect(health.headers["content-security-policy"]).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(health.headers["cache-control"]).toBe("no-store");

    const notFound = await request(app).get("/does-not-exist/<script>alert(1)</script>");
    expect(notFound.status).toBe(404);
    expect(notFound.headers["content-type"]).toContain("application/json");
    expect(notFound.body).toEqual({ error: "Not found" });
    expect(notFound.headers["x-powered-by"]).toBeUndefined();
    expect(notFound.headers["x-frame-options"]).toBe("DENY");
    expect(notFound.headers["cache-control"]).toBe("no-store");
  });

  it("overrides Cache-Control to no-cache, no-transform on SSE responses while keeping nosniff", async () => {
    const app = createApp(loadPatterns(), {
      rateLimitMiddleware: (_req, _res, next) => next(),
    });

    const sseRes = await request(app)
      .post("/api/patterns/circuit-breaker/run")
      .send({ scenario: { requestCount: 1, requestsPerSecond: 10, seed: 1 } });

    expect(sseRes.status).toBe(200);
    expect(sseRes.headers["content-type"]).toContain("text/event-stream");
    expect(sseRes.headers["cache-control"]).toBe("no-cache, no-transform");
    expect(sseRes.headers["x-content-type-options"]).toBe("nosniff");
  });

  it("enforces allowed CORS origins, methods, headers, and credentials: false", async () => {
    const app = createApp(loadPatterns(), {
      frontendUrl: "http://localhost:3000, https://trusted.example.com",
      rateLimitMiddleware: (_req, _res, next) => next(),
    });

    const allowed = await request(app)
      .options("/api/patterns")
      .set("Origin", "https://trusted.example.com")
      .set("Access-Control-Request-Method", "POST")
      .set("Access-Control-Request-Headers", "Content-Type");

    expect(allowed.status).toBe(204);
    expect(allowed.headers["access-control-allow-origin"]).toBe(
      "https://trusted.example.com",
    );
    expect(allowed.headers["access-control-allow-methods"]).toBe("GET,POST,OPTIONS");
    expect(allowed.headers["access-control-allow-headers"]).toBe("Content-Type");
    expect(allowed.headers["access-control-allow-credentials"]).toBeUndefined();

    const blocked = await request(app)
      .get("/api/patterns")
      .set("Origin", "https://evil.example.com");

    expect(blocked.status).toBe(200);
    expect(blocked.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("enforces shared maxConcurrentRuns across pattern and eval routes", async () => {
    let resolveStarted!: () => void;
    const started = new Promise<void>((r) => {
      resolveStarted = r;
    });
    let releaseRun!: () => void;
    const finishGate = new Promise<void>((r) => {
      releaseRun = r;
    });

    const slowPattern: LoadedPattern = {
      name: "slow",
      description: "slow pattern",
      evalDataset: {
        name: "slow-eval",
        scenarios: [
          {
            name: "s1",
            config: { requestCount: 1, requestsPerSecond: 1 },
            criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
          },
        ],
      },
      createSimulator: () => ({
        async run(_scenario, emitter) {
          emitter.emit({ type: "node_start", node: "slow", role: "worker" });
          resolveStarted();
          await finishGate;
          const metrics = {
            totalRequests: 1,
            successCount: 1,
            errorCount: 0,
            p50LatencyMs: 5,
            p99LatencyMs: 5,
            throughputRps: 10,
          };
          emitter.emit({ type: "done", totalDurationMs: 5, aggregateMetrics: metrics });
          return { result: { totalDurationMs: 5, requestResults: [] }, metrics };
        },
      }),
    };

    const app = createApp(new Map([["slow", slowPattern]]), {
      rateLimitMiddleware: (_req, _res, next) => next(),
      maxConcurrentRuns: 1,
    });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      const firstPromise = fetch(`http://127.0.0.1:${port}/api/patterns/slow/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario: { requestCount: 1, requestsPerSecond: 1 } }),
      });

      await started;

      const busyPattern = await fetch(`http://127.0.0.1:${port}/api/patterns/slow/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario: { requestCount: 1, requestsPerSecond: 1 } }),
      });
      expect(busyPattern.status).toBe(503);
      expect(await busyPattern.json()).toEqual({
        error: "Server busy: too many active simulations",
      });

      const busyEval = await fetch(`http://127.0.0.1:${port}/api/evals/slow/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(busyEval.status).toBe(503);
      expect(await busyEval.json()).toEqual({
        error: "Server busy: too many active evaluations",
      });

      releaseRun();
      const firstRes = await firstPromise;
      expect(firstRes.status).toBe(200);
      await firstRes.text();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
