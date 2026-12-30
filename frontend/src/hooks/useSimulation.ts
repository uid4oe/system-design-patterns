import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import type {
  EngineMode,
  PatternMetadata,
  PlaybackSpeed,
  RunSnapshot,
  ScenarioConfig,
  SimulationEvent,
  SimulationState,
} from "../types.ts";
import {
  IS_STANDALONE,
  getPatternMetadata,
  runLocalSimulation,
} from "../engine/local-registry.ts";
import {
  advanceSimulationState,
  applyTimelineOptions,
  buildInitialState,
  computeNextPlaybackStep,
  computePrevPlaybackStep,
  describeScenarioRun,
} from "../engine/playback.ts";

const CHECKPOINT_INTERVAL = 64;
export const MAX_SSE_BUFFER_CHARS = 512 * 1024;
export const MAX_SSE_EVENTS = 50_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

/** Runtime type guard validating parsed SSE JSON frames match a known SimulationEvent shape. */
export function isSimulationEvent(raw: unknown): raw is SimulationEvent {
  if (!isRecord(raw) || typeof raw["type"] !== "string") {
    return false;
  }

  switch (raw["type"]) {
    case "node_start":
      return (
        typeof raw["node"] === "string" &&
        typeof raw["role"] === "string" &&
        isOptionalString(raw["state"])
      );
    case "processing":
      return (
        typeof raw["node"] === "string" &&
        typeof raw["requestId"] === "string" &&
        typeof raw["detail"] === "string"
      );
    case "request_flow":
      return (
        typeof raw["from"] === "string" &&
        typeof raw["to"] === "string" &&
        typeof raw["requestId"] === "string" &&
        isOptionalString(raw["label"])
      );
    case "node_state_change":
      return (
        typeof raw["node"] === "string" &&
        typeof raw["from"] === "string" &&
        typeof raw["to"] === "string" &&
        typeof raw["reason"] === "string"
      );
    case "node_end":
      return (
        typeof raw["node"] === "string" &&
        isFiniteNumber(raw["durationMs"]) &&
        isRecord(raw["metrics"]) &&
        isFiniteNumber(raw["metrics"]["requestsHandled"]) &&
        isFiniteNumber(raw["metrics"]["errorsCount"]) &&
        isFiniteNumber(raw["metrics"]["avgLatencyMs"])
      );
    case "metric":
      return (
        typeof raw["name"] === "string" &&
        isFiniteNumber(raw["value"]) &&
        typeof raw["unit"] === "string" &&
        isOptionalString(raw["node"])
      );
    case "error":
      return (
        typeof raw["node"] === "string" &&
        typeof raw["message"] === "string" &&
        typeof raw["recoverable"] === "boolean"
      );
    case "done":
      return (
        isFiniteNumber(raw["totalDurationMs"]) &&
        isRecord(raw["aggregateMetrics"]) &&
        isFiniteNumber(raw["aggregateMetrics"]["totalRequests"]) &&
        isFiniteNumber(raw["aggregateMetrics"]["successCount"]) &&
        isFiniteNumber(raw["aggregateMetrics"]["errorCount"]) &&
        isFiniteNumber(raw["aggregateMetrics"]["p50LatencyMs"]) &&
        isFiniteNumber(raw["aggregateMetrics"]["p99LatencyMs"]) &&
        isFiniteNumber(raw["aggregateMetrics"]["throughputRps"])
      );
    default:
      return false;
  }
}

interface TimelineCache {
  runToken: number;
  metadata: PatternMetadata | undefined;
  firstEvent: SimulationEvent | undefined;
  /** Pure base states (no options overlay) at cursors 0, 64, 128, ... */
  checkpoints: SimulationState[];
  lastCursor: number;
  lastBaseState: SimulationState | null;
  finalLength: number;
  finalBaseState: SimulationState | null;
}

function createEmptyTimelineCache(): TimelineCache {
  return {
    runToken: -1,
    metadata: undefined,
    firstEvent: undefined,
    checkpoints: [],
    lastCursor: 0,
    lastBaseState: null,
    finalLength: -1,
    finalBaseState: null,
  };
}

function getCachedBaseState(
  cache: TimelineCache,
  events: readonly SimulationEvent[],
  targetCursor: number,
  previewMetadata: PatternMetadata | undefined,
  runToken: number,
  updateLast: boolean,
): SimulationState {
  const needsReset =
    cache.runToken !== runToken ||
    cache.metadata !== previewMetadata ||
    cache.checkpoints.length === 0 ||
    (cache.lastCursor > 0 &&
      (events.length < cache.lastCursor || events[0] !== cache.firstEvent));

  if (needsReset) {
    const initial = buildInitialState(previewMetadata);
    cache.runToken = runToken;
    cache.metadata = previewMetadata;
    cache.firstEvent = events[0];
    cache.checkpoints = [initial];
    cache.lastCursor = 0;
    cache.lastBaseState = initial;
    cache.finalLength = -1;
    cache.finalBaseState = null;
  } else if (cache.firstEvent === undefined && events.length > 0) {
    cache.firstEvent = events[0];
  }

  const target = Number.isFinite(targetCursor)
    ? Math.max(0, Math.min(Math.floor(targetCursor), events.length))
    : 0;

  if (target === 0) {
    const initial = cache.checkpoints[0]!;
    if (updateLast) {
      cache.lastCursor = 0;
      cache.lastBaseState = initial;
    }
    return initial;
  }

  if (target === cache.lastCursor && cache.lastBaseState !== null) {
    if (target === events.length && cache.finalLength !== target) {
      cache.finalLength = target;
      cache.finalBaseState = cache.lastBaseState;
    }
    return cache.lastBaseState;
  }

  if (target === cache.finalLength && cache.finalBaseState !== null) {
    if (updateLast) {
      cache.lastCursor = target;
      cache.lastBaseState = cache.finalBaseState;
    }
    return cache.finalBaseState;
  }

  if (target % CHECKPOINT_INTERVAL === 0) {
    const exactCp = cache.checkpoints[target / CHECKPOINT_INTERVAL];
    if (exactCp) {
      if (updateLast) {
        cache.lastCursor = target;
        cache.lastBaseState = exactCp;
      }
      if (target === events.length) {
        cache.finalLength = target;
        cache.finalBaseState = exactCp;
      }
      return exactCp;
    }
  }

  // Pick the nearest cached state <= target (checkpoint, lastBaseState, or finalBaseState)
  const cpIdx = Math.min(
    Math.floor(target / CHECKPOINT_INTERVAL),
    cache.checkpoints.length - 1,
  );
  let cur = cpIdx * CHECKPOINT_INTERVAL;
  let base = cache.checkpoints[cpIdx]!;

  if (
    cache.lastBaseState !== null &&
    cache.lastCursor <= target &&
    cache.lastCursor > cur
  ) {
    cur = cache.lastCursor;
    base = cache.lastBaseState;
  }

  if (
    cache.finalBaseState !== null &&
    cache.finalLength <= target &&
    cache.finalLength > cur
  ) {
    cur = cache.finalLength;
    base = cache.finalBaseState;
  }

  while (cur < target) {
    const nextCheckpointIdx = Math.floor(cur / CHECKPOINT_INTERVAL) + 1;
    const nextCheckpointCursor = nextCheckpointIdx * CHECKPOINT_INTERVAL;
    const stop = nextCheckpointCursor <= target ? nextCheckpointCursor : target;
    base = advanceSimulationState(base, events, cur, stop);
    cur = stop;
    if (
      cur === nextCheckpointCursor &&
      cache.checkpoints.length === nextCheckpointIdx
    ) {
      cache.checkpoints.push(base);
    }
  }

  if (updateLast) {
    cache.lastCursor = target;
    cache.lastBaseState = base;
  }
  if (target === events.length) {
    cache.finalLength = target;
    cache.finalBaseState = base;
  }

  return base;
}

/** Parse raw SSE frames into SimulationEvent objects, ignoring comments and malformed lines. */
export function parseSSELines(raw: string): SimulationEvent[] {
  const normalized = raw.replace(/\r\n/g, "\n");
  const events: SimulationEvent[] = [];

  for (const frame of normalized.split("\n\n")) {
    const lines = frame.split("\n");
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith("data: ")) {
        dataLines.push(line.slice(6));
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    try {
      const parsed: unknown = JSON.parse(dataLines.join("\n"));
      if (isSimulationEvent(parsed)) {
        events.push(parsed);
      }
    } catch {
      // Ignore malformed SSE payload frames
    }
  }

  return events;
}

export interface RunOptions {
  label?: string;
}

export interface HydrateOptions {
  label?: string;
  /** Target cursor after silent local hydration: `"end"` (default) or explicit step index. */
  step?: "end" | number;
}

export interface UseSimulationResult {
  state: SimulationState;
  cursor: number;
  totalSteps: number;
  isPlaying: boolean;
  isComputing: boolean;
  isComplete: boolean;
  lastEngineMode: EngineMode | null;
  speed: PlaybackSpeed;
  latestSnapshot: RunSnapshot | null;
  run: (scenario: ScenarioConfig, options?: RunOptions) => Promise<void>;
  hydrate: (scenario: ScenarioConfig, options?: HydrateOptions) => Promise<void>;
  reset: () => void;
  play: () => void;
  pause: () => void;
  stepForward: () => void;
  stepBack: () => void;
  seek: (step: number) => void;
  replay: () => void;
  setSpeed: (speed: PlaybackSpeed) => void;
}

export function useSimulation(
  activePattern: string | null,
  engineMode: EngineMode = "browser",
  initialSpeed: PlaybackSpeed = 1,
): UseSimulationResult {
  const effectiveMode: EngineMode = IS_STANDALONE ? "browser" : engineMode;
  const previewMetadata = useMemo(
    () => (activePattern ? getPatternMetadata(activePattern) : undefined),
    [activePattern],
  );

  const [eventsBundle, setEventsBundle] = useState<{
    events: SimulationEvent[];
    token: number;
  }>({ events: [], token: 0 });
  const allEvents = eventsBundle.events;
  const eventsRunToken = eventsBundle.token;

  const [eventsPattern, setEventsPattern] = useState<string | null>(activePattern);
  const [eventsEngineMode, setEventsEngineMode] = useState<EngineMode | null>(null);
  const [cursor, setCursor] = useState(0);
  const [isComputing, setIsComputing] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeedState] = useState<PlaybackSpeed>(initialSpeed);
  const [transportError, setTransportError] = useState<string | null>(null);
  const [lastScenario, setLastScenario] = useState<ScenarioConfig | null>(null);
  const [lastRunLabel, setLastRunLabel] = useState<string | null>(null);
  const [runCounter, setRunCounter] = useState(0);
  const [runTimestamp, setRunTimestamp] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runTokenRef = useRef(0);
  const prevPatternRef = useRef<string | null>(activePattern);
  const timelineCacheRef = useRef<TimelineCache>(createEmptyTimelineCache());
  const speedRef = useRef<PlaybackSpeed>(speed);
  speedRef.current = speed;
  const allEventsRef = useRef<SimulationEvent[]>(allEvents);
  allEventsRef.current = allEvents;
  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;
  const isComputingRef = useRef(isComputing);
  isComputingRef.current = isComputing;

  const setEventsState = useCallback(
    (next: SimulationEvent[], token = runTokenRef.current) => {
      allEventsRef.current = next;
      setEventsBundle({ events: next, token });
    },
    [],
  );

  const setCursorState = useCallback(
    (next: number | ((prev: number) => number)) => {
      if (typeof next === "function") {
        setCursor((prev) => {
          const resolved = next(prev);
          cursorRef.current = resolved;
          return resolved;
        });
      } else {
        cursorRef.current = next;
        setCursor(next);
      }
    },
    [],
  );

  const setComputingState = useCallback((next: boolean) => {
    isComputingRef.current = next;
    setIsComputing(next);
  }, []);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const cancelActive = useCallback(() => {
    runTokenRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    clearTimer();
  }, [clearTimer]);

  // Reset cleanly whenever the selected pattern changes (skip initial mount double-render)
  useEffect(() => {
    if (prevPatternRef.current === activePattern) {
      return;
    }
    prevPatternRef.current = activePattern;
    cancelActive();
    setEventsState([], runTokenRef.current);
    setEventsPattern(activePattern);
    setEventsEngineMode(null);
    setCursorState(0);
    setComputingState(false);
    setIsPlaying(false);
    setTransportError(null);
    setLastScenario(null);
    setLastRunLabel(null);
  }, [
    activePattern,
    cancelActive,
    setEventsState,
    setCursorState,
    setComputingState,
  ]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      cancelActive();
    };
  }, [cancelActive]);

  // Deterministic timeline playback scheduler (uses boolean hasMoreEvents so
  // progressive SSE arrivals never reset an in-flight step timer).
  const hasMoreEvents = cursor < allEvents.length;

  useEffect(() => {
    clearTimer();
    if (!isPlaying) return;

    const eventsSnapshot = allEventsRef.current;
    if (!hasMoreEvents) {
      if (!isComputing) {
        setIsPlaying(false);
      }
      return;
    }

    const { nextCursor, delayMs } = computeNextPlaybackStep(
      eventsSnapshot,
      cursor,
      speed,
    );

    if (delayMs === 0) {
      setCursorState(nextCursor);
      if (nextCursor >= allEventsRef.current.length && !isComputing) {
        setIsPlaying(false);
      }
      return;
    }

    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setCursorState(nextCursor);
      if (nextCursor >= allEventsRef.current.length && !isComputingRef.current) {
        setIsPlaying(false);
      }
    }, delayMs);

    return clearTimer;
  }, [isPlaying, cursor, hasMoreEvents, speed, isComputing, clearTimer, setCursorState]);

  const run = useCallback(
    async (scenario: ScenarioConfig, options?: RunOptions) => {
      if (!activePattern) return;

      cancelActive();
      const token = runTokenRef.current;
      const controller = new AbortController();
      abortRef.current = controller;

      const runMode: EngineMode =
        effectiveMode === "browser" || import.meta.env.VITE_STANDALONE === "true"
          ? "browser"
          : "server";
      const label = describeScenarioRun(scenario, options?.label);
      setEventsState([], token);
      setEventsPattern(activePattern);
      setEventsEngineMode(runMode);
      setCursorState(0);
      setTransportError(null);
      setLastScenario(scenario);
      setLastRunLabel(label);
      setRunCounter((c) => c + 1);
      setRunTimestamp(Date.now());
      setComputingState(true);
      setIsPlaying(false);

      if (runMode === "browser") {
        try {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
          });
          if (runTokenRef.current !== token || controller.signal.aborted) return;

          const { events } = await runLocalSimulation(
            activePattern,
            scenario,
            controller.signal,
          );
          if (runTokenRef.current !== token || controller.signal.aborted) return;

          setEventsState(events, token);
          setComputingState(false);

          if (speedRef.current === "instant" || events.length === 0) {
            setCursorState(events.length);
            setIsPlaying(false);
          } else {
            const firstStep = computeNextPlaybackStep(events, 0, speedRef.current);
            setCursorState(firstStep.nextCursor);
            setIsPlaying(firstStep.nextCursor < events.length);
          }
        } catch (err) {
          if (runTokenRef.current !== token || controller.signal.aborted) return;
          setComputingState(false);
          setIsPlaying(false);
          setTransportError(err instanceof Error ? err.message : String(err));
        }
        return;
      }

      // Live Server (SSE) mode — strictly dead-code-eliminated in standalone static builds
      if (import.meta.env.VITE_STANDALONE !== "true") {
        try {
          setIsPlaying(speedRef.current !== "instant");
          const response = await fetch(
            `/api/patterns/${encodeURIComponent(activePattern)}/run`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                scenario: { ...scenario, realTime: speedRef.current !== "instant" },
              }),
              signal: controller.signal,
            },
          );

          if (runTokenRef.current !== token || controller.signal.aborted) return;

          if (!response.ok || !response.body) {
            let message = `HTTP ${response.status}`;
            try {
              const body = (await response.json()) as { error?: string };
              if (body.error) message = body.error;
            } catch {
              // Keep status message
            }
            setComputingState(false);
            setIsPlaying(false);
            setTransportError(message);
            return;
          }

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let receivedDone = false;
          const streamed: SimulationEvent[] = [];

          while (true) {
            const { done, value } = await reader.read();
            if (runTokenRef.current !== token || controller.signal.aborted) {
              await reader.cancel().catch(() => undefined);
              return;
            }

            if (done) {
              buffer += decoder.decode();
              if (buffer.length > MAX_SSE_BUFFER_CHARS) {
                setComputingState(false);
                setIsPlaying(false);
                setTransportError("Simulation stream exceeded maximum buffer size");
                return;
              }
              const remaining = parseSSELines(buffer);
              if (streamed.length + remaining.length > MAX_SSE_EVENTS) {
                setComputingState(false);
                setIsPlaying(false);
                setTransportError("Simulation stream exceeded maximum event limit");
                return;
              }
              if (remaining.length > 0) {
                if (remaining.some((ev) => ev.type === "done")) {
                  receivedDone = true;
                }
                streamed.push(...remaining);
                const snapshot = [...streamed];
                setEventsState(snapshot, token);
                if (speedRef.current === "instant") {
                  setCursorState(snapshot.length);
                }
              }
              break;
            }

            buffer += decoder.decode(value, { stream: true });
            if (buffer.length > MAX_SSE_BUFFER_CHARS) {
              controller.abort();
              await reader.cancel().catch(() => undefined);
              if (runTokenRef.current !== token) return;
              setComputingState(false);
              setIsPlaying(false);
              setTransportError("Simulation stream exceeded maximum buffer size");
              return;
            }

            const normalized = buffer.replace(/\r\n/g, "\n");
            const lastBoundary = normalized.lastIndexOf("\n\n");
            if (lastBoundary !== -1) {
              const completePart = normalized.slice(0, lastBoundary + 2);
              buffer = normalized.slice(lastBoundary + 2);
              const parsed = parseSSELines(completePart);
              if (streamed.length + parsed.length > MAX_SSE_EVENTS) {
                controller.abort();
                await reader.cancel().catch(() => undefined);
                if (runTokenRef.current !== token) return;
                setComputingState(false);
                setIsPlaying(false);
                setTransportError("Simulation stream exceeded maximum event limit");
                return;
              }
              if (parsed.length > 0) {
                if (parsed.some((ev) => ev.type === "done")) {
                  receivedDone = true;
                }
                streamed.push(...parsed);
                const snapshot = [...streamed];
                setEventsState(snapshot, token);
                if (speedRef.current === "instant") {
                  setCursorState(snapshot.length);
                }
              }
            } else {
              buffer = normalized;
            }
          }

          if (runTokenRef.current !== token || controller.signal.aborted) return;
          setComputingState(false);
          if (!receivedDone) {
            setIsPlaying(false);
            setTransportError("Simulation stream interrupted before completion");
            return;
          }
          if (speedRef.current === "instant") {
            setCursorState(streamed.length);
            setIsPlaying(false);
          }
        } catch (err) {
          if (runTokenRef.current !== token) {
            return;
          }
          if (abortRef.current === controller) {
            abortRef.current = null;
          }
          setComputingState(false);
          setIsPlaying(false);
          const isAbortError =
            (err instanceof DOMException || err instanceof Error) &&
            err.name === "AbortError";
          if (controller.signal.aborted || isAbortError) {
            return;
          }
          setTransportError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [
      activePattern,
      effectiveMode,
      cancelActive,
      setEventsState,
      setCursorState,
      setComputingState,
    ],
  );

  const hydrate = useCallback(
    async (scenario: ScenarioConfig, options?: HydrateOptions) => {
      if (!activePattern) return;

      cancelActive();
      setIsPlaying(false);
      setComputingState(false);
      const token = runTokenRef.current;
      const controller = new AbortController();
      abortRef.current = controller;
      const label = describeScenarioRun(scenario, options?.label);
      const targetStep = options?.step ?? "end";

      try {
        const { events } = await runLocalSimulation(
          activePattern,
          scenario,
          controller.signal,
        );
        if (runTokenRef.current !== token || controller.signal.aborted) return;

        const nextCursor =
          targetStep === "end"
            ? events.length
            : Number.isFinite(targetStep)
              ? Math.max(0, Math.min(events.length, Math.floor(targetStep)))
              : 0;

        setEventsState(events, token);
        setEventsPattern(activePattern);
        setEventsEngineMode("browser");
        setCursorState(nextCursor);
        setComputingState(false);
        setIsPlaying(false);
        setTransportError(null);
        setLastScenario(scenario);
        setLastRunLabel(label);
        setRunCounter((c) => c + 1);
        setRunTimestamp(Date.now());
      } catch (err) {
        if (runTokenRef.current !== token || controller.signal.aborted) return;
        setComputingState(false);
        setIsPlaying(false);
        setTransportError(err instanceof Error ? err.message : String(err));
      }
    },
    [
      activePattern,
      cancelActive,
      setEventsState,
      setCursorState,
      setComputingState,
    ],
  );

  const reset = useCallback(() => {
    cancelActive();
    setEventsState([], runTokenRef.current);
    setEventsPattern(activePattern);
    setEventsEngineMode(null);
    setCursorState(0);
    setComputingState(false);
    setIsPlaying(false);
    setTransportError(null);
    setLastScenario(null);
    setLastRunLabel(null);
  }, [
    activePattern,
    cancelActive,
    setEventsState,
    setCursorState,
    setComputingState,
  ]);

  const play = useCallback(() => {
    const events = allEventsRef.current;
    if (events.length === 0) {
      if (isComputingRef.current && speedRef.current !== "instant") {
        setIsPlaying(true);
      }
      return;
    }
    if (speedRef.current === "instant") {
      setCursorState(events.length);
      setIsPlaying(false);
      return;
    }
    if (cursorRef.current >= events.length && !isComputingRef.current) {
      const first = computeNextPlaybackStep(events, 0, speedRef.current);
      setCursorState(first.nextCursor);
      setIsPlaying(first.nextCursor < events.length);
      return;
    }
    setIsPlaying(true);
  }, [setCursorState]);

  const pause = useCallback(() => {
    clearTimer();
    setIsPlaying(false);
  }, [clearTimer]);

  const stepForward = useCallback(() => {
    clearTimer();
    setIsPlaying(false);
    setCursorState((prev) => {
      const stepSpeed: PlaybackSpeed =
        speedRef.current === "instant" ? 1 : speedRef.current;
      return computeNextPlaybackStep(allEventsRef.current, prev, stepSpeed).nextCursor;
    });
  }, [clearTimer, setCursorState]);

  const stepBack = useCallback(() => {
    clearTimer();
    setIsPlaying(false);
    setCursorState((prev) =>
      computePrevPlaybackStep(allEventsRef.current, prev, speedRef.current),
    );
  }, [clearTimer, setCursorState]);

  const seek = useCallback(
    (step: number) => {
      clearTimer();
      setIsPlaying(false);
      const safeStep = Number.isFinite(step) ? Math.floor(step) : 0;
      setCursorState(Math.max(0, Math.min(allEventsRef.current.length, safeStep)));
    },
    [clearTimer, setCursorState],
  );

  const replay = useCallback(() => {
    const events = allEventsRef.current;
    if (events.length === 0) return;
    clearTimer();
    if (speedRef.current === "instant") {
      setCursorState(events.length);
      setIsPlaying(false);
      return;
    }
    const first = computeNextPlaybackStep(events, 0, speedRef.current);
    setCursorState(first.nextCursor);
    setIsPlaying(first.nextCursor < events.length || isComputingRef.current);
  }, [clearTimer, setCursorState]);

  const setSpeed = useCallback(
    (nextSpeed: PlaybackSpeed) => {
      const prevSpeed = speedRef.current;
      setSpeedState(nextSpeed);
      speedRef.current = nextSpeed;
      if (nextSpeed === "instant") {
        clearTimer();
        if (allEventsRef.current.length > 0) {
          setCursorState(allEventsRef.current.length);
        }
        setIsPlaying(false);
      } else if (prevSpeed === "instant" && isComputingRef.current) {
        setIsPlaying(true);
      }
    },
    [clearTimer, setCursorState],
  );

  const matchesPattern = Boolean(activePattern && eventsPattern === activePattern);
  const isRunning = matchesPattern && (isComputing || isPlaying);
  const hasDoneEvent = useMemo(() => {
    for (let i = allEvents.length - 1; i >= 0; i--) {
      if (allEvents[i]?.type === "done") return true;
    }
    return false;
  }, [allEvents]);

  const state = useMemo(() => {
    if (!matchesPattern) {
      return buildInitialState(previewMetadata);
    }
    const base = getCachedBaseState(
      timelineCacheRef.current,
      allEvents,
      cursor,
      previewMetadata,
      eventsRunToken,
      true,
    );
    return applyTimelineOptions(base, {
      isRunning,
      fatalErrorOverride: transportError,
    });
  }, [
    matchesPattern,
    allEvents,
    eventsRunToken,
    cursor,
    previewMetadata,
    isRunning,
    transportError,
  ]);

  // Full-run final state for comparison snapshot once computation finishes
  // (reuses checkpointed progression to avoid double full-fold).
  const finalState = useMemo(() => {
    if (
      !matchesPattern ||
      isComputing ||
      transportError ||
      allEvents.length === 0 ||
      !hasDoneEvent
    ) {
      return null;
    }
    return getCachedBaseState(
      timelineCacheRef.current,
      allEvents,
      allEvents.length,
      previewMetadata,
      eventsRunToken,
      false,
    );
  }, [
    matchesPattern,
    isComputing,
    transportError,
    allEvents,
    eventsRunToken,
    hasDoneEvent,
    previewMetadata,
  ]);

  const latestSnapshot = useMemo<RunSnapshot | null>(() => {
    if (
      !matchesPattern ||
      !activePattern ||
      !lastScenario ||
      !finalState ||
      !finalState.metrics ||
      finalState.metrics.totalRequests === 0
    ) {
      return null;
    }
    return {
      id: runCounter,
      label: lastRunLabel ?? describeScenarioRun(lastScenario),
      patternName: activePattern,
      scenario: lastScenario,
      metrics: finalState.metrics,
      customMetrics: finalState.customMetrics,
      timestamp: runTimestamp || Date.now(),
    };
  }, [
    matchesPattern,
    activePattern,
    lastScenario,
    finalState,
    runCounter,
    runTimestamp,
    lastRunLabel,
  ]);

  return {
    state,
    cursor: matchesPattern ? cursor : 0,
    totalSteps: matchesPattern ? allEvents.length : 0,
    isPlaying: matchesPattern && isPlaying,
    isComputing: matchesPattern && isComputing,
    isComplete:
      matchesPattern &&
      !isComputing &&
      !transportError &&
      hasDoneEvent &&
      allEvents.length > 0 &&
      cursor >= allEvents.length,
    lastEngineMode: matchesPattern ? eventsEngineMode : null,
    speed,
    latestSnapshot,
    run,
    hydrate,
    reset,
    play,
    pause,
    stepForward,
    stepBack,
    seek,
    replay,
    setSpeed,
  };
}
