import { describe, it, expect } from "vitest";
import { LOCAL_PATTERNS, runLocalSimulation } from "../engine/local-registry.ts";
import { METRIC_LABELS, formatCustomMetricLabel } from "../engine/metrics-format.ts";
import { PRIMARY_SERIES_BY_PATTERN } from "../components/MetricsCharts.tsx";
import type { ScenarioConfig } from "../types.ts";

const AGGREGATE_METRICS = new Set([
  "p50_latency_ms",
  "p99_latency_ms",
  "throughput_rps",
  "error_rate",
]);

const COVERAGE_SCENARIOS: Record<string, ScenarioConfig[]> = {
  saga: [
    { requestCount: 4, requestsPerSecond: 5, seed: 42 },
    {
      requestCount: 4,
      requestsPerSecond: 5,
      seed: 42,
      failureInjection: { nodeFailures: { inventory: 1.0, payment: 1.0 } },
      patternParams: { compensationRetries: 0 },
    },
  ],
  cqrs: [
    {
      requestCount: 14,
      requestsPerSecond: 15,
      seed: 42,
      patternParams: { writeRatio: 0.5, projectionLagMs: 350, asyncProjection: true },
    },
  ],
  "load-balancer": [
    {
      requestCount: 14,
      requestsPerSecond: 10,
      seed: 42,
      failureInjection: { nodeFailures: { "backend-3": 1.0 } },
      patternParams: { algorithm: "round-robin", failureThreshold: 2 },
    },
  ],
  "pub-sub": [
    {
      requestCount: 6,
      requestsPerSecond: 5,
      seed: 42,
      failureInjection: { nodeFailures: { "sub-2": 1.0 } },
      patternParams: { deliveryMode: "fan-out", topicCount: 1 },
    },
  ],
  "circuit-breaker": [
    {
      requestCount: 16,
      requestsPerSecond: 5,
      seed: 42,
      failureInjection: { nodeFailures: { backend: 0.5 } },
      patternParams: { failureThreshold: 2, cooldownMs: 800, halfOpenMaxProbes: 1 },
    },
    {
      requestCount: 10,
      requestsPerSecond: 10,
      seed: 42,
      failureInjection: { nodeFailures: { backend: 1.0 } },
      patternParams: { failureThreshold: 2, cooldownMs: 4000 },
    },
  ],
  bulkhead: [
    {
      requestCount: 18,
      requestsPerSecond: 20,
      concurrency: 5,
      seed: 42,
      failureInjection: { networkLatency: { "service-a": 450 } },
      patternParams: { maxConcurrency: 2, poolRouting: "weighted-a" },
    },
  ],
  "rate-limiter": [
    {
      requestCount: 14,
      requestsPerSecond: 40,
      concurrency: 3,
      seed: 42,
      patternParams: { maxTokens: 5, refillRate: 3 },
    },
  ],
};

const ALL_PATTERN_NAMES = LOCAL_PATTERNS.map((p) => p.name);

async function collectEmittedMetrics(patternName: string): Promise<Set<string>> {
  const scenarios = COVERAGE_SCENARIOS[patternName] ?? [
    { requestCount: 8, requestsPerSecond: 10, seed: 42 },
  ];
  const metricNames = new Set<string>();
  for (const scenario of scenarios) {
    const { events } = await runLocalSimulation(patternName, scenario);
    for (const ev of events) {
      if (ev.type === "metric" && !AGGREGATE_METRICS.has(ev.name)) {
        metricNames.add(ev.name);
      }
    }
  }
  return metricNames;
}

describe("metric-parity", () => {
  it.each(ALL_PATTERN_NAMES)(
    "explicitly maps every emitted custom metric and chart primary series for %s",
    async (patternName) => {
      const emitted = await collectEmittedMetrics(patternName);
      expect(emitted.size).toBeGreaterThan(0);

      for (const key of emitted) {
        expect(
          METRIC_LABELS[key],
          `Missing METRIC_LABELS entry for "${key}" emitted by "${patternName}"`,
        ).toBeDefined();
        expect(formatCustomMetricLabel(key)).not.toContain("_");
      }

      const primaryConfigs = PRIMARY_SERIES_BY_PATTERN[patternName];
      expect(primaryConfigs?.length).toBeGreaterThan(0);
      for (const cfg of primaryConfigs ?? []) {
        expect(
          emitted.has(cfg.key),
          `PRIMARY_SERIES_BY_PATTERN key "${cfg.key}" is never emitted by "${patternName}"`,
        ).toBe(true);
      }
    },
  );

  it("ensures Bulkhead emits *_rejected exclusively and never legacy *_rejections", async () => {
    const emitted = await collectEmittedMetrics("bulkhead");
    expect(emitted.has("pool-a_rejected")).toBe(true);
    expect(emitted.has("pool-b_rejected")).toBe(true);
    expect(emitted.has("pool-c_rejected")).toBe(true);
    for (const key of emitted) {
      expect(key.endsWith("_rejections")).toBe(false);
    }
  });
});
