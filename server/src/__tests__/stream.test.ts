import { describe, it, expect, vi, afterEach } from "vitest";
import express from "express";
import request from "supertest";
import type { Response } from "express";
import { SSESimulationEmitter } from "../stream.js";
import { createPatternRoutes } from "../routes/patterns.js";
import type { LoadedPattern } from "../routes/patterns.js";

function createMockResponse(options: {
  writableEnded?: boolean;
  destroyed?: boolean;
  throwOnWrite?: boolean;
  writableLength?: number;
} = {}): {
  res: Response;
  written: string[];
  ended: boolean;
  headers: Record<string, string | number>;
  closeHandlers: (() => void)[];
  finishHandlers: (() => void)[];
  setWritableLength: (bytes: number) => void;
} {
  const written: string[] = [];
  const headers: Record<string, string | number> = {};
  const closeHandlers: (() => void)[] = [];
  const finishHandlers: (() => void)[] = [];
  let ended = options.writableEnded ?? false;
  let writableLength = options.writableLength ?? 0;
  const destroyed = options.destroyed ?? false;

  const res = {
    get writableEnded() {
      return ended;
    },
    get destroyed() {
      return destroyed;
    },
    get writableLength() {
      return writableLength;
    },
    writeHead: vi.fn((_status: number, h: Record<string, string>) => {
      Object.assign(headers, h);
    }),
    write: vi.fn((data: string) => {
      if (options.throwOnWrite) {
        throw new Error("socket closed");
      }
      written.push(data);
      return true;
    }),
    end: vi.fn(() => {
      ended = true;
    }),
    on: vi.fn((event: string, handler: () => void) => {
      if (event === "close") closeHandlers.push(handler);
      if (event === "finish") finishHandlers.push(handler);
    }),
    off: vi.fn((event: string, handler: () => void) => {
      const list = event === "close" ? closeHandlers : event === "finish" ? finishHandlers : [];
      const idx = list.indexOf(handler);
      if (idx >= 0) list.splice(idx, 1);
    }),
  } as unknown as Response;

  return {
    res,
    written,
    get ended() {
      return ended;
    },
    headers,
    closeHandlers,
    finishHandlers,
    setWritableLength(bytes: number) {
      writableLength = bytes;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("SSESimulationEmitter", () => {
  it("sets SSE headers on construction", () => {
    vi.useFakeTimers();
    const { res, headers } = createMockResponse();
    const emitter = new SSESimulationEmitter(res);

    expect(headers["Content-Type"]).toBe("text/event-stream");
    expect(headers["Cache-Control"]).toBe("no-cache, no-transform");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");

    emitter.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("writes events as SSE data lines", () => {
    vi.useFakeTimers();
    const { res, written } = createMockResponse();
    const emitter = new SSESimulationEmitter(res);

    emitter.emit({ type: "node_start", node: "test", role: "tester" });

    expect(written).toHaveLength(1);
    expect(written[0]).toMatch(/^data: \{.*"type":"node_start".*\}\n\n$/);

    emitter.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("emits periodic heartbeats and clears interval on close()", () => {
    vi.useFakeTimers();
    const { res, written } = createMockResponse();
    const emitter = new SSESimulationEmitter(res, 1_000);

    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(2_500);
    expect(written).toEqual([":heartbeat\n\n", ":heartbeat\n\n"]);

    emitter.close();
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(5_000);
    expect(written).toHaveLength(2);
  });

  it("ends response and clears timers on done event", () => {
    vi.useFakeTimers();
    const mock = createMockResponse();
    const emitter = new SSESimulationEmitter(mock.res);

    emitter.emit({
      type: "done",
      totalDurationMs: 100,
      aggregateMetrics: {
        totalRequests: 0, successCount: 0, errorCount: 0,
        p50LatencyMs: 0, p99LatencyMs: 0, throughputRps: 0,
      },
    });

    expect(mock.res.end).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops emitting and clears timers on close and finish events", () => {
    vi.useFakeTimers();
    const { res, written, closeHandlers } = createMockResponse();
    const emitter = new SSESimulationEmitter(res);

    expect(vi.getTimerCount()).toBe(1);
    closeHandlers.forEach((h) => h());
    expect(vi.getTimerCount()).toBe(0);

    emitter.emit({ type: "node_start", node: "test", role: "tester" });
    expect(written).toHaveLength(0);

    const finishMock = createMockResponse();
    new SSESimulationEmitter(finishMock.res);
    expect(vi.getTimerCount()).toBe(1);
    finishMock.finishHandlers.forEach((h) => h());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("guards against writing to destroyed or already-ended responses and write errors", () => {
    vi.useFakeTimers();
    const destroyedMock = createMockResponse({ destroyed: true });
    const destroyedEmitter = new SSESimulationEmitter(destroyedMock.res);
    destroyedEmitter.emit({ type: "node_start", node: "test", role: "tester" });
    expect(destroyedMock.written).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);

    const errMock = createMockResponse({ throwOnWrite: true });
    const errEmitter = new SSESimulationEmitter(errMock.res);
    expect(() =>
      errEmitter.emit({ type: "node_start", node: "test", role: "tester" }),
    ).not.toThrow();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops emitting after done event", () => {
    vi.useFakeTimers();
    const { res, written } = createMockResponse();
    const emitter = new SSESimulationEmitter(res);

    emitter.emit({
      type: "done", totalDurationMs: 100,
      aggregateMetrics: { totalRequests: 0, successCount: 0, errorCount: 0, p50LatencyMs: 0, p99LatencyMs: 0, throughputRps: 0 },
    });

    const countAfterDone = written.length;
    emitter.emit({ type: "node_start", node: "test", role: "tester" });

    expect(written).toHaveLength(countAfterDone);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cleans up timers even if simulator resolves or throws without emitting done", async () => {
    const clearSpy = vi.spyOn(globalThis, "clearInterval");
    const setSpy = vi.spyOn(globalThis, "setInterval");

    const silentPattern: LoadedPattern = {
      name: "silent",
      description: "resolves without emitting done",
      createSimulator: () => ({
        async run() {
          const metrics = {
            totalRequests: 0, successCount: 0, errorCount: 0,
            p50LatencyMs: 0, p99LatencyMs: 0, throughputRps: 0,
          };
          return { result: { totalDurationMs: 0, requestResults: [] }, metrics };
        },
      }),
    };

    const throwingPattern: LoadedPattern = {
      name: "throwing",
      description: "throws immediately",
      createSimulator: () => ({
        async run() {
          throw new Error("boom");
        },
      }),
    };

    const app = express();
    app.use(express.json());
    app.use(
      "/api/patterns",
      createPatternRoutes(
        new Map([
          ["silent", silentPattern],
          ["throwing", throwingPattern],
        ]),
      ),
    );

    try {
      const silentRes = await request(app)
        .post("/api/patterns/silent/run")
        .send({ scenario: { requestCount: 1, requestsPerSecond: 1 } });
      expect(silentRes.status).toBe(200);

      const throwRes = await request(app)
        .post("/api/patterns/throwing/run")
        .send({ scenario: { requestCount: 1, requestsPerSecond: 1 } });
      expect(throwRes.status).toBe(200);
      expect(throwRes.text).toContain("Simulation failed due to an internal error");
      expect(throwRes.text).not.toContain("boom");

      expect(setSpy).toHaveBeenCalledTimes(2);
      expect(clearSpy).toHaveBeenCalledTimes(2);
    } finally {
      clearSpy.mockRestore();
      setSpy.mockRestore();
    }
  });

  it("closes emitter and invokes onBackpressure when res.writableLength exceeds maxBufferBytes", () => {
    vi.useFakeTimers();
    const mock = createMockResponse({ writableLength: 256 });
    const onBackpressure = vi.fn();
    const emitter = new SSESimulationEmitter(mock.res, 1_000, {
      maxBufferBytes: 128,
      onBackpressure,
    });

    emitter.emit({ type: "node_start", node: "slow", role: "worker" });

    expect(mock.written).toHaveLength(0);
    expect(mock.ended).toBe(true);
    expect(onBackpressure).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    // Subsequent writes are ignored cleanly
    emitter.emit({ type: "node_start", node: "slow", role: "worker" });
    expect(onBackpressure).toHaveBeenCalledTimes(1);
  });
});
