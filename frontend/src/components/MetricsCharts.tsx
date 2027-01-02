import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import type { LatencyPoint, RatePoint } from "../types.ts";
import { isNonEmptySearchInput } from "../engine/shortcuts.ts";

interface MetricsChartsProps {
  id?: string;
  patternName: string | null;
  latencySeries: LatencyPoint[];
  rateSeries: RatePoint[];
  patternSeries: Record<string, number[]>;
}

export interface PrimarySeriesConfig {
  key: string;
  label: string;
  unit: string;
  asPercent?: boolean;
  color: string;
  fill: string;
}

export const PRIMARY_SERIES_BY_PATTERN: Record<string, PrimarySeriesConfig[]> = {
  "rate-limiter": [
    { key: "bucket_level", label: "Bucket Tokens", unit: "%", asPercent: true, color: "var(--chart-sky)", fill: "var(--chart-sky-fill)" },
    { key: "accept_ratio", label: "Accept Ratio", unit: "%", asPercent: true, color: "var(--chart-emerald)", fill: "var(--chart-emerald-fill)" },
  ],
  bulkhead: [
    { key: "pool-a_utilization", label: "Pool-A Utilization", unit: "%", asPercent: true, color: "var(--chart-amber)", fill: "var(--chart-amber-fill)" },
    { key: "pool-a_rejected", label: "Pool-A Rejections", unit: "", color: "var(--chart-red)", fill: "var(--chart-red-fill)" },
  ],
  cqrs: [
    { key: "projection_lag_ms", label: "Projection Lag", unit: "ms", color: "var(--chart-violet)", fill: "var(--chart-violet-fill)" },
    { key: "stale_reads", label: "Stale Reads", unit: "", color: "var(--chart-amber)", fill: "var(--chart-amber-fill)" },
  ],
  "circuit-breaker": [
    { key: "fast_fail_count", label: "Fast-Fail Rejections", unit: "", color: "var(--chart-red)", fill: "var(--chart-red-fill)" },
    { key: "fast_fail_ratio", label: "Fast-Fail Ratio", unit: "%", asPercent: true, color: "var(--chart-amber)", fill: "var(--chart-amber-fill)" },
  ],
  "load-balancer": [
    { key: "healthy_backends", label: "Healthy Backends", unit: "", color: "var(--chart-emerald)", fill: "var(--chart-emerald-fill)" },
    { key: "request_spread_stddev", label: "Spread StdDev", unit: "", color: "var(--chart-indigo)", fill: "var(--chart-indigo-fill)" },
  ],
  "pub-sub": [
    { key: "fan_out_count", label: "Fan-Out Deliveries", unit: "", color: "var(--chart-blue)", fill: "var(--chart-blue-fill)" },
    { key: "total_deliveries", label: "Total Deliveries", unit: "", color: "var(--chart-emerald)", fill: "var(--chart-emerald-fill)" },
  ],
  saga: [
    { key: "completion_count", label: "Sagas Completed", unit: "", color: "var(--chart-emerald)", fill: "var(--chart-emerald-fill)" },
    { key: "rollback_count", label: "Sagas Rolled Back", unit: "", color: "var(--chart-amber)", fill: "var(--chart-amber-fill)" },
  ],
};

export function finiteMax(values: readonly number[], floor: number): number {
  let max = Number.isFinite(floor) ? floor : 0;
  for (const v of values) {
    if (Number.isFinite(v) && v > max) {
      max = v;
    }
  }
  return max;
}

function sanitizeFinite(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) ? value : 0;
}

export function formatChartValue(value: number, unit: string): string {
  if (!Number.isFinite(value)) return `0${unit}`;
  const rounded = Number.isInteger(value)
    ? String(value)
    : Number(value.toFixed(1)).toString();
  return `${rounded}${unit}`;
}

export function formatErrorPct(value: number): string {
  return formatChartValue(sanitizeFinite(value), "%");
}

export function stepChartKeyboardIndex(
  activeIndex: number | null,
  pointCount: number,
  key: string,
): { nextIndex: number | null; handled: boolean } {
  if (key === "Escape") {
    return { nextIndex: null, handled: activeIndex !== null };
  }
  if (pointCount <= 0) {
    return { nextIndex: null, handled: false };
  }

  const clampedIndex =
    activeIndex !== null
      ? Math.max(0, Math.min(activeIndex, pointCount - 1))
      : null;

  if (key === "ArrowLeft") {
    return {
      nextIndex:
        clampedIndex === null ? pointCount - 1 : Math.max(0, clampedIndex - 1),
      handled: true,
    };
  }
  if (key === "ArrowRight") {
    return {
      nextIndex:
        clampedIndex === null ? 0 : Math.min(pointCount - 1, clampedIndex + 1),
      handled: true,
    };
  }
  if (key === "Home") {
    return { nextIndex: 0, handled: true };
  }
  if (key === "End") {
    return { nextIndex: pointCount - 1, handled: true };
  }
  return { nextIndex: clampedIndex, handled: false };
}

export function buildPolylinePoints(
  values: readonly number[],
  width: number,
  height: number,
  padX: number,
  padTop: number,
  maxOverride?: number,
  padBottom: number = padTop,
): string {
  if (values.length === 0) return "";
  const safeMaxOverride =
    maxOverride !== undefined && Number.isFinite(maxOverride) ? maxOverride : 0;
  const maxVal = finiteMax(values, Math.max(safeMaxOverride, 1));
  const innerW = width - padX * 2;
  const innerH = Math.max(1, height - padTop - padBottom);

  if (values.length === 1) {
    const raw = values[0];
    const v = raw !== undefined && Number.isFinite(raw) ? raw : 0;
    const y = padTop + innerH - (Math.max(0, v) / maxVal) * innerH;
    return `${padX},${y.toFixed(1)} ${(width - padX).toFixed(1)},${y.toFixed(1)}`;
  }

  return values
    .map((raw, idx) => {
      const v = Number.isFinite(raw) ? raw : 0;
      const x = padX + (idx / (values.length - 1)) * innerW;
      const y = padTop + innerH - (Math.max(0, v) / maxVal) * innerH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

function buildAreaPolygon(
  polyline: string,
  width: number,
  height: number,
  padX: number,
  padBottom: number,
): string {
  if (!polyline) return "";
  const bottomY = (height - padBottom).toFixed(1);
  return `${padX},${bottomY} ${polyline} ${(width - padX).toFixed(1)},${bottomY}`;
}

export function pickPrimaryPatternSeries(
  patternName: string | null,
  patternSeries: Record<string, number[]>,
): { config: PrimarySeriesConfig; values: number[] } | null {
  const candidates =
    patternName && Object.hasOwn(PRIMARY_SERIES_BY_PATTERN, patternName)
      ? PRIMARY_SERIES_BY_PATTERN[patternName]!
      : [];
  for (const cfg of candidates) {
    const values = patternSeries[cfg.key];
    if (values && values.length > 0) {
      return {
        config: cfg,
        values: cfg.asPercent
          ? values.map((v) => (Number.isFinite(v) ? Math.round(v * 100) : 0))
          : values,
      };
    }
  }

  for (const [key, values] of Object.entries(patternSeries)) {
    if (values.length > 0) {
      return {
        config: {
          key,
          label: key.replace(/[_-]/g, " "),
          unit: "",
          color: "var(--chart-indigo)",
          fill: "var(--chart-indigo-fill)",
        },
        values,
      };
    }
  }

  return null;
}

interface SeriesLine {
  label: string;
  values: number[];
  color: string;
  fill?: string;
  dashed?: boolean;
  maxOverride?: number;
}

const CHART_WIDTH = 180;
const CHART_HEIGHT = 48;
const CHART_PAD_X = 2;
const CHART_PAD_TOP = 3;
const CHART_PAD_BOTTOM = 3;
const CHART_INNER_H = CHART_HEIGHT - CHART_PAD_TOP - CHART_PAD_BOTTOM;
const CHART_MID_Y = CHART_PAD_TOP + CHART_INNER_H / 2;

function LegendSwatch({ color, dashed }: { color: string; dashed?: boolean }) {
  if (dashed) {
    return (
      <span
        aria-hidden="true"
        className="inline-block w-2 h-0 border-t-[1.5px] border-dashed shrink-0"
        style={{ borderColor: color }}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="inline-block h-1.5 w-1.5 rounded-full shrink-0"
      style={{ backgroundColor: color }}
    />
  );
}

interface InteractiveChartCardProps {
  title: string;
  ariaLabel: string;
  summaryText: string;
  maxLabel: string;
  rightMaxLabel?: string;
  rightMaxMuted?: boolean;
  series: SeriesLine[];
  headerReadout: ReactNode;
  formatTooltip: (index: number) => string;
  className?: string;
}

const InteractiveChartCard = memo(function InteractiveChartCard({
  title,
  ariaLabel,
  summaryText,
  maxLabel,
  rightMaxLabel,
  rightMaxMuted = false,
  series,
  headerReadout,
  formatTooltip,
  className,
}: InteractiveChartCardProps) {
  const chartUid = useId().replace(/[^a-zA-Z0-9_-]/g, "-");
  const summaryId = `${chartUid}-summary`;
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [keyboardActiveIndex, setKeyboardActiveIndex] = useState<number | null>(null);
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRectRef = useRef<{ left: number; width: number } | null>(null);
  const dismissedHoverIndexRef = useRef<number | null>(null);

  const pointCount = series[0]?.values.length ?? 0;

  useEffect(() => {
    setActiveIndex(null);
    setKeyboardActiveIndex(null);
  }, [title]);

  useEffect(() => {
    if (pointCount === 0) {
      setActiveIndex(null);
      setKeyboardActiveIndex(null);
    }
  }, [pointCount]);

  const renderedSeries = useMemo(
    () =>
      series.map((s) => {
        const line = buildPolylinePoints(
          s.values,
          CHART_WIDTH,
          CHART_HEIGHT,
          CHART_PAD_X,
          CHART_PAD_TOP,
          s.maxOverride,
          CHART_PAD_BOTTOM,
        );
        const area = s.fill
          ? buildAreaPolygon(
              line,
              CHART_WIDTH,
              CHART_HEIGHT,
              CHART_PAD_X,
              CHART_PAD_BOTTOM,
            )
          : "";
        const safeOverride =
          s.maxOverride !== undefined && Number.isFinite(s.maxOverride)
            ? s.maxOverride
            : 0;
        const maxVal = finiteMax(s.values, Math.max(safeOverride, 1));
        return { series: s, line, area, maxVal };
      }),
    [series],
  );

  const clampedIndex =
    activeIndex !== null && pointCount > 0
      ? Math.max(0, Math.min(activeIndex, pointCount - 1))
      : null;
  const clampedKeyboardIndex =
    keyboardActiveIndex !== null && pointCount > 0
      ? Math.max(0, Math.min(keyboardActiveIndex, pointCount - 1))
      : null;

  useEffect(() => {
    if (clampedIndex === null) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      const activeEl =
        event.target instanceof Node ? event.target : document.activeElement;
      const focusInSelf = Boolean(chartContainerRef.current?.contains(activeEl));
      const activeOverlay =
        activeEl instanceof Element
          ? activeEl.closest('[data-dismissible-overlay="true"]')
          : null;
      if (!focusInSelf && (activeOverlay || isNonEmptySearchInput(activeEl))) return;
      event.preventDefault();
      event.stopPropagation();
      dismissedHoverIndexRef.current = clampedIndex;
      setActiveIndex(null);
      setKeyboardActiveIndex(null);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [clampedIndex]);

  const refreshChartRect = (el: HTMLDivElement) => {
    const rect = el.getBoundingClientRect();
    const cached = { left: rect.left, width: rect.width };
    chartRectRef.current = cached;
    return cached;
  };

  const updateIndexFromClientX = (
    clientX: number,
    rect: { left: number; width: number },
  ) => {
    if (pointCount === 0 || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const idx = pointCount === 1 ? 0 : Math.round(ratio * (pointCount - 1));
    if (dismissedHoverIndexRef.current === idx) return;
    dismissedHoverIndexRef.current = null;
    setKeyboardActiveIndex(null);
    setActiveIndex(idx);
  };

  const handlePointerEnter = (event: PointerEvent<HTMLDivElement>) => {
    dismissedHoverIndexRef.current = null;
    refreshChartRect(event.currentTarget);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    dismissedHoverIndexRef.current = null;
    const rect = refreshChartRect(event.currentTarget);
    updateIndexFromClientX(event.clientX, rect);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (pointCount === 0) return;
    const rect = chartRectRef.current ?? refreshChartRect(event.currentTarget);
    updateIndexFromClientX(event.clientX, rect);
  };

  const clearActiveIndex = () => {
    chartRectRef.current = null;
    dismissedHoverIndexRef.current = null;
    setActiveIndex(null);
    setKeyboardActiveIndex(null);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { nextIndex, handled } = stepChartKeyboardIndex(
      activeIndex,
      pointCount,
      event.key,
    );
    if (!handled) return;
    event.preventDefault();
    event.stopPropagation();
    setActiveIndex(nextIndex);
    setKeyboardActiveIndex(nextIndex);
  };

  const xPct =
    clampedIndex !== null
      ? pointCount <= 1
        ? 50
        : ((CHART_PAD_X +
            (clampedIndex / (pointCount - 1)) * (CHART_WIDTH - CHART_PAD_X * 2)) /
            CHART_WIDTH) *
          100
      : null;

  const tooltipStyle: CSSProperties | undefined =
    xPct === null
      ? undefined
      : xPct <= 35
        ? { left: 0 }
        : xPct >= 65
          ? { right: 0 }
          : { left: "50%", transform: "translateX(-50%)" };

  return (
    <div
      className={`sdp-chart-card relative flex flex-col rounded-lg border border-[var(--color-border-light)] bg-[var(--color-surface-chart)] px-2.5 py-1.5${
        className ? ` ${className}` : ""
      }`}
    >
      {clampedIndex !== null && xPct !== null && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-full mb-1.5 z-30 max-w-full truncate whitespace-nowrap rounded-md bg-zinc-900/95 dark:bg-zinc-100/95 ring-1 ring-white/15 dark:ring-black/15 px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums text-white dark:text-zinc-950 shadow-md"
          style={tooltipStyle}
        >
          {formatTooltip(clampedIndex)}
        </div>
      )}

      <div className="flex items-center justify-between flex-wrap text-[10.5px] mb-1 gap-x-1.5 gap-y-0.5">
        <span className="min-w-0 font-semibold text-[var(--color-text-secondary)] truncate">
          {title}
        </span>
        <span className="font-mono text-[10px] tabular-nums flex items-center gap-1.5 shrink-0">
          {headerReadout}
        </span>
      </div>

      <div className="mt-auto">
        <div
          aria-hidden="true"
          className="flex items-center justify-between font-mono text-[10px] leading-none tabular-nums mb-0.5"
        >
          <span className="text-[var(--color-text-tertiary)]">{maxLabel}</span>
          {rightMaxLabel && (
            <span
              className={
                rightMaxMuted
                  ? "text-[var(--color-text-tertiary)]"
                  : "text-red-700 dark:text-red-400"
              }
            >
              {rightMaxLabel}
            </span>
          )}
        </div>

        <div
          ref={chartContainerRef}
          tabIndex={0}
          role="group"
          aria-label={`${ariaLabel}. Use left and right arrow keys to inspect data points.`}
          aria-describedby={summaryId}
          data-chart-interactive="true"
          data-dismissible-overlay={clampedIndex !== null ? "true" : undefined}
          data-overlay-layer={
            clampedIndex !== null
              ? clampedKeyboardIndex !== null
                ? "inline"
                : "tooltip"
              : undefined
          }
          onPointerEnter={handlePointerEnter}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerLeave={clearActiveIndex}
          onPointerCancel={clearActiveIndex}
          onFocus={() => {
            if (pointCount > 0 && activeIndex === null) {
              const idx = pointCount - 1;
              setActiveIndex(idx);
              setKeyboardActiveIndex(idx);
            }
          }}
          onBlur={clearActiveIndex}
          onKeyDown={handleKeyDown}
          className="sdp-chart-plot relative w-full h-11 touch-pan-y cursor-crosshair rounded border-y border-[var(--color-border-light)] bg-[var(--color-surface-chart-plot)] focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]"
        >
          <span id={summaryId} className="sr-only">
            {summaryText}
          </span>
          <svg
            viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
            preserveAspectRatio="none"
            className="w-full h-full block overflow-visible"
            aria-hidden="true"
          >
            <defs>
              {renderedSeries.map(({ series: s }, idx) =>
                s.fill ? (
                  <linearGradient
                    key={`${s.label}-grad`}
                    id={`${chartUid}-area-${idx}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop
                      offset="0%"
                      stopColor={s.color}
                      className="sdp-chart-stop-top"
                    />
                    <stop
                      offset="100%"
                      stopColor={s.color}
                      className="sdp-chart-stop-bottom"
                    />
                  </linearGradient>
                ) : null,
              )}
            </defs>
            <line
              x1={CHART_PAD_X}
              y1={CHART_MID_Y}
              x2={CHART_WIDTH - CHART_PAD_X}
              y2={CHART_MID_Y}
              stroke="var(--chart-grid)"
              strokeDasharray="2 2"
              vectorEffect="non-scaling-stroke"
            />
            {renderedSeries.map(({ series: s, line, area }, idx) => (
              <g key={s.label}>
                {s.fill && (
                  <polygon
                    points={area}
                    fill={`url(#${chartUid}-area-${idx})`}
                  />
                )}
                <polyline
                  points={line}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={s.dashed ? 1.5 : 1.85}
                  strokeDasharray={s.dashed ? "3 2" : undefined}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            ))}
          </svg>

          {clampedIndex === null && pointCount > 0 && (
            <>
              {renderedSeries.map(({ series: s, maxVal }) => {
                if (s.dashed) return null;
                const rawVal = s.values[pointCount - 1] ?? 0;
                const val = Number.isFinite(rawVal) ? rawVal : 0;
                const yPx =
                  CHART_PAD_TOP +
                  CHART_INNER_H -
                  (Math.max(0, val) / maxVal) * CHART_INNER_H;
                const yPct = (yPx / CHART_HEIGHT) * 100;
                const endXPct =
                  ((CHART_WIDTH - CHART_PAD_X) / CHART_WIDTH) * 100;
                return (
                  <span
                    key={`${s.label}-end-dot`}
                    aria-hidden="true"
                    className="pointer-events-none absolute h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-[1.5px] ring-[var(--chart-dot-ring)]"
                    style={{
                      left: `${endXPct}%`,
                      top: `${yPct}%`,
                      backgroundColor: s.color,
                    }}
                  />
                );
              })}
            </>
          )}

          {clampedIndex !== null && xPct !== null && (
            <>
              <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--chart-crosshair)]"
                style={{ left: `${xPct}%` }}
              />
              {renderedSeries.map(({ series: s, maxVal }) => {
                const rawVal = s.values[clampedIndex] ?? 0;
                const val = Number.isFinite(rawVal) ? rawVal : 0;
                const yPx =
                  CHART_PAD_TOP +
                  CHART_INNER_H -
                  (Math.max(0, val) / maxVal) * CHART_INNER_H;
                const yPct = (yPx / CHART_HEIGHT) * 100;
                return (
                  <span
                    key={`${s.label}-dot`}
                    aria-hidden="true"
                    className="sdp-chart-active-dot pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-[var(--chart-dot-ring)]"
                    style={{
                      left: `${xPct}%`,
                      top: `${yPct}%`,
                      backgroundColor: s.color,
                    }}
                  />
                );
              })}
            </>
          )}

          <span className="sr-only" aria-live="polite">
            {clampedKeyboardIndex !== null ? formatTooltip(clampedKeyboardIndex) : ""}
          </span>
        </div>

        <div
          aria-hidden="true"
          className="flex items-center justify-between font-mono text-[10px] leading-none tabular-nums text-[var(--color-text-tertiary)] mt-0.5"
        >
          <span>0</span>
          {rightMaxLabel && (
            <span className="text-[var(--color-text-tertiary)]">0%</span>
          )}
        </div>
      </div>
    </div>
  );
});

export const MetricsCharts = memo(function MetricsCharts({
  id,
  patternName,
  latencySeries,
  rateSeries,
  patternSeries,
}: MetricsChartsProps) {
  const latencyData = useMemo(() => {
    if (latencySeries.length === 0) return null;
    const p50Values = latencySeries.map((d) => d.p50);
    const p99Values = latencySeries.map((d) => d.p99);
    const latMax = Math.max(finiteMax(p99Values, 10), finiteMax(p50Values, 10));
    const latestLat = latencySeries[latencySeries.length - 1];
    const latestP50 = sanitizeFinite(latestLat?.p50);
    const latestP99 = sanitizeFinite(latestLat?.p99);
    const series: SeriesLine[] = [
      {
        label: "p99",
        values: p99Values,
        color: "var(--chart-amber)",
        fill: "var(--chart-amber-fill)",
        maxOverride: latMax,
      },
      {
        label: "p50",
        values: p50Values,
        color: "var(--chart-emerald)",
        fill: "var(--chart-emerald-fill)",
        maxOverride: latMax,
      },
    ];
    return { latMax, latestP50, latestP99, series };
  }, [latencySeries]);

  const rateData = useMemo(() => {
    if (rateSeries.length === 0) return null;
    const rpsValues = rateSeries.map((d) => d.throughput);
    const errValues = rateSeries.map((d) => d.errorRate);
    const rpsMax = finiteMax(rpsValues, 5);
    const maxError = finiteMax(errValues, 0);
    const latestRate = rateSeries[rateSeries.length - 1];
    const latestThroughput = sanitizeFinite(latestRate?.throughput);
    const latestErrorRate = sanitizeFinite(latestRate?.errorRate);
    const series: SeriesLine[] = [
      {
        label: "throughput",
        values: rpsValues,
        color: "var(--chart-blue)",
        fill: "var(--chart-blue-fill)",
        maxOverride: rpsMax,
      },
      {
        label: "errorRate",
        values: errValues,
        color: "var(--chart-red)",
        dashed: true,
        maxOverride: 100,
      },
    ];
    return {
      rpsMax,
      maxError,
      latestThroughput,
      latestErrorRate,
      series,
    };
  }, [rateSeries]);

  const primaryData = useMemo(() => {
    const primary = pickPrimaryPatternSeries(patternName, patternSeries);
    if (!primary) return null;
    const primaryMax = primary.config.asPercent
      ? finiteMax(primary.values, 100)
      : finiteMax(primary.values, 1);
    const primaryLatest = primary.values[primary.values.length - 1];
    const series: SeriesLine[] = [
      {
        label: primary.config.label,
        values: primary.values,
        color: primary.config.color,
        fill: primary.config.fill,
        maxOverride: primary.config.asPercent ? primaryMax : undefined,
      },
    ];
    return { primary, primaryMax, primaryLatest, series };
  }, [patternName, patternSeries]);

  const formatLatencyTooltip = useCallback(
    (i: number) => {
      const pt = latencySeries[i];
      return pt
        ? `#${i + 1} · p50 ${Math.round(sanitizeFinite(pt.p50))} · p99 ${Math.round(sanitizeFinite(pt.p99))}ms`
        : "";
    },
    [latencySeries],
  );

  const formatRateTooltip = useCallback(
    (i: number) => {
      const pt = rateSeries[i];
      return pt
        ? `#${pt.step} · ${formatChartValue(pt.throughput, " rps")} · ${formatErrorPct(pt.errorRate)} err`
        : "";
    },
    [rateSeries],
  );

  const formatPrimaryTooltip = useCallback(
    (i: number) => {
      if (!primaryData) return "";
      const val = primaryData.primary.values[i] ?? 0;
      return `#${i + 1} · ${formatChartValue(val, primaryData.primary.config.unit)}`;
    },
    [primaryData],
  );

  const latencyHeaderReadout = useMemo(() => {
    if (!latencyData) return null;
    return (
      <>
        <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold">
          <LegendSwatch color="var(--chart-emerald)" />
          <span>p50 {Math.round(latencyData.latestP50)}</span>
        </span>
        <span className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-300 font-semibold">
          <LegendSwatch color="var(--chart-amber)" />
          <span>p99 {Math.round(latencyData.latestP99)}ms</span>
        </span>
      </>
    );
  }, [latencyData]);

  const rateHeaderReadout = useMemo(() => {
    if (!rateData) return null;
    return (
      <>
        <span className="inline-flex items-center gap-1 text-blue-700 dark:text-blue-400 font-semibold">
          <LegendSwatch color="var(--chart-blue)" />
          <span>{formatChartValue(rateData.latestThroughput, " rps")}</span>
        </span>
        <span
          className={`inline-flex items-center gap-1 font-semibold ${
            rateData.latestErrorRate > 0
              ? "text-red-700 dark:text-red-400"
              : "text-emerald-700 dark:text-emerald-400"
          }`}
        >
          <LegendSwatch
            color={rateData.latestErrorRate > 0 ? "var(--chart-red)" : "var(--chart-emerald)"}
            dashed
          />
          <span>{formatErrorPct(rateData.latestErrorRate)}</span>
        </span>
      </>
    );
  }, [rateData]);

  const primaryHeaderReadout = useMemo(() => {
    if (!primaryData) return null;
    return (
      <span
        className="inline-flex items-center gap-1 font-semibold"
        style={{ color: primaryData.primary.config.color }}
      >
        <LegendSwatch color={primaryData.primary.config.color} />
        <span>
          {primaryData.primaryLatest !== undefined
            ? formatChartValue(
                primaryData.primaryLatest,
                primaryData.primary.config.unit,
              )
            : "—"}
        </span>
      </span>
    );
  }, [primaryData]);

  if (!latencyData && !rateData && !primaryData) {
    return null;
  }

  const chartCount =
    Number(Boolean(latencyData)) +
    Number(Boolean(rateData)) +
    Number(Boolean(primaryData));
  const gridColsClass =
    chartCount === 1
      ? "grid-cols-1"
      : chartCount === 2
        ? "grid-cols-1 sm:grid-cols-2"
        : "grid-cols-1 sm:grid-cols-2 xl:grid-cols-3";

  const latencySummary = latencyData
    ? `Latest p50 ${Math.round(latencyData.latestP50)}ms, p99 ${Math.round(latencyData.latestP99)}ms; peak ${Math.round(latencyData.latMax)}ms across ${latencySeries.length} points.`
    : "";
  const rateSummary = rateData
    ? `Latest throughput ${formatChartValue(rateData.latestThroughput, " rps")}, error rate ${formatErrorPct(rateData.latestErrorRate)}; peak ${Math.round(rateData.rpsMax)} rps across ${rateSeries.length} points.`
    : "";
  const primarySummary = primaryData
    ? (() => {
        const finiteVals = primaryData.primary.values.filter((v) =>
          Number.isFinite(v),
        );
        const minVal = finiteVals.length > 0 ? Math.min(...finiteVals) : 0;
        const maxVal = finiteVals.length > 0 ? Math.max(...finiteVals) : 0;
        const latestVal = primaryData.primaryLatest ?? 0;
        const unit = primaryData.primary.config.unit;
        return `Latest ${formatChartValue(latestVal, unit)}, min ${formatChartValue(minVal, unit)}, max ${formatChartValue(maxVal, unit)} across ${primaryData.primary.values.length} points.`;
      })()
    : "";

  return (
    <div
      id={id}
      role="region"
      className={`grid ${gridColsClass} gap-2 px-3 pb-2 pt-0.5 animate-fade-in`}
      aria-label="Live metrics charts"
    >
      {latencyData && (
        <InteractiveChartCard
          title="Latency"
          ariaLabel="Latency p50 and p99 chart"
          summaryText={latencySummary}
          maxLabel={`${Math.round(latencyData.latMax)}ms`}
          series={latencyData.series}
          headerReadout={latencyHeaderReadout}
          formatTooltip={formatLatencyTooltip}
        />
      )}

      {rateData && (
        <InteractiveChartCard
          title="Rate / Err"
          ariaLabel="Throughput and error rate chart"
          summaryText={rateSummary}
          maxLabel={`${Math.round(rateData.rpsMax)}rps`}
          rightMaxLabel="100%"
          rightMaxMuted={rateData.maxError === 0}
          series={rateData.series}
          headerReadout={rateHeaderReadout}
          formatTooltip={formatRateTooltip}
        />
      )}

      {primaryData && (
        <InteractiveChartCard
          key={primaryData.primary.config.key}
          title={primaryData.primary.config.label}
          ariaLabel={`${primaryData.primary.config.label} sparkline`}
          summaryText={primarySummary}
          maxLabel={formatChartValue(
            primaryData.primaryMax,
            primaryData.primary.config.unit,
          )}
          series={primaryData.series}
          headerReadout={primaryHeaderReadout}
          formatTooltip={formatPrimaryTooltip}
          className={chartCount === 3 ? "sm:col-span-2 xl:col-span-1" : undefined}
        />
      )}
    </div>
  );
});
