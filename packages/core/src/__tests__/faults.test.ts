import { describe, it, expect } from "vitest";
import { SimpleNode } from "../node/simple-node.js";
import {
  applyFaultInjection,
  readNumberParam,
  readStringParam,
  readBooleanParam,
} from "../simulation/faults.js";
import type { SimulationRequest, NodeResult } from "../node/types.js";
import type { SimulationEvent } from "../stream/types.js";

class EchoNode extends SimpleNode {
  protected async handleRequest(request: SimulationRequest): Promise<NodeResult> {
    return {
      output: `ok-${request.id}`,
      durationMs: 0,
      success: true,
      metrics: this.getMetrics(),
    };
  }
}

describe("applyFaultInjection", () => {
  it("applies failure rates, latency overrides, and bidirectional partitions", async () => {
    const a = new EchoNode({ name: "node-a", role: "svc", latencyMs: 10 }, 1);
    const b = new EchoNode({ name: "node-b", role: "svc", latencyMs: 10 }, 2);

    applyFaultInjection([a, b], {
      requestCount: 1,
      requestsPerSecond: 10,
      failureInjection: {
        nodeFailures: { "node-a": 1 },
        networkLatency: { "node-b": 75 },
        partitions: [["node-a", "node-b"]],
      },
    });

    const events: SimulationEvent[] = [];
    const resA = await a.run({ id: "r1", payload: "p" }, { emit: (e) => events.push(e) });
    const resB = await b.run({ id: "r2", payload: "p" }, { emit: (e) => events.push(e) });

    expect(resA.success).toBe(false);
    expect(resB.success).toBe(true);
    expect(resB.durationMs).toBeGreaterThanOrEqual(60);
    expect(resB.durationMs).toBeLessThanOrEqual(90);
    expect(a.isPartitionedFrom("node-b")).toBe(true);
    expect(b.isPartitionedFrom("node-a")).toBe(true);
  });

  it("ignores unknown node IDs before building peer sets", () => {
    const a = new EchoNode({ name: "node-a", role: "svc", latencyMs: 10 }, 1);
    const b = new EchoNode({ name: "node-b", role: "svc", latencyMs: 10 }, 2);

    applyFaultInjection([a, b], {
      requestCount: 1,
      requestsPerSecond: 10,
      failureInjection: {
        partitions: [
          ["ghost-1", "ghost-2", "ghost-3"],
          ["node-a", "ghost-only"],
          ["node-a", "node-b"],
        ],
      },
    });

    expect(a.isPartitionedFrom("ghost-only")).toBe(false);
    expect(a.isPartitionedFrom("ghost-1")).toBe(false);
    expect(a.isPartitionedFrom("node-b")).toBe(true);
    expect(b.isPartitionedFrom("node-a")).toBe(true);
  });

  it("deduplicates repeated valid node IDs in partition groups without quadratic blowup", () => {
    const a = new EchoNode({ name: "node-a", role: "svc", latencyMs: 10 }, 1);
    const b = new EchoNode({ name: "node-b", role: "svc", latencyMs: 10 }, 2);
    const repeated = Array.from({ length: 50_000 }, () => "node-a");

    const startedAt = performance.now();
    applyFaultInjection([a, b], {
      requestCount: 1,
      requestsPerSecond: 10,
      failureInjection: {
        partitions: [repeated, [...repeated, "node-b"]],
      },
    });
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(250);
    expect(a.isPartitionedFrom("node-a")).toBe(false);
    expect(a.isPartitionedFrom("node-b")).toBe(true);
    expect(b.isPartitionedFrom("node-a")).toBe(true);
  });
});

describe("pattern parameter readers", () => {
  it("clamps numeric params and handles missing/invalid values", () => {
    expect(readNumberParam({ threshold: 5 }, "threshold", 3, 1, 10)).toBe(5);
    expect(readNumberParam({ threshold: 50 }, "threshold", 3, 1, 10)).toBe(10);
    expect(readNumberParam({ threshold: -4 }, "threshold", 3, 1, 10)).toBe(1);
    expect(readNumberParam({ threshold: Number.NaN }, "threshold", 3, 1, 10)).toBe(3);
    expect(readNumberParam(undefined, "threshold", 3, 1, 10)).toBe(3);
    expect(readNumberParam({}, "toString", 3, 1, 10)).toBe(3);
  });

  it("validates string params against allowlist", () => {
    const allowed = ["round-robin", "least-connections", "consistent-hash"] as const;
    expect(readStringParam({ algorithm: "least-connections" }, "algorithm", allowed, "round-robin")).toBe("least-connections");
    expect(readStringParam({ algorithm: "random" }, "algorithm", allowed, "round-robin")).toBe("round-robin");
    expect(readStringParam({}, "constructor", allowed, "round-robin")).toBe("round-robin");
  });

  it("reads boolean params with fallback", () => {
    expect(readBooleanParam({ enabled: true }, "enabled", false)).toBe(true);
    expect(readBooleanParam({ enabled: "true" }, "enabled", false)).toBe(false);
    expect(readBooleanParam({}, "toString", false)).toBe(false);
  });
});
