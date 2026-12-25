import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  parseDataset,
  scoreCriteria,
  CollectingEmitter,
  runEval,
} from "../eval/datasets.js";
import { SimulationAbortedError } from "../simulation/clock.js";
import { loadDataset } from "../node-eval.js";
import type { PatternSimulator } from "../simulation/types.js";
import type { EvalDataset } from "../eval/datasets.js";

describe("scoreCriteria", () => {
  it("passes when actual < threshold for lt comparator", () => {
    const result = scoreCriteria(5, {
      name: "latency",
      threshold: 10,
      comparator: "lt",
      weight: 1,
    });
    expect(result.passed).toBe(true);
    expect(result.actual).toBe(5);
  });

  it("fails when actual >= threshold for lt comparator", () => {
    const result = scoreCriteria(15, {
      name: "latency",
      threshold: 10,
      comparator: "lt",
      weight: 1,
    });
    expect(result.passed).toBe(false);
  });

  it("passes when actual > threshold for gt comparator", () => {
    const result = scoreCriteria(20, {
      name: "throughput",
      threshold: 10,
      comparator: "gt",
      weight: 1,
    });
    expect(result.passed).toBe(true);
  });

  it("passes when actual equals threshold for eq comparator", () => {
    const result = scoreCriteria(1.0, {
      name: "rate",
      threshold: 1.0,
      comparator: "eq",
      weight: 1,
    });
    expect(result.passed).toBe(true);
  });

  it("fails when actual differs from threshold for eq comparator", () => {
    const result = scoreCriteria(0.5, {
      name: "rate",
      threshold: 1.0,
      comparator: "eq",
      weight: 1,
    });
    expect(result.passed).toBe(false);
  });
});

describe("CollectingEmitter", () => {
  it("stores all emitted events", () => {
    const emitter = new CollectingEmitter();
    emitter.emit({ type: "node_start", node: "a", role: "test" });
    emitter.emit({ type: "processing", node: "a", requestId: "r1", detail: "working" });

    expect(emitter.events).toHaveLength(2);
  });

  it("retrieves metric values", () => {
    const emitter = new CollectingEmitter();
    emitter.emit({ type: "metric", name: "error_rate", value: 0.05, unit: "ratio" });
    emitter.emit({ type: "metric", name: "error_rate", value: 0.1, unit: "ratio" });

    // Returns the last emitted value
    expect(emitter.getMetricValue("error_rate")).toBe(0.1);
  });

  it("retrieves aggregate metrics from done event", () => {
    const emitter = new CollectingEmitter();
    emitter.emit({
      type: "done",
      totalDurationMs: 1000,
      aggregateMetrics: {
        totalRequests: 50,
        successCount: 45,
        errorCount: 5,
        p50LatencyMs: 20,
        p99LatencyMs: 100,
        throughputRps: 50,
      },
    });

    const metrics = emitter.getAggregateMetrics();
    expect(metrics?.totalRequests).toBe(50);
    expect(metrics?.errorCount).toBe(5);
  });

  it("returns undefined when metric not found", () => {
    const emitter = new CollectingEmitter();
    expect(emitter.getMetricValue("nonexistent")).toBeUndefined();
    expect(emitter.getAggregateMetrics()).toBeUndefined();
  });
});

describe("runEval", () => {
  it("runs scenarios and scores against criteria", async () => {
    const mockSimulator: PatternSimulator = {
      async run(_scenario, emitter) {
        emitter.emit({ type: "metric", name: "error_rate", value: 0.02, unit: "ratio" });
        const metrics = {
          totalRequests: 100,
          successCount: 98,
          errorCount: 2,
          p50LatencyMs: 20,
          p99LatencyMs: 80,
          throughputRps: 100,
        };
        emitter.emit({ type: "done", totalDurationMs: 1000, aggregateMetrics: metrics });
        return { result: { totalDurationMs: 1000, requestResults: [] }, metrics };
      },
    };

    const dataset: EvalDataset = {
      name: "test-eval",
      scenarios: [
        {
          name: "basic",
          config: { requestCount: 100, requestsPerSecond: 10 },
          criteria: [
            { name: "error_rate", threshold: 0.05, comparator: "lt", weight: 1 },
          ],
        },
      ],
    };

    const result = await runEval({ simulator: mockSimulator, dataset });

    expect(result.datasetName).toBe("test-eval");
    expect(result.overallPassed).toBe(true);
    expect(result.scenarioScores).toHaveLength(1);
    expect(result.scenarioScores[0]?.passed).toBe(true);
  });

  it("fails scenario when criteria not met", async () => {
    const mockSimulator: PatternSimulator = {
      async run(_scenario, emitter) {
        emitter.emit({ type: "metric", name: "error_rate", value: 0.2, unit: "ratio" });
        const metrics = {
          totalRequests: 100, successCount: 80, errorCount: 20,
          p50LatencyMs: 50, p99LatencyMs: 200, throughputRps: 50,
        };
        emitter.emit({ type: "done", totalDurationMs: 2000, aggregateMetrics: metrics });
        return { result: { totalDurationMs: 2000, requestResults: [] }, metrics };
      },
    };

    const dataset: EvalDataset = {
      name: "fail-eval",
      scenarios: [
        {
          name: "should-fail",
          config: { requestCount: 100, requestsPerSecond: 10 },
          criteria: [
            { name: "error_rate", threshold: 0.05, comparator: "lt", weight: 1 },
          ],
        },
      ],
    };

    const result = await runEval({ simulator: mockSimulator, dataset });

    expect(result.overallPassed).toBe(false);
    expect(result.scenarioScores[0]?.passed).toBe(false);
  });

  it("resolves well-known aggregate metrics", async () => {
    const mockSimulator: PatternSimulator = {
      async run(_scenario, emitter) {
        const metrics = {
          totalRequests: 100, successCount: 90, errorCount: 10,
          p50LatencyMs: 25, p99LatencyMs: 95, throughputRps: 80,
        };
        emitter.emit({ type: "done", totalDurationMs: 1000, aggregateMetrics: metrics });
        return { result: { totalDurationMs: 1000, requestResults: [] }, metrics };
      },
    };

    const dataset: EvalDataset = {
      name: "aggregate-test",
      scenarios: [
        {
          name: "check-p99",
          config: { requestCount: 100, requestsPerSecond: 10 },
          criteria: [
            { name: "p99_latency_ms", threshold: 100, comparator: "lt", weight: 1 },
          ],
        },
      ],
    };

    const result = await runEval({ simulator: mockSimulator, dataset });
    expect(result.overallPassed).toBe(true);
  });

  it("fails unknown metric names instead of silently passing as 0", async () => {
    const mockSimulator: PatternSimulator = {
      async run(_scenario, emitter) {
        const metrics = {
          totalRequests: 10, successCount: 10, errorCount: 0,
          p50LatencyMs: 10, p99LatencyMs: 20, throughputRps: 10,
        };
        emitter.emit({ type: "done", totalDurationMs: 1000, aggregateMetrics: metrics });
        return { result: { totalDurationMs: 1000, requestResults: [] }, metrics };
      },
    };

    const dataset: EvalDataset = {
      name: "missing-metric",
      scenarios: [
        {
          name: "check-missing",
          config: { requestCount: 10, requestsPerSecond: 10 },
          criteria: [
            { name: "misspelled_metric", threshold: 1, comparator: "lt", weight: 1 },
          ],
        },
      ],
    };

    const result = await runEval({ simulator: mockSimulator, dataset });
    expect(result.overallPassed).toBe(false);
    expect(result.scenarioScores[0]?.criteriaResults[0]?.missing).toBe(true);
    expect(result.scenarioScores[0]?.criteriaResults[0]?.passed).toBe(false);

    const protoResult = await runEval({
      simulator: mockSimulator,
      dataset: {
        name: "proto-metric",
        scenarios: [
          {
            name: "proto",
            config: { requestCount: 10, requestsPerSecond: 10 },
            criteria: [{ name: "toString", threshold: 1, comparator: "lt", weight: 1 }],
          },
        ],
      },
    });
    expect(protoResult.overallPassed).toBe(false);
    expect(protoResult.scenarioScores[0]?.criteriaResults[0]?.missing).toBe(true);
  });

  it("computes weighted score by index when two criteria share the same metric name", async () => {
    const mockSimulator: PatternSimulator = {
      async run(_scenario, emitter) {
        emitter.emit({ type: "metric", name: "ratio", value: 0.5, unit: "ratio" });
        const metrics = {
          totalRequests: 10, successCount: 5, errorCount: 5,
          p50LatencyMs: 10, p99LatencyMs: 20, throughputRps: 10,
        };
        emitter.emit({ type: "done", totalDurationMs: 1000, aggregateMetrics: metrics });
        return { result: { totalDurationMs: 1000, requestResults: [] }, metrics };
      },
    };

    const dataset: EvalDataset = {
      name: "band-check",
      scenarios: [
        {
          name: "range",
          config: { requestCount: 10, requestsPerSecond: 10 },
          criteria: [
            { name: "ratio", threshold: 0.2, comparator: "gt", weight: 1 },
            { name: "ratio", threshold: 0.4, comparator: "lt", weight: 3 },
          ],
        },
      ],
    };

    const result = await runEval({ simulator: mockSimulator, dataset });
    expect(result.overallPassed).toBe(false);
    expect(result.overallScore).toBeCloseTo(0.25);
  });

  it("prefers done.aggregateMetrics over stale intermediate aggregate metric snapshots", async () => {
    const mockSimulator: PatternSimulator = {
      async run(_scenario, emitter) {
        // Stale intermediate snapshots emitted before background async drain completes.
        emitter.emit({ type: "metric", name: "throughput_rps", value: 100, unit: "rps" });
        emitter.emit({ type: "metric", name: "p50_latency_ms", value: 10, unit: "ms" });
        emitter.emit({ type: "metric", name: "p99_latency_ms", value: 20, unit: "ms" });
        emitter.emit({ type: "metric", name: "error_rate", value: 0.9, unit: "ratio" });

        const finalMetrics = {
          totalRequests: 20,
          successCount: 19,
          errorCount: 1,
          p50LatencyMs: 45,
          p99LatencyMs: 95,
          throughputRps: 25,
        };
        emitter.emit({ type: "done", totalDurationMs: 800, aggregateMetrics: finalMetrics });
        return { result: { totalDurationMs: 800, requestResults: [] }, metrics: finalMetrics };
      },
    };

    const result = await runEval({
      simulator: mockSimulator,
      dataset: {
        name: "prefer-aggregate",
        scenarios: [
          {
            name: "post-drain",
            config: { requestCount: 20, requestsPerSecond: 10 },
            criteria: [
              { name: "throughput_rps", threshold: 25, comparator: "eq", weight: 1 },
              { name: "p50_latency_ms", threshold: 45, comparator: "eq", weight: 1 },
              { name: "p99_latency_ms", threshold: 95, comparator: "eq", weight: 1 },
              { name: "error_rate", threshold: 0.05, comparator: "eq", weight: 1 },
            ],
          },
        ],
      },
    });

    expect(result.overallPassed).toBe(true);
    expect(result.overallScore).toBe(1);
    const actuals = result.scenarioScores[0]?.criteriaResults.map((r) => r.actual);
    expect(actuals).toEqual([25, 45, 95, 0.05]);
  });

  it("falls back to unweighted pass ratio when programmatic criteria have zero total weight", async () => {
    const mockSimulator: PatternSimulator = {
      async run(_scenario, emitter) {
        const metrics = {
          totalRequests: 10,
          successCount: 8,
          errorCount: 2,
          p50LatencyMs: 10,
          p99LatencyMs: 20,
          throughputRps: 10,
        };
        emitter.emit({ type: "done", totalDurationMs: 1000, aggregateMetrics: metrics });
        return { result: { totalDurationMs: 1000, requestResults: [] }, metrics };
      },
    };

    const allPass = await runEval({
      simulator: mockSimulator,
      dataset: {
        name: "zero-weight-pass",
        scenarios: [
          {
            name: "s1",
            config: { requestCount: 10, requestsPerSecond: 10 },
            criteria: [
              { name: "error_rate", threshold: 0.5, comparator: "lt", weight: 0 },
              { name: "p99_latency_ms", threshold: 50, comparator: "lt", weight: 0 },
            ],
          },
        ],
      },
    });
    expect(allPass.overallPassed).toBe(true);
    expect(allPass.overallScore).toBe(1);

    const halfPass = await runEval({
      simulator: mockSimulator,
      dataset: {
        name: "zero-weight-half",
        scenarios: [
          {
            name: "s1",
            config: { requestCount: 10, requestsPerSecond: 10 },
            criteria: [
              { name: "error_rate", threshold: 0.5, comparator: "lt", weight: 0 },
              { name: "error_rate", threshold: 0.05, comparator: "lt", weight: 0 },
            ],
          },
        ],
      },
    });
    expect(halfPass.overallPassed).toBe(false);
    expect(halfPass.overallScore).toBeCloseTo(0.5);
  });

  it("returns overallPassed=false for an empty scenario list", async () => {
    const mockSimulator: PatternSimulator = {
      async run() {
        throw new Error("should not be called");
      },
    };
    const result = await runEval({
      simulator: mockSimulator,
      dataset: { name: "empty", scenarios: [] },
    });
    expect(result.overallPassed).toBe(false);
    expect(result.overallScore).toBe(0);
  });

  it("aborts cleanly when AbortSignal is already aborted or aborts mid-eval", async () => {
    let calls = 0;
    const controller = new AbortController();
    const mockSimulator: PatternSimulator = {
      async run(_scenario, emitter, options) {
        calls++;
        if (options?.signal?.aborted) {
          return {
            result: { totalDurationMs: 0, requestResults: [], aborted: true },
            metrics: {
              totalRequests: 0, successCount: 0, errorCount: 0,
              p50LatencyMs: 0, p99LatencyMs: 0, throughputRps: 0,
            },
          };
        }
        controller.abort();
        emitter.emit({
          type: "done",
          totalDurationMs: 10,
          aggregateMetrics: {
            totalRequests: 1, successCount: 1, errorCount: 0,
            p50LatencyMs: 5, p99LatencyMs: 5, throughputRps: 100,
          },
        });
        return {
          result: { totalDurationMs: 10, requestResults: [] },
          metrics: {
            totalRequests: 1, successCount: 1, errorCount: 0,
            p50LatencyMs: 5, p99LatencyMs: 5, throughputRps: 100,
          },
        };
      },
    };

    const dataset: EvalDataset = {
      name: "abort-eval",
      scenarios: [
        {
          name: "s1",
          config: { requestCount: 5, requestsPerSecond: 5 },
          criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
        },
        {
          name: "s2",
          config: { requestCount: 5, requestsPerSecond: 5 },
          criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
        },
      ],
    };

    await expect(
      runEval({ simulator: mockSimulator, dataset, signal: controller.signal }),
    ).rejects.toThrow(SimulationAbortedError);
    expect(calls).toBe(1);

    const preAborted = new AbortController();
    preAborted.abort();
    calls = 0;
    await expect(
      runEval({ simulator: mockSimulator, dataset, signal: preAborted.signal }),
    ).rejects.toThrow(SimulationAbortedError);
    expect(calls).toBe(0);

    await expect(
      runEval({
        simulator: mockSimulator,
        dataset: { name: "empty-aborted", scenarios: [] },
        signal: preAborted.signal,
      }),
    ).rejects.toThrow(SimulationAbortedError);
  });
});

describe("parseDataset & loadDataset", () => {
  it("validates scenario config bounds and optional fields in parseDataset", () => {
    expect(() =>
      parseDataset({
        name: "   ",
        scenarios: [],
      }),
    ).toThrow(/Invalid dataset/);

    expect(() =>
      parseDataset({
        name: "bad",
        scenarios: [{ name: "  ", config: { requestCount: 5, requestsPerSecond: 5 }, criteria: [] }],
      }),
    ).toThrow(/Invalid scenario/);

    expect(() =>
      parseDataset({
        name: "bad",
        scenarios: [{ name: "s1", config: { requestCount: 0, requestsPerSecond: 5 }, criteria: [] }],
      }),
    ).toThrow(/Invalid scenario/);

    expect(() =>
      parseDataset({
        name: "bad",
        scenarios: [{ name: "s1", config: { requestCount: 0.5, requestsPerSecond: 5 }, criteria: [] }],
      }),
    ).toThrow(/Invalid scenario/);

    expect(() =>
      parseDataset({
        name: "bad",
        scenarios: [
          {
            name: "s1",
            config: { requestCount: 5, requestsPerSecond: 5, concurrency: 0 },
            criteria: [],
          },
        ],
      }),
    ).toThrow(/Invalid scenario/);

    expect(() =>
      parseDataset({
        name: "bad",
        scenarios: [
          {
            name: "s1",
            config: { requestCount: 5, requestsPerSecond: 5, seed: Number.NaN },
            criteria: [],
          },
        ],
      }),
    ).toThrow(/Invalid scenario/);

    expect(() =>
      parseDataset({
        name: "bad",
        scenarios: [
          {
            name: "s1",
            config: { requestCount: 5, requestsPerSecond: 5, realTime: "yes" },
            criteria: [],
          },
        ],
      }),
    ).toThrow(/Invalid scenario/);

    expect(() =>
      parseDataset({
        name: "bad",
        scenarios: [
          {
            name: "s1",
            config: {
              requestCount: 5,
              requestsPerSecond: 5,
              failureInjection: { nodeFailures: { svc: 1.5 } },
            },
            criteria: [],
          },
        ],
      }),
    ).toThrow(/Invalid scenario/);

    expect(() =>
      parseDataset({
        name: "bad",
        scenarios: [
          {
            name: "s1",
            config: {
              requestCount: 5,
              requestsPerSecond: 5,
              failureInjection: { networkLatency: { svc: -1 } },
            },
            criteria: [],
          },
        ],
      }),
    ).toThrow(/Invalid scenario/);

    const sparsePartition = new Array<string>(2);
    sparsePartition[1] = "b";
    expect(() =>
      parseDataset({
        name: "bad",
        scenarios: [
          {
            name: "s1",
            config: {
              requestCount: 5,
              requestsPerSecond: 5,
              failureInjection: { partitions: [sparsePartition] },
            },
            criteria: [],
          },
        ],
      }),
    ).toThrow(/Invalid scenario/);

    expect(() =>
      parseDataset({
        name: "bad",
        scenarios: [
          {
            name: "s1",
            config: {
              requestCount: 5,
              requestsPerSecond: 5,
              failureInjection: { partitions: [["a", 123]] },
            },
            criteria: [],
          },
        ],
      }),
    ).toThrow(/Invalid scenario/);

    expect(() =>
      parseDataset({
        name: "bad",
        scenarios: [
          {
            name: "s1",
            config: {
              requestCount: 5,
              requestsPerSecond: 5,
              patternParams: { bad: { nested: true } },
            },
            criteria: [],
          },
        ],
      }),
    ).toThrow(/Invalid scenario/);

    expect(() =>
      parseDataset({
        name: "bad",
        scenarios: [
          {
            name: "s1",
            config: { requestCount: 5, requestsPerSecond: 5 },
            criteria: [{ name: "  ", threshold: 1, comparator: "lt", weight: 1 }],
          },
        ],
      }),
    ).toThrow(/Invalid criteria/);

    for (const badRps of [1e-308, 0.01, 0]) {
      expect(() =>
        parseDataset({
          name: "bad",
          scenarios: [
            {
              name: "s1",
              config: { requestCount: 5, requestsPerSecond: badRps },
              criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
            },
          ],
        }),
      ).toThrow(/Invalid scenario/);
    }

    for (const badWeight of [0, -1, Number.NaN]) {
      expect(() =>
        parseDataset({
          name: "bad",
          scenarios: [
            {
              name: "s1",
              config: { requestCount: 5, requestsPerSecond: 5 },
              criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: badWeight }],
            },
          ],
        }),
      ).toThrow(/Invalid criteria/);
    }

    const minRpsValid = parseDataset({
      name: "min-rps",
      scenarios: [
        {
          name: "s1",
          config: { requestCount: 5, requestsPerSecond: 0.1 },
          criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
        },
      ],
    });
    expect(minRpsValid.scenarios[0]?.config.requestsPerSecond).toBe(0.1);

    const valid = parseDataset({
      name: "valid-full",
      scenarios: [
        {
          name: "s1",
          config: {
            requestCount: 10,
            requestsPerSecond: 5,
            concurrency: 2,
            seed: 42,
            realTime: false,
            failureInjection: {
              nodeFailures: { svc: 0.5 },
              networkLatency: { svc: 100 },
              partitions: [["a", "b"]],
            },
            patternParams: { retries: 2, mode: "fan-out", async: true },
          },
          criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
        },
      ],
    });
    expect(valid.scenarios).toHaveLength(1);
  });

  it("loads a valid dataset JSON file via loadDataset", () => {
    const dir = mkdtempSync(join(tmpdir(), "sdp-dataset-"));
    try {
      const file = join(dir, "scenarios.json");
      writeFileSync(
        file,
        JSON.stringify({
          name: "disk-eval",
          scenarios: [
            {
              name: "s1",
              config: { requestCount: 5, requestsPerSecond: 5, seed: 42 },
              criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
            },
          ],
        }),
      );
      const parsed = loadDataset(file);
      expect(parsed.name).toBe("disk-eval");
      expect(parsed.scenarios).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("forwards bounds, dataset caps, and sourceLabel through loadDataset", () => {
    const dir = mkdtempSync(join(tmpdir(), "sdp-dataset-bounds-"));
    try {
      const boundedFile = join(dir, "bounded.json");
      writeFileSync(
        boundedFile,
        JSON.stringify({
          name: "bounded-disk-eval",
          scenarios: [
            {
              name: "burst",
              config: { requestCount: 250, requestsPerSecond: 20 },
              criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
            },
          ],
        }),
      );

      expect(() =>
        loadDataset(boundedFile, { bounds: { maxRequestCount: 100 } }),
      ).toThrow(/Invalid scenario "burst".*requestCount/);

      const loaded = loadDataset(boundedFile, {
        bounds: { maxRequestCount: 250, maxRequestsPerSecond: 50 },
        maxScenarios: 1,
        maxCriteriaPerScenario: 1,
      });
      expect(loaded.name).toBe("bounded-disk-eval");
      expect(loaded.scenarios[0]?.config.requestCount).toBe(250);

      const invalidFile = join(dir, "invalid.json");
      writeFileSync(invalidFile, JSON.stringify({ name: "broken" }));
      expect(() =>
        loadDataset(invalidFile, { sourceLabel: "patterns/demo/invalid.json" }),
      ).toThrow(/Invalid dataset at patterns\/demo\/invalid\.json/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces default and custom scenario/criteria caps and forwards ScenarioBounds", () => {
    const makeScenario = (idx: number) => ({
      name: `s-${idx}`,
      config: { requestCount: 5, requestsPerSecond: 5 },
      criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
    });

    const tooManyScenarios = Array.from({ length: 101 }, (_, i) => makeScenario(i));
    expect(() =>
      parseDataset({ name: "huge", scenarios: tooManyScenarios }, "huge.json"),
    ).toThrow(/too many scenarios/);

    const tooManyCriteria = Array.from({ length: 51 }, (_, i) => ({
      name: `m-${i}`,
      threshold: 1,
      comparator: "lt",
      weight: 1,
    }));
    expect(() =>
      parseDataset({
        name: "noisy",
        scenarios: [
          {
            name: "s1",
            config: { requestCount: 5, requestsPerSecond: 5 },
            criteria: tooManyCriteria,
          },
        ],
      }),
    ).toThrow(/too many criteria/);

    expect(() =>
      parseDataset(
        {
          name: "custom-limit",
          scenarios: [makeScenario(0), makeScenario(1), makeScenario(2)],
        },
        "custom.json",
        { maxScenarios: 2 },
      ),
    ).toThrow(/too many scenarios \(max 2\)/);

    expect(() =>
      parseDataset(
        {
          name: "bounded",
          scenarios: [
            {
              name: "over-limit",
              config: { requestCount: 500, requestsPerSecond: 5 },
              criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
            },
          ],
        },
        "bounded.json",
        { bounds: { maxRequestCount: 100 } },
      ),
    ).toThrow(/Invalid scenario "over-limit"/);

    const withinBounds = parseDataset(
      {
        name: "bounded-ok",
        scenarios: [
          {
            name: "ok",
            config: { requestCount: 100, requestsPerSecond: 5 },
            criteria: [{ name: "error_rate", threshold: 0.5, comparator: "lt", weight: 1 }],
          },
        ],
      },
      "bounded-ok.json",
      { bounds: { maxRequestCount: 100 }, maxScenarios: 1, maxCriteriaPerScenario: 1 },
    );
    expect(withinBounds.scenarios).toHaveLength(1);
  });
});
