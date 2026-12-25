import type { CustomMetricEntry } from "../types.ts";

export const METRIC_LABELS: Record<string, string> = {
  fast_fail_ratio: "Fast-Fail",
  fast_fail_count: "Fast-Fails",
  recovery_detected: "Recovered",
  consecutive_failures: "Consec Fail",
  completion_rate: "Completed",
  completion_count: "Completed Sagas",
  rollback_rate: "Rollbacks",
  rollback_count: "Rolled Back",
  compensation_failures: "Comp Fails",
  avg_compensation_time_ms: "Avg Comp",
  projection_lag_ms: "Proj Lag",
  stale_read_ratio: "Stale Reads",
  stale_reads: "Stale Count",
  write_count: "Writes",
  read_count: "Reads",
  write_ratio: "Write Ratio",
  event_store_size: "Events",
  request_spread_stddev: "Spread σ",
  healthy_backends: "Healthy BE",
  "backend-1_requests": "BE-1 Req",
  "backend-2_requests": "BE-2 Req",
  "backend-3_requests": "BE-3 Req",
  "backend-4_requests": "BE-4 Req",
  "pool-a_utilization": "Pool-A Util",
  "pool-b_utilization": "Pool-B Util",
  "pool-c_utilization": "Pool-C Util",
  "pool-a_accepted": "Pool-A Acc",
  "pool-b_accepted": "Pool-B Acc",
  "pool-c_accepted": "Pool-C Acc",
  "pool-a_rejected": "Pool-A Rej",
  "pool-b_rejected": "Pool-B Rej",
  "pool-c_rejected": "Pool-C Rej",
  bucket_level: "Bucket",
  accept_ratio: "Accepted",
  total_accepted: "Admitted",
  total_rejected: "Throttled",
  total_deliveries: "Deliveries",
  failed_deliveries: "Failed Deliv",
  fan_out_count: "Fan-Out",
  "sub-1_messages": "Sub-1 Msg",
  "sub-2_messages": "Sub-2 Msg",
  "sub-3_messages": "Sub-3 Msg",
};

export const FEATURED_CUSTOM_METRICS: readonly string[] = [
  "fast_fail_ratio",
  "fast_fail_count",
  "recovery_detected",
  "completion_rate",
  "rollback_rate",
  "compensation_failures",
  "stale_read_ratio",
  "projection_lag_ms",
  "healthy_backends",
  "request_spread_stddev",
  "pool-a_rejected",
  "pool-b_rejected",
  "pool-c_rejected",
  "pool-a_utilization",
  "pool-b_utilization",
  "pool-c_utilization",
  "bucket_level",
  "accept_ratio",
  "total_deliveries",
  "failed_deliveries",
];

const FEATURED_METRIC_RANK = /*#__PURE__*/ new Map<string, number>(
  FEATURED_CUSTOM_METRICS.map((key, idx) => [key, idx]),
);

export function compareCustomMetricKeys(a: string, b: string): number {
  const ia = FEATURED_METRIC_RANK.get(a);
  const ib = FEATURED_METRIC_RANK.get(b);
  if (ia === undefined && ib === undefined) return a.localeCompare(b);
  if (ia === undefined) return 1;
  if (ib === undefined) return -1;
  return ia - ib;
}

export function sortCustomMetricKeys(keys: Iterable<string>): string[] {
  return Array.from(new Set(keys)).sort(compareCustomMetricKeys);
}

export function formatCustomMetricLabel(name: string): string {
  const mapped = Object.hasOwn(METRIC_LABELS, name)
    ? METRIC_LABELS[name]
    : undefined;
  if (mapped) return mapped;
  return name
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

export function formatCustomMetricValue(entry: CustomMetricEntry): string {
  if (!Number.isFinite(entry.value)) {
    return "—";
  }
  if (entry.unit === "ratio") {
    return `${Math.round(entry.value * 100)}%`;
  }
  if (entry.unit === "boolean") {
    return entry.value >= 1 ? "Yes" : "No";
  }
  if (entry.unit === "ms") {
    return `${Math.round(entry.value)}ms`;
  }
  if (Number.isInteger(entry.value)) {
    return String(entry.value);
  }
  return entry.value.toFixed(2);
}
