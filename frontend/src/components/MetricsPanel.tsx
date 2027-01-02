import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import type {
  AggregateMetrics,
  CustomMetricEntry,
  LatencyPoint,
  RatePoint,
} from "../types.ts";
import {
  compareCustomMetricKeys,
  formatCustomMetricLabel,
  formatCustomMetricValue,
} from "../engine/metrics-format.ts";
import { formatMetricNumber } from "../engine/playback.ts";
import { usePrefersReducedMotion } from "../hooks/usePrefersReducedMotion.ts";
import { MetricsCharts } from "./MetricsCharts.tsx";
import { CheckIcon, ChevronDownIcon } from "./UiIcons.tsx";

interface MetricsPanelProps {
  patternName: string | null;
  metrics: AggregateMetrics | null;
  customMetrics: Record<string, CustomMetricEntry>;
  latencySeries: LatencyPoint[];
  rateSeries: RatePoint[];
  patternSeries: Record<string, number[]>;
  isRunning: boolean;
  recoverableFaults: number;
  lastFaultMessage?: string | null;
  canPinBaseline?: boolean;
  isBaselinePinned?: boolean;
  onPinBaseline?: () => void;
}

const DEFAULT_VISIBLE_CUSTOM_PILLS = 6;

function formatMsReadout(value: number): string {
  return Number.isFinite(value) ? `${Math.round(value)}ms` : "—";
}

function formatRpsReadout(value: number): string {
  return Number.isFinite(value) ? `${formatMetricNumber(value)} rps` : "— rps";
}

export const MetricsPanel = memo(function MetricsPanel({
  patternName,
  metrics,
  customMetrics,
  latencySeries,
  rateSeries,
  patternSeries,
  isRunning,
  recoverableFaults,
  lastFaultMessage,
  canPinBaseline = false,
  isBaselinePinned = false,
  onPinBaseline,
}: MetricsPanelProps) {
  const [chartsOpen, setChartsOpen] = useState(true);
  const [expandedPattern, setExpandedPattern] = useState<string | null>(null);
  const [justPinned, setJustPinned] = useState(false);
  const pinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chartsRegionId = `${useId()}-charts`;
  const reducedMotion = usePrefersReducedMotion();

  const clearPinTimer = () => {
    if (pinTimerRef.current !== null) {
      clearTimeout(pinTimerRef.current);
      pinTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!isBaselinePinned) {
      clearPinTimer();
      setJustPinned(false);
    }
  }, [isBaselinePinned]);

  useEffect(() => {
    clearPinTimer();
    setJustPinned(false);
  }, [patternName]);

  useEffect(() => clearPinTimer, []);

  const handlePinClick = () => {
    const shouldHighlight = !isBaselinePinned;
    onPinBaseline?.();
    if (!shouldHighlight) return;
    setJustPinned(true);
    clearPinTimer();
    pinTimerRef.current = setTimeout(() => {
      pinTimerRef.current = null;
      setJustPinned(false);
    }, 1500);
  };

  const patternKey = patternName ?? "__default__";
  const showAllPills = expandedPattern === patternKey;

  const allCustomEntries = useMemo(
    () =>
      Object.entries(customMetrics).sort(([a], [b]) =>
        compareCustomMetricKeys(a, b),
      ),
    [customMetrics],
  );

  const customEntries = useMemo(
    () =>
      showAllPills
        ? allCustomEntries
        : allCustomEntries.slice(0, DEFAULT_VISIBLE_CUSTOM_PILLS),
    [allCustomEntries, showAllPills],
  );

  if (!metrics && !isRunning) return null;

  const hasMetrics = metrics !== null;
  const total =
    metrics && Number.isFinite(metrics.totalRequests) ? metrics.totalRequests : 0;
  const okCount =
    metrics && Number.isFinite(metrics.successCount) ? metrics.successCount : 0;
  const errCount =
    metrics && Number.isFinite(metrics.errorCount) ? metrics.errorCount : 0;
  const errorRate = total > 0 ? ((errCount / total) * 100).toFixed(1) : "0.0";

  const hiddenCustomCount = Math.max(
    0,
    allCustomEntries.length - DEFAULT_VISIBLE_CUSTOM_PILLS,
  );

  const hasCharts =
    latencySeries.length > 0 ||
    rateSeries.length > 0 ||
    Object.keys(patternSeries).length > 0;
  const showPinButton = Boolean(canPinBaseline && onPinBaseline);
  const showPinHighlight = isBaselinePinned && justPinned;
  const showActions = showPinButton || hasCharts;

  const liveAnnouncement =
    isRunning && lastFaultMessage
      ? `Recoverable fault: ${lastFaultMessage}`
      : "";

  return (
    <div className="bg-[var(--color-surface-bar)]">
      <div className="sdp-metrics-bar flex items-center justify-between gap-x-2 gap-y-1 px-3 py-1.5 flex-wrap">
        <div className="flex items-center gap-x-2.5 gap-y-1 text-[11px] font-mono tabular-nums flex-wrap min-w-0">
          {isRunning && (
            <span className="flex items-center gap-1.5 text-[var(--color-accent)] font-sans font-semibold text-[10.5px]">
              <span
                className={`w-1.5 h-1.5 rounded-full bg-[var(--color-accent)] ${reducedMotion ? "" : "animate-pulse"}`}
                aria-hidden="true"
              />
              Live
            </span>
          )}
          <span className="text-[var(--color-text-primary)] font-medium">
            {hasMetrics ? total : "—"}{" "}
            <span className="text-[var(--color-text-tertiary)] font-normal">req</span>
          </span>
          {hasMetrics ? (
            <span className="inline-flex items-center gap-0.5 text-[var(--color-text-secondary)]">
              <span className="text-emerald-700 dark:text-emerald-400 font-semibold">{okCount} ok</span>
              <span className="text-[var(--color-text-tertiary)]" aria-hidden="true">/</span>
              <span
                className={
                  errCount > 0
                    ? "text-red-700 dark:text-red-400 font-semibold"
                    : "text-[var(--color-text-tertiary)]"
                }
              >
                {errCount} err
              </span>
            </span>
          ) : (
            <span className="text-[var(--color-text-tertiary)]">—</span>
          )}
          <span className={hasMetrics ? "text-emerald-700 dark:text-emerald-400 font-medium" : "text-[var(--color-text-tertiary)]"}>
            p50 {hasMetrics ? formatMsReadout(metrics.p50LatencyMs) : "—"}
          </span>
          <span className={hasMetrics ? "text-amber-800 dark:text-amber-300 font-medium" : "text-[var(--color-text-tertiary)]"}>
            p99 {hasMetrics ? formatMsReadout(metrics.p99LatencyMs) : "—"}
          </span>
          <span className={hasMetrics ? "text-[var(--color-accent)] font-medium" : "text-[var(--color-text-tertiary)]"}>
            {hasMetrics ? formatRpsReadout(metrics.throughputRps) : "— rps"}
          </span>
          <span
            className={
              !hasMetrics
                ? "text-[var(--color-text-tertiary)]"
                : Number(errorRate) > 5
                  ? "text-red-700 dark:text-red-400 font-semibold"
                  : "text-emerald-700 dark:text-emerald-400 font-medium"
            }
          >
            {hasMetrics ? `${errorRate}% err` : "— err"}
          </span>
          {recoverableFaults > 0 && (
            <span
              title={
                lastFaultMessage
                  ? `Recoverable simulation faults (latest: ${lastFaultMessage})`
                  : "Recoverable simulation faults (expected during fault injection or throttling)"
              }
              className="rounded-full bg-amber-50 dark:bg-amber-950/65 border border-amber-300/80 dark:border-amber-500/35 px-1.5 py-0.5 text-[10px] font-sans font-semibold tabular-nums text-amber-800 dark:text-amber-200"
            >
              {recoverableFaults} {recoverableFaults === 1 ? "fault" : "faults"}
            </span>
          )}
        </div>

        <span className="sr-only" aria-live="polite">
          {liveAnnouncement}
        </span>

        {showActions && (
          <div className="flex items-center gap-1.5 ml-auto shrink-0">
            {showPinButton && (
              <button
                type="button"
                onClick={handlePinClick}
                title={
                  isBaselinePinned
                    ? "Current run is pinned as Baseline (A) for side-by-side comparison"
                    : "Pin this completed run as Baseline (A) for side-by-side comparison"
                }
                className={`inline-flex items-center gap-1 min-h-11 lg:min-h-6 rounded-md border px-3 lg:px-2 py-2 lg:py-0.5 text-[12px] lg:text-[10.5px] font-medium transition-colors motion-safe:active:scale-[0.98] ${
                  isBaselinePinned
                    ? showPinHighlight
                      ? "border-emerald-400 dark:border-emerald-400/60 bg-emerald-100/90 dark:bg-emerald-950/75 text-emerald-900 dark:text-emerald-200 ring-2 ring-emerald-400/40"
                      : "border-emerald-300 dark:border-emerald-500/40 bg-emerald-50/90 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100/80 dark:hover:bg-emerald-950/80"
                    : "border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] hover:border-[var(--color-accent)]/50"
                }`}
              >
                {isBaselinePinned && <CheckIcon className="h-3 w-3 shrink-0" />}
                <span>{isBaselinePinned ? "Pinned as A" : "Pin Baseline A"}</span>
              </button>
            )}
            {hasCharts && (
              <button
                type="button"
                onClick={() => setChartsOpen((prev) => !prev)}
                aria-expanded={chartsOpen}
                aria-controls={chartsOpen ? chartsRegionId : undefined}
                className="inline-flex items-center gap-1 min-h-11 lg:min-h-6 rounded-md px-3 lg:px-1.5 py-2 lg:py-0.5 text-[12px] lg:text-[10.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)] transition motion-safe:active:scale-[0.98]"
              >
                Charts
                <ChevronDownIcon
                  className={`h-3 w-3 transition-transform ${chartsOpen ? "rotate-180" : ""}`}
                />
              </button>
            )}
          </div>
        )}
      </div>

      {customEntries.length > 0 && (
        <div className="flex items-center gap-1.5 px-3 pb-1.5 flex-wrap">
          {customEntries.map(([name, entry]) => (
            <span
              key={name}
              className="inline-flex items-center gap-1 rounded-full bg-[var(--color-surface-pill)] border border-[var(--color-border)] px-2 py-0.5 text-[10px]"
            >
              <span className="text-[var(--color-text-tertiary)] font-medium">
                {formatCustomMetricLabel(name)}
              </span>
              <span className="font-mono font-semibold tabular-nums text-[var(--color-text-primary)]">
                {formatCustomMetricValue(entry)}
              </span>
            </span>
          ))}
          {hiddenCustomCount > 0 && (
            <button
              type="button"
              onClick={() =>
                setExpandedPattern((prev) => (prev === patternKey ? null : patternKey))
              }
              aria-expanded={showAllPills}
              aria-label={
                showAllPills
                  ? "Less — show fewer custom metrics"
                  : `+${hiddenCustomCount} more custom metrics`
              }
              className="group min-h-11 -my-2.5 lg:min-h-6 lg:my-0 inline-flex items-center rounded-full motion-safe:active:scale-[0.98] focus-visible:outline-none"
            >
              <span className="inline-flex items-center rounded-full border border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] px-2 py-0.5 text-[10px] font-medium tabular-nums text-[var(--color-text-secondary)] group-hover:text-[var(--color-accent)] group-hover:border-[var(--color-accent)]/50 group-focus-visible:ring-2 group-focus-visible:ring-[var(--color-accent)] transition-colors">
                {showAllPills ? "Less" : `+${hiddenCustomCount} more`}
              </span>
            </button>
          )}
        </div>
      )}

      {hasCharts && chartsOpen && (
        <MetricsCharts
          id={chartsRegionId}
          patternName={patternName}
          latencySeries={latencySeries}
          rateSeries={rateSeries}
          patternSeries={patternSeries}
        />
      )}
    </div>
  );
});
