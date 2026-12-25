import { describe, it, expect, afterEach } from "vitest";
import express from "express";
import type { Request } from "express";
import request from "supertest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRateLimiter, extractClientKey } from "../middleware/rate-limiter.js";
import { createApp, loadEnv, loadPatterns, parsePort } from "../index.js";

function makeHeaderReq(
  headers: Record<string, string | string[] | undefined>,
  remoteAddress?: string,
): Request {
  return {
    headers,
    socket: { remoteAddress },
  } as unknown as Request;
}

const originalTrustProxy = process.env["TRUST_PROXY"];

afterEach(() => {
  if (originalTrustProxy === undefined) {
    delete process.env["TRUST_PROXY"];
  } else {
    process.env["TRUST_PROXY"] = originalTrustProxy;
  }
});

describe("extractClientKey", () => {
  it("ignores X-Real-IP and X-Forwarded-For by default (trustProxy = false)", () => {
    expect(
      extractClientKey(
        makeHeaderReq(
          { "x-real-ip": "10.0.0.1", "x-forwarded-for": "203.0.113.1" },
          "127.0.0.1",
        ),
      ),
    ).toBe("127.0.0.1");
    expect(
      extractClientKey(
        makeHeaderReq({ "x-real-ip": "10.0.0.1" }),
        false,
      ),
    ).toBe("unknown");
  });

  it("extracts X-Real-IP string and string[] safely when trustProxy = true", () => {
    expect(extractClientKey(makeHeaderReq({ "x-real-ip": " 10.0.0.1 " }), true)).toBe("10.0.0.1");
    expect(
      extractClientKey(makeHeaderReq({ "x-real-ip": ["10.0.0.2", "10.0.0.3"] }), true),
    ).toBe("10.0.0.2");
  });

  it("extracts X-Forwarded-For string and string[] without throwing when trustProxy = true", () => {
    expect(
      extractClientKey(makeHeaderReq({ "x-forwarded-for": "203.0.113.1, 70.41.3.18" }), true),
    ).toBe("203.0.113.1");
    expect(
      extractClientKey(
        makeHeaderReq({ "x-forwarded-for": ["203.0.113.9, 10.0.0.1", "10.0.0.2"] }),
        true,
      ),
    ).toBe("203.0.113.9");
  });

  it("prefers X-Real-IP over X-Forwarded-For and falls back to socket address or unknown", () => {
    expect(
      extractClientKey(
        makeHeaderReq({ "x-real-ip": "192.0.2.5", "x-forwarded-for": "203.0.113.1" }),
        true,
      ),
    ).toBe("192.0.2.5");
    expect(extractClientKey(makeHeaderReq({}, "127.0.0.1"), true)).toBe("127.0.0.1");
    expect(extractClientKey(makeHeaderReq({}), true)).toBe("unknown");
  });

  it("caps extracted client key length to 64 characters", () => {
    const oversized = "10.0.0.1-" + "x".repeat(200);
    const fromRealIp = extractClientKey(makeHeaderReq({ "x-real-ip": oversized }), true);
    expect(fromRealIp).toHaveLength(64);
    expect(fromRealIp).toBe(oversized.slice(0, 64));

    const fromForwarded = extractClientKey(
      makeHeaderReq({ "x-forwarded-for": `${oversized}, 10.0.0.2` }),
      true,
    );
    expect(fromForwarded).toHaveLength(64);
    expect(fromForwarded).toBe(oversized.slice(0, 64));

    const fromSocket = extractClientKey(makeHeaderReq({}, oversized), false);
    expect(fromSocket).toHaveLength(64);
  });
});

describe("createRateLimiter", () => {
  it("ignores spoofed proxy headers by default and shares the socket IP bucket", async () => {
    delete process.env["TRUST_PROXY"];
    const now = 1_000_000;
    const app = express();
    app.use(createRateLimiter({ maxTokens: 2, refillIntervalMs: 60_000, now: () => now }));
    app.get("/test", (_req, res) => res.json({ ok: true }));

    // Rotating X-Real-IP and X-Forwarded-For must NOT bypass rate limiting
    expect((await request(app).get("/test").set("X-Real-IP", "10.0.0.1")).status).toBe(200);
    expect(
      (await request(app).get("/test").set("X-Forwarded-For", "203.0.113.55")).status,
    ).toBe(200);

    const blocked = await request(app)
      .get("/test")
      .set("X-Real-IP", "198.51.100.77")
      .set("X-Forwarded-For", "198.51.100.88");
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe("Rate limit exceeded");
  });

  it("honors proxy headers when trustProxy is true or TRUST_PROXY=true", async () => {
    const now = 1_000_000;
    const explicitApp = express();
    explicitApp.use(
      createRateLimiter({
        maxTokens: 1,
        refillIntervalMs: 60_000,
        trustProxy: true,
        now: () => now,
      }),
    );
    explicitApp.get("/test", (_req, res) => res.json({ ok: true }));

    expect((await request(explicitApp).get("/test").set("X-Real-IP", "10.1.1.1")).status).toBe(200);
    expect((await request(explicitApp).get("/test").set("X-Real-IP", "10.1.1.1")).status).toBe(429);
    expect((await request(explicitApp).get("/test").set("X-Real-IP", "10.1.1.2")).status).toBe(200);
    expect(
      (await request(explicitApp).get("/test").set("X-Forwarded-For", "203.0.113.5, 10.0.0.1"))
        .status,
    ).toBe(200);
    expect(
      (await request(explicitApp).get("/test").set("X-Forwarded-For", "203.0.113.5, 10.0.0.2"))
        .status,
    ).toBe(429);

    process.env["TRUST_PROXY"] = "true";
    const envApp = express();
    envApp.use(createRateLimiter({ maxTokens: 1, refillIntervalMs: 60_000, now: () => now }));
    envApp.get("/test", (_req, res) => res.json({ ok: true }));

    expect((await request(envApp).get("/test").set("X-Real-IP", "10.5.5.1")).status).toBe(200);
    expect((await request(envApp).get("/test").set("X-Real-IP", "10.5.5.2")).status).toBe(200);
    expect((await request(envApp).get("/test").set("X-Real-IP", "10.5.5.1")).status).toBe(429);

    // Explicit trustProxy: false overrides TRUST_PROXY=true
    const strictApp = express();
    strictApp.use(
      createRateLimiter({
        maxTokens: 1,
        refillIntervalMs: 60_000,
        trustProxy: false,
        now: () => now,
      }),
    );
    strictApp.get("/test", (_req, res) => res.json({ ok: true }));

    expect((await request(strictApp).get("/test").set("X-Real-IP", "10.6.6.1")).status).toBe(200);
    expect((await request(strictApp).get("/test").set("X-Real-IP", "10.6.6.2")).status).toBe(429);
  });

  it("enforces burst limit and returns 429 once exhausted", async () => {
    const now = 1_000_000;
    const app = express();
    app.use(
      createRateLimiter({
        maxTokens: 3,
        refillIntervalMs: 60_000,
        trustProxy: true,
        now: () => now,
      }),
    );
    app.get("/test", (_req, res) => res.json({ ok: true }));

    for (let i = 0; i < 3; i++) {
      const res = await request(app).get("/test").set("X-Real-IP", "10.1.1.1");
      expect(res.status).toBe(200);
    }

    const blocked = await request(app).get("/test").set("X-Real-IP", "10.1.1.1");
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe("Rate limit exceeded");
  });

  it("preserves fractional elapsed time across token refills", async () => {
    let clockMs = 1_000_000;
    const app = express();
    // 20 tokens / 60_000ms = 1 token every 3_000ms
    app.use(
      createRateLimiter({
        maxTokens: 2,
        refillIntervalMs: 6_000,
        trustProxy: true,
        now: () => clockMs,
      }),
    );
    app.get("/test", (_req, res) => res.json({ ok: true }));

    // Exhaust 2 tokens at t=0
    expect((await request(app).get("/test").set("X-Real-IP", "10.2.2.2")).status).toBe(200);
    expect((await request(app).get("/test").set("X-Real-IP", "10.2.2.2")).status).toBe(200);
    expect((await request(app).get("/test").set("X-Real-IP", "10.2.2.2")).status).toBe(429);

    // Advance 5_000ms (1 full token + 2_000ms fractional credit)
    clockMs += 5_000;
    expect((await request(app).get("/test").set("X-Real-IP", "10.2.2.2")).status).toBe(200);
    expect((await request(app).get("/test").set("X-Real-IP", "10.2.2.2")).status).toBe(429);

    // Advance only 1_000ms more (2_000ms preserved + 1_000ms = 3_000ms = 1 full token!)
    clockMs += 1_000;
    expect((await request(app).get("/test").set("X-Real-IP", "10.2.2.2")).status).toBe(200);
  });

  it("evicts oldest buckets when maxBuckets is reached and sweeps idle buckets", async () => {
    let clockMs = 1_000_000;
    const app = express();
    app.use(
      createRateLimiter({
        maxTokens: 1,
        refillIntervalMs: 60_000,
        maxBuckets: 2,
        idleTtlMs: 120_000,
        trustProxy: true,
        now: () => clockMs,
      }),
    );
    app.get("/test", (_req, res) => res.json({ ok: true }));

    // Exhaust IP A, then add IP B and IP C so IP A (oldest) is evicted from maxBuckets=2
    expect((await request(app).get("/test").set("X-Real-IP", "10.0.0.1")).status).toBe(200);
    expect((await request(app).get("/test").set("X-Real-IP", "10.0.0.1")).status).toBe(429);

    expect((await request(app).get("/test").set("X-Real-IP", "10.0.0.2")).status).toBe(200);
    expect((await request(app).get("/test").set("X-Real-IP", "10.0.0.3")).status).toBe(200);

    // IP A was evicted so it gets a fresh bucket
    expect((await request(app).get("/test").set("X-Real-IP", "10.0.0.1")).status).toBe(200);

    // Advance past idleTtlMs -> stale buckets are swept cleanly
    clockMs += 130_000;
    expect((await request(app).get("/test").set("X-Real-IP", "10.0.0.3")).status).toBe(200);
  });

  it("does not rate-limit /api/health and returns 503 when empty, 200 when loaded", async () => {
    const strictLimiter = createRateLimiter({ maxTokens: 1, refillIntervalMs: 60_000 });
    const app = createApp(loadPatterns(), { rateLimitMiddleware: strictLimiter });

    // Exhaust the single token on /api/patterns
    expect((await request(app).get("/api/patterns")).status).toBe(200);
    expect((await request(app).get("/api/patterns")).status).toBe(429);

    // /api/health must still return 200 repeatedly
    for (let i = 0; i < 5; i++) {
      const health = await request(app).get("/api/health");
      expect(health.status).toBe(200);
      expect(health.body.status).toBe("ok");
      expect(health.body.patterns).toBe(7);
    }

    const emptyApp = createApp(new Map(), { rateLimitMiddleware: strictLimiter });
    const emptyHealth = await request(emptyApp).get("/api/health");
    expect(emptyHealth.status).toBe(503);
    expect(emptyHealth.body).toEqual({ status: "degraded", patterns: 0 });
  });
});

describe("loadEnv", () => {
  it("loads root .env from workspace subdirectory without overriding existing process env vars", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "sdp-env-test-"));
    const workspaceDir = join(tempRoot, "server");
    mkdirSync(workspaceDir, { recursive: true });

    const rootOnlyKey = "SDP_TEST_ROOT_ONLY_VAR";
    const overrideKey = "SDP_TEST_PREEXISTING_VAR";
    const workspaceKey = "SDP_TEST_WORKSPACE_VAR";

    process.env[overrideKey] = "from-process";
    delete process.env[rootOnlyKey];
    delete process.env[workspaceKey];

    try {
      writeFileSync(
        join(tempRoot, ".env"),
        `${rootOnlyKey}=from-root\n${overrideKey}=from-root\n${workspaceKey}=from-root\n`,
      );
      writeFileSync(join(workspaceDir, ".env"), `${workspaceKey}=from-workspace\n`);

      loadEnv(workspaceDir, tempRoot);

      expect(process.env[rootOnlyKey]).toBe("from-root");
      expect(process.env[overrideKey]).toBe("from-process");
      expect(process.env[workspaceKey]).toBe("from-workspace");
    } finally {
      delete process.env[rootOnlyKey];
      delete process.env[overrideKey];
      delete process.env[workspaceKey];
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});

describe("parsePort", () => {
  it("defaults to 3001 and validates integer range 1..65535", () => {
    expect(parsePort(undefined)).toBe(3001);
    expect(parsePort("")).toBe(3001);
    expect(parsePort("8080")).toBe(8080);
    expect(parsePort("65535")).toBe(65535);

    for (const invalid of ["0", "-1", "65536", "3.14", "abc", "3001abc", "NaN", "Infinity"]) {
      expect(() => parsePort(invalid)).toThrow(RangeError);
    }
  });
});
