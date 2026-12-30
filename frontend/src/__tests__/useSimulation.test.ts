import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type {
  EngineMode,
  PlaybackSpeed,
  ScenarioConfig,
  SimulationEvent,
  SimulationState,
} from "../types.ts";
import { INITIAL_STATE } from "../types.ts";

interface EffectRecord {
  deps: readonly unknown[] | undefined;
  effect: () => void | (() => void);
  cleanup?: () => void;
  pending: boolean;
}

interface HookRuntime {
  slots: unknown[];
  effects: EffectRecord[];
  slotIdx: number;
  mounted: boolean;
  dirty: boolean;
  inBatch: boolean;
  microtaskScheduled: boolean;
  renderFn: (() => unknown) | null;
  latestValue: unknown;
  flushRender: () => void;
  scheduleFlush: () => void;
}

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (!prev || !next || prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

const hookEnv = vi.hoisted(() => {
  let activeRuntime: HookRuntime | null = null;

  function requireRuntime(): HookRuntime {
    if (!activeRuntime) {
      throw new Error("React hook called outside renderHook");
    }
    return activeRuntime;
  }

  return {
    getRuntime: () => activeRuntime,
    setRuntime: (rt: HookRuntime | null) => {
      activeRuntime = rt;
    },
    useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      const rt = requireRuntime();
      const idx = rt.slotIdx++;
      if (!(idx in rt.slots)) {
        rt.slots[idx] =
          typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        if (!rt.mounted) return;
        const prev = rt.slots[idx] as T;
        const resolved =
          typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        if (Object.is(prev, resolved)) return;
        rt.slots[idx] = resolved;
        rt.dirty = true;
        if (!rt.inBatch) {
          rt.scheduleFlush();
        }
      };
      return [rt.slots[idx] as T, setState];
    },
    useRef<T>(initial: T): { current: T } {
      const rt = requireRuntime();
      const idx = rt.slotIdx++;
      if (!(idx in rt.slots)) {
        rt.slots[idx] = { current: initial };
      }
      return rt.slots[idx] as { current: T };
    },
    useCallback<T extends (...args: never[]) => unknown>(
      fn: T,
      deps: readonly unknown[],
    ): T {
      const rt = requireRuntime();
      const idx = rt.slotIdx++;
      const existing = rt.slots[idx] as { fn: T; deps: readonly unknown[] } | undefined;
      if (!existing || depsChanged(existing.deps, deps)) {
        rt.slots[idx] = { fn, deps };
      }
      return (rt.slots[idx] as { fn: T }).fn;
    },
    useMemo<T>(factory: () => T, deps: readonly unknown[]): T {
      const rt = requireRuntime();
      const idx = rt.slotIdx++;
      const existing = rt.slots[idx] as { value: T; deps: readonly unknown[] } | undefined;
      if (!existing || depsChanged(existing.deps, deps)) {
        rt.slots[idx] = { value: factory(), deps };
      }
      return (rt.slots[idx] as { value: T }).value;
    },
    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void {
      const rt = requireRuntime();
      const idx = rt.slotIdx++;
      const existing = rt.slots[idx] as EffectRecord | undefined;
      if (!existing) {
        const rec: EffectRecord = { deps, effect, pending: true };
        rt.slots[idx] = rec;
        rt.effects.push(rec);
      } else if (deps === undefined || depsChanged(existing.deps, deps)) {
        existing.deps = deps;
        existing.effect = effect;
        existing.pending = true;
      }
    },
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: hookEnv.useState,
    useRef: hookEnv.useRef,
    useCallback: hookEnv.useCallback,
    useMemo: hookEnv.useMemo,
    useEffect: hookEnv.useEffect,
    useId: () => ":test-id:",
    useSyncExternalStore: <T,>(
      _subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
    ) => getSnapshot(),
    memo: <T,>(component: T) => component,
  };
});

import { getPatternMetadata } from "../engine/local-registry.ts";
import { ConfigCard } from "../components/ConfigCard.tsx";
import { reduceEvent } from "../engine/playback.ts";
import {
  MAX_SSE_BUFFER_CHARS,
  MAX_SSE_EVENTS,
  isSimulationEvent,
  parseSSELines,
  useSimulation,
  type UseSimulationResult,
} from "../hooks/useSimulation.ts";

interface HookHarness<T, P> {
  readonly current: T;
  rerender: (nextProps: P) => void;
  act: <R>(fn: () => R) => R;
  flush: () => Promise<void>;
  unmount: () => void;
}

function mountHook<T, P>(
  renderHookTarget: (props: P) => T,
  initialProps: P,
): HookHarness<T, P> {
  let currentProps = initialProps;

  const rt: HookRuntime = {
    slots: [],
    effects: [],
    slotIdx: 0,
    mounted: true,
    dirty: false,
    inBatch: false,
    microtaskScheduled: false,
    renderFn: null,
    latestValue: undefined,
    flushRender() {
      if (!rt.mounted || !rt.renderFn) return;
      let iterations = 0;
      do {
        rt.dirty = false;
        rt.slotIdx = 0;
        const prev = hookEnv.getRuntime();
        hookEnv.setRuntime(rt);
        try {
          rt.latestValue = rt.renderFn();
        } finally {
          hookEnv.setRuntime(prev);
        }

        const pendingEffects = rt.effects.filter((e) => e.pending);
        for (const rec of pendingEffects) {
          rec.pending = false;
          rec.cleanup?.();
          rec.cleanup = undefined;
          const result = rec.effect();
          if (typeof result === "function") {
            rec.cleanup = result;
          }
        }
        iterations++;
        if (iterations > 50) {
          throw new Error("Exceeded maximum hook render iterations");
        }
      } while (rt.dirty && rt.mounted);
    },
    scheduleFlush() {
      if (rt.microtaskScheduled || !rt.mounted) return;
      rt.microtaskScheduled = true;
      queueMicrotask(() => {
        rt.microtaskScheduled = false;
        rt.flushRender();
      });
    },
  };

  rt.renderFn = () => renderHookTarget(currentProps);
  rt.flushRender();

  return {
    get current() {
      return rt.latestValue as T;
    },
    rerender(nextProps: P) {
      currentProps = nextProps;
      rt.flushRender();
    },
    act<R>(fn: () => R): R {
      rt.inBatch = true;
      try {
        return fn();
      } finally {
        rt.inBatch = false;
        if (rt.dirty) {
          rt.flushRender();
        }
      }
    },
    async flush() {
      await Promise.resolve();
      await Promise.resolve();
      rt.flushRender();
    },
    unmount() {
      if (!rt.mounted) return;
      rt.mounted = false;
      for (const rec of rt.effects) {
        rec.cleanup?.();
        rec.cleanup = undefined;
      }
    },
  };
}

interface SimHookProps {
  pattern: string | null;
  engineMode?: EngineMode;
  initialSpeed?: PlaybackSpeed;
}

function useSimulationTarget(props: SimHookProps): UseSimulationResult {
  return useSimulation(props.pattern, props.engineMode, props.initialSpeed);
}

function encodeSSEFrame(event: SimulationEvent): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
}

function createControllableSSEStream() {
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
    },
  });
  return {
    stream,
    pushRaw(text: string) {
      controllerRef?.enqueue(new TextEncoder().encode(text));
    },
    pushEvent(event: SimulationEvent) {
      controllerRef?.enqueue(encodeSSEFrame(event));
    },
    close() {
      controllerRef?.close();
    },
    error(err: unknown) {
      controllerRef?.error(err);
    },
  };
}

describe("parseSSELines", () => {
  it("parses valid SSE data lines", () => {
    const raw = `data: {"type":"node_start","node":"a","role":"test"}\n\ndata: {"type":"done","totalDurationMs":100,"aggregateMetrics":{"totalRequests":0,"successCount":0,"errorCount":0,"p50LatencyMs":0,"p99LatencyMs":0,"throughputRps":0}}\n\n`;
    const events = parseSSELines(raw);
    expect(events).toHaveLength(2);
    expect(events[0]?.type).toBe("node_start");
    expect(events[1]?.type).toBe("done");
  });

  it("skips heartbeat comments and malformed frames safely", () => {
    const raw = `:heartbeat\n\ndata: {not-valid-json}\n\ndata: {"type":"node_start","node":"a","role":"test"}\n\n`;
    const events = parseSSELines(raw);
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("node_start");
  });

  it("handles CRLF frames and trailing unflushed data", () => {
    const raw = `data: {"type":"node_start","node":"a","role":"test"}\r\n\r\ndata: {"type":"processing","node":"a","requestId":"r1","detail":"ok"}`;
    const events = parseSSELines(raw);
    expect(events).toHaveLength(2);
    expect(events[1]?.type).toBe("processing");
  });

  it("returns empty array for empty input", () => {
    expect(parseSSELines("")).toHaveLength(0);
  });

  it("validates SimulationEvent shape with isSimulationEvent and ignores malformed SSE payloads", () => {
    expect(isSimulationEvent(null)).toBe(false);
    expect(isSimulationEvent([])).toBe(false);
    expect(isSimulationEvent({ type: "unknown_type" })).toBe(false);
    expect(isSimulationEvent({ type: "done", totalDurationMs: 10 })).toBe(false);
    expect(
      isSimulationEvent({
        type: "metric",
        name: "latency",
        value: Number.NaN,
        unit: "ms",
      }),
    ).toBe(false);
    expect(
      isSimulationEvent({
        type: "node_end",
        node: "svc",
        durationMs: 5,
        metrics: { requestsHandled: "bad", errorsCount: 0, avgLatencyMs: 0 },
      }),
    ).toBe(false);

    const raw = [
      `data: {"type":"unknown","foo":1}`,
      `data: {"type":"done","totalDurationMs":10}`,
      `data: {"type":"metric","name":"m","value":"nope","unit":"ms"}`,
      `data: {"type":"error","node":"n","message":"oops","recoverable":"yes"}`,
      `data: {"type":"node_start","node":"a","role":"svc"}`,
      `data: {"type":"done","totalDurationMs":10,"aggregateMetrics":{"totalRequests":1,"successCount":1,"errorCount":0,"p50LatencyMs":1,"p99LatencyMs":2,"throughputRps":10}}`,
    ].join("\n\n");

    const parsed = parseSSELines(raw);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.type).toBe("node_start");
    expect(parsed[1]?.type).toBe("done");
  });
});

describe("reduceEvent", () => {
  it("adds new node on node_start and maps explicit state", () => {
    const state = reduceEvent(INITIAL_STATE, {
      type: "node_start",
      node: "breaker",
      role: "circuit-breaker",
      state: "closed",
    });

    expect(state.nodes).toHaveLength(1);
    expect(state.nodes[0]?.id).toBe("breaker");
    expect(state.nodes[0]?.role).toBe("circuit-breaker");
    expect(state.nodes[0]?.state).toBe("healthy");
    expect(state.nodes[0]?.statusLabel).toBe("CLOSED");
  });

  it("updates existing node on duplicate node_start", () => {
    const withNode: SimulationState = {
      ...INITIAL_STATE,
      nodes: [{ id: "breaker", role: "circuit-breaker", state: "idle" }],
    };

    const state = reduceEvent(withNode, {
      type: "node_start",
      node: "breaker",
      role: "circuit-breaker",
    });

    expect(state.nodes).toHaveLength(1);
    expect(state.nodes[0]?.state).toBe("active");
  });

  it("adds new edge and synthetic client node on request_flow", () => {
    const state = reduceEvent(INITIAL_STATE, {
      type: "request_flow",
      from: "client",
      to: "breaker",
      requestId: "r1",
      label: "probe",
    });

    expect(state.nodes.some((n) => n.id === "client")).toBe(true);
    expect(state.edges).toHaveLength(1);
    expect(state.edges[0]?.from).toBe("client");
    expect(state.edges[0]?.to).toBe("breaker");
    expect(state.edges[0]?.requestCount).toBe(1);
    expect(state.edges[0]?.label).toBe("probe");
    expect(state.edges[0]?.kind).toBe("probe");
  });

  it("increments edge count on repeated request_flow", () => {
    const withEdge: SimulationState = {
      ...INITIAL_STATE,
      nodes: [
        { id: "client", role: "client", state: "active" },
        { id: "breaker", role: "circuit-breaker", state: "healthy" },
      ],
      edges: [{ from: "client", to: "breaker", active: true, requestCount: 5 }],
    };

    const state = reduceEvent(withEdge, {
      type: "request_flow",
      from: "client",
      to: "breaker",
      requestId: "r6",
    });

    expect(state.edges).toHaveLength(1);
    expect(state.edges[0]?.requestCount).toBe(6);
  });

  it("maps node_state_change to topology state with preserved statusLabel", () => {
    const withNode: SimulationState = {
      ...INITIAL_STATE,
      nodes: [{ id: "breaker", role: "cb", state: "healthy", rawState: "closed" }],
    };

    const state = reduceEvent(withNode, {
      type: "node_state_change",
      node: "breaker",
      from: "closed",
      to: "open",
      reason: "threshold",
    });

    expect(state.nodes[0]?.state).toBe("failed");
    expect(state.nodes[0]?.statusLabel).toBe("OPEN");
  });

  it("treats recoverable errors as faults without setting fatalError", () => {
    const withNode: SimulationState = {
      ...INITIAL_STATE,
      nodes: [{ id: "backend", role: "service", state: "healthy" }],
    };

    const state = reduceEvent(withNode, {
      type: "error",
      node: "backend",
      message: "connection timeout",
      recoverable: true,
    });

    expect(state.fatalError).toBeNull();
    expect(state.recoverableFaults).toBe(1);
    expect(state.lastFaultMessage).toBe("backend: connection timeout");
    expect(state.nodes[0]?.state).toBe("degraded");
    expect(state.nodes[0]?.statusLabel).toBe("FAULT");
  });

  it("sets fatalError on unrecoverable error events", () => {
    const withNode: SimulationState = {
      ...INITIAL_STATE,
      nodes: [{ id: "orchestrator", role: "saga-orchestrator", state: "active" }],
    };

    const state = reduceEvent(withNode, {
      type: "error",
      node: "orchestrator",
      message: "compensation failed for payment",
      recoverable: false,
    });

    expect(state.fatalError).toBe("compensation failed for payment");
    expect(state.nodes[0]?.state).toBe("failed");
  });

  it("stops running and sets metrics on done", () => {
    const running: SimulationState = { ...INITIAL_STATE, isRunning: true };
    const metrics = {
      totalRequests: 100,
      successCount: 95,
      errorCount: 5,
      p50LatencyMs: 20,
      p99LatencyMs: 80,
      throughputRps: 100,
    };

    const state = reduceEvent(running, {
      type: "done",
      totalDurationMs: 1000,
      aggregateMetrics: metrics,
    });

    expect(state.isRunning).toBe(false);
    expect(state.metrics).toEqual(metrics);
  });

  it("updates node metrics on node_end without erasing degraded/failed state", () => {
    const withNodes: SimulationState = {
      ...INITIAL_STATE,
      nodes: [
        { id: "healthy-svc", role: "service", state: "active", rawState: "active" },
        { id: "breaker", role: "circuit-breaker", state: "failed", rawState: "open", statusLabel: "OPEN" },
      ],
    };

    const afterHealthy = reduceEvent(withNodes, {
      type: "node_end",
      node: "healthy-svc",
      durationMs: 500,
      metrics: { requestsHandled: 10, errorsCount: 0, avgLatencyMs: 50 },
    });
    expect(afterHealthy.nodes[0]?.state).toBe("healthy");
    expect(afterHealthy.nodes[0]?.metrics?.requests).toBe(10);

    const afterOpen = reduceEvent(afterHealthy, {
      type: "node_end",
      node: "breaker",
      durationMs: 500,
      metrics: { requestsHandled: 10, errorsCount: 7, avgLatencyMs: 5 },
    });
    expect(afterOpen.nodes[1]?.state).toBe("failed");
    expect(afterOpen.nodes[1]?.statusLabel).toBe("OPEN");
    expect(afterOpen.nodes[1]?.metrics?.errors).toBe(7);
  });
});

describe("useSimulation hook", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  async function awaitBrowserRun(promise: Promise<void>): Promise<void> {
    let settled = false;
    const tracked = promise.finally(() => {
      settled = true;
    });
    while (!settled) {
      await vi.advanceTimersByTimeAsync(0);
      if (!settled) {
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
    }
    await tracked;
  }

  it("clamps NaN, non-finite, and out-of-bounds seek targets safely", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const hook = mountHook(useSimulationTarget, {
      pattern: "circuit-breaker",
      engineMode: "browser",
      initialSpeed: 1,
    });

    const runPromise = hook.current.run({
      requestCount: 3,
      requestsPerSecond: 10,
      seed: 42,
    });
    await awaitBrowserRun(runPromise);
    await hook.flush();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(hook.current.totalSteps).toBeGreaterThan(4);

    hook.act(() => hook.current.seek(Number.NaN));
    expect(hook.current.cursor).toBe(0);
    expect(hook.current.isPlaying).toBe(false);

    hook.act(() => hook.current.seek(Number.POSITIVE_INFINITY));
    expect(hook.current.cursor).toBe(0);

    hook.act(() => hook.current.seek(Number.NEGATIVE_INFINITY));
    expect(hook.current.cursor).toBe(0);

    hook.act(() => hook.current.seek(-25));
    expect(hook.current.cursor).toBe(0);

    hook.act(() => hook.current.seek(99999));
    expect(hook.current.cursor).toBe(hook.current.totalSteps);

    hook.act(() => hook.current.seek(2.9));
    expect(hook.current.cursor).toBe(2);

    hook.unmount();
  });

  it("handles speed switching mid-flight (1x -> 4x -> instant) and zero-request edge runs", async () => {
    const hook = mountHook(useSimulationTarget, {
      pattern: "circuit-breaker",
      engineMode: "browser",
      initialSpeed: 1,
    });

    // Empty stream controls are safe no-ops before any run
    hook.act(() => {
      hook.current.play();
      hook.current.replay();
      hook.current.stepForward();
      hook.current.stepBack();
    });
    expect(hook.current.cursor).toBe(0);
    expect(hook.current.isPlaying).toBe(false);

    // 0-request simulation completes cleanly with null snapshot
    const zeroRun = hook.current.run({
      requestCount: 0,
      requestsPerSecond: 5,
      seed: 1,
    });
    await awaitBrowserRun(zeroRun);
    await hook.flush();
    expect(hook.current.isComputing).toBe(false);
    expect(hook.current.latestSnapshot).toBeNull();

    // Standard run at 1x, then accelerate to 4x, then jump via instant
    const runPromise = hook.current.run({
      requestCount: 4,
      requestsPerSecond: 10,
      seed: 7,
    });
    await awaitBrowserRun(runPromise);
    await hook.flush();

    expect(hook.current.isPlaying).toBe(true);
    const cursorAfterStart = hook.current.cursor;

    hook.act(() => hook.current.setSpeed(4));
    expect(hook.current.speed).toBe(4);
    await vi.advanceTimersByTimeAsync(100);
    await hook.flush();
    expect(hook.current.cursor).toBeGreaterThan(cursorAfterStart);

    hook.act(() => hook.current.setSpeed("instant"));
    expect(hook.current.cursor).toBe(hook.current.totalSteps);
    expect(hook.current.isPlaying).toBe(false);
    expect(hook.current.isComplete).toBe(true);

    hook.unmount();
  });

  it("cancels stale runs on rapid back-to-back calls and resets cleanly on pattern switch or unmount", async () => {
    const hook = mountHook(useSimulationTarget, {
      pattern: "rate-limiter",
      engineMode: "browser",
      initialSpeed: "instant",
    });

    const firstScenario: ScenarioConfig = {
      requestCount: 2,
      requestsPerSecond: 10,
      seed: 10,
    };
    const secondScenario: ScenarioConfig = {
      requestCount: 5,
      requestsPerSecond: 10,
      seed: 99,
    };

    const firstPromise = hook.current.run(firstScenario, { label: "First Run" });
    const secondPromise = hook.current.run(secondScenario, { label: "Second Run" });

    await awaitBrowserRun(Promise.all([firstPromise, secondPromise]).then(() => undefined));
    await hook.flush();

    expect(hook.current.latestSnapshot?.label).toBe("Second Run");
    expect(hook.current.latestSnapshot?.metrics.totalRequests).toBe(5);
    expect(hook.current.latestSnapshot?.scenario.seed).toBe(99);

    // Silent local hydration lands directly at completed state or explicit step without calling fetch
    const hydrateFetchSpy = vi.fn(() => {
      throw new Error("hydrate must stay local without fetch");
    });
    globalThis.fetch = hydrateFetchSpy as unknown as typeof fetch;

    hook.act(() => hook.current.setSpeed(1));
    await awaitBrowserRun(
      hook.current.hydrate(
        { requestCount: 4, requestsPerSecond: 10, seed: 42 },
        { label: "Hydrated Complete", step: "end" },
      ),
    );
    await hook.flush();
    expect(hydrateFetchSpy).not.toHaveBeenCalled();
    expect(hook.current.isComputing).toBe(false);
    expect(hook.current.isPlaying).toBe(false);
    expect(hook.current.isComplete).toBe(true);
    expect(hook.current.cursor).toBe(hook.current.totalSteps);
    expect(hook.current.totalSteps).toBeGreaterThan(0);
    expect(hook.current.speed).toBe(1);
    expect(hook.current.lastEngineMode).toBe("browser");
    expect(hook.current.latestSnapshot?.label).toBe("Hydrated Complete");

    // Explicit step=0 hydration pauses at step 0 with idle state ready for replay
    await awaitBrowserRun(
      hook.current.hydrate(
        { requestCount: 4, requestsPerSecond: 10, seed: 42 },
        { label: "Hydrated Step Zero", step: 0 },
      ),
    );
    await hook.flush();
    expect(hook.current.cursor).toBe(0);
    expect(hook.current.isComplete).toBe(false);
    expect(hook.current.isPlaying).toBe(false);
    expect(hook.current.state.metrics).toBeNull();
    expect(hook.current.totalSteps).toBeGreaterThan(0);

    // Replay from hydrated run starts calm 1x playback cleanly;
    // starting another hydrate mid-playback stops isPlaying synchronously before await settles.
    hook.act(() => hook.current.replay());
    expect(hook.current.isPlaying).toBe(true);
    expect(hook.current.cursor).toBeGreaterThan(0);
    expect(hook.current.cursor).toBeLessThan(hook.current.totalSteps);

    const interruptingHydrate = hook.act(() =>
      hook.current.hydrate(
        { requestCount: 3, requestsPerSecond: 10, seed: 7 },
        { label: "Interrupting Hydrate", step: "end" },
      ),
    );
    expect(hook.current.isPlaying).toBe(false);
    await awaitBrowserRun(interruptingHydrate);
    await hook.flush();
    expect(hook.current.isComplete).toBe(true);
    expect(hook.current.latestSnapshot?.label).toBe("Interrupting Hydrate");

    // Starting hydrate mid-flight while run() is computing clears isComputing synchronously
    const computingRun = hook.act(() =>
      hook.current.run(
        { requestCount: 4, requestsPerSecond: 10, seed: 11 },
        { label: "In-Flight Computing Run" },
      ),
    );
    expect(hook.current.isComputing).toBe(true);
    const overridingHydrate = hook.act(() =>
      hook.current.hydrate(
        { requestCount: 3, requestsPerSecond: 10, seed: 12 },
        { label: "Override Computing Hydrate", step: "end" },
      ),
    );
    expect(hook.current.isComputing).toBe(false);
    expect(hook.current.isPlaying).toBe(false);
    await awaitBrowserRun(
      Promise.all([computingRun, overridingHydrate]).then(() => undefined),
    );
    await hook.flush();
    expect(hook.current.isComputing).toBe(false);
    expect(hook.current.isComplete).toBe(true);
    expect(hook.current.latestSnapshot?.label).toBe("Override Computing Hydrate");

    // Switching patterns mid-flight cancels pending simulation and resets state
    const inFlight = hook.current.run(
      { requestCount: 4, requestsPerSecond: 5, seed: 3 },
      { label: "Aborted Run" },
    );
    hook.rerender({
      pattern: "saga",
      engineMode: "browser",
      initialSpeed: 1,
    });
    await awaitBrowserRun(inFlight);
    await hook.flush();

    expect(hook.current.totalSteps).toBe(0);
    expect(hook.current.cursor).toBe(0);
    expect(hook.current.isComputing).toBe(false);
    expect(hook.current.lastEngineMode).toBeNull();
    expect(hook.current.latestSnapshot).toBeNull();

    // Unmount clears active playback timers without throwing
    hook.act(() => hook.current.setSpeed(1));
    const sagaRun = hook.current.run({ requestCount: 2, requestsPerSecond: 5, seed: 42 });
    await awaitBrowserRun(sagaRun);
    await hook.flush();
    expect(hook.current.isPlaying).toBe(true);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    hook.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not rewind on play() at SSE stream tail while computing, and rewinds once complete", async () => {
    const sse = createControllableSSEStream();
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(sse.stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    ) as unknown as typeof fetch;

    const hook = mountHook(useSimulationTarget, {
      pattern: "circuit-breaker",
      engineMode: "server",
      initialSpeed: 1,
    });

    const runPromise = hook.current.run({
      requestCount: 1,
      requestsPerSecond: 5,
      seed: 42,
    });
    await hook.flush();

    // Stream first batch (split across chunks with CRLF)
    const frame1 = `data: ${JSON.stringify({ type: "node_start", node: "breaker", role: "circuit-breaker", state: "closed" })}\r\n\r\n`;
    const flowJson = JSON.stringify({
      type: "request_flow",
      from: "client",
      to: "breaker",
      requestId: "req-1",
    });
    sse.pushRaw(frame1 + `data: ${flowJson.slice(0, 18)}`);
    await hook.flush();
    sse.pushRaw(`${flowJson.slice(18)}\r\n\r\n`);
    await hook.flush();

    // Advance timer so playback reaches the current stream tail (cursor === 2) while stream stays open
    await vi.advanceTimersByTimeAsync(340);
    await hook.flush();
    expect(hook.current.isComputing).toBe(true);
    expect(hook.current.cursor).toBe(2);
    expect(hook.current.totalSteps).toBe(2);
    expect(hook.current.isPlaying).toBe(true);

    // Pause at stream tail, then call play() while still computing: MUST NOT rewind to 0
    hook.act(() => hook.current.pause());
    expect(hook.current.isPlaying).toBe(false);
    expect(hook.current.cursor).toBe(2);

    hook.act(() => hook.current.play());
    expect(hook.current.cursor).toBe(2);
    expect(hook.current.isPlaying).toBe(true);

    // Push remaining events + done and close stream
    sse.pushEvent({
      type: "processing",
      node: "breaker",
      requestId: "req-1",
      detail: "forwarding",
    });
    sse.pushEvent({
      type: "done",
      totalDurationMs: 50,
      aggregateMetrics: {
        totalRequests: 1,
        successCount: 1,
        errorCount: 0,
        p50LatencyMs: 30,
        p99LatencyMs: 30,
        throughputRps: 20,
      },
    });
    sse.close();
    await runPromise;
    await hook.flush();

    // Complete playback via remaining 180ms processing delay + 0ms done
    await vi.advanceTimersByTimeAsync(200);
    await hook.flush();

    expect(hook.current.isComputing).toBe(false);
    expect(hook.current.isPlaying).toBe(false);
    expect(hook.current.isComplete).toBe(true);
    expect(hook.current.lastEngineMode).toBe("server");
    expect(hook.current.cursor).toBe(4);
    expect(hook.current.latestSnapshot?.metrics.totalRequests).toBe(1);

    // Now at tail with isComputing === false: play() rewinds to first visible step
    hook.act(() => hook.current.play());
    expect(hook.current.cursor).toBe(2);
    expect(hook.current.isPlaying).toBe(true);

    hook.act(() => hook.current.reset());
    expect(hook.current.lastEngineMode).toBeNull();

    hook.unmount();
  });

  it("resumes timed playback when switching speed from instant to 1x mid-SSE stream", async () => {
    const sse = createControllableSSEStream();
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(sse.stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    ) as unknown as typeof fetch;

    const hook = mountHook(useSimulationTarget, {
      pattern: "circuit-breaker",
      engineMode: "server",
      initialSpeed: "instant",
    });

    const runPromise = hook.current.run({
      requestCount: 1,
      requestsPerSecond: 5,
      seed: 42,
    });
    await hook.flush();

    sse.pushEvent({ type: "node_start", node: "breaker", role: "circuit-breaker", state: "closed" });
    await hook.flush();
    expect(hook.current.cursor).toBe(1);
    expect(hook.current.isPlaying).toBe(false);

    // Switch instant -> 1x while SSE stream is still active
    hook.act(() => hook.current.setSpeed(1));
    expect(hook.current.isPlaying).toBe(true);

    sse.pushEvent({ type: "request_flow", from: "client", to: "breaker", requestId: "req-1" });
    sse.pushEvent({
      type: "done",
      totalDurationMs: 30,
      aggregateMetrics: {
        totalRequests: 1,
        successCount: 1,
        errorCount: 0,
        p50LatencyMs: 30,
        p99LatencyMs: 30,
        throughputRps: 33,
      },
    });
    sse.close();
    await runPromise;
    await hook.flush();

    // Still animating request_flow (340ms) rather than jumping instantly
    expect(hook.current.cursor).toBe(1);
    await vi.advanceTimersByTimeAsync(340);
    await hook.flush();
    expect(hook.current.cursor).toBe(3);
    expect(hook.current.isComplete).toBe(true);

    hook.unmount();
  });

  it("reports fatal error on missing-done SSE stream, HTTP error, and ignores AbortError", async () => {
    // 1. Stream interrupted before done
    const interruptedStream = createControllableSSEStream();
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(interruptedStream.stream, { status: 200 }),
    ) as unknown as typeof fetch;

    const hook = mountHook(useSimulationTarget, {
      pattern: "circuit-breaker",
      engineMode: "server",
      initialSpeed: 1,
    });

    const p1 = hook.current.run({ requestCount: 1, requestsPerSecond: 5, seed: 1 });
    await hook.flush();
    interruptedStream.pushEvent({
      type: "request_flow",
      from: "client",
      to: "breaker",
      requestId: "req-1",
    });
    interruptedStream.close();
    await p1;
    await hook.flush();

    expect(hook.current.state.fatalError).toBe(
      "Simulation stream interrupted before completion",
    );
    expect(hook.current.isPlaying).toBe(false);
    expect(hook.current.isComputing).toBe(false);
    expect(hook.current.latestSnapshot).toBeNull();

    // 2. HTTP 400 with JSON error payload
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "Scenario rejected by server" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    await hook.current.run({ requestCount: 1, requestsPerSecond: 5, seed: 2 });
    await hook.flush();
    expect(hook.current.state.fatalError).toBe("Scenario rejected by server");
    expect(hook.current.isComputing).toBe(false);

    // 3. HTTP 503 with plain-text body
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response("Service Unavailable", { status: 503 }),
    ) as unknown as typeof fetch;

    await hook.current.run({ requestCount: 1, requestsPerSecond: 5, seed: 3 });
    await hook.flush();
    expect(hook.current.state.fatalError).toBe("HTTP 503");

    // 4. AbortError is swallowed without setting fatalError or wedging computing/playback
    const abortErr = new DOMException("The operation was aborted.", "AbortError");
    globalThis.fetch = vi.fn().mockRejectedValueOnce(abortErr) as unknown as typeof fetch;

    await hook.current.run({ requestCount: 1, requestsPerSecond: 5, seed: 4 });
    await hook.flush();
    expect(hook.current.state.fatalError).toBeNull();
    expect(hook.current.isComputing).toBe(false);
    expect(hook.current.isPlaying).toBe(false);

    hook.unmount();
  });

  it("does not mark partial SSE stream complete or expose latestSnapshot after mid-stream AbortError", async () => {
    // 1. Timed mode: emit partial request_flow (no done), reject next read with AbortError, then seek to end
    const partialStream = createControllableSSEStream();
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(partialStream.stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    ) as unknown as typeof fetch;

    const hook = mountHook(useSimulationTarget, {
      pattern: "circuit-breaker",
      engineMode: "server",
      initialSpeed: 1,
    });

    const timedRun = hook.current.run({
      requestCount: 1,
      requestsPerSecond: 5,
      seed: 11,
    });
    await hook.flush();

    partialStream.pushEvent({
      type: "request_flow",
      from: "client",
      to: "breaker",
      requestId: "req-1",
    });
    await hook.flush();
    expect(hook.current.totalSteps).toBe(1);

    partialStream.error(new DOMException("Aborted", "AbortError"));
    await timedRun;
    await hook.flush();

    hook.act(() => hook.current.seek(hook.current.totalSteps));
    expect(hook.current.totalSteps).toBe(1);
    expect(hook.current.cursor).toBe(1);
    expect(hook.current.isComputing).toBe(false);
    expect(hook.current.isPlaying).toBe(false);
    expect(hook.current.state.fatalError).toBeNull();
    expect(hook.current.isComplete).toBe(false);
    expect(hook.current.latestSnapshot).toBeNull();

    // 2. Instant mode: cursor immediately reaches partial tail before mid-stream AbortError
    const instantStream = createControllableSSEStream();
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(instantStream.stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    ) as unknown as typeof fetch;

    hook.act(() => hook.current.setSpeed("instant"));
    const instantRun = hook.current.run({
      requestCount: 1,
      requestsPerSecond: 5,
      seed: 12,
    });
    await hook.flush();

    instantStream.pushEvent({
      type: "request_flow",
      from: "client",
      to: "breaker",
      requestId: "req-1",
    });
    await hook.flush();
    expect(hook.current.totalSteps).toBe(1);
    expect(hook.current.cursor).toBe(1);

    instantStream.error(new DOMException("Aborted", "AbortError"));
    await instantRun;
    await hook.flush();

    expect(hook.current.isComputing).toBe(false);
    expect(hook.current.isPlaying).toBe(false);
    expect(hook.current.state.fatalError).toBeNull();
    expect(hook.current.isComplete).toBe(false);
    expect(hook.current.latestSnapshot).toBeNull();

    hook.unmount();
  });

  it("encodes activePattern with encodeURIComponent and enforces SSE buffer and event caps", async () => {
    // 1. URL encoding check for pattern segment
    const encodedSse = createControllableSSEStream();
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(encodedSse.stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const encodedHook = mountHook(useSimulationTarget, {
      pattern: "saga/../admin?x=1",
      engineMode: "server",
      initialSpeed: "instant",
    });

    const encodedRun = encodedHook.current.run({
      requestCount: 1,
      requestsPerSecond: 5,
      seed: 1,
    });
    await encodedHook.flush();
    encodedSse.pushEvent({
      type: "done",
      totalDurationMs: 10,
      aggregateMetrics: {
        totalRequests: 1,
        successCount: 1,
        errorCount: 0,
        p50LatencyMs: 5,
        p99LatencyMs: 5,
        throughputRps: 10,
      },
    });
    encodedSse.close();
    await encodedRun;
    await encodedHook.flush();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/patterns/saga%2F..%2Fadmin%3Fx%3D1/run",
      expect.any(Object),
    );
    encodedHook.unmount();

    // 2. Oversized SSE buffer cap aborts cleanly with transportError
    const hugeStream = createControllableSSEStream();
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(hugeStream.stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    ) as unknown as typeof fetch;

    const bufHook = mountHook(useSimulationTarget, {
      pattern: "circuit-breaker",
      engineMode: "server",
      initialSpeed: 1,
    });

    const bufRun = bufHook.current.run({ requestCount: 1, requestsPerSecond: 5, seed: 1 });
    await bufHook.flush();
    hugeStream.pushRaw(`data: ${"x".repeat(MAX_SSE_BUFFER_CHARS + 16)}`);
    await bufRun;
    await bufHook.flush();

    expect(bufHook.current.isComputing).toBe(false);
    expect(bufHook.current.isPlaying).toBe(false);
    expect(bufHook.current.state.fatalError).toBe(
      "Simulation stream exceeded maximum buffer size",
    );
    bufHook.unmount();

    // 3. Max streamed event count cap aborts cleanly with transportError
    const floodStream = createControllableSSEStream();
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      new Response(floodStream.stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    ) as unknown as typeof fetch;

    const eventCapHook = mountHook(useSimulationTarget, {
      pattern: "circuit-breaker",
      engineMode: "server",
      initialSpeed: "instant",
    });

    const floodRun = eventCapHook.current.run({
      requestCount: 1,
      requestsPerSecond: 5,
      seed: 1,
    });
    await eventCapHook.flush();

    const singleFrame = `data: {"type":"processing","node":"b","requestId":"r","detail":"d"}\n\n`;
    const batch = singleFrame.repeat(2000);
    const iterations = Math.ceil((MAX_SSE_EVENTS + 1) / 2000);
    for (let i = 0; i < iterations; i++) {
      try {
        floodStream.pushRaw(batch);
      } catch {
        break;
      }
      await eventCapHook.flush();
    }
    await floodRun;
    await eventCapHook.flush();

    expect(eventCapHook.current.isComputing).toBe(false);
    expect(eventCapHook.current.isPlaying).toBe(false);
    expect(eventCapHook.current.state.fatalError).toBe(
      "Simulation stream exceeded maximum event limit",
    );
    eventCapHook.unmount();
  });

  it("does not echo onConfigChange when ConfigCard hydrates a new presetVersion on the same pattern", async () => {
    const sagaMeta = getPatternMetadata("saga");
    const onConfigChange = vi.fn();
    const renderConfigCard = ConfigCard as unknown as (props: {
      isComputing: boolean;
      isRunning: boolean;
      metadata: typeof sagaMeta;
      presetConfig: ScenarioConfig | null;
      presetVersion: number;
      onRun: (config: ScenarioConfig) => void;
      onReset: () => void;
      onConfigChange: (config: ScenarioConfig) => void;
    }) => unknown;

    const card = mountHook(renderConfigCard, {
      isComputing: false,
      isRunning: false,
      metadata: sagaMeta,
      presetConfig: { requestCount: 10, requestsPerSecond: 5, seed: 42 },
      presetVersion: 1,
      onRun: () => undefined,
      onReset: () => undefined,
      onConfigChange,
    });
    await card.flush();
    expect(onConfigChange).not.toHaveBeenCalled();

    // Parent-driven preset/popstate hydration must update form state silently without echoing onConfigChange
    card.rerender({
      isComputing: false,
      isRunning: false,
      metadata: sagaMeta,
      presetConfig: { requestCount: 16, requestsPerSecond: 8, seed: 99 },
      presetVersion: 2,
      onRun: () => undefined,
      onReset: () => undefined,
      onConfigChange,
    });
    await card.flush();
    expect(onConfigChange).not.toHaveBeenCalled();

    card.unmount();
  });
});
