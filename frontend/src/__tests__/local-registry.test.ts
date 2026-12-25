import { describe, it, expect } from "vitest";
import {
  LOCAL_PATTERNS,
  getPatternEntry,
  getPatternMetadata,
  loadPatternEvalDataset,
  runLocalEval,
  runLocalSimulation,
} from "../engine/local-registry.ts";

describe("local-registry", () => {
  it("registers all 7 patterns with complete synchronous metadata and lazy eval datasets", async () => {
    const names = LOCAL_PATTERNS.map((p) => p.name);
    expect(names).toEqual([
      "saga",
      "cqrs",
      "load-balancer",
      "pub-sub",
      "circuit-breaker",
      "bulkhead",
      "rate-limiter",
    ]);

    for (const pattern of LOCAL_PATTERNS) {
      expect(getPatternEntry(pattern.name)).toBeDefined();
      expect(getPatternMetadata(pattern.name)).toEqual(pattern.metadata);
      expect(pattern.metadata.nodes.length).toBeGreaterThan(0);
      expect(pattern.metadata.edges.length).toBeGreaterThan(0);
      expect(pattern.metadata.params.length).toBeGreaterThan(0);

      const dataset = await pattern.loadEvalDataset();
      expect(dataset.scenarios.length).toBeGreaterThan(0);
    }
  });

  it("keeps lightweight catalog metadata in exact parity with all 7 pattern packages and ./metadata subpaths", async () => {
    const [modules, metadataSubpaths] = await Promise.all([
      Promise.all([
        import("@system-design-patterns/saga"),
        import("@system-design-patterns/cqrs"),
        import("@system-design-patterns/load-balancer"),
        import("@system-design-patterns/pub-sub"),
        import("@system-design-patterns/circuit-breaker"),
        import("@system-design-patterns/bulkhead"),
        import("@system-design-patterns/rate-limiter"),
      ]),
      Promise.all([
        import("@system-design-patterns/saga/metadata"),
        import("@system-design-patterns/cqrs/metadata"),
        import("@system-design-patterns/load-balancer/metadata"),
        import("@system-design-patterns/pub-sub/metadata"),
        import("@system-design-patterns/circuit-breaker/metadata"),
        import("@system-design-patterns/bulkhead/metadata"),
        import("@system-design-patterns/rate-limiter/metadata"),
      ]),
    ]);

    for (let i = 0; i < modules.length; i++) {
      const mod = modules[i]!;
      const sub = metadataSubpaths[i]!;
      const entry = getPatternEntry(mod.name);
      expect(entry, `Missing catalog entry for "${mod.name}"`).toBeDefined();
      expect(entry?.displayName).toBe(mod.metadata.displayName);
      expect(entry?.description).toBe(mod.description);
      expect(entry?.metadata).toEqual(mod.metadata);
      expect(entry?.metadata).toBe(sub.metadata);
      expect(sub.name).toBe(mod.name);
      expect(sub.description).toBe(mod.description);
    }
  });

  it("runs all 7 patterns cleanly in the browser engine with determinism", async () => {
    for (const pattern of LOCAL_PATTERNS) {
      const scenario = {
        requestCount: 8,
        requestsPerSecond: 10,
        seed: 12345,
      };

      const run1 = await runLocalSimulation(pattern.name, scenario);
      const run2 = await runLocalSimulation(pattern.name, scenario);

      expect(run1.events.length).toBeGreaterThan(0);
      expect(run1.events[run1.events.length - 1]?.type).toBe("done");
      expect(run1.metrics.totalRequests).toBe(8);

      // Identical seed must yield byte-for-byte identical timelines and metrics
      expect(run1.metrics).toEqual(run2.metrics);
      expect(run1.events).toEqual(run2.events);
    }
  });

  it("passes every pattern's built-in eval dataset client-side", async () => {
    for (const pattern of LOCAL_PATTERNS) {
      const dataset = await loadPatternEvalDataset(pattern.name);
      const result = await runLocalEval(pattern.name);
      expect(result.datasetName).toBe(dataset.name);
      expect(result.scenarioScores.length).toBe(dataset.scenarios.length);
      expect(result.overallPassed).toBe(true);
      expect(result.overallScore).toBe(1);
    }
  });

  it("forwards AbortSignal to runLocalEval and aborts cleanly", async () => {
    const { SimulationAbortedError } = await import("@system-design-patterns/core");
    const controller = new AbortController();
    controller.abort();
    await expect(runLocalEval("saga", controller.signal)).rejects.toThrow(
      SimulationAbortedError,
    );
  });

  it("throws on unknown pattern names across simulation, eval, and dataset loaders", async () => {
    await expect(
      runLocalSimulation("non-existent", { requestCount: 5, requestsPerSecond: 5 }),
    ).rejects.toThrow('Unknown pattern "non-existent"');
    await expect(runLocalEval("non-existent")).rejects.toThrow(
      'Unknown pattern "non-existent"',
    );
    await expect(loadPatternEvalDataset("non-existent")).rejects.toThrow(
      'Unknown pattern "non-existent"',
    );
  });
});
