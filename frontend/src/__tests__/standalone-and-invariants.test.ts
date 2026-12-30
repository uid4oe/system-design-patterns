import { describe, it, expect, vi, afterEach } from "vitest";
import type {
  EngineMode,
  EvalResult,
  PlaybackSpeed,
  RunSnapshot,
} from "../types.ts";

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
    useMemo<T>(factory: () => T, deps: readonly unknown[]) {
      const rt = hookEnv.getRuntime();
      if (!rt) return actual.useMemo(factory, deps);
      const idx = rt.slotIdx++;
      const existing = rt.slots[idx] as
        | { value: T; deps: readonly unknown[] }
        | undefined;
      if (!existing || depsChanged(existing.deps, deps)) {
        rt.slots[idx] = { value: factory(), deps };
      }
      return (rt.slots[idx] as { value: T }).value;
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
  };
});

function mountHook<T>(renderTarget: () => T) {
  const rt: HookRuntime = {
    slots: [],
    effects: [],
    slotIdx: 0,
    mounted: true,
    dirty: false,
    inBatch: false,
    microtaskScheduled: false,
    renderFn: renderTarget,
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

  rt.flushRender();

  return {
    get current() {
      return rt.latestValue as T;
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

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ComparisonPanel } from "../components/ComparisonPanel.tsx";
import { ArchitectureDiagram } from "../components/ArchitectureDiagram.tsx";
import { EventLog } from "../components/EventLog.tsx";
import { MetricsCharts } from "../components/MetricsCharts.tsx";
import { ShortcutsDialog } from "../components/ShortcutsDialog.tsx";
import { formatComparisonMarkdown } from "../engine/comparison-export.ts";
import { getPatternMetadata } from "../engine/local-registry.ts";
import { PATTERN_CONTENT } from "../data/pattern-content.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("standalone mode invariants (VITE_STANDALONE=true)", () => {
  it("hides the Server engine toggle in AppHeader and keeps it visible in non-standalone mode", async () => {
    vi.stubEnv("VITE_STANDALONE", "true");
    vi.resetModules();
    const [{ createElement: ce }, { renderToStaticMarkup: render }, { IS_STANDALONE }, { AppHeader }] =
      await Promise.all([
        import("react"),
        import("react-dom/server"),
        import("../engine/local-registry.ts"),
        import("../components/AppHeader.tsx"),
      ]);

    expect(IS_STANDALONE).toBe(true);
    const standaloneMarkup = render(
      ce(AppHeader, {
        appView: "lab",
        mobileView: "lab",
        effectiveMode: "browser",
        isComputing: false,
        onChangeAppView: () => {},
        onChangeMobileView: () => {},
        onChangeEngineMode: () => {},
        onOpenShortcuts: () => {},
      }),
    );
    expect(standaloneMarkup).not.toContain('aria-label="Simulation engine mode"');
    expect(standaloneMarkup).not.toContain(">Server<");

    vi.stubEnv("VITE_STANDALONE", "false");
    vi.resetModules();
    const [
      { createElement: ce2 },
      { renderToStaticMarkup: render2 },
      { IS_STANDALONE: isStandaloneFalse },
      { AppHeader: AppHeaderServer },
    ] = await Promise.all([
      import("react"),
      import("react-dom/server"),
      import("../engine/local-registry.ts"),
      import("../components/AppHeader.tsx"),
    ]);

    expect(isStandaloneFalse).toBe(false);
    const serverCapableMarkup = render2(
      ce2(AppHeaderServer, {
        appView: "lab",
        mobileView: "lab",
        effectiveMode: "browser",
        isComputing: false,
        onChangeAppView: () => {},
        onChangeMobileView: () => {},
        onChangeEngineMode: () => {},
        onOpenShortcuts: () => {},
      }),
    );
    expect(serverCapableMarkup).toContain('aria-label="Simulation engine mode"');
    expect(serverCapableMarkup).toContain(">Browser<");
    expect(serverCapableMarkup).toContain(">Server<");
  });

  it("forces browser simulation in useSimulation even when server mode is passed and never calls fetch", async () => {
    vi.stubEnv("VITE_STANDALONE", "true");
    vi.resetModules();

    const fetchSpy = vi.fn(() => {
      throw new Error("Standalone mode must never call fetch /api/");
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const { useSimulation } = await import("../hooks/useSimulation.ts");
    const hook = mountHook(() =>
      useSimulation(
        "circuit-breaker",
        "server" as EngineMode,
        "instant" as PlaybackSpeed,
      ),
    );

    await hook.current.run({
      requestCount: 4,
      requestsPerSecond: 10,
      seed: 42,
    });
    await hook.flush();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(hook.current.isComplete).toBe(true);
    expect(hook.current.latestSnapshot?.metrics.totalRequests).toBe(4);
    expect(hook.current.state.fatalError).toBeNull();

    hook.unmount();
  });

  it("keeps EvalPanel browser-only in standalone mode and avoids re-exporting isEvalResult", async () => {
    vi.stubEnv("VITE_STANDALONE", "true");
    vi.resetModules();

    const fetchSpy = vi.fn(() => {
      throw new Error("Standalone EvalPanel must never call fetch /api/");
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const [{ createElement: ce }, { renderToStaticMarkup: render }, evalPanelMod] =
      await Promise.all([
        import("react"),
        import("react-dom/server"),
        import("../components/EvalPanel.tsx"),
      ]);

    expect("isEvalResult" in evalPanelMod).toBe(false);

    const sampleResult: EvalResult = {
      datasetName: "saga-eval",
      overallPassed: true,
      overallScore: 1,
      scenarioScores: [],
    };
    const markup = render(
      ce(evalPanelMod.EvalPanel, {
        patternName: "saga",
        engineMode: "server",
        onLoadScenarioInLab: () => {},
        cachedResult: sampleResult,
        cachedExecutedMode: "server",
        cachedElapsedMs: 12,
      }),
    );

    expect(markup).toContain("locally in browser in 12ms");
    expect(markup).not.toContain("on live server");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("ComparisonPanel deterministic customKeys ordering & responsive formatting", () => {
  const makeSnap = (
    id: number,
    label: string,
    customMetrics: RunSnapshot["customMetrics"],
  ): RunSnapshot => ({
    id,
    label,
    patternName: "circuit-breaker",
    scenario: { requestCount: 12, requestsPerSecond: 6, seed: id },
    metrics: {
      totalRequests: 12,
      successCount: 10,
      errorCount: 2,
      p50LatencyMs: 28,
      p99LatencyMs: 74,
      throughputRps: 6.2,
    },
    customMetrics,
    timestamp: id * 1000,
  });

  function extractTableRowLabels(html: string): string[] {
    const labels: string[] = [];
    const regex = /<tr[^>]*><td[^>]*>([^<]+)<\/td>/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(html)) !== null) {
      labels.push(match[1]!);
    }
    return labels;
  }

  function extractMarkdownMetricRows(md: string): string[] {
    const start = md.indexOf("## Metrics");
    if (start === -1) return [];
    return md
      .slice(start)
      .split("\n")
      .filter((line) => line.startsWith("| ") && !line.startsWith("| Metric |") && !line.startsWith("| ---"))
      .map((line) => line.split("|")[1]!.trim());
  }

  it("keeps identical custom metric row ordering across Swap A <-> B in both UI and Markdown export", () => {
    const meta = getPatternMetadata("circuit-breaker");
    const snapA = makeSnap(1, "Run A", {
      z_custom_metric: { value: 4, unit: "count" },
      consecutive_failures: { value: 2, unit: "count" },
      recovery_detected: { value: 0, unit: "boolean" },
      fast_fail_ratio: { value: 0.25, unit: "ratio" },
    });
    const snapB = makeSnap(2, "Run B", {
      a_custom_metric: { value: 7, unit: "count" },
      fast_fail_count: { value: 9, unit: "count" },
      fast_fail_ratio: { value: 0.75, unit: "ratio" },
      consecutive_failures: { value: 5, unit: "count" },
    });

    const markupAB = renderToStaticMarkup(
      createElement(ComparisonPanel, {
        patternName: "circuit-breaker",
        metadata: meta,
        baseline: snapA,
        current: snapB,
        onPinCurrent: () => {},
        onSwap: () => {},
        onClearBaseline: () => {},
        onCompareFirstTwoPresets: async () => {},
        hasTwoPresets: true,
      }),
    );

    const markupBA = renderToStaticMarkup(
      createElement(ComparisonPanel, {
        patternName: "circuit-breaker",
        metadata: meta,
        baseline: snapB,
        current: snapA,
        onPinCurrent: () => {},
        onSwap: () => {},
        onClearBaseline: () => {},
        onCompareFirstTwoPresets: async () => {},
        hasTwoPresets: true,
      }),
    );

    const expectedOrder = [
      "p50 Latency",
      "p99 Latency",
      "Error Rate",
      "Throughput",
      "Succeeded / Total",
      // FEATURED_CUSTOM_METRICS order first:
      "Fast-Fail",
      "Fast-Fails",
      "Recovered",
      // Non-featured keys sorted alphabetically by key:
      "A Custom Metric",
      "Consec Fail",
      "Z Custom Metric",
    ];

    expect(extractTableRowLabels(markupAB)).toEqual(expectedOrder);
    expect(extractTableRowLabels(markupBA)).toEqual(expectedOrder);
    expect(markupAB).toContain("whitespace-nowrap");

    const mdAB = formatComparisonMarkdown(snapA, snapB, meta);
    const mdBA = formatComparisonMarkdown(snapB, snapA, meta);
    expect(extractMarkdownMetricRows(mdAB)).toEqual(expectedOrder);
    expect(extractMarkdownMetricRows(mdBA)).toEqual(expectedOrder);
  });
});

describe("responsive and polish invariants", () => {
  it("preserves tablet/small-desktop ArchitectureDiagram legibility with pure SVG and zero foreignObject", () => {
    const markup = renderToStaticMarkup(
      createElement(ArchitectureDiagram, {
        spec: PATTERN_CONTENT["cqrs"]!.architectureDiagram,
      }),
    );
    expect(markup).toContain("min-w-[520px] sm:min-w-0 lg:min-w-[520px] xl:min-w-0");
    expect(markup).toContain("sm:hidden lg:block xl:hidden");
    expect(markup).not.toContain("<foreignObject");
  });

  it("keeps EventLog right action cluster wrappable without shrink-0 overflow, MetricsCharts at 10px axes, and ShortcutsDialog Esc hierarchy", () => {
    const eventLogMarkup = renderToStaticMarkup(
      createElement(EventLog, {
        events: [{ type: "node_start", node: "breaker", role: "circuit-breaker" }],
        patternName: "circuit-breaker",
      }),
    );
    expect(eventLogMarkup).toContain("flex items-center gap-1.5 min-w-0 max-w-full flex-wrap");
    expect(eventLogMarkup).not.toContain("flex items-center gap-1.5 shrink-0 flex-wrap");
    expect(eventLogMarkup).toContain("[overflow-anchor:none]");
    expect(eventLogMarkup).toContain('class="flex items-center gap-1.5 shrink-0"');

    const chartsMarkup = renderToStaticMarkup(
      createElement(MetricsCharts, {
        patternName: "circuit-breaker",
        latencySeries: [{ step: 1, p50: 20, p99: 50 }],
        rateSeries: [{ step: 1, throughput: 5, errorRate: 0 }],
        patternSeries: { fast_fail_count: [1, 2] },
      }),
    );
    expect(chartsMarkup).toContain("text-[10px]");
    expect(chartsMarkup).not.toContain("text-[9px]");
    expect(chartsMarkup).toContain("sm:col-span-2 xl:col-span-1");

    const shortcutsMarkup = renderToStaticMarkup(
      createElement(ShortcutsDialog, {
        open: true,
        onClose: () => {},
      }),
    );
    expect(shortcutsMarkup).toContain(
      "Close shortcuts help, share menu, fault panel, tooltip, or node inspector",
    );
  });
});
