import { describe, it, expect, vi } from "vitest";
import { SimulationClock, CollectingEmitter, runEval } from "@system-design-patterns/core";
import type { SimulationEvent } from "@system-design-patterns/core";
import { EventStoreNode } from "../nodes/event-store.js";
import { ReadModelNode } from "../nodes/read-model.js";
import { createSimulator, evalDataset, metadata } from "../index.js";

type RequestFlow = Extract<SimulationEvent, { type: "request_flow" }>;

function makeRequest(id: string, payload = "test") {
  return { id, payload };
}

describe("CQRS Nodes", () => {
  it("EventStore appends events with incrementing sequence and concurrency-safe lookup", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const store = new EventStoreNode(
      { name: "event-store", role: "event-store", latencyMs: 0 },
      42, clock,
    );

    expect(store.getLatestSequence()).toBe(-1);

    await store.run(makeRequest("r1", "user-created"), emitter);
    await store.run(makeRequest("r2", "user-updated"), emitter);

    expect(store.getEventCount()).toBe(2);
    expect(store.getLatestSequence()).toBe(1);
    expect(store.getLastEvent()?.sequence).toBe(1);
    expect(store.getLastEvent()?.type).toBe("user-updated");

    const ev1 = store.consumeEventForRequest("r1");
    const ev2 = store.consumeEventForRequest("r2");
    expect(ev1?.sequence).toBe(0);
    expect(ev2?.sequence).toBe(1);
    expect(store.consumeEventForRequest("r1")).toBeUndefined();
  });

  it("EventStore emits event_store_size metric", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const store = new EventStoreNode(
      { name: "event-store", role: "event-store", latencyMs: 0 },
      42, clock,
    );

    await store.run(makeRequest("r1"), emitter);

    expect(emitter.getMetricValue("event_store_size")).toBe(1);
  });

  it("ReadModel tracks projection lag and preserves monotonic sequence", () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const readModel = new ReadModelNode(
      { name: "read-model", role: "read-model", latencyMs: 0 },
      42, clock,
    );

    clock.advance(1000);
    readModel.project(
      { sequence: 2, type: "test", timestampMs: 500 },
      clock.now(),
      emitter,
    );

    expect(readModel.getLastProjectedSequence()).toBe(2);
    expect(readModel.getProjectionLagMs()).toBe(500);
    expect(emitter.getMetricValue("projection_lag_ms")).toBe(500);

    // Out-of-order earlier event must not move projected sequence backwards
    readModel.project(
      { sequence: 1, type: "earlier", timestampMs: 400 },
      clock.now(),
      emitter,
    );
    expect(readModel.getLastProjectedSequence()).toBe(2);
  });

  it("ReadModel serves reads with projected sequence", async () => {
    const clock = new SimulationClock();
    const emitter = new CollectingEmitter();
    const readModel = new ReadModelNode(
      { name: "read-model", role: "read-model", latencyMs: 0 },
      42, clock,
    );

    readModel.project(
      { sequence: 5, type: "test", timestampMs: 0 },
      0,
      emitter,
    );

    const result = await readModel.run(makeRequest("r1"), emitter);
    expect(result.success).toBe(true);
    expect(result.output).toBe("read-at-seq-5");
  });
});

describe("CQRS Simulator", () => {
  it("exports valid metadata and evalDataset", () => {
    expect(metadata.name).toBe("cqrs");
    expect(metadata.displayName).toBe("CQRS");
    expect(metadata.nodes).toHaveLength(5);
    expect(metadata.params.map((p) => p.key)).toEqual([
      "writeRatio",
      "projectionLagMs",
      "asyncProjection",
    ]);
    expect(evalDataset.scenarios.length).toBeGreaterThan(0);
  });

  it("passes evalDataset via runEval", async () => {
    const result = await runEval({
      simulator: createSimulator(),
      dataset: evalDataset,
    });

    expect(result.overallPassed).toBe(true);
    expect(result.overallScore).toBe(1);
  });

  it("evaluates throughput_rps from post-drain done.aggregateMetrics under async projection", async () => {
    const scenarioConfig = {
      requestCount: 10,
      requestsPerSecond: 20,
      seed: 7,
      patternParams: {
        writeRatio: 0.9,
        projectionLagMs: 600,
        asyncProjection: true,
      },
    };

    const directEmitter = new CollectingEmitter();
    const directRun = await createSimulator().run(scenarioConfig, directEmitter);
    const preDrainSnapshot = directEmitter.getMetricValue("throughput_rps");
    const postDrainThroughput = directRun.metrics.throughputRps;

    // Background async projections continue draining after the last request,
    // lowering true post-drain throughput compared to the last live snapshot.
    expect(preDrainSnapshot).toBeDefined();
    expect(postDrainThroughput).toBeLessThan(preDrainSnapshot!);

    const evalResult = await runEval({
      simulator: createSimulator(),
      dataset: {
        name: "cqrs-post-drain-throughput",
        scenarios: [
          {
            name: "drain-check",
            config: scenarioConfig,
            criteria: [
              {
                name: "throughput_rps",
                threshold: postDrainThroughput,
                comparator: "eq",
                weight: 1,
              },
            ],
          },
        ],
      },
    });

    expect(evalResult.overallPassed).toBe(true);
    expect(evalResult.scenarioScores[0]?.criteriaResults[0]?.actual).toBe(postDrainThroughput);
  });

  it("is deterministic for the same seed", async () => {
    const scenario = {
      requestCount: 20,
      requestsPerSecond: 15,
      seed: 99,
      patternParams: { writeRatio: 0.5, projectionLagMs: 180, asyncProjection: true },
    };

    const em1 = new CollectingEmitter();
    const em2 = new CollectingEmitter();
    const run1 = await createSimulator().run(scenario, em1);
    const run2 = await createSimulator().run(scenario, em2);

    expect(run1.metrics).toEqual(run2.metrics);
    expect(run1.result.requestResults).toEqual(run2.result.requestResults);
    expect(em1.events).toEqual(em2.events);
  });

  it("reproduces omitted-seed runs byte-for-byte via result.seed", async () => {
    let tick = 20_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => ++tick);
    try {
      const scenario = {
        requestCount: 20,
        requestsPerSecond: 15,
        patternParams: { writeRatio: 0.5, projectionLagMs: 180, asyncProjection: true },
      };
      const em1 = new CollectingEmitter();
      const run1 = await createSimulator().run(scenario, em1);
      expect(run1.result.seed).toBeDefined();

      const em2 = new CollectingEmitter();
      const run2 = await createSimulator().run({ ...scenario, seed: run1.result.seed }, em2);

      expect(run2.metrics).toEqual(run1.metrics);
      expect(run2.result.requestResults).toEqual(run1.result.requestResults);
      expect(em2.events).toEqual(em1.events);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("uses async projection when projectionLagMs is 0 but projector networkLatency is injected", async () => {
    const emitter = new CollectingEmitter();
    const { result } = await createSimulator().run(
      {
        requestCount: 30,
        requestsPerSecond: 20,
        seed: 7,
        patternParams: {
          writeRatio: 0.5,
          projectionLagMs: 0,
          asyncProjection: true,
        },
        failureInjection: {
          networkLatency: { projector: 200 },
        },
      },
      emitter,
    );

    const writeResults = result.requestResults.filter((r) => r.path[0] === "command-svc");
    expect(writeResults.length).toBeGreaterThan(0);
    // Async writes return once event-store appends rather than blocking on projector/read-model
    for (const r of writeResults) {
      expect(r.path).toEqual(["command-svc", "event-store"]);
    }

    expect(emitter.getMetricValue("stale_reads") ?? 0).toBeGreaterThan(0);
    expect(emitter.getMetricValue("projection_lag_ms") ?? 0).toBeGreaterThan(100);
  });

  it("uses sync projection when injected projector networkLatency overrides projectionLagMs to 0", async () => {
    const emitter = new CollectingEmitter();
    const { result } = await createSimulator().run(
      {
        requestCount: 20,
        requestsPerSecond: 20,
        seed: 7,
        patternParams: {
          writeRatio: 0.5,
          projectionLagMs: 120,
          asyncProjection: true,
        },
        failureInjection: {
          networkLatency: { projector: 0 },
        },
      },
      emitter,
    );

    const writeResults = result.requestResults.filter((r) => r.path[0] === "command-svc");
    expect(writeResults.length).toBeGreaterThan(0);
    for (const r of writeResults) {
      expect(r.path).toEqual(["command-svc", "event-store", "projector", "read-model"]);
    }
    expect(emitter.getMetricValue("stale_reads")).toBe(0);
    expect(emitter.getMetricValue("projection_lag_ms")).toBe(0);
  });

  it("routes writes through command → event-store → projector → read-model", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      { requestCount: 20, requestsPerSecond: 100, seed: 42 },
      emitter,
    );

    const flows = emitter.events
      .filter((e): e is RequestFlow => e.type === "request_flow")
      .map((e) => `${e.from}→${e.to}`);

    expect(flows).toContain("client→command-svc");
    expect(flows).toContain("command-svc→event-store");
    expect(flows).toContain("event-store→projector");
    expect(flows).toContain("projector→read-model");
  });

  it("routes reads through query-svc → read-model", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      { requestCount: 20, requestsPerSecond: 100, seed: 42 },
      emitter,
    );

    const flows = emitter.events
      .filter((e): e is RequestFlow => e.type === "request_flow")
      .map((e) => `${e.from}→${e.to}`);

    expect(flows).toContain("client→query-svc");
    expect(flows).toContain("query-svc→read-model");
  });

  it("observes stale reads under async projection lag and catches up when projections finish", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      {
        requestCount: 30,
        requestsPerSecond: 20,
        seed: 7,
        patternParams: {
          writeRatio: 0.5,
          projectionLagMs: 400,
          asyncProjection: true,
        },
      },
      emitter,
    );

    const staleReads = emitter.getMetricValue("stale_reads") ?? 0;
    const staleRatio = emitter.getMetricValue("stale_read_ratio") ?? 0;
    const projLag = emitter.getMetricValue("projection_lag_ms") ?? 0;
    const storeSize = emitter.getMetricValue("event_store_size") ?? 0;

    expect(staleReads).toBeGreaterThan(0);
    expect(staleRatio).toBeGreaterThan(0);
    expect(staleRatio).toBeLessThanOrEqual(1);
    expect(projLag).toBeGreaterThan(200);

    // Every stored event must eventually be projected onto read-model before simulation finishes
    const projectFlows = emitter.events.filter(
      (e): e is RequestFlow =>
        e.type === "request_flow" && e.from === "projector" && e.to === "read-model",
    );
    expect(projectFlows).toHaveLength(storeSize);
  });

  it("eliminates stale reads when asyncProjection is false", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      {
        requestCount: 20,
        requestsPerSecond: 20,
        seed: 7,
        patternParams: {
          writeRatio: 0.5,
          projectionLagMs: 200,
          asyncProjection: false,
        },
      },
      emitter,
    );

    expect(emitter.getMetricValue("stale_reads")).toBe(0);
    expect(emitter.getMetricValue("stale_read_ratio")).toBe(0);
  });

  it("emits write and read labels on request_flow", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      { requestCount: 20, requestsPerSecond: 100, seed: 42 },
      emitter,
    );

    const flows = emitter.events.filter(
      (e): e is RequestFlow => e.type === "request_flow",
    );

    const writeFlows = flows.filter((e) => e.label === "write");
    const readFlows = flows.filter((e) => e.label === "read");

    expect(writeFlows.length).toBeGreaterThan(0);
    expect(readFlows.length).toBeGreaterThan(0);
  });

  it("emits CQRS-specific metrics", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      { requestCount: 20, requestsPerSecond: 100, seed: 42 },
      emitter,
    );

    expect(emitter.getMetricValue("write_count")).toBeGreaterThan(0);
    expect(emitter.getMetricValue("read_count")).toBeGreaterThan(0);
    expect(emitter.getMetricValue("event_store_size")).toBeGreaterThan(0);
    expect(emitter.getMetricValue("stale_read_ratio")).toBeDefined();
    expect(emitter.getMetricValue("projection_lag_ms")).toBeDefined();
  });

  it("event store grows with writes only", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      { requestCount: 20, requestsPerSecond: 100, seed: 42 },
      emitter,
    );

    const writeCount = emitter.getMetricValue("write_count") ?? 0;
    const storeSize = emitter.getMetricValue("event_store_size") ?? 0;

    expect(storeSize).toBe(writeCount);
  });

  it("returns failing node output and omits unreached nodes on event-store or projector failure", async () => {
    const emStore = new CollectingEmitter();
    const storeRun = await createSimulator().run(
      {
        requestCount: 15,
        requestsPerSecond: 50,
        seed: 42,
        failureInjection: { nodeFailures: { "event-store": 1.0 } },
      },
      emStore,
    );

    const failedStoreWrites = storeRun.result.requestResults.filter((r) => !r.success);
    expect(failedStoreWrites.length).toBeGreaterThan(0);
    for (const r of failedStoreWrites) {
      expect(r.error).toBe("failure");
      expect(r.error).not.toContain("command-validated");
      expect(r.path).toEqual(["command-svc", "event-store"]);
    }

    const emProj = new CollectingEmitter();
    const projRun = await createSimulator().run(
      {
        requestCount: 15,
        requestsPerSecond: 50,
        seed: 42,
        patternParams: { asyncProjection: false },
        failureInjection: { nodeFailures: { projector: 1.0 } },
      },
      emProj,
    );

    const failedProjWrites = projRun.result.requestResults.filter((r) => !r.success);
    expect(failedProjWrites.length).toBeGreaterThan(0);
    for (const r of failedProjWrites) {
      expect(r.error).toBe("failure");
      expect(r.error).not.toContain("command-validated");
      expect(r.path).toEqual(["command-svc", "event-store", "projector"]);
    }
  });

  it("wires fault injection for query-svc and partitions across nodes", async () => {
    const emQuery = new CollectingEmitter();
    const queryRun = await createSimulator().run(
      {
        requestCount: 15,
        requestsPerSecond: 50,
        seed: 42,
        failureInjection: { nodeFailures: { "query-svc": 1.0 } },
      },
      emQuery,
    );

    const failedReads = queryRun.result.requestResults.filter(
      (r) => !r.success && r.path[0] === "query-svc",
    );
    expect(failedReads.length).toBeGreaterThan(0);
    for (const r of failedReads) {
      expect(r.path).toEqual(["query-svc"]);
    }

    const emPart = new CollectingEmitter();
    const partRun = await createSimulator().run(
      {
        requestCount: 10,
        requestsPerSecond: 50,
        seed: 42,
        patternParams: { writeRatio: 0.9 },
        failureInjection: { partitions: [["command-svc", "event-store"]] },
      },
      emPart,
    );

    const partFailed = partRun.result.requestResults.filter((r) => !r.success);
    expect(partFailed.length).toBeGreaterThan(0);
    for (const r of partFailed) {
      expect(r.error).toBe("network-partition");
      expect(r.path).toEqual(["command-svc"]);
    }
  });

  it("forwards AbortSignal cleanly", async () => {
    const controller = new AbortController();
    controller.abort();
    const emitter = new CollectingEmitter();

    const { result } = await createSimulator().run(
      { requestCount: 10, requestsPerSecond: 5, seed: 1 },
      emitter,
      { signal: controller.signal },
    );

    expect(result.aborted).toBe(true);
    expect(result.requestResults).toHaveLength(0);
  });

  it("emits proper event envelope", async () => {
    const emitter = new CollectingEmitter();
    const simulator = createSimulator();

    await simulator.run(
      { requestCount: 5, requestsPerSecond: 100, seed: 1 },
      emitter,
    );

    const firstFive = emitter.events.slice(0, 5);
    expect(firstFive.every((e) => e.type === "node_start")).toBe(true);

    const last = emitter.events[emitter.events.length - 1];
    expect(last?.type).toBe("done");
  });
});
