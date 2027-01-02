import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { PatternMetadata, RunSnapshot } from "../types.ts";
import { downloadTextFile, slugifyFilename } from "../engine/clipboard.ts";
import {
  computeErrorRatePct,
  computeSuccessRatePct,
  diffScenarioConfigs,
  formatComparisonJson,
  formatComparisonMarkdown,
  formatDeltaMagnitude,
} from "../engine/comparison-export.ts";
import {
  formatCustomMetricLabel,
  formatCustomMetricValue,
  sortCustomMetricKeys,
} from "../engine/metrics-format.ts";
import { formatMetricNumber } from "../engine/playback.ts";
import { useCopyFeedback } from "../hooks/useCopyFeedback.ts";
import { CheckIcon } from "./UiIcons.tsx";

interface ComparisonPanelProps {
  patternName: string | null;
  metadata?: PatternMetadata;
  baseline: RunSnapshot | null;
  current: RunSnapshot | null;
  onPinCurrent: () => void;
  onSwap: () => void;
  onClearBaseline: () => void;
  onCompareFirstTwoPresets: () => Promise<void>;
  onCancelCompare?: () => void;
  hasTwoPresets: boolean;
}

export type MetricDirection = "lower-better" | "higher-better" | "neutral";

const LOWER_BETTER_METRICS = new Set([
  "rollback_rate",
  "rollback_count",
  "compensation_failures",
  "avg_compensation_time_ms",
  "stale_read_ratio",
  "stale_reads",
  "projection_lag_ms",
  "failed_deliveries",
  "consecutive_failures",
  "request_spread_stddev",
  "total_rejected",
]);

const HIGHER_BETTER_METRICS = new Set([
  "completion_rate",
  "completion_count",
  "accept_ratio",
  "total_accepted",
  "healthy_backends",
  "recovery_detected",
  "total_deliveries",
]);

export function getCustomMetricDirection(key: string): MetricDirection {
  if (LOWER_BETTER_METRICS.has(key) || key.endsWith("_rejected")) {
    return "lower-better";
  }
  if (HIGHER_BETTER_METRICS.has(key) || key.endsWith("_accepted")) {
    return "higher-better";
  }
  return "neutral";
}

export function computeMetricDelta(
  a: number,
  b: number,
  direction: MetricDirection,
): { diff: number; sentiment: "better" | "worse" | "neutral" } {
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return { diff: 0, sentiment: "neutral" };
  }
  const diff = b - a;
  if (Math.abs(diff) < 0.001 || direction === "neutral") {
    return { diff: Math.abs(diff) < 0.001 ? 0 : diff, sentiment: "neutral" };
  }
  const better = direction === "lower-better" ? diff < 0 : diff > 0;
  return { diff, sentiment: better ? "better" : "worse" };
}

function sentimentBadgeClass(sentiment: "better" | "worse" | "neutral"): string {
  if (sentiment === "better") {
    return "bg-emerald-50 text-emerald-800 border border-emerald-200/90 dark:bg-emerald-950/65 dark:text-emerald-200 dark:border-emerald-500/35";
  }
  if (sentiment === "worse") {
    return "bg-red-50 text-red-800 border border-red-200/90 dark:bg-red-950/65 dark:text-red-200 dark:border-red-500/35";
  }
  return "bg-[var(--color-surface-pill)] text-[var(--color-text-secondary)] border border-[var(--color-border-strong)]";
}

function renderMissingDelta(): React.ReactNode {
  return <span className="text-[10px] font-mono text-[var(--color-text-tertiary)]">—</span>;
}

function renderDelta(
  a: number,
  b: number,
  unit: string,
  direction: MetricDirection,
): React.ReactNode {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(b - a)) {
    return renderMissingDelta();
  }
  const { diff, sentiment } = computeMetricDelta(a, b, direction);
  const magnitude = formatDeltaMagnitude(Math.abs(diff));
  if (diff === 0 || magnitude === "0") {
    return (
      <span className="rounded-full bg-[var(--color-surface-pill)] px-1.5 py-0.5 text-[10px] font-mono tabular-nums text-[var(--color-text-secondary)]">
        0{unit}
      </span>
    );
  }

  const sign = diff > 0 ? "+" : "-";

  return (
    <span
      className={`rounded-full px-1.5 py-0.5 text-[10px] font-mono font-semibold tabular-nums ${sentimentBadgeClass(sentiment)}`}
    >
      {sign}
      {magnitude}
      {unit}
      {sentiment === "better" && <span className="sr-only"> (improved)</span>}
      {sentiment === "worse" && <span className="sr-only"> (regressed)</span>}
    </span>
  );
}

function renderBooleanDelta(
  a: number,
  b: number,
  direction: MetricDirection,
): React.ReactNode {
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return renderMissingDelta();
  }
  const boolA = a >= 1 ? 1 : 0;
  const boolB = b >= 1 ? 1 : 0;
  if (boolA === boolB) {
    return (
      <span className="rounded-full bg-[var(--color-surface-pill)] px-1.5 py-0.5 text-[10px] font-sans font-medium text-[var(--color-text-secondary)]">
        Same
      </span>
    );
  }
  const { sentiment } = computeMetricDelta(boolA, boolB, direction);
  const label = boolB === 1 ? "No → Yes" : "Yes → No";
  return (
    <span
      className={`rounded-full px-1.5 py-0.5 text-[10px] font-sans font-semibold ${sentimentBadgeClass(sentiment)}`}
    >
      {label}
      {sentiment === "better" && <span className="sr-only"> (improved)</span>}
      {sentiment === "worse" && <span className="sr-only"> (regressed)</span>}
    </span>
  );
}

function formatScenarioSummary(scenario: RunSnapshot["scenario"]): string {
  const parts = [
    `${scenario.requestCount} req`,
    `${formatMetricNumber(scenario.requestsPerSecond)} rps`,
  ];
  if (scenario.concurrency && scenario.concurrency > 1) {
    parts.push(`c=${scenario.concurrency}`);
  }
  return parts.join(" · ");
}

function formatLatencyCell(value: number): string {
  return Number.isFinite(value) ? `${Math.round(value)}ms` : "—";
}

function formatThroughputCell(value: number): string {
  return Number.isFinite(value) ? `${formatMetricNumber(value)} rps` : "—";
}

export const ComparisonPanel = memo(function ComparisonPanel({
  patternName,
  metadata,
  baseline,
  current,
  onPinCurrent,
  onSwap,
  onClearBaseline,
  onCompareFirstTwoPresets,
  onCancelCompare,
  hasTwoPresets,
}: ComparisonPanelProps) {
  const [runningPresets, setRunningPresets] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const { feedback: copyFeedback, triggerCopy } = useCopyFeedback(patternName, 2200);
  const reqSeqRef = useRef(0);
  const onCancelCompareRef = useRef(onCancelCompare);
  onCancelCompareRef.current = onCancelCompare;

  useEffect(() => {
    return () => {
      reqSeqRef.current += 1;
      onCancelCompareRef.current?.();
    };
  }, []);

  useEffect(() => {
    reqSeqRef.current += 1;
    setRunningPresets(false);
    setCompareError(null);
    setStatusMessage("");
  }, [patternName]);

  const handleQuickCompare = async () => {
    const reqId = ++reqSeqRef.current;
    setRunningPresets(true);
    setCompareError(null);
    setStatusMessage("Comparing first two presets...");
    try {
      await onCompareFirstTwoPresets();
      if (reqSeqRef.current === reqId) {
        setStatusMessage("Preset comparison ready.");
      }
    } catch (err) {
      if (reqSeqRef.current !== reqId) return;
      if (err instanceof Error && err.name === "AbortError") return;
      setCompareError(err instanceof Error ? err.message : String(err));
      setStatusMessage("Preset comparison failed.");
    } finally {
      if (reqSeqRef.current === reqId) {
        setRunningPresets(false);
      }
    }
  };

  const handleCancelCompare = () => {
    reqSeqRef.current += 1;
    setRunningPresets(false);
    setCompareError(null);
    setStatusMessage("Preset comparison cancelled.");
    onCancelCompare?.();
  };

  const handlePinCurrentClick = () => {
    onPinCurrent();
    setStatusMessage("Pinned Current B as Baseline A.");
  };

  const handleSwapClick = () => {
    onSwap();
    setStatusMessage("Swapped Baseline A and Current B.");
  };

  const handleClearBaselineClick = () => {
    onClearBaseline();
    setStatusMessage("Cleared Baseline A.");
  };

  const handleCopyMarkdown = () => {
    if (!baseline || !current) return;
    void triggerCopy(formatComparisonMarkdown(baseline, current, metadata));
  };

  const handleExportJson = () => {
    if (!baseline || !current) return;
    const json = formatComparisonJson(baseline, current);
    const slug = slugifyFilename(patternName || current.patternName, "simulation");
    downloadTextFile(`${slug}-comparison.json`, json, "application/json;charset=utf-8");
  };

  const configDiffs = useMemo(
    () =>
      baseline && current
        ? diffScenarioConfigs(baseline.scenario, current.scenario, metadata)
        : [],
    [baseline, current, metadata],
  );

  const customKeys = useMemo(
    () =>
      sortCustomMetricKeys([
        ...Object.keys(baseline?.customMetrics ?? {}),
        ...Object.keys(current?.customMetrics ?? {}),
      ]),
    [baseline?.customMetrics, current?.customMetrics],
  );

  const baseErrRate = baseline ? computeErrorRatePct(baseline) : null;
  const currErrRate = current ? computeErrorRatePct(current) : null;

  const baseOkFinite =
    baseline !== null &&
    Number.isFinite(baseline.metrics.successCount) &&
    Number.isFinite(baseline.metrics.totalRequests);
  const currOkFinite =
    current !== null &&
    Number.isFinite(current.metrics.successCount) &&
    Number.isFinite(current.metrics.totalRequests);
  const baseSuccessRate = baseline ? computeSuccessRatePct(baseline) : null;
  const currSuccessRate = current ? computeSuccessRatePct(current) : null;
  const hasSameTotals =
    baseOkFinite &&
    currOkFinite &&
    baseline.metrics.totalRequests === current.metrics.totalRequests;

  const liveStatusText =
    copyFeedback === "copied"
      ? "Comparison Markdown copied to clipboard"
      : copyFeedback === "failed"
        ? "Clipboard copy unavailable"
        : statusMessage;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-4 space-y-3.5 animate-panel-enter">
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {liveStatusText}
      </div>

      {/* Header & stable action bar */}
      <div className="flex flex-col gap-2.5">
        <div>
          <h2 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
            Scenario Comparison
          </h2>
          <p className="text-[11px] text-[var(--color-text-tertiary)]">
            Compare Baseline (A) vs Current (B) side-by-side with exact metric deltas.
          </p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {hasTwoPresets && (
            <button
              type="button"
              onClick={() => void handleQuickCompare()}
              disabled={runningPresets || !patternName}
              className="sdp-primary-btn min-h-11 lg:min-h-7 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-3.5 lg:px-3 py-2.5 lg:py-1.5 text-[12.5px] lg:text-[11px] font-semibold text-white hover:brightness-110 disabled:opacity-40 transition motion-safe:active:scale-[0.98]"
            >
              {runningPresets ? "Comparing..." : "Compare First Two Presets"}
            </button>
          )}
          {runningPresets && onCancelCompare && (
            <button
              type="button"
              onClick={handleCancelCompare}
              className="min-h-11 lg:min-h-7 rounded-xl border border-red-200 dark:border-red-500/35 bg-red-50/80 dark:bg-red-950/65 px-3 lg:px-2.5 py-2.5 lg:py-1.5 text-[12.5px] lg:text-[11px] font-medium text-red-700 dark:text-red-300 hover:bg-red-100/80 dark:hover:bg-red-950/90 transition motion-safe:active:scale-[0.98]"
            >
              Cancel
            </button>
          )}
          {current && (
            <button
              type="button"
              onClick={handlePinCurrentClick}
              disabled={runningPresets}
              className="min-h-11 lg:min-h-7 rounded-xl border border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] px-3 lg:px-2.5 py-2.5 lg:py-1.5 text-[12.5px] lg:text-[11px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] hover:border-[var(--color-accent)]/50 disabled:opacity-40 transition motion-safe:active:scale-[0.98]"
            >
              Pin B as Baseline A
            </button>
          )}
          {baseline && current && (
            <button
              type="button"
              onClick={handleSwapClick}
              disabled={runningPresets}
              className="min-h-11 lg:min-h-7 rounded-xl border border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] px-3 lg:px-2.5 py-2.5 lg:py-1.5 text-[12.5px] lg:text-[11px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-strong)] disabled:opacity-40 transition motion-safe:active:scale-[0.98]"
            >
              Swap A ↔ B
            </button>
          )}
          {baseline && (
            <button
              type="button"
              onClick={handleClearBaselineClick}
              disabled={runningPresets}
              className="min-h-11 lg:min-h-7 rounded-xl px-3 lg:px-2.5 py-2.5 lg:py-1.5 text-[12.5px] lg:text-[11px] font-medium text-[var(--color-text-tertiary)] hover:text-red-700 dark:hover:text-red-400 hover:bg-red-50/70 dark:hover:bg-red-500/15 disabled:opacity-40 transition motion-safe:active:scale-[0.98]"
            >
              Clear A
            </button>
          )}
          {baseline && current && (
            <div className="flex items-center gap-1.5 sm:ml-auto">
              <button
                type="button"
                onClick={handleCopyMarkdown}
                disabled={runningPresets}
                className={`min-h-11 lg:min-h-7 inline-flex items-center gap-1 rounded-xl border px-3 lg:px-2.5 py-2.5 lg:py-1.5 text-[12.5px] lg:text-[11px] font-medium disabled:opacity-40 transition motion-safe:active:scale-[0.98] ${
                  copyFeedback === "copied"
                    ? "border-emerald-300 dark:border-emerald-500/40 bg-emerald-50/85 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200"
                    : copyFeedback === "failed"
                      ? "border-amber-300 dark:border-amber-500/40 bg-amber-50/90 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200"
                      : "border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] hover:border-[var(--color-accent)]/50"
                }`}
              >
                {copyFeedback === "copied" && (
                  <CheckIcon className="h-3 w-3 shrink-0" />
                )}
                <span>
                  {copyFeedback === "copied"
                    ? "Copied"
                    : copyFeedback === "failed"
                      ? "Copy unavailable"
                      : "Copy MD"}
                </span>
              </button>
              <button
                type="button"
                onClick={handleExportJson}
                disabled={runningPresets}
                className="min-h-11 lg:min-h-7 rounded-xl border border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] px-3 lg:px-2.5 py-2.5 lg:py-1.5 text-[12.5px] lg:text-[11px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-strong)] disabled:opacity-40 transition motion-safe:active:scale-[0.98]"
              >
                Export JSON
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Error alert */}
      {compareError && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 dark:border-red-500/35 bg-red-50 dark:bg-red-950/60 px-3 py-2 text-[11.5px] text-red-800 dark:text-red-200"
        >
          {compareError}
        </div>
      )}

      {/* Run cards A & B */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div className="rounded-xl border border-blue-200/80 dark:border-blue-400/25 bg-blue-50/45 dark:bg-blue-500/10 p-3">
          <div className="flex items-center justify-between mb-1">
            <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-blue-800 dark:text-blue-300">
              <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-blue-600 text-white text-[10px]">
                A
              </span>
              Baseline
            </span>
            {baseline && (
              <span className="font-mono text-[10px] text-[var(--color-text-tertiary)] tabular-nums">
                seed {baseline.scenario.seed ?? "auto"}
              </span>
            )}
          </div>
          {baseline ? (
            <>
              <div className="text-[11.5px] font-medium text-[var(--color-text-primary)] leading-snug">
                {baseline.label}
              </div>
              <div className="mt-1 font-mono text-[10px] text-[var(--color-text-tertiary)] tabular-nums">
                {formatScenarioSummary(baseline.scenario)}
              </div>
            </>
          ) : (
            <div className="text-[11px] text-[var(--color-text-tertiary)]">
              Pin a completed run or click “Compare First Two Presets”.
            </div>
          )}
        </div>

        <div className="rounded-xl border border-indigo-200/80 dark:border-indigo-400/25 bg-indigo-50/45 dark:bg-indigo-500/10 p-3">
          <div className="flex items-center justify-between mb-1">
            <span className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-indigo-800 dark:text-indigo-300">
              <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-indigo-600 text-white text-[10px]">
                B
              </span>
              Current
            </span>
            {current && (
              <span className="font-mono text-[10px] text-[var(--color-text-tertiary)] tabular-nums">
                seed {current.scenario.seed ?? "auto"}
              </span>
            )}
          </div>
          {current ? (
            <>
              <div className="text-[11.5px] font-medium text-[var(--color-text-primary)] leading-snug">
                {current.label}
              </div>
              <div className="mt-1 font-mono text-[10px] text-[var(--color-text-tertiary)] tabular-nums">
                {formatScenarioSummary(current.scenario)}
              </div>
            </>
          ) : (
            <div className="text-[11px] text-[var(--color-text-tertiary)]">
              Run a simulation in the Simulate tab to populate Current (B).
            </div>
          )}
        </div>
      </div>

      {/* Config diff strip or identical-run hint */}
      {baseline && current && (
        configDiffs.length > 0 ? (
          <div
            role="region"
            aria-label="Configuration differences between Baseline A and Current B"
            className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-tertiary)] px-3 py-2 flex items-center gap-1.5 flex-wrap"
          >
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-tertiary)] mr-0.5">
              Diff
            </span>
            {configDiffs.map((diff) => (
              <span
                key={diff.label}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--color-border-strong)] bg-[var(--color-surface-elevated)] px-2 py-0.5 text-[10.5px] font-mono tabular-nums text-[var(--color-text-secondary)]"
              >
                <span className="font-sans font-medium text-[var(--color-text-tertiary)]">
                  {diff.label}:
                </span>
                <span>{diff.a}</span>
                <span aria-hidden="true" className="text-[var(--color-text-tertiary)]">
                  →
                </span>
                <span className="font-semibold text-[var(--color-text-primary)]">
                  {diff.b}
                </span>
              </span>
            ))}
          </div>
        ) : (
          <div
            role="status"
            className="rounded-xl border border-amber-200/80 dark:border-amber-500/35 bg-amber-50/70 dark:bg-amber-950/55 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-200"
          >
            Baseline A and Current B use identical parameters — adjust settings or faults in Simulate and run again to compare.
          </div>
        )
      )}

      {/* Comparison table */}
      {baseline && current ? (
        <div
          tabIndex={0}
          role="region"
          aria-label="Metric comparison table"
          className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-card)] overflow-x-auto focus-visible:outline-2 focus-visible:outline-[var(--color-accent)] focus-visible:outline-offset-1"
        >
          <table className="w-full text-[11px] sm:text-[11.5px]">
            <thead>
              <tr className="border-b border-[var(--color-border-light)] bg-[var(--color-surface-table-head)] text-[10px] uppercase tracking-wider text-[var(--color-text-tertiary)]">
                <th scope="col" className="text-left py-2 px-2 sm:px-3 font-semibold">Metric</th>
                <th scope="col" className="text-right py-2 px-2 sm:px-3 font-semibold whitespace-nowrap">Baseline (A)</th>
                <th scope="col" className="text-right py-2 px-2 sm:px-3 font-semibold whitespace-nowrap">Current (B)</th>
                <th scope="col" className="text-right py-2 px-2 sm:px-3 font-semibold whitespace-nowrap">Delta</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--color-border-light)] font-mono tabular-nums">
              <tr>
                <td className="py-2 px-2 sm:px-3 font-sans font-medium text-[var(--color-text-secondary)]">
                  p50 Latency
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {formatLatencyCell(baseline.metrics.p50LatencyMs)}
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {formatLatencyCell(current.metrics.p50LatencyMs)}
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {renderDelta(
                    Math.round(baseline.metrics.p50LatencyMs),
                    Math.round(current.metrics.p50LatencyMs),
                    "ms",
                    "lower-better",
                  )}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-2 sm:px-3 font-sans font-medium text-[var(--color-text-secondary)]">
                  p99 Latency
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {formatLatencyCell(baseline.metrics.p99LatencyMs)}
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {formatLatencyCell(current.metrics.p99LatencyMs)}
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {renderDelta(
                    Math.round(baseline.metrics.p99LatencyMs),
                    Math.round(current.metrics.p99LatencyMs),
                    "ms",
                    "lower-better",
                  )}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-2 sm:px-3 font-sans font-medium text-[var(--color-text-secondary)]">
                  Error Rate
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {baseErrRate !== null ? `${baseErrRate.toFixed(1)}%` : "—"}
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {currErrRate !== null ? `${currErrRate.toFixed(1)}%` : "—"}
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {baseErrRate !== null && currErrRate !== null
                    ? renderDelta(baseErrRate, currErrRate, "%", "lower-better")
                    : renderMissingDelta()}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-2 sm:px-3 font-sans font-medium text-[var(--color-text-secondary)]">
                  Throughput
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {formatThroughputCell(baseline.metrics.throughputRps)}
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {formatThroughputCell(current.metrics.throughputRps)}
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {renderDelta(
                    baseline.metrics.throughputRps,
                    current.metrics.throughputRps,
                    " rps",
                    "higher-better",
                  )}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-2 sm:px-3 font-sans font-medium text-[var(--color-text-secondary)]">
                  Succeeded / Total
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {baseOkFinite
                    ? `${baseline.metrics.successCount}/${baseline.metrics.totalRequests}`
                    : "—"}
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {currOkFinite
                    ? `${current.metrics.successCount}/${current.metrics.totalRequests}`
                    : "—"}
                </td>
                <td className="py-2 px-2 sm:px-3 text-right whitespace-nowrap">
                  {!baseOkFinite || !currOkFinite
                    ? renderMissingDelta()
                    : hasSameTotals
                      ? renderDelta(
                          baseline.metrics.successCount,
                          current.metrics.successCount,
                          "",
                          "higher-better",
                        )
                      : baseSuccessRate !== null && currSuccessRate !== null
                        ? renderDelta(
                            baseSuccessRate,
                            currSuccessRate,
                            " pp",
                            "higher-better",
                          )
                        : renderMissingDelta()}
                </td>
              </tr>

              {customKeys.map((key) => {
                const aEntry = Object.hasOwn(baseline.customMetrics, key)
                  ? baseline.customMetrics[key]
                  : undefined;
                const bEntry = Object.hasOwn(current.customMetrics, key)
                  ? current.customMetrics[key]
                  : undefined;
                const unit = bEntry?.unit ?? aEntry?.unit ?? "";
                const aVal = aEntry?.value;
                const bVal = bEntry?.value;
                const direction = getCustomMetricDirection(key);
                const isRatio = unit === "ratio";
                const isMs = unit === "ms";
                const isBoolean = unit === "boolean";

                return (
                  <tr key={key} className="bg-[var(--color-surface-table-stripe)]">
                    <td className="py-1.5 px-2 sm:px-3 font-sans text-[11px] text-[var(--color-text-secondary)]">
                      {formatCustomMetricLabel(key)}
                    </td>
                    <td className="py-1.5 px-2 sm:px-3 text-right text-[11px] whitespace-nowrap">
                      {aEntry ? formatCustomMetricValue(aEntry) : "—"}
                    </td>
                    <td className="py-1.5 px-2 sm:px-3 text-right text-[11px] whitespace-nowrap">
                      {bEntry ? formatCustomMetricValue(bEntry) : "—"}
                    </td>
                    <td className="py-1.5 px-2 sm:px-3 text-right whitespace-nowrap">
                      {aVal !== undefined && bVal !== undefined
                        ? isBoolean
                          ? renderBooleanDelta(aVal, bVal, direction)
                          : renderDelta(
                              isRatio
                                ? Math.round(aVal * 100)
                                : isMs
                                  ? Math.round(aVal)
                                  : aVal,
                              isRatio
                                ? Math.round(bVal * 100)
                                : isMs
                                  ? Math.round(bVal)
                                  : bVal,
                              isRatio ? "%" : isMs ? "ms" : "",
                              direction,
                            )
                        : renderMissingDelta()}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-[var(--color-border-strong)] bg-[var(--color-surface-card)] px-4 py-8 text-center space-y-2">
          <div className="text-[12.5px] font-medium text-[var(--color-text-secondary)]">
            No side-by-side comparison yet
          </div>
          <p className="text-[11px] text-[var(--color-text-tertiary)] max-w-sm mx-auto">
            Click <span className="font-semibold text-[var(--color-text-secondary)]">Compare First Two Presets</span> above for an instant side-by-side diff, or run two custom scenarios and pin the first as Baseline A.
          </p>
        </div>
      )}
    </div>
  );
});
