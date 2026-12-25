import { describe, it, expect } from "vitest";
import {
  MIN_REQUESTS_PER_SECOND,
  isPlainObject,
  validateScenarioConfig,
  createPathTrackingEmitter,
  CollectingEmitter,
} from "../index.js";

describe("validateScenarioConfig", () => {
  it("exports MIN_REQUESTS_PER_SECOND = 0.1", () => {
    expect(MIN_REQUESTS_PER_SECOND).toBe(0.1);
  });

  it("rejects tiny, zero, negative, and non-finite requestsPerSecond values", () => {
    for (const rps of [1e-308, 0.01, 0.099, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const result = validateScenarioConfig({ requestCount: 10, requestsPerSecond: rps });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/requestsPerSecond/);
      }
    }
  });

  it("accepts requestsPerSecond >= 0.1 and normalizes valid optional fields", () => {
    const boundary = validateScenarioConfig({
      requestCount: 1,
      requestsPerSecond: MIN_REQUESTS_PER_SECOND,
    });
    expect(boundary).toEqual({
      ok: true,
      value: { requestCount: 1, requestsPerSecond: 0.1 },
    });

    const full = validateScenarioConfig({
      requestCount: 25,
      requestsPerSecond: 12.5,
      concurrency: 4,
      seed: 42,
      realTime: false,
      failureInjection: {
        nodeFailures: { backend: 0.5 },
        networkLatency: { backend: 120 },
        partitions: [["a", "b"]],
      },
      patternParams: { retries: 2, mode: "fan-out", async: true },
      extraIgnoredField: "should-not-leak",
    });

    expect(full.ok).toBe(true);
    if (full.ok) {
      expect(full.value).toEqual({
        requestCount: 25,
        requestsPerSecond: 12.5,
        concurrency: 4,
        seed: 42,
        realTime: false,
        failureInjection: {
          nodeFailures: { backend: 0.5 },
          networkLatency: { backend: 120 },
          partitions: [["a", "b"]],
        },
        patternParams: { retries: 2, mode: "fan-out", async: true },
      });
      expect("extraIgnoredField" in full.value).toBe(false);
    }
  });

  it("enforces parameterized ScenarioBounds", () => {
    const bounds = {
      maxRequestCount: 1000,
      minRequestsPerSecond: 0.5,
      maxRequestsPerSecond: 500,
      maxConcurrency: 50,
      maxNetworkLatencyMs: 10_000,
    };

    expect(
      validateScenarioConfig({ requestCount: 1001, requestsPerSecond: 5 }, bounds).ok,
    ).toBe(false);
    expect(
      validateScenarioConfig({ requestCount: 10, requestsPerSecond: 0.2 }, bounds).ok,
    ).toBe(false);
    expect(
      validateScenarioConfig({ requestCount: 10, requestsPerSecond: 501 }, bounds).ok,
    ).toBe(false);
    expect(
      validateScenarioConfig({ requestCount: 10, requestsPerSecond: 5, concurrency: 51 }, bounds).ok,
    ).toBe(false);
    expect(
      validateScenarioConfig(
        {
          requestCount: 10,
          requestsPerSecond: 5,
          failureInjection: { networkLatency: { backend: 10_001 } },
        },
        bounds,
      ).ok,
    ).toBe(false);
    expect(
      validateScenarioConfig(
        {
          requestCount: 1000,
          requestsPerSecond: 500,
          concurrency: 50,
          failureInjection: { networkLatency: { backend: 10_000 } },
        },
        bounds,
      ).ok,
    ).toBe(true);
  });

  it("rejects non-object inputs, sparse partition arrays, and invalid pattern params", () => {
    expect(validateScenarioConfig(null).ok).toBe(false);
    expect(validateScenarioConfig([]).ok).toBe(false);

    const sparse = new Array<string>(2);
    sparse[1] = "node-b";
    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        failureInjection: { partitions: [sparse] },
      }).ok,
    ).toBe(false);

    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        patternParams: { bad: Number.NaN },
      }).ok,
    ).toBe(false);
  });

  it("tightens isPlainObject to reject built-in instances and class instances while accepting null-prototype objects", () => {
    expect(isPlainObject({})).toBe(true);
    expect(isPlainObject(Object.create(null))).toBe(true);
    expect(isPlainObject(new Date())).toBe(false);
    expect(isPlainObject(new Map())).toBe(false);
    expect(isPlainObject(new Set())).toBe(false);
    expect(isPlainObject(/abc/)).toBe(false);
    class CustomBox {
      requestCount = 5;
      requestsPerSecond = 5;
    }
    expect(isPlainObject(new CustomBox())).toBe(false);
    expect(validateScenarioConfig(new CustomBox()).ok).toBe(false);
    expect(
      validateScenarioConfig(
        Object.assign(Object.create(null) as Record<string, unknown>, {
          requestCount: 5,
          requestsPerSecond: 5,
        }),
      ).ok,
    ).toBe(true);
  });

  it("requires integer requestCount and concurrency values", () => {
    expect(
      validateScenarioConfig({ requestCount: 1.5, requestsPerSecond: 5 }).ok,
    ).toBe(false);
    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        concurrency: 2.5,
      }).ok,
    ).toBe(false);
    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5.5,
        concurrency: 2,
      }).ok,
    ).toBe(true);
  });

  it("rejects prototype-pollution keys in nodeFailures, networkLatency, and patternParams", () => {
    for (const key of ["__proto__", "constructor", "prototype"]) {
      const nodeFailPayload = JSON.parse(
        `{"requestCount":5,"requestsPerSecond":5,"failureInjection":{"nodeFailures":{"${key}":0.5}}}`,
      ) as unknown;
      expect(validateScenarioConfig(nodeFailPayload).ok).toBe(false);

      const latencyPayload = JSON.parse(
        `{"requestCount":5,"requestsPerSecond":5,"failureInjection":{"networkLatency":{"${key}":50}}}`,
      ) as unknown;
      expect(validateScenarioConfig(latencyPayload).ok).toBe(false);

      const paramPayload = JSON.parse(
        `{"requestCount":5,"requestsPerSecond":5,"patternParams":{"${key}":1}}`,
      ) as unknown;
      expect(validateScenarioConfig(paramPayload).ok).toBe(false);
    }
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("rejects O(N^2) partition groups, self-partitions, oversized node IDs, and excessive partition counts", () => {
    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        failureInjection: { partitions: [["a", "b", "c"]] },
      }).ok,
    ).toBe(false);

    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        failureInjection: { partitions: [["only-one"]] },
      }).ok,
    ).toBe(false);

    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        failureInjection: { partitions: [["node-a", "node-a"]] },
      }).ok,
    ).toBe(false);

    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        failureInjection: { partitions: [["  ", "node-b"]] },
      }).ok,
    ).toBe(false);

    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        failureInjection: { partitions: [["a".repeat(65), "node-b"]] },
      }).ok,
    ).toBe(false);

    const tooManyPartitions = Array.from({ length: 65 }, (_, i) => [
      `n${i}`,
      `m${i}`,
    ]);
    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        failureInjection: { partitions: tooManyPartitions },
      }).ok,
    ).toBe(false);

    const maxPartitions = Array.from({ length: 64 }, (_, i) => [
      `n${i}`,
      `m${i}`,
    ]);
    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        failureInjection: { partitions: maxPartitions },
      }).ok,
    ).toBe(true);
  });

  it("enforces entry count and key/value length caps on nodeFailures, networkLatency, and patternParams", () => {
    const tooManyKeys: Record<string, number> = {};
    for (let i = 0; i < 65; i++) {
      tooManyKeys[`k${i}`] = 0.1;
    }
    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        failureInjection: { nodeFailures: tooManyKeys },
      }).ok,
    ).toBe(false);
    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        failureInjection: { networkLatency: tooManyKeys },
      }).ok,
    ).toBe(false);
    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        patternParams: tooManyKeys,
      }).ok,
    ).toBe(false);

    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        failureInjection: { nodeFailures: { ["n".repeat(129)]: 0.5 } },
      }).ok,
    ).toBe(false);
    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        patternParams: { mode: "x".repeat(129) },
      }).ok,
    ).toBe(false);
    expect(
      validateScenarioConfig({
        requestCount: 5,
        requestsPerSecond: 5,
        patternParams: { mode: "x".repeat(128) },
      }).ok,
    ).toBe(true);
  });
});

describe("createPathTrackingEmitter", () => {
  it("records non-client request_flow hops, deduplicates consecutive hops, and forwards all events", () => {
    const collector = new CollectingEmitter();
    const path = ["gateway"];
    const tracked = createPathTrackingEmitter(collector, path, "req-1");

    tracked.emit({ type: "request_flow", from: "client", to: "gateway", requestId: "req-1" });
    tracked.emit({ type: "request_flow", from: "gateway", to: "pool-a", requestId: "req-1" });
    tracked.emit({ type: "request_flow", from: "gateway", to: "pool-a", requestId: "req-1" });
    tracked.emit({ type: "request_flow", from: "pool-b", to: "service-b", requestId: "req-2" });
    tracked.emit({ type: "processing", node: "pool-a", requestId: "req-1", detail: "working" });
    tracked.emit({ type: "request_flow", from: "pool-a", to: "service-a", requestId: "req-1" });

    expect(path).toEqual(["gateway", "pool-a", "service-a"]);
    expect(collector.events).toHaveLength(6);
  });

  it("records all non-client hops when requestId is omitted", () => {
    const collector = new CollectingEmitter();
    const path = ["lb"];
    const tracked = createPathTrackingEmitter(collector, path);

    tracked.emit({ type: "request_flow", from: "client", to: "lb", requestId: "r1" });
    tracked.emit({ type: "request_flow", from: "lb", to: "backend-1", requestId: "r1" });
    tracked.emit({ type: "request_flow", from: "backend-1", to: "db", requestId: "r2" });

    expect(path).toEqual(["lb", "backend-1", "db"]);
    expect(collector.events).toHaveLength(3);
  });
});
