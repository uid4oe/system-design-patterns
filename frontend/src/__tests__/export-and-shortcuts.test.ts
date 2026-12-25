import { describe, it, expect, vi, afterEach } from "vitest";
import { copyTextToClipboard, downloadTextFile } from "../engine/clipboard.ts";
import {
  diffScenarioConfigs,
  formatComparisonJson,
  formatComparisonMarkdown,
} from "../engine/comparison-export.ts";
import {
  formatEvalReportJson,
  formatEvalReportMarkdown,
} from "../engine/eval-export.ts";
import {
  formatEventLogJson,
  formatEventLogText,
} from "../engine/event-export.ts";
import {
  blocksArrowStepShortcut,
  blocksSingleKeyShortcut,
  blocksSpaceShortcut,
  canHandleSimulateShortcut,
  configMatchesPreset,
  isEditableElement,
  isNonEmptySearchInput,
  isRangeInput,
  isTimelineScrubber,
  resolveRovingIndex,
  summarizeTimelineEvent,
  type ShortcutTargetLike,
} from "../engine/shortcuts.ts";
import { getPatternMetadata } from "../engine/local-registry.ts";
import { scenarioFromPreset } from "../engine/url-state.ts";
import { PATTERN_CONTENT } from "../data/pattern-content.ts";
import type {
  EvalDataset,
  EvalResult,
  RunSnapshot,
  ScenarioConfig,
  SimulationEvent,
} from "../types.ts";

interface MockElement {
  tagName: string;
  value: string;
  href: string;
  download: string;
  rel: string;
  style: Record<string, string>;
  attributes: Record<string, string>;
  isConnected: boolean;
  setAttribute: (name: string, value: string) => void;
  focus: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
  setSelectionRange: ReturnType<typeof vi.fn>;
  click: ReturnType<typeof vi.fn>;
  remove: () => void;
}

function installMockDom(options?: {
  execCommandResult?: boolean;
  execCommandThrows?: boolean;
  clickThrows?: boolean;
  previousActiveConnected?: boolean;
}) {
  const appended: MockElement[] = [];
  const previousActive = {
    isConnected: options?.previousActiveConnected ?? true,
    focus: vi.fn(),
  };

  const createdElements: MockElement[] = [];
  const body = {
    appendChild(el: MockElement) {
      el.isConnected = true;
      appended.push(el);
      return el;
    },
    removeChild(el: MockElement) {
      const idx = appended.indexOf(el);
      if (idx >= 0) appended.splice(idx, 1);
      el.isConnected = false;
      return el;
    },
  };

  const mockDocument = {
    activeElement: previousActive,
    body,
    createElement(tag: string): MockElement {
      const el: MockElement = {
        tagName: tag.toUpperCase(),
        value: "",
        href: "",
        download: "",
        rel: "",
        style: {},
        attributes: {},
        isConnected: false,
        setAttribute(name: string, value: string) {
          this.attributes[name] = value;
        },
        focus: vi.fn(),
        select: vi.fn(),
        setSelectionRange: vi.fn(),
        click: vi.fn(() => {
          if (options?.clickThrows) {
            throw new Error("click blocked");
          }
        }),
        remove() {
          body.removeChild(this);
        },
      };
      createdElements.push(el);
      return el;
    },
    execCommand: vi.fn(() => {
      if (options?.execCommandThrows) {
        throw new Error("execCommand failed");
      }
      return options?.execCommandResult ?? true;
    }),
  };

  vi.stubGlobal("document", mockDocument);
  return { mockDocument, appended, createdElements, previousActive };
}

function makeSnapshot(overrides?: Partial<RunSnapshot>): RunSnapshot {
  return {
    id: 1,
    label: "Baseline Run",
    patternName: "circuit-breaker",
    scenario: {
      requestCount: 12,
      requestsPerSecond: 6,
      concurrency: 1,
      seed: 42,
      patternParams: {
        failureThreshold: 3,
        cooldownMs: 3000,
        halfOpenMaxProbes: 1,
      },
    },
    metrics: {
      totalRequests: 12,
      successCount: 10,
      errorCount: 2,
      p50LatencyMs: 32,
      p99LatencyMs: 85,
      throughputRps: 6.4,
    },
    customMetrics: {
      fast_fail_ratio: { value: 0.25, unit: "ratio", node: "breaker" },
      fast_fail_count: { value: 3, unit: "count", node: "breaker" },
    },
    timestamp: 1700000000000,
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("copyTextToClipboard", () => {
  it("uses navigator.clipboard.writeText when available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { createdElements } = installMockDom();

    const ok = await copyTextToClipboard("hello world");

    expect(ok).toBe(true);
    expect(writeText).toHaveBeenCalledWith("hello world");
    expect(createdElements).toHaveLength(0);
  });

  it("falls back to a readonly textarea when clipboard rejects, cleans up, and restores focus", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("permission denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { mockDocument, appended, createdElements, previousActive } =
      installMockDom({ execCommandResult: true });

    const ok = await copyTextToClipboard("copied payload");

    expect(ok).toBe(true);
    expect(createdElements).toHaveLength(1);
    const textarea = createdElements[0]!;
    expect(textarea.tagName).toBe("TEXTAREA");
    expect(textarea.attributes["readonly"]).toBe("");
    expect(textarea.value).toBe("copied payload");
    expect(textarea.select).toHaveBeenCalledTimes(1);
    expect(textarea.setSelectionRange).toHaveBeenCalledWith(0, "copied payload".length);
    expect(mockDocument.execCommand).toHaveBeenCalledWith("copy");
    expect(appended).toHaveLength(0);
    expect(previousActive.focus).toHaveBeenCalledTimes(1);
  });

  it("returns false and restores focus when execCommand returns false", async () => {
    vi.stubGlobal("navigator", {});
    const { appended, previousActive } = installMockDom({ execCommandResult: false });

    const ok = await copyTextToClipboard("payload");

    expect(ok).toBe(false);
    expect(appended).toHaveLength(0);
    expect(previousActive.focus).toHaveBeenCalledTimes(1);
  });

  it("leaks zero textareas and still restores focus when execCommand throws", async () => {
    vi.stubGlobal("navigator", {});
    const { appended, previousActive } = installMockDom({ execCommandThrows: true });

    const ok = await copyTextToClipboard("payload");

    expect(ok).toBe(false);
    expect(appended).toHaveLength(0);
    expect(previousActive.focus).toHaveBeenCalledTimes(1);
  });

  it("does not refocus a detached previousActive element", async () => {
    vi.stubGlobal("navigator", {});
    const { previousActive } = installMockDom({
      execCommandResult: true,
      previousActiveConnected: false,
    });

    const ok = await copyTextToClipboard("payload");

    expect(ok).toBe(true);
    expect(previousActive.focus).not.toHaveBeenCalled();
  });

  it("returns false cleanly when document is unavailable", async () => {
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("document", undefined);

    expect(await copyTextToClipboard("payload")).toBe(false);
  });
});

describe("downloadTextFile", () => {
  it("creates a Blob object URL, clicks an anchor download, and defers object URL revocation", () => {
    vi.useFakeTimers();
    const { appended, createdElements } = installMockDom();
    const createObjectURL = vi.fn(() => "blob:mock-1");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });

    const ok = downloadTextFile("report.md", "# Report", "text/markdown;charset=utf-8");

    expect(ok).toBe(true);
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(createdElements).toHaveLength(1);
    expect(createdElements[0]!.tagName).toBe("A");
    expect(createdElements[0]!.download).toBe("report.md");
    expect(createdElements[0]!.href).toBe("blob:mock-1");
    expect(createdElements[0]!.click).toHaveBeenCalledTimes(1);
    expect(appended).toHaveLength(0);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-1");
  });

  it("revokes object URL and removes anchor even when anchor.click throws", () => {
    const { appended } = installMockDom({ clickThrows: true });
    const createObjectURL = vi.fn(() => "blob:mock-2");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });

    const ok = downloadTextFile("report.json", "{}");

    expect(ok).toBe(false);
    expect(appended).toHaveLength(0);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-2");
  });

  it("returns false when document or URL.createObjectURL is unavailable", () => {
    vi.stubGlobal("document", undefined);
    expect(downloadTextFile("report.json", "{}")).toBe(false);

    installMockDom();
    vi.stubGlobal("URL", {});
    expect(downloadTextFile("report.json", "{}")).toBe(false);
  });
});

describe("formatEventLogText & formatEventLogJson", () => {
  const sampleEvents: SimulationEvent[] = [
    { type: "node_start", node: "orchestrator", role: "saga-orchestrator", state: "idle" },
    { type: "request_flow", from: "client", to: "orchestrator", requestId: "req-1" },
    { type: "processing", node: "orchestrator", requestId: "req-1", detail: "starting step: order" },
    {
      type: "node_state_change",
      node: "orchestrator",
      from: "idle",
      to: "executing-order",
      reason: "starting step: order",
    },
    { type: "error", node: "inventory", message: "simulated failure", recoverable: true },
    { type: "error", node: "orchestrator", message: "compensation failed", recoverable: false },
    { type: "metric", name: "rollback_rate", value: 0.5, unit: "ratio", node: "orchestrator" },
    {
      type: "node_end",
      node: "orchestrator",
      durationMs: 250,
      metrics: { requestsHandled: 2, errorsCount: 1, avgLatencyMs: 120.4 },
    },
    {
      type: "done",
      totalDurationMs: 250,
      aggregateMetrics: {
        totalRequests: 2,
        successCount: 1,
        errorCount: 1,
        p50LatencyMs: 120,
        p99LatencyMs: 140,
        throughputRps: 8,
      },
    },
  ];

  it("formats numbered readable lines with optional metadata header", () => {
    const text = formatEventLogText(sampleEvents, {
      patternName: "saga",
      filter: "errors",
      query: "inventory",
    });

    expect(text).toContain('# Event Log — saga · filter: errors · query: "inventory" · 9 events');
    expect(text).toContain("#1 [node_start] orchestrator started (saga-orchestrator, idle)");
    expect(text).toContain("#2 [request_flow] client → orchestrator [req-1]");
    expect(text).toContain("#4 [node_state_change] orchestrator: idle → executing-order — starting step: order");
    expect(text).toContain("#6 [error] orchestrator: compensation failed (fatal)");
    expect(text).toContain("#7 [metric] rollback_rate (orchestrator): 0.5 ratio");
    expect(text).toContain("#9 [done] Done — 2 requests in 250ms");

    const plain = formatEventLogText(sampleEvents.slice(0, 1));
    expect(plain).toBe("#1 [node_start] orchestrator started (saga-orchestrator, idle)");
  });

  it("formats pretty-printed JSON with pattern, filter, query, count, and events", () => {
    const raw = formatEventLogJson(sampleEvents.slice(0, 2), {
      patternName: "saga",
      filter: "flows",
      query: " req-1 ",
    });
    const parsed = JSON.parse(raw) as {
      pattern: string | null;
      filter: string;
      query: string;
      count: number;
      events: SimulationEvent[];
    };

    expect(parsed.pattern).toBe("saga");
    expect(parsed.filter).toBe("flows");
    expect(parsed.query).toBe("req-1");
    expect(parsed.count).toBe(2);
    expect(parsed.events).toHaveLength(2);
    expect("steps" in parsed).toBe(false);
  });

  it("preserves explicit original timeline step numbers when steps are provided", () => {
    const filteredEvents = [sampleEvents[4]!, sampleEvents[6]!];
    const text = formatEventLogText(filteredEvents, {
      patternName: "saga",
      filter: "errors",
      steps: [14, 29],
    });

    expect(text).toContain("# Event Log — saga · filter: errors · 2 events");
    expect(text).toContain("#14 [error] inventory: simulated failure");
    expect(text).toContain("#29 [metric] rollback_rate (orchestrator): 0.5 ratio");
    expect(text).not.toContain("#1 [error]");
    expect(text).not.toContain("#2 [metric]");

    const json = JSON.parse(
      formatEventLogJson(filteredEvents, {
        patternName: "saga",
        filter: "errors",
        steps: [14, 29],
      }),
    ) as {
      steps?: number[];
      events: SimulationEvent[];
    };
    expect(json.steps).toEqual([14, 29]);
    expect(json.events).toHaveLength(2);
  });
});

describe("diffScenarioConfigs", () => {
  it("returns an empty array for semantically identical configs", () => {
    const meta = getPatternMetadata("saga");
    const a: ScenarioConfig = {
      requestCount: 5,
      requestsPerSecond: 4,
      concurrency: 1,
      seed: 42,
      patternParams: { compensationRetries: 1, stepLatencyMs: 80 },
      failureInjection: {
        nodeFailures: { inventory: 0 },
        networkLatency: { order: 0 },
        partitions: [["inventory", "orchestrator"]],
      },
    };
    const b: ScenarioConfig = {
      requestCount: 5,
      requestsPerSecond: 4,
      seed: 42,
      patternParams: { compensationRetries: 1 },
      failureInjection: {
        partitions: [["orchestrator", "inventory"]],
      },
    };

    expect(diffScenarioConfigs(a, b, meta)).toEqual([]);
  });

  it("reports only differing fields with metadata labels, units, percentages, ms, and canonical partitions", () => {
    const meta = getPatternMetadata("circuit-breaker");
    const a: ScenarioConfig = {
      requestCount: 12,
      requestsPerSecond: 6,
      concurrency: 1,
      seed: 42,
      patternParams: { failureThreshold: 3, cooldownMs: 3000, halfOpenMaxProbes: 1 },
      failureInjection: {
        nodeFailures: { backend: 0.25 },
        networkLatency: { backend: 100 },
      },
    };
    const b: ScenarioConfig = {
      requestCount: 20,
      requestsPerSecond: 10,
      concurrency: 3,
      seed: 99,
      patternParams: { failureThreshold: 5, cooldownMs: 1500, halfOpenMaxProbes: 1 },
      failureInjection: {
        nodeFailures: { backend: 1.0 },
        networkLatency: { backend: 450 },
        partitions: [["backend", "breaker"]],
      },
    };

    const diffs = diffScenarioConfigs(a, b, meta);
    expect(diffs).toEqual([
      { label: "Requests", a: "12", b: "20" },
      { label: "Rate", a: "6 rps", b: "10 rps" },
      { label: "Concurrency", a: "1", b: "3" },
      { label: "Seed", a: "42", b: "99" },
      { label: "Failure Threshold", a: "3 failures", b: "5 failures" },
      { label: "Open Cooldown", a: "3000ms", b: "1500ms" },
      { label: "Fault: backend", a: "25%", b: "100%" },
      { label: "Latency: backend", a: "100ms", b: "450ms" },
      { label: "Partitions", a: "None", b: "backend ✂ breaker" },
    ]);
  });

  it("formats boolean and select pattern params cleanly", () => {
    const cqrsMeta = getPatternMetadata("cqrs");
    const lbMeta = getPatternMetadata("load-balancer");

    const cqrsDiffs = diffScenarioConfigs(
      { requestCount: 10, requestsPerSecond: 5, patternParams: { asyncProjection: true } },
      { requestCount: 10, requestsPerSecond: 5, patternParams: { asyncProjection: false } },
      cqrsMeta,
    );
    expect(cqrsDiffs).toEqual([{ label: "Async Projection", a: "Yes", b: "No" }]);

    const lbDiffs = diffScenarioConfigs(
      { requestCount: 10, requestsPerSecond: 5, patternParams: { algorithm: "round-robin" } },
      { requestCount: 10, requestsPerSecond: 5, patternParams: { algorithm: "least-connections" } },
      lbMeta,
    );
    expect(lbDiffs).toEqual([
      { label: "Routing Algorithm", a: "Round-robin", b: "Least Connections" },
    ]);
  });
});

describe("formatComparisonMarkdown & formatComparisonJson", () => {
  it("renders a GFM comparison table with config diffs, metric deltas, and custom metrics", () => {
    const meta = getPatternMetadata("circuit-breaker");
    const baseline = makeSnapshot();
    const current = makeSnapshot({
      id: 2,
      label: "Outage | Tuned",
      scenario: {
        ...baseline.scenario,
        requestCount: 16,
        seed: 77,
        failureInjection: { nodeFailures: { backend: 1.0 } },
      },
      metrics: {
        totalRequests: 16,
        successCount: 0,
        errorCount: 16,
        p50LatencyMs: 5,
        p99LatencyMs: 40,
        throughputRps: 18.5,
      },
      customMetrics: {
        fast_fail_ratio: { value: 0.81, unit: "ratio", node: "breaker" },
        fast_fail_count: { value: 13, unit: "count", node: "breaker" },
        recovery_detected: { value: 0, unit: "boolean", node: "breaker" },
      },
    });

    const md = formatComparisonMarkdown(baseline, current, meta);
    expect(md).toContain("# Circuit Breaker — Scenario Comparison");
    expect(md).toContain("**Baseline (A):** Baseline Run (seed: 42)");
    expect(md).toContain("**Current (B):** Outage | Tuned (seed: 77)");
    expect(md).toContain("## Configuration Diff");
    expect(md).toContain("| Fault: backend | 0% | 100% |");
    expect(md).toContain("| p50 Latency | 32ms | 5ms | -27ms |");
    expect(md).toContain("| Error Rate | 16.7% | 100.0% | +83.3% |");
    expect(md).toContain("| Fast-Fail | 25% | 81% | +56% |");
    expect(md).toContain("| Recovered | — | No | — |");

    const json = JSON.parse(formatComparisonJson(baseline, current)) as {
      pattern: string;
      baseline: RunSnapshot;
      current: RunSnapshot;
    };
    expect(json.pattern).toBe("circuit-breaker");
    expect(json.baseline.id).toBe(1);
    expect(json.current.id).toBe(2);
  });

  it("aligns deltas with ComparisonPanel for mismatched totals, booleans, rounded ms, sub-0.1 floats, and non-finite metrics", () => {
    const meta = getPatternMetadata("circuit-breaker");

    // 1. Mismatched totalRequests: 16/16 vs 10/10 -> 0 pp; 10/10 vs 12/20 -> -40 pp; 8/9 vs 10/10 -> +11.1 pp
    const eqRateMd = formatComparisonMarkdown(
      makeSnapshot({
        metrics: {
          totalRequests: 16,
          successCount: 16,
          errorCount: 0,
          p50LatencyMs: 20,
          p99LatencyMs: 40,
          throughputRps: 5,
        },
        customMetrics: {
          recovery_detected: { value: 1, unit: "boolean" },
        },
      }),
      makeSnapshot({
        id: 2,
        metrics: {
          totalRequests: 10,
          successCount: 10,
          errorCount: 0,
          p50LatencyMs: 20,
          p99LatencyMs: 40,
          throughputRps: 5,
        },
        customMetrics: {
          recovery_detected: { value: 1, unit: "boolean" },
        },
      }),
      meta,
    );
    expect(eqRateMd).toContain("| Succeeded / Total | 16/16 | 10/10 | 0 pp |");
    expect(eqRateMd).toContain("| Recovered | Yes | Yes | Same |");

    const degradedMd = formatComparisonMarkdown(
      makeSnapshot({
        metrics: {
          totalRequests: 10,
          successCount: 10,
          errorCount: 0,
          p50LatencyMs: 30,
          p99LatencyMs: 45,
          throughputRps: 5,
        },
        customMetrics: {
          recovery_detected: { value: 0, unit: "boolean" },
          avg_compensation_time_ms: { value: 142.6, unit: "ms" },
          request_spread_stddev: { value: 1.0, unit: "requests" },
          consecutive_failures: { value: 0, unit: "count" },
        },
      }),
      makeSnapshot({
        id: 2,
        metrics: {
          totalRequests: 20,
          successCount: 12,
          errorCount: 8,
          p50LatencyMs: 30,
          p99LatencyMs: 45,
          throughputRps: 4.97,
        },
        customMetrics: {
          recovery_detected: { value: 1, unit: "boolean" },
          avg_compensation_time_ms: { value: 143.3, unit: "ms" },
          request_spread_stddev: { value: 1.03, unit: "requests" },
          consecutive_failures: { value: 0.002, unit: "count" },
        },
      }),
      meta,
    );
    expect(degradedMd).toContain("| Succeeded / Total | 10/10 | 12/20 | -40 pp |");
    expect(degradedMd).toContain("| Recovered | No | Yes | No → Yes |");
    expect(degradedMd).toContain("| Avg Comp | 143ms | 143ms | 0ms |");
    expect(degradedMd).not.toContain("+0.7ms");
    expect(degradedMd).toContain("| Throughput | 5 rps | 4.97 rps | -0.03 rps |");
    expect(degradedMd).toContain("| Spread σ | 1 | 1.03 | +0.03 |");
    expect(degradedMd).toContain("| Consec Fail | 0 | 0.00 | 0 |");
    expect(degradedMd).not.toMatch(/[+-]0\.0(?!\d)/);

    // Reverse boolean + fractional pp delta (+11.1 pp) + same-total signed count delta
    const improvedMd = formatComparisonMarkdown(
      makeSnapshot({
        metrics: {
          totalRequests: 9,
          successCount: 8,
          errorCount: 1,
          p50LatencyMs: 30,
          p99LatencyMs: 45,
          throughputRps: 5,
        },
        customMetrics: {
          recovery_detected: { value: 1, unit: "boolean" },
        },
      }),
      makeSnapshot({
        id: 2,
        metrics: {
          totalRequests: 10,
          successCount: 10,
          errorCount: 0,
          p50LatencyMs: 30,
          p99LatencyMs: 45,
          throughputRps: 5,
        },
        customMetrics: {
          recovery_detected: { value: 0, unit: "boolean" },
        },
      }),
      meta,
    );
    expect(improvedMd).toContain("| Succeeded / Total | 8/9 | 10/10 | +11.1 pp |");
    expect(improvedMd).toContain("| Recovered | Yes | No | Yes → No |");

    const sameTotalsMd = formatComparisonMarkdown(
      makeSnapshot({
        metrics: {
          totalRequests: 10,
          successCount: 10,
          errorCount: 0,
          p50LatencyMs: 20,
          p99LatencyMs: 40,
          throughputRps: 5,
        },
        customMetrics: {},
      }),
      makeSnapshot({
        id: 2,
        metrics: {
          totalRequests: 10,
          successCount: 7,
          errorCount: 3,
          p50LatencyMs: 20,
          p99LatencyMs: 40,
          throughputRps: 5,
        },
        customMetrics: {},
      }),
      meta,
    );
    expect(sameTotalsMd).toContain("| Succeeded / Total | 10/10 | 7/10 | -3 |");

    // 4. Non-finite (NaN / Infinity) values render "—" for cells AND deltas
    const nonFiniteMd = formatComparisonMarkdown(
      makeSnapshot({
        metrics: {
          totalRequests: Number.NaN,
          successCount: Number.NaN,
          errorCount: Number.POSITIVE_INFINITY,
          p50LatencyMs: Number.NaN,
          p99LatencyMs: Number.POSITIVE_INFINITY,
          throughputRps: Number.NEGATIVE_INFINITY,
        },
        customMetrics: {
          recovery_detected: { value: Number.NaN, unit: "boolean" },
          avg_compensation_time_ms: { value: Number.POSITIVE_INFINITY, unit: "ms" },
          fast_fail_ratio: { value: Number.NaN, unit: "ratio" },
        },
      }),
      makeSnapshot({
        id: 2,
        metrics: {
          totalRequests: 10,
          successCount: 10,
          errorCount: 0,
          p50LatencyMs: 50,
          p99LatencyMs: 90,
          throughputRps: 10,
        },
        customMetrics: {
          recovery_detected: { value: 1, unit: "boolean" },
          avg_compensation_time_ms: { value: 120, unit: "ms" },
          fast_fail_ratio: { value: 0.5, unit: "ratio" },
        },
      }),
      meta,
    );
    expect(nonFiniteMd).toContain("| p50 Latency | — | 50ms | — |");
    expect(nonFiniteMd).toContain("| p99 Latency | — | 90ms | — |");
    expect(nonFiniteMd).toContain("| Error Rate | — | 0.0% | — |");
    expect(nonFiniteMd).toContain("| Throughput | — | 10 rps | — |");
    expect(nonFiniteMd).toContain("| Succeeded / Total | — | 10/10 | — |");
    expect(nonFiniteMd).toContain("| Recovered | — | Yes | — |");
    expect(nonFiniteMd).toContain("| Avg Comp | — | 120ms | — |");
    expect(nonFiniteMd).toContain("| Fast-Fail | — | 50% | — |");
    expect(nonFiniteMd).not.toContain("NaN");
    expect(nonFiniteMd).not.toContain("Infinity");
  });
});

describe("formatEvalReportMarkdown & formatEvalReportJson", () => {
  const dataset: EvalDataset = {
    name: "circuit-breaker-eval",
    scenarios: [
      {
        name: "backend_failure_100pct",
        config: { requestCount: 10, requestsPerSecond: 10, seed: 1 },
        criteria: [
          { name: "fast_fail_ratio", threshold: 0.5, comparator: "gt", weight: 1 },
          { name: "missing_metric", threshold: 1, comparator: "eq", weight: 1 },
        ],
      },
    ],
  };

  const result: EvalResult = {
    datasetName: "circuit-breaker-eval",
    overallPassed: false,
    overallScore: 0.5,
    scenarioScores: [
      {
        scenarioName: "backend_failure_100pct",
        passed: false,
        criteriaResults: [
          {
            name: "fast_fail_ratio",
            passed: true,
            actual: 0.7,
            threshold: 0.5,
            comparator: "gt",
          },
          {
            name: "missing_metric",
            passed: false,
            actual: Number.NaN,
            threshold: 1,
            comparator: "eq",
            missing: true,
          },
        ],
      },
    ],
  };

  it("renders a Markdown scorecard showing missing actuals explicitly", () => {
    const md = formatEvalReportMarkdown(result, dataset);
    expect(md).toContain("# Evaluation Report — circuit-breaker-eval");
    expect(md).toContain("**Overall:** FAIL");
    expect(md).toContain("**Weighted Score:** 50%");
    expect(md).toContain("## Backend Failure 100% — FAIL");
    expect(md).toContain("| fast_fail_ratio | 0.7 | > | 0.5 | PASS |");
    expect(md).toContain("| missing_metric | missing | = | 1 | FAIL |");
  });

  it("exports clean Eval JSON with suiteName, passed, score, and results", () => {
    const parsed = JSON.parse(formatEvalReportJson(result, dataset)) as {
      suiteName: string;
      passed: boolean;
      score: number;
      results: Array<{
        scenarioName: string;
        passed: boolean;
        assertions: Array<{
          metric: string;
          actual: number | null;
          missing: boolean;
          operator: string;
          expected: number;
          passed: boolean;
        }>;
      }>;
    };

    expect(parsed.suiteName).toBe("circuit-breaker-eval");
    expect(parsed.passed).toBe(false);
    expect(parsed.score).toBe(0.5);
    expect(parsed.results).toHaveLength(1);
    expect(parsed.results[0]!.assertions[0]).toMatchObject({
      metric: "fast_fail_ratio",
      actual: 0.7,
      missing: false,
      operator: ">",
      expected: 0.5,
      passed: true,
    });
    expect(parsed.results[0]!.assertions[1]).toMatchObject({
      metric: "missing_metric",
      actual: null,
      missing: true,
      operator: "=",
      expected: 1,
      passed: false,
    });
  });
});

describe("shortcuts helpers", () => {
  const makeTarget = (overrides: ShortcutTargetLike = {}): ShortcutTargetLike => ({
    tagName: "DIV",
    getAttribute: () => null,
    closest: () => null,
    ...overrides,
  });

  it("identifies range inputs accurately", () => {
    expect(isRangeInput({ tagName: "INPUT", type: "range" })).toBe(true);
    expect(isRangeInput({ tagName: "input", type: "RANGE" })).toBe(true);
    expect(
      isRangeInput({
        tagName: "INPUT",
        getAttribute: (name) => (name === "type" ? "range" : null),
      }),
    ).toBe(true);
    expect(isRangeInput({ tagName: "INPUT", type: "number" })).toBe(false);
    expect(isRangeInput({ tagName: "INPUT" })).toBe(false);
    expect(isRangeInput({ tagName: "BUTTON", type: "range" })).toBe(false);
    expect(isRangeInput(null)).toBe(false);
    expect(isRangeInput(undefined)).toBe(false);
  });

  it("distinguishes editable elements from non-editable input types", () => {
    expect(isEditableElement({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditableElement({ tagName: "SELECT" })).toBe(true);
    expect(isEditableElement({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "search" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "number" })).toBe(true);

    for (const nonEditable of ["range", "button", "submit", "reset", "checkbox", "radio"]) {
      expect(isEditableElement({ tagName: "INPUT", type: nonEditable })).toBe(false);
    }
    expect(isEditableElement({ tagName: "BUTTON" })).toBe(false);
    expect(isEditableElement(null)).toBe(false);

    expect(
      isNonEmptySearchInput({ tagName: "INPUT", type: "search", value: "saga" } as ShortcutTargetLike),
    ).toBe(true);
    expect(
      isNonEmptySearchInput({
        tagName: "INPUT",
        type: "text",
        getAttribute: (n) => (n === "role" ? "searchbox" : null),
        value: "order",
      } as ShortcutTargetLike),
    ).toBe(true);
    expect(
      isNonEmptySearchInput({ tagName: "INPUT", type: "search", value: "" } as ShortcutTargetLike),
    ).toBe(false);
    expect(
      isNonEmptySearchInput({ tagName: "INPUT", type: "number", value: "12" } as ShortcutTargetLike),
    ).toBe(false);
    expect(isNonEmptySearchInput(null)).toBe(false);
  });

  it("blocks Space on buttons, links, roles, generic range sliders, charts, and flow canvas, allowing only #timeline-scrubber", () => {
    expect(
      isTimelineScrubber({ tagName: "INPUT", type: "range", id: "timeline-scrubber" }),
    ).toBe(true);
    expect(
      isTimelineScrubber({
        tagName: "INPUT",
        type: "range",
        getAttribute: (n) => (n === "data-timeline-scrubber" ? "true" : null),
      }),
    ).toBe(true);
    expect(isTimelineScrubber({ tagName: "INPUT", type: "range" })).toBe(false);

    expect(
      blocksSpaceShortcut({ tagName: "INPUT", type: "range", id: "timeline-scrubber" }),
    ).toBe(false);
    expect(
      blocksSpaceShortcut({
        tagName: "INPUT",
        type: "range",
        getAttribute: (n) => (n === "data-timeline-scrubber" ? "true" : null),
      }),
    ).toBe(false);
    expect(blocksSpaceShortcut({ tagName: "INPUT", type: "range" })).toBe(true);
    expect(blocksSpaceShortcut(makeTarget({ tagName: "DIV" }))).toBe(false);
    expect(blocksSpaceShortcut(null)).toBe(false);

    expect(blocksSpaceShortcut({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(blocksSpaceShortcut({ tagName: "TEXTAREA" })).toBe(true);
    expect(blocksSpaceShortcut({ tagName: "BUTTON" })).toBe(true);
    expect(blocksSpaceShortcut({ tagName: "A" })).toBe(true);

    for (const type of ["button", "submit", "reset", "checkbox", "radio"]) {
      expect(blocksSpaceShortcut({ tagName: "INPUT", type })).toBe(true);
    }

    for (const role of ["button", "tab", "switch", "slider", "checkbox", "radio"]) {
      expect(
        blocksSpaceShortcut(
          makeTarget({ getAttribute: (n) => (n === "role" ? role : null) }),
        ),
      ).toBe(true);
    }

    expect(
      blocksSpaceShortcut(
        makeTarget({ closest: (sel) => sel === "[data-chart-interactive='true']" }),
      ),
    ).toBe(true);
    expect(
      blocksSpaceShortcut(makeTarget({ closest: (sel) => sel === ".react-flow" })),
    ).toBe(true);
  });

  it("blocks single-key shortcuts inside editable controls and <form> controls including switches and range sliders", () => {
    expect(blocksSingleKeyShortcut(null)).toBe(false);
    expect(blocksSingleKeyShortcut(makeTarget({ tagName: "DIV" }))).toBe(false);
    expect(blocksSingleKeyShortcut(makeTarget({ tagName: "BUTTON" }))).toBe(false);
    expect(
      blocksSingleKeyShortcut({
        tagName: "INPUT",
        type: "range",
        id: "timeline-scrubber",
        closest: () => null,
      }),
    ).toBe(false);

    expect(blocksSingleKeyShortcut({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(blocksSingleKeyShortcut({ tagName: "TEXTAREA" })).toBe(true);
    expect(blocksSingleKeyShortcut({ tagName: "SELECT" })).toBe(true);
    expect(
      blocksSingleKeyShortcut(
        makeTarget({
          tagName: "INPUT",
          type: "range",
          closest: (sel) => sel === "form",
        }),
      ),
    ).toBe(true);
    expect(
      blocksSingleKeyShortcut(
        makeTarget({
          tagName: "BUTTON",
          getAttribute: (n) => (n === "role" ? "switch" : null),
          closest: (sel) => sel === "form",
        }),
      ),
    ).toBe(true);
    expect(
      blocksSingleKeyShortcut(
        makeTarget({
          tagName: "BUTTON",
          closest: (sel) => sel === "form",
        }),
      ),
    ).toBe(false);
  });

  it("blocks ArrowLeft/ArrowRight on range sliders, tablists, radios/radiogroups, arrow-nav bars, charts, and flow canvas, allowing plain buttons", () => {
    expect(blocksArrowStepShortcut(makeTarget({ tagName: "BUTTON" }))).toBe(false);
    expect(blocksArrowStepShortcut(makeTarget({ tagName: "DIV" }))).toBe(false);
    expect(blocksArrowStepShortcut(null)).toBe(false);

    expect(blocksArrowStepShortcut({ tagName: "INPUT", type: "range" })).toBe(true);
    expect(blocksArrowStepShortcut({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(blocksArrowStepShortcut({ tagName: "SELECT" })).toBe(true);

    for (const role of ["tab", "slider", "radiogroup", "radio"]) {
      expect(
        blocksArrowStepShortcut(
          makeTarget({ getAttribute: (n) => (n === "role" ? role : null) }),
        ),
      ).toBe(true);
    }

    expect(
      blocksArrowStepShortcut(
        makeTarget({ tagName: "BUTTON", closest: (sel) => sel === "[role='tablist']" }),
      ),
    ).toBe(true);
    expect(
      blocksArrowStepShortcut(
        makeTarget({ tagName: "BUTTON", closest: (sel) => sel === "[role='radiogroup']" }),
      ),
    ).toBe(true);
    expect(
      blocksArrowStepShortcut(
        makeTarget({
          tagName: "BUTTON",
          closest: (sel) => sel === "[data-arrow-nav='true']",
        }),
      ),
    ).toBe(true);
    expect(
      blocksArrowStepShortcut(
        makeTarget({
          tagName: "BUTTON",
          getAttribute: (n) => (n === "data-arrow-nav" ? "true" : null),
        }),
      ),
    ).toBe(true);
    expect(
      blocksArrowStepShortcut(
        makeTarget({ closest: (sel) => sel === "[data-chart-interactive='true']" }),
      ),
    ).toBe(true);
    expect(
      blocksArrowStepShortcut(makeTarget({ closest: (sel) => sel === ".react-flow" })),
    ).toBe(true);
  });

  it("gates simulate shortcuts strictly to active lab simulate views", () => {
    expect(
      canHandleSimulateShortcut({
        appView: "lab",
        workbenchTab: "simulate",
        mobileView: "learn",
        isDesktop: true,
      }),
    ).toBe(true);
    expect(
      canHandleSimulateShortcut({
        appView: "lab",
        workbenchTab: "simulate",
        mobileView: "lab",
        isDesktop: false,
      }),
    ).toBe(true);
    expect(
      canHandleSimulateShortcut({
        appView: "lab",
        workbenchTab: "simulate",
        mobileView: "learn",
        isDesktop: false,
      }),
    ).toBe(false);
    expect(
      canHandleSimulateShortcut({
        appView: "overview",
        workbenchTab: "simulate",
        mobileView: "lab",
        isDesktop: true,
      }),
    ).toBe(false);
    expect(
      canHandleSimulateShortcut({
        appView: "lab",
        workbenchTab: "compare",
        mobileView: "lab",
        isDesktop: true,
      }),
    ).toBe(false);
  });

  it("matches presets semantically across normalized defaults, zero faults, and reordered partitions", () => {
    const sagaMeta = getPatternMetadata("saga");
    const sagaPreset = PATTERN_CONTENT["saga"]!.suggestedScenarios[0]!;
    const canonical = scenarioFromPreset(sagaPreset, sagaMeta);

    expect(configMatchesPreset(canonical, sagaPreset, sagaMeta)).toBe(true);

    // Order-independent partitions + zero faults/latencies still match
    expect(
      configMatchesPreset(
        {
          ...canonical,
          failureInjection: {
            nodeFailures: { order: 0 },
            networkLatency: { payment: 0 },
            partitions: [["inventory", "orchestrator"]],
          },
        },
        sagaPreset,
        sagaMeta,
      ),
    ).toBe(true);

    // Overridden requestCount, seed, param, fault, latency, or partition mismatches
    expect(
      configMatchesPreset({ ...canonical, requestCount: canonical.requestCount + 1 }, sagaPreset, sagaMeta),
    ).toBe(false);
    expect(
      configMatchesPreset({ ...canonical, seed: 999 }, sagaPreset, sagaMeta),
    ).toBe(false);
    expect(
      configMatchesPreset(
        { ...canonical, patternParams: { ...canonical.patternParams, compensationRetries: 3 } },
        sagaPreset,
        sagaMeta,
      ),
    ).toBe(false);
    expect(
      configMatchesPreset(
        {
          ...canonical,
          failureInjection: {
            ...canonical.failureInjection,
            nodeFailures: { payment: 0.5 },
          },
        },
        sagaPreset,
        sagaMeta,
      ),
    ).toBe(false);
    expect(
      configMatchesPreset(
        {
          ...canonical,
          failureInjection: {
            ...canonical.failureInjection,
            networkLatency: { order: 150 },
          },
        },
        sagaPreset,
        sagaMeta,
      ),
    ).toBe(false);
    expect(
      configMatchesPreset(
        {
          ...canonical,
          failureInjection: { partitions: [["orchestrator", "payment"]] },
        },
        sagaPreset,
        sagaMeta,
      ),
    ).toBe(false);
  });

  it("summarizes every timeline event type concisely", () => {
    expect(summarizeTimelineEvent(undefined)).toBe("Ready");
    expect(
      summarizeTimelineEvent({
        type: "node_start",
        node: "orchestrator",
        role: "saga-orchestrator",
        state: "idle",
      }),
    ).toBe("orchestrator started (idle)");
    expect(
      summarizeTimelineEvent({
        type: "request_flow",
        from: "client",
        to: "orchestrator",
        requestId: "req-1",
      }),
    ).toBe("client -> orchestrator [req-1]");
    expect(
      summarizeTimelineEvent({
        type: "request_flow",
        from: "orchestrator",
        to: "order",
        requestId: "req-1",
        label: "compensate",
      }),
    ).toBe("orchestrator -> order [req-1] (compensate)");
    expect(
      summarizeTimelineEvent({
        type: "processing",
        node: "breaker",
        requestId: "req-2",
        detail: "probing",
      }),
    ).toBe("breaker: probing [req-2]");
    expect(
      summarizeTimelineEvent({
        type: "node_state_change",
        node: "orchestrator",
        from: "idle",
        to: "executing-order",
        reason: "step 1",
      }),
    ).toBe("orchestrator: idle -> executing-order");
    expect(
      summarizeTimelineEvent({
        type: "error",
        node: "inventory",
        message: "network partition between orchestrator and inventory",
        recoverable: true,
      }),
    ).toBe("inventory: network partition between orchestrator and inventory");
    expect(
      summarizeTimelineEvent({
        type: "metric",
        name: "p50_latency_ms",
        value: 42,
        unit: "ms",
      }),
    ).toBe("p50_latency_ms: 42 ms");
    expect(
      summarizeTimelineEvent({
        type: "node_end",
        node: "backend",
        durationMs: 200,
        metrics: { requestsHandled: 5, errorsCount: 1, avgLatencyMs: 30 },
      }),
    ).toBe("backend finished (5 req, 1 err)");
    expect(
      summarizeTimelineEvent({
        type: "done",
        totalDurationMs: 400,
        aggregateMetrics: {
          totalRequests: 5,
          successCount: 4,
          errorCount: 1,
          p50LatencyMs: 30,
          p99LatencyMs: 50,
          throughputRps: 12,
        },
      }),
    ).toBe("Simulation complete");
  });

  it("resolves roving-tabindex navigation with wrap-around, Home/End, orientation, and boundary guards", () => {
    // Horizontal-only (default vertical = false)
    expect(resolveRovingIndex("ArrowRight", 0, 3)).toBe(1);
    expect(resolveRovingIndex("ArrowRight", 2, 3)).toBe(0);
    expect(resolveRovingIndex("ArrowLeft", 0, 3)).toBe(2);
    expect(resolveRovingIndex("ArrowLeft", 2, 3)).toBe(1);
    expect(resolveRovingIndex("Home", 2, 3)).toBe(0);
    expect(resolveRovingIndex("End", 0, 3)).toBe(2);
    expect(resolveRovingIndex("ArrowDown", 0, 3)).toBeNull();
    expect(resolveRovingIndex("ArrowUp", 1, 3)).toBeNull();
    expect(resolveRovingIndex("ArrowDown", 0, 3, false)).toBeNull();
    expect(resolveRovingIndex("ArrowUp", 1, 3, false)).toBeNull();

    // Bidirectional / radiogroup (vertical = true)
    expect(resolveRovingIndex("ArrowDown", 0, 4, true)).toBe(1);
    expect(resolveRovingIndex("ArrowDown", 3, 4, true)).toBe(0);
    expect(resolveRovingIndex("ArrowUp", 0, 4, true)).toBe(3);
    expect(resolveRovingIndex("ArrowUp", 2, 4, true)).toBe(1);
    expect(resolveRovingIndex("ArrowRight", 3, 4, true)).toBe(0);
    expect(resolveRovingIndex("ArrowLeft", 0, 4, true)).toBe(3);
    expect(resolveRovingIndex("Home", 3, 4, true)).toBe(0);
    expect(resolveRovingIndex("End", 0, 4, true)).toBe(3);

    // Non-navigation keys and invalid/degenerate bounds
    expect(resolveRovingIndex("Tab", 0, 4, true)).toBeNull();
    expect(resolveRovingIndex("Enter", 0, 4, true)).toBeNull();
    expect(resolveRovingIndex(" ", 0, 4, true)).toBeNull();
    expect(resolveRovingIndex("Escape", 0, 4, true)).toBeNull();
    expect(resolveRovingIndex("ArrowRight", 0, 0, true)).toBeNull();
    expect(resolveRovingIndex("ArrowRight", 0, -2, true)).toBeNull();
    expect(resolveRovingIndex("ArrowRight", Number.NaN, 3, true)).toBeNull();
    expect(resolveRovingIndex("ArrowRight", 0, Number.POSITIVE_INFINITY, true)).toBeNull();
    expect(resolveRovingIndex("ArrowRight", 0, 1, true)).toBe(0);
    expect(resolveRovingIndex("ArrowLeft", 0, 1, true)).toBe(0);
  });
});
