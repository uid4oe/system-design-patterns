import { describe, it, expect } from "vitest";
import { MetricCollector } from "../eval/metrics.js";
import type { SimulationEmitter, SimulationEvent } from "../stream/types.js";

describe("MetricCollector", () => {
  it("calculates correct aggregate metrics", () => {
    const collector = new MetricCollector();
    collector.start();

    collector.recordLatency(10);
    collector.recordSuccess();
    collector.recordLatency(20);
    collector.recordSuccess();
    collector.recordLatency(100);
    collector.recordError();

    collector.stop();

    const metrics = collector.getAggregateMetrics();

    expect(metrics.totalRequests).toBe(3);
    expect(metrics.successCount).toBe(2);
    expect(metrics.errorCount).toBe(1);
  });

  it("calculates p50 correctly", () => {
    const collector = new MetricCollector();
    collector.start();

    // Add latencies: 10, 20, 30, 40, 50
    for (const ms of [10, 20, 30, 40, 50]) {
      collector.recordLatency(ms);
      collector.recordSuccess();
    }

    collector.stop();
    const metrics = collector.getAggregateMetrics();

    expect(metrics.p50LatencyMs).toBe(30);
  });

  it("calculates p99 correctly", () => {
    const collector = new MetricCollector();
    collector.start();

    for (let i = 1; i <= 100; i++) {
      collector.recordLatency(i);
      collector.recordSuccess();
    }

    collector.stop();
    const metrics = collector.getAggregateMetrics();

    expect(metrics.p99LatencyMs).toBe(99);
  });

  it("returns zero for empty data", () => {
    const collector = new MetricCollector();
    collector.start();
    collector.stop();

    const metrics = collector.getAggregateMetrics();

    expect(metrics.totalRequests).toBe(0);
    expect(metrics.p50LatencyMs).toBe(0);
    expect(metrics.p99LatencyMs).toBe(0);
  });

  it("resets all data", () => {
    const collector = new MetricCollector();
    collector.start();
    collector.recordLatency(50);
    collector.recordSuccess();
    collector.stop();

    collector.reset();
    collector.start();
    collector.stop();

    const metrics = collector.getAggregateMetrics();
    expect(metrics.totalRequests).toBe(0);
  });

  it("calculates throughput based on elapsed time", () => {
    const collector = new MetricCollector();
    collector.start();

    for (let i = 0; i < 10; i++) {
      collector.recordLatency(1);
      collector.recordSuccess();
    }

    collector.stop();
    const metrics = collector.getAggregateMetrics();

    // Throughput should be positive since we recorded requests
    expect(metrics.throughputRps).toBeGreaterThan(0);
  });

  it("uses explicit virtual timestamps in start(t) and stop(t) for deterministic throughput", () => {
    const collector = new MetricCollector();
    collector.start(1000);

    for (const ms of [20, 40, 60, 80, 100]) {
      collector.recordLatency(ms);
      collector.recordSuccess();
    }

    // Snapshot at virtual t=2000ms (1000ms elapsed -> 5 requests/sec)
    expect(collector.snapshot(2000).throughputRps).toBe(5);

    // Stop at virtual t=3500ms (2500ms elapsed -> 2 requests/sec)
    collector.stop(3500);
    const metrics = collector.getAggregateMetrics();
    expect(metrics.totalRequests).toBe(5);
    expect(metrics.p50LatencyMs).toBe(60);
    expect(metrics.p99LatencyMs).toBe(100);
    expect(metrics.throughputRps).toBe(2);
  });

  it("clamps zero or negative virtual elapsed durations to 1ms floor", () => {
    const collector = new MetricCollector();
    collector.start(500);
    collector.recordLatency(12);
    collector.recordSuccess();
    collector.stop(500);

    expect(collector.getAggregateMetrics().throughputRps).toBe(1000);
  });

  it("emitSnapshot() emits live p50, p99, and throughput metric events at virtual timestamp", () => {
    const collector = new MetricCollector();
    const events: SimulationEvent[] = [];
    const emitter: SimulationEmitter = { emit: (e) => events.push(e) };

    collector.start(1000);
    for (const ms of [10, 20, 30, 40, 50, 60, 70, 80, 90, 200]) {
      collector.recordLatency(ms);
      collector.recordSuccess();
    }

    collector.emitSnapshot(emitter, 3000);

    expect(events).toEqual([
      { type: "metric", name: "p50_latency_ms", value: 50, unit: "ms" },
      { type: "metric", name: "p99_latency_ms", value: 200, unit: "ms" },
      { type: "metric", name: "throughput_rps", value: 5, unit: "rps" },
    ]);
  });
});
