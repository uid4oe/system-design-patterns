import { describe, it, expect, vi, afterEach } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { EvalDataset, EvalResult, RunSnapshot, SimulationEvent } from "../types.ts";

interface EffectRecord {
  deps: readonly unknown[] | undefined;
  effect: () => void | (() => void);
  cleanup?: () => void;
  pending: boolean;
}

interface StoreRecord {
  unsubscribe: (() => void) | null;
  subscribe: (onStoreChange: () => void) => () => void;
  value: unknown;
}

interface HookRuntime {
  slots: unknown[];
  effects: EffectRecord[];
  stores: StoreRecord[];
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
  return {
    getRuntime: () => activeRuntime,
    setRuntime: (rt: HookRuntime | null) => {
      activeRuntime = rt;
    },
  };
});

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState<T>(initial: T | (() => T)) {
      const rt = hookEnv.getRuntime();
      if (!rt) return actual.useState(initial);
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
      return [rt.slots[idx] as T, setState] as const;
    },
    useRef<T>(initial: T) {
      const rt = hookEnv.getRuntime();
      if (!rt) return actual.useRef(initial);
      const idx = rt.slotIdx++;
      if (!(idx in rt.slots)) {
        rt.slots[idx] = { current: initial };
      }
      return rt.slots[idx] as { current: T };
    },
    useCallback<T extends (...args: never[]) => unknown>(
      fn: T,
      deps: readonly unknown[],
    ) {
      const rt = hookEnv.getRuntime();
      if (!rt) return actual.useCallback(fn, deps);
      const idx = rt.slotIdx++;
      const existing = rt.slots[idx] as
        | { fn: T; deps: readonly unknown[] }
        | undefined;
      if (!existing || depsChanged(existing.deps, deps)) {
        rt.slots[idx] = { fn, deps };
      }
      return (rt.slots[idx] as { fn: T }).fn;
    },
    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
      const rt = hookEnv.getRuntime();
      if (!rt) return actual.useEffect(effect, deps);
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
    useSyncExternalStore<T>(
      subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
      getServerSnapshot?: () => T,
    ) {
      const rt = hookEnv.getRuntime();
      if (!rt) {
        return actual.useSyncExternalStore(
          subscribe,
          getSnapshot,
          getServerSnapshot,
        );
      }
      const idx = rt.slotIdx++;
      const value = getSnapshot();
      const existing = rt.slots[idx] as StoreRecord | undefined;
      if (!existing) {
        const rec: StoreRecord = {
          subscribe,
          unsubscribe: null,
          value,
        };
        rec.unsubscribe = subscribe(() => {
          if (!rt.mounted) return;
          const next = getSnapshot();
          if (!Object.is(rec.value, next)) {
            rec.value = next;
            rt.dirty = true;
            rt.flushRender();
          }
        });
        rt.slots[idx] = rec;
        rt.stores.push(rec);
      } else {
        existing.value = value;
      }
      return value;
    },
  };
});

import { downloadTextFile, slugifyFilename } from "../engine/clipboard.ts";
import { escapeMarkdownCell, sanitizeInlineText } from "../engine/export-sanitize.ts";
import { diffScenarioConfigs, formatComparisonMarkdown } from "../engine/comparison-export.ts";
import { formatEdgeDisplayLabel } from "../components/PacketEdge.tsx";
import { computeDefaultPositions } from "../components/TopologyView.tsx";
import { formatEvalReportJson, formatEvalReportMarkdown } from "../engine/eval-export.ts";
import { formatEventLogText, formatSimulationEventLine } from "../engine/event-export.ts";
import { formatCustomMetricLabel } from "../engine/metrics-format.ts";
import {
  buildDefaultPatternParams,
  buildValidPartitionEdgeKeys,
  canonicalizePartitions,
  clamp,
  clampInt,
  formatScenarioParamBadge,
  normalizeFailureRate,
  normalizeLatencyMs,
  normalizeLatencyRecord,
  normalizeRateRecord,
  paramValuesEqual,
  parseClampedInt,
  pluralizeUnit,
  roundDecimal,
  sanitizePatternParams,
  snapToStep,
} from "../engine/scenario-utils.ts";
import {
  getPatternPresetGroup,
  getSignatureScenario,
  getSuggestedScenarios,
} from "../data/pattern-presets.ts";
import {
  getCachedPatternGuide,
  loadPatternGuide,
} from "../data/guide-loader.ts";
import { getPatternMetadata } from "../engine/local-registry.ts";
import { useCopyFeedback } from "../hooks/useCopyFeedback.ts";
import { usePrefersReducedMotion } from "../hooks/usePrefersReducedMotion.ts";

interface HookHarness<T, P> {
  readonly current: T;
  rerender: (nextProps: P) => void;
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
    stores: [],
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
      for (const store of rt.stores) {
        store.unsubscribe?.();
        store.unsubscribe = null;
      }
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("prototype-key lookup guards", () => {
  it("guards pattern-presets, guide-loader, metrics-format, edge labels, and comparison diffs against Object.prototype keys", async () => {
    for (const key of ["constructor", "toString", "__proto__", "valueOf", "hasOwnProperty"]) {
      expect(getPatternPresetGroup(key)).toBeUndefined();
      expect(getSuggestedScenarios(key)).toBeUndefined();
      expect(getSignatureScenario(key)).toBeUndefined();
      expect(getCachedPatternGuide(key)).toBeUndefined();
      expect(await loadPatternGuide(key)).toBeUndefined();
      expect(typeof formatCustomMetricLabel(key)).toBe("string");
      expect(formatEdgeDisplayLabel(key)).toBe(key);
    }

    const diffs = diffScenarioConfigs(
      { requestCount: 1, requestsPerSecond: 1, patternParams: {} },
      { requestCount: 1, requestsPerSecond: 1, patternParams: { toString: "custom" } },
    );
    expect(diffs).toEqual([{ label: "To String", a: "—", b: "custom" }]);
    expect(diffs[0]!.a).not.toContain("function");

    const baseSnap: RunSnapshot = {
      id: 1,
      label: "A",
      patternName: "saga",
      scenario: { requestCount: 1, requestsPerSecond: 1 },
      metrics: {
        totalRequests: 1,
        successCount: 1,
        errorCount: 0,
        p50LatencyMs: 10,
        p99LatencyMs: 20,
        throughputRps: 5,
      },
      customMetrics: {},
      timestamp: 1,
    };
    const currSnap: RunSnapshot = {
      ...baseSnap,
      id: 2,
      label: "B",
      customMetrics: { toString: { value: 4, unit: "count" } },
    };
    const md = formatComparisonMarkdown(baseSnap, currSnap);
    expect(md).toContain("| ToString | — | 4 | — |");
    expect(md).not.toContain("function toString");

    const cqrsPositions = computeDefaultPositions([
      { id: "event-store", role: "event-store", state: "idle" },
      { id: "toString", role: "worker", state: "idle" },
      { id: "constructor", role: "worker", state: "idle" },
      { id: "__proto__", role: "worker", state: "idle" },
    ]);
    expect(Object.getPrototypeOf(cqrsPositions)).toBeNull();
    expect(cqrsPositions["event-store"]).toEqual({ x: 525, y: 0 });
    expect(cqrsPositions["toString"]).toEqual({ x: 0, y: 0 });
    expect(cqrsPositions["constructor"]).toEqual({ x: 0, y: 0 });
    expect(cqrsPositions["__proto__"]).toEqual({ x: 0, y: 0 });
  });
});

describe("guide-loader cache, deduplication, and error eviction", () => {
  it("keeps saga warm in cache, deduplicates concurrent loads, and evicts failed loads for clean retry", async () => {
    expect(getCachedPatternGuide("saga")?.name).toBe("saga");

    const [cqrsA, cqrsB] = await Promise.all([
      loadPatternGuide("cqrs"),
      loadPatternGuide("cqrs"),
    ]);
    expect(cqrsA?.name).toBe("cqrs");
    expect(cqrsB).toBe(cqrsA);
    expect(getCachedPatternGuide("cqrs")).toBe(cqrsA);

    // Verify failed loader rejects, clears IN_FLIGHT, and deduplicates concurrent retries
    vi.resetModules();
    let shouldFail = true;
    let accessCount = 0;
    const mockGuide = {
      name: "bulkhead",
      displayName: "Bulkhead",
    };

    vi.doMock("../data/guides/bulkhead.ts", () => ({
      get bulkheadGuide() {
        accessCount++;
        if (shouldFail) {
          throw new Error("simulated chunk failure");
        }
        return mockGuide;
      },
    }));

    try {
      const freshLoader = await import("../data/guide-loader.ts");
      await expect(freshLoader.loadPatternGuide("bulkhead")).rejects.toThrow(
        "simulated chunk failure",
      );
      expect(freshLoader.getCachedPatternGuide("bulkhead")).toBeUndefined();
      expect(accessCount).toBe(1);

      shouldFail = false;
      const [recoveredA, recoveredB] = await Promise.all([
        freshLoader.loadPatternGuide("bulkhead"),
        freshLoader.loadPatternGuide("bulkhead"),
      ]);
      expect(recoveredA).toBe(mockGuide);
      expect(recoveredB).toBe(mockGuide);
      expect(freshLoader.getCachedPatternGuide("bulkhead")).toBe(mockGuide);
      // Concurrent calls share one in-flight promise (only one additional loader invocation)
      expect(accessCount).toBe(2);

      // Cached hit does not invoke getter again
      await freshLoader.loadPatternGuide("bulkhead");
      expect(accessCount).toBe(2);
    } finally {
      vi.doUnmock("../data/guides/bulkhead.ts");
      vi.resetModules();
    }
  });
});

describe("slugifyFilename & downloadTextFile hardening", () => {
  it("caps length at 64 chars, neutralizes Windows reserved device names, and sanitizes fallbacks", () => {
    expect(slugifyFilename("a".repeat(100))).toHaveLength(64);
    expect(slugifyFilename(`${"a".repeat(63)}-b`)).toHaveLength(63);

    for (const reserved of [
      "CON",
      "con",
      "PRN",
      "AUX",
      "NUL",
      "COM1",
      "COM9",
      "LPT1",
      "LPT9",
    ]) {
      const result = slugifyFilename(reserved);
      expect(result.toLowerCase()).not.toBe(reserved.toLowerCase());
      expect(result).toBe(`${reserved}-file`);
    }

    expect(slugifyFilename("COM0")).toBe("COM0");
    expect(slugifyFilename("", "../../etc/passwd")).toBe("etc-passwd");
    expect(slugifyFilename("", "CON")).toBe("CON-file");
    expect(slugifyFilename("///", "///")).toBe("simulation");
  });

  it("sanitizes download filenames, sets rel=noopener, defers URL revocation on success, and revokes immediately on catch", () => {
    vi.useFakeTimers();

    const created: Array<{
      href: string;
      download: string;
      rel: string;
      style: Record<string, string>;
      click: ReturnType<typeof vi.fn>;
      remove: ReturnType<typeof vi.fn>;
    }> = [];
    let clickShouldThrow = false;

    vi.stubGlobal("document", {
      body: {
        appendChild: vi.fn(),
        removeChild: vi.fn(),
      },
      createElement: vi.fn(() => {
        const el = {
          href: "",
          download: "",
          rel: "",
          style: {},
          click: vi.fn(() => {
            if (clickShouldThrow) throw new Error("click blocked");
          }),
          remove: vi.fn(),
        };
        created.push(el);
        return el;
      }),
    });

    const createObjectURL = vi.fn(() => "blob:test-url");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });

    const ok = downloadTextFile("../../.hidden\r\nCON?.json", "{}");
    expect(ok).toBe(true);
    expect(created[0]!.rel).toBe("noopener");
    expect(created[0]!.download).toBe("hiddenCON.json");
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.advanceTimersByTime(999);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test-url");

    // Reserved stem with single or multi-dot extensions neutralized + oversized name capped
    downloadTextFile("CON.json", "{}");
    expect(created[1]!.download).toBe("CON-file.json");
    downloadTextFile("CON.tar.gz", "{}");
    expect(created[2]!.download).toBe("CON-file.tar.gz");
    downloadTextFile("nul.backup.json", "{}");
    expect(created[3]!.download).toBe("nul-file.backup.json");
    downloadTextFile("  .hidden", "{}");
    expect(created[4]!.download).toBe("hidden");
    downloadTextFile("  ...CON.json", "{}");
    expect(created[5]!.download).toBe("CON-file.json");
    downloadTextFile("CON .json", "{}");
    expect(created[6]!.download).toBe("CON-file.json");
    downloadTextFile("CON .tar.gz", "{}");
    expect(created[7]!.download).toBe("CON-file.tar.gz");

    downloadTextFile(`${"a".repeat(200)}.json`, "{}");
    expect(created[8]!.download.length).toBeLessThanOrEqual(128);
    expect(created[8]!.download.endsWith(".json")).toBe(true);

    // On catch: immediate revoke, no deferred timer left
    revokeObjectURL.mockClear();
    clickShouldThrow = true;
    const failed = downloadTextFile("fail.json", "{}");
    expect(failed).toBe(false);
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test-url");
  });
});

describe("export sanitization across Markdown, Eval JSON, and Event Log", () => {
  it("strips CR/LF and control chars in sanitizeInlineText and escapes \\, |, <, > in escapeMarkdownCell", () => {
    expect(sanitizeInlineText("line1\r\nline2\n\x00\x1b[31mred\x7f")).toBe(
      "line1 line2 [31mred",
    );
    expect(escapeMarkdownCell("a\\b | <script>alert(1)</script>\r\nnext")).toBe(
      "a\\\\b \\| \\<script\\>alert(1)\\</script\\> next",
    );
  });

  it("neutralizes header/table injection in comparison, eval, and event-log exports and guards non-finite thresholds", () => {
    const snapA: RunSnapshot = {
      id: 1,
      label: "Run A\r\n## Forged Heading",
      patternName: "saga\nInjected",
      scenario: { requestCount: 5, requestsPerSecond: 5, seed: 1 },
      metrics: {
        totalRequests: 5,
        successCount: 5,
        errorCount: 0,
        p50LatencyMs: 20,
        p99LatencyMs: 30,
        throughputRps: 5,
      },
      customMetrics: {
        "bad|metric<x>": { value: 1, unit: "count" },
      },
      timestamp: 1000,
    };
    const snapB: RunSnapshot = {
      ...snapA,
      id: 2,
      label: "Run B\x00\nBreak",
    };

    const compMd = formatComparisonMarkdown(snapA, snapB);
    expect(compMd).not.toContain("\n## Forged Heading");
    expect(compMd).toContain("\\|");
    expect(compMd).toContain("\\<X\\>");

    const evalResult: EvalResult = {
      datasetName: "suite\r\n# Evil",
      overallPassed: false,
      overallScore: 0,
      scenarioScores: [
        {
          scenarioName: "case\n## Inject",
          passed: false,
          criteriaResults: [
            {
              name: "metric|<tag>\\x",
              passed: false,
              actual: Number.NaN,
              threshold: Number.POSITIVE_INFINITY,
              comparator: "lt",
              missing: true,
            },
          ],
        },
      ],
    };
    const evalDataset: EvalDataset = {
      name: "suite\r\n# Evil",
      scenarios: [],
    };

    const evalMd = formatEvalReportMarkdown(evalResult, evalDataset);
    expect(evalMd).not.toContain("\n# Evil");
    expect(evalMd).not.toContain("\n## Inject");
    expect(evalMd).toContain("metric\\|\\<tag\\>\\\\x");

    const evalJson = JSON.parse(formatEvalReportJson(evalResult, evalDataset)) as {
      results: Array<{ assertions: Array<{ actual: number | null; expected: number | null }> }>;
    };
    expect(evalJson.results[0]!.assertions[0]!.actual).toBeNull();
    expect(evalJson.results[0]!.assertions[0]!.expected).toBeNull();

    const forgedEvent: SimulationEvent = {
      type: "error",
      node: "svc\r\n#99 [error]",
      message: "boom\nforged line\x07",
      recoverable: true,
    };
    const formattedLine = formatSimulationEventLine(forgedEvent);
    expect(formattedLine).not.toContain("\r");
    expect(formattedLine).not.toContain("\n");
    expect(formattedLine).not.toContain("\x07");

    const logText = formatEventLogText([forgedEvent], {
      patternName: "saga\nInject",
      filter: "errors\r\n",
      query: "boom\n#100",
    });
    expect(logText.split("\n")).toHaveLength(2);
  });
});

describe("scenario-utils boundary cases", () => {
  it("handles non-finite, out-of-range, step snapping, normalization, and partition filtering", () => {
    expect(clamp(Number.NaN, 1, 10, 5)).toBe(5);
    expect(clamp(20, 1, 10)).toBe(10);
    expect(clamp(-5, 1, 10)).toBe(1);

    expect(clampInt(Number.POSITIVE_INFINITY, 1, 10, 3)).toBe(3);
    expect(clampInt(4.6, 1, 10)).toBe(5);

    expect(parseClampedInt(undefined, 1, 10, 4)).toBe(4);
    expect(parseClampedInt("   ", 1, 10, 4)).toBe(4);
    expect(parseClampedInt("abc", 1, 10, 4)).toBe(4);
    expect(parseClampedInt("99", 1, 10, 4)).toBe(10);
    expect(parseClampedInt("-2", 1, 10, 4)).toBe(1);

    expect(roundDecimal(0.1 + 0.2, 4)).toBe(0.3);
    expect(snapToStep(13, 0, 100, 5)).toBe(15);
    expect(snapToStep(13, 0, 100, 0)).toBe(13);
    expect(snapToStep(Number.NaN, 10, 100, 5)).toBe(10);

    expect(normalizeFailureRate(undefined)).toBe(0);
    expect(normalizeFailureRate(Number.NaN)).toBe(0);
    expect(normalizeFailureRate(-0.2)).toBe(0);
    expect(normalizeFailureRate(1.5)).toBe(1);
    expect(normalizeFailureRate(0.123456)).toBe(0.1235);

    expect(normalizeLatencyMs(undefined)).toBe(0);
    expect(normalizeLatencyMs(-50)).toBe(0);
    expect(normalizeLatencyMs(125.6)).toBe(126);

    expect(normalizeRateRecord({ a: 0, b: 0.5, c: Number.NaN })).toEqual({ b: 0.5 });
    expect(normalizeLatencyRecord({ a: 0, b: 120.4, c: -5 })).toEqual({ b: 120 });

    expect(paramValuesEqual(0.3, 0.3000001)).toBe(true);
    expect(paramValuesEqual(Number.NaN, Number.NaN)).toBe(false);
    expect(paramValuesEqual("a", "b")).toBe(false);

    expect(pluralizeUnit(1, "   ")).toBe("");
    expect(pluralizeUnit(1, "tokens/s")).toBe("token/s");
    expect(pluralizeUnit(2, "tokens/s")).toBe("tokens/s");

    const cqrsMeta = getPatternMetadata("cqrs");
    expect(buildDefaultPatternParams(undefined)).toEqual({});
    expect(
      sanitizePatternParams(
        {
          writeRatio: "0.75" as unknown as number,
          projectionLagMs: "bad" as unknown as number,
          asyncProjection: "false" as unknown as boolean,
        },
        cqrsMeta,
      ),
    ).toEqual({
      writeRatio: 0.8,
      projectionLagMs: 120,
      asyncProjection: false,
    });

    const edgeKeys = buildValidPartitionEdgeKeys(cqrsMeta);
    expect(edgeKeys?.has("event-store:projector")).toBe(true);
    expect(canonicalizePartitions([["projector", "event-store"], ["a", "a"]], undefined, edgeKeys)).toEqual([
      ["event-store", "projector"],
    ]);

    expect(formatScenarioParamBadge("writeRatio", 0.5, cqrsMeta)).toContain("0.5");
  });
});

describe("useCopyFeedback lifecycle", () => {
  it("handles rapid clicks, resetKey changes, clipboard failures, and unmount timer cleanup", async () => {
    vi.useFakeTimers();

    const hook = mountHook(
      (props: { resetKey: string; durationMs: number }) =>
        useCopyFeedback(props.resetKey, props.durationMs),
      { resetKey: "saga", durationMs: 1500 },
    );

    expect(hook.current.feedback).toBe("idle");

    // Rapid clicks: first slow promise resolves AFTER second fast promise -> stale result ignored
    let resolveFirst!: (ok: boolean) => void;
    const firstPromise = new Promise<boolean>((resolve) => {
      resolveFirst = resolve;
    });

    const call1 = hook.current.triggerCopy(() => firstPromise);
    const call2 = hook.current.triggerCopy(async () => true);

    expect(await call2).toBe(true);
    await hook.flush();
    expect(hook.current.feedback).toBe("copied");

    resolveFirst(false);
    expect(await call1).toBe(false);
    await hook.flush();
    expect(hook.current.feedback).toBe("copied");

    // resetKey change immediately clears feedback and timer
    hook.rerender({ resetKey: "cqrs", durationMs: 1500 });
    expect(hook.current.feedback).toBe("idle");
    expect(vi.getTimerCount()).toBe(0);

    // Rejected/failed copy sets "failed" then resets to "idle" after durationMs
    const failedOk = await hook.current.triggerCopy(async () => {
      throw new Error("clipboard denied");
    });
    expect(failedOk).toBe(false);
    await hook.flush();
    expect(hook.current.feedback).toBe("failed");

    vi.advanceTimersByTime(1500);
    await hook.flush();
    expect(hook.current.feedback).toBe("idle");

    // Unmount clears active timeout cleanly
    await hook.current.triggerCopy(async () => true);
    await hook.flush();
    expect(vi.getTimerCount()).toBe(1);
    hook.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("usePrefersReducedMotion SSR and listener lifecycle", () => {
  it("returns false during SSR via getServerSnapshot", () => {
    function Probe() {
      const reduced = usePrefersReducedMotion();
      return createElement("span", null, reduced ? "reduced" : "normal");
    }
    expect(renderToStaticMarkup(createElement(Probe))).toBe("<span>normal</span>");
  });

  it("subscribes to matchMedia changes, updates snapshot, and detaches listeners on unmount", () => {
    // 1. Modern addEventListener / removeEventListener
    let modernMatches = false;
    const modernListeners = new Set<(ev: MediaQueryListEvent) => void>();
    const addEventListener = vi.fn(
      (_event: string, listener: (ev: MediaQueryListEvent) => void) => {
        modernListeners.add(listener);
      },
    );
    const removeEventListener = vi.fn(
      (_event: string, listener: (ev: MediaQueryListEvent) => void) => {
        modernListeners.delete(listener);
      },
    );

    vi.stubGlobal("window", {
      matchMedia: vi.fn(() => ({
        get matches() {
          return modernMatches;
        },
        addEventListener,
        removeEventListener,
      })),
    });

    const hook = mountHook(() => usePrefersReducedMotion(), undefined);
    expect(hook.current).toBe(false);
    expect(addEventListener).toHaveBeenCalledTimes(1);

    modernMatches = true;
    for (const listener of modernListeners) {
      listener({ matches: true } as MediaQueryListEvent);
    }
    expect(hook.current).toBe(true);

    hook.unmount();
    expect(removeEventListener).toHaveBeenCalledTimes(1);
    expect(modernListeners.size).toBe(0);

    // 2. Legacy addListener / removeListener fallback
    let legacyMatches = true;
    const legacyListeners = new Set<(ev: MediaQueryListEvent) => void>();
    const addListener = vi.fn((listener: (ev: MediaQueryListEvent) => void) => {
      legacyListeners.add(listener);
    });
    const removeListener = vi.fn((listener: (ev: MediaQueryListEvent) => void) => {
      legacyListeners.delete(listener);
    });

    vi.stubGlobal("window", {
      matchMedia: vi.fn(() => ({
        get matches() {
          return legacyMatches;
        },
        addListener,
        removeListener,
      })),
    });

    const legacyHook = mountHook(() => usePrefersReducedMotion(), undefined);
    expect(legacyHook.current).toBe(true);
    expect(addListener).toHaveBeenCalledTimes(1);

    legacyMatches = false;
    for (const listener of legacyListeners) {
      listener({ matches: false } as MediaQueryListEvent);
    }
    expect(legacyHook.current).toBe(false);

    legacyHook.unmount();
    expect(removeListener).toHaveBeenCalledTimes(1);
    expect(legacyListeners.size).toBe(0);
  });
});
