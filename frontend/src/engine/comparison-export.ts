import type {
  PatternMetadata,
  PatternParamDefinition,
  PatternParamValue,
  RunSnapshot,
  ScenarioConfig,
} from "../types.ts";
import { escapeMarkdownCell, sanitizeInlineText } from "./export-sanitize.ts";
import {
  formatCustomMetricLabel,
  formatCustomMetricValue,
  sortCustomMetricKeys,
} from "./metrics-format.ts";
import { formatMetricNumber } from "./playback.ts";
import {
  buildValidPartitionEdgeKeys,
  canonicalizePartitions,
  normalizeFailureRate,
  normalizeLatencyMs,
  paramValuesEqual,
} from "./scenario-utils.ts";

export interface ScenarioConfigDiffEntry {
  label: string;
  a: string;
  b: string;
}

function formatKeyLabel(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function formatParamDisplay(
  value: PatternParamValue | undefined,
  def?: PatternParamDefinition,
): string {
  if (value === undefined) return "—";
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  if (typeof value === "number") {
    const formatted = formatMetricNumber(value);
    if (!def?.unit) return formatted;
    if (def.unit === "ms" || def.unit === "%") {
      return `${formatted}${def.unit}`;
    }
    return `${formatted} ${def.unit}`;
  }
  if (def?.options) {
    const matched = def.options.find((opt) => opt.value === value);
    if (matched) return matched.label;
  }
  return String(value);
}

function normalizePartitionsForComparison(
  partitions: readonly (readonly string[])[] | undefined,
  metadata?: PatternMetadata,
): [string, string][] {
  if (!partitions || partitions.length === 0) return [];
  if (metadata) {
    const validNodeIds = new Set(metadata.nodes.map((n) => n.id));
    const validEdgeKeys = buildValidPartitionEdgeKeys(metadata);
    return canonicalizePartitions(partitions, validNodeIds, validEdgeKeys);
  }
  return canonicalizePartitions(partitions);
}

function formatPartitionsDisplay(partitions: readonly [string, string][]): string {
  if (partitions.length === 0) return "None";
  return partitions.map(([a, b]) => `${a} ✂ ${b}`).join(", ");
}

/**
 * Compare two scenario configurations semantically and return only fields that differ.
 * Returns an empty array when both configurations are equivalent.
 */
export function diffScenarioConfigs(
  a: ScenarioConfig,
  b: ScenarioConfig,
  metadata?: PatternMetadata,
): ScenarioConfigDiffEntry[] {
  const diffs: ScenarioConfigDiffEntry[] = [];

  if (a.requestCount !== b.requestCount) {
    diffs.push({
      label: "Requests",
      a: String(a.requestCount),
      b: String(b.requestCount),
    });
  }

  if (a.requestsPerSecond !== b.requestsPerSecond) {
    diffs.push({
      label: "Rate",
      a: `${formatMetricNumber(a.requestsPerSecond)} rps`,
      b: `${formatMetricNumber(b.requestsPerSecond)} rps`,
    });
  }

  const defaultConc = metadata?.defaultConcurrency ?? 1;
  const concA = a.concurrency ?? defaultConc;
  const concB = b.concurrency ?? defaultConc;
  if (concA !== concB) {
    diffs.push({
      label: "Concurrency",
      a: String(concA),
      b: String(concB),
    });
  }

  const seedA = a.seed ?? null;
  const seedB = b.seed ?? null;
  if (seedA !== seedB) {
    diffs.push({
      label: "Seed",
      a: seedA !== null ? String(seedA) : "auto",
      b: seedB !== null ? String(seedB) : "auto",
    });
  }

  const paramDefMap = new Map<string, PatternParamDefinition>(
    (metadata?.params ?? []).map((def) => [def.key, def]),
  );
  const orderedParamKeys: string[] = [];
  const seenParamKeys = new Set<string>();
  for (const def of metadata?.params ?? []) {
    orderedParamKeys.push(def.key);
    seenParamKeys.add(def.key);
  }
  const extraParamKeys = Array.from(
    new Set([
      ...Object.keys(a.patternParams ?? {}),
      ...Object.keys(b.patternParams ?? {}),
    ]),
  )
    .filter((key) => !seenParamKeys.has(key))
    .sort();
  orderedParamKeys.push(...extraParamKeys);

  for (const key of orderedParamKeys) {
    const def = paramDefMap.get(key);
    const valA =
      (a.patternParams && Object.hasOwn(a.patternParams, key)
        ? a.patternParams[key]
        : undefined) ?? def?.defaultValue;
    const valB =
      (b.patternParams && Object.hasOwn(b.patternParams, key)
        ? b.patternParams[key]
        : undefined) ?? def?.defaultValue;
    if (!paramValuesEqual(valA, valB)) {
      diffs.push({
        label: def?.label ?? formatKeyLabel(key),
        a: formatParamDisplay(valA, def),
        b: formatParamDisplay(valB, def),
      });
    }
  }

  const failA = a.failureInjection?.nodeFailures ?? {};
  const failB = b.failureInjection?.nodeFailures ?? {};
  const failNodes = Array.from(
    new Set([...Object.keys(failA), ...Object.keys(failB)]),
  ).sort();
  for (const nodeId of failNodes) {
    const rateA = normalizeFailureRate(
      Object.hasOwn(failA, nodeId) ? failA[nodeId] : undefined,
    );
    const rateB = normalizeFailureRate(
      Object.hasOwn(failB, nodeId) ? failB[nodeId] : undefined,
    );
    if (rateA !== rateB) {
      diffs.push({
        label: `Fault: ${nodeId}`,
        a: `${formatMetricNumber(rateA * 100)}%`,
        b: `${formatMetricNumber(rateB * 100)}%`,
      });
    }
  }

  const latA = a.failureInjection?.networkLatency ?? {};
  const latB = b.failureInjection?.networkLatency ?? {};
  const latNodes = Array.from(
    new Set([...Object.keys(latA), ...Object.keys(latB)]),
  ).sort();
  for (const nodeId of latNodes) {
    const msA = normalizeLatencyMs(
      Object.hasOwn(latA, nodeId) ? latA[nodeId] : undefined,
    );
    const msB = normalizeLatencyMs(
      Object.hasOwn(latB, nodeId) ? latB[nodeId] : undefined,
    );
    if (msA !== msB) {
      diffs.push({
        label: `Latency: ${nodeId}`,
        a: `${msA}ms`,
        b: `${msB}ms`,
      });
    }
  }

  const partsA = normalizePartitionsForComparison(
    a.failureInjection?.partitions,
    metadata,
  );
  const partsB = normalizePartitionsForComparison(
    b.failureInjection?.partitions,
    metadata,
  );
  const keyA = partsA.map(([x, y]) => `${x}:${y}`).join(",");
  const keyB = partsB.map(([x, y]) => `${x}:${y}`).join(",");
  if (keyA !== keyB) {
    diffs.push({
      label: "Partitions",
      a: formatPartitionsDisplay(partsA),
      b: formatPartitionsDisplay(partsB),
    });
  }

  return diffs;
}

/** Format the unsigned magnitude of a numeric delta without signed-zero artifacts. */
export function formatDeltaMagnitude(absDiff: number): string {
  if (!Number.isFinite(absDiff) || absDiff < 0.001) return "0";
  if (Number.isInteger(absDiff)) return String(absDiff);
  if (absDiff < 0.05) {
    return Number(absDiff.toFixed(2)).toString();
  }
  return Number(absDiff.toFixed(1)).toString();
}

function formatSignedDelta(a: number, b: number, unit: string): string {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(b - a)) {
    return "—";
  }
  const diff = b - a;
  const magnitude = formatDeltaMagnitude(Math.abs(diff));
  if (Math.abs(diff) < 0.001 || magnitude === "0") {
    return `0${unit}`;
  }
  const sign = diff > 0 ? "+" : "-";
  return `${sign}${magnitude}${unit}`;
}

function formatBooleanDeltaText(a: number, b: number): string {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return "—";
  const boolA = a >= 1 ? 1 : 0;
  const boolB = b >= 1 ? 1 : 0;
  if (boolA === boolB) return "Same";
  return boolB === 1 ? "No → Yes" : "Yes → No";
}

/** Compute snapshot error rate percentage (0-100, 1 decimal), or null when operands are non-finite. */
export function computeErrorRatePct(snapshot: RunSnapshot): number | null {
  const total = snapshot.metrics.totalRequests;
  const errors = snapshot.metrics.errorCount;
  if (!Number.isFinite(total) || !Number.isFinite(errors)) return null;
  if (total <= 0) return 0;
  return Math.round((errors / total) * 1000) / 10;
}

/** Compute snapshot success rate percentage (0-100, 1 decimal), or null when operands are non-finite. */
export function computeSuccessRatePct(snapshot: RunSnapshot): number | null {
  const total = snapshot.metrics.totalRequests;
  const ok = snapshot.metrics.successCount;
  if (!Number.isFinite(total) || !Number.isFinite(ok)) return null;
  if (total <= 0) return 0;
  return Math.round((ok / total) * 1000) / 10;
}

/** Format a side-by-side comparison of two run snapshots as GitHub-flavored Markdown. */
export function formatComparisonMarkdown(
  baseline: RunSnapshot,
  current: RunSnapshot,
  metadata?: PatternMetadata,
): string {
  const patternTitle = sanitizeInlineText(
    metadata?.displayName || current.patternName || baseline.patternName || "Simulation",
  );
  const seedA = baseline.scenario.seed ?? "auto";
  const seedB = current.scenario.seed ?? "auto";

  const lines: string[] = [
    `# ${patternTitle} — Scenario Comparison`,
    "",
    `- **Baseline (A):** ${sanitizeInlineText(baseline.label)} (seed: ${seedA})`,
    `- **Current (B):** ${sanitizeInlineText(current.label)} (seed: ${seedB})`,
  ];

  const configDiffs = diffScenarioConfigs(
    baseline.scenario,
    current.scenario,
    metadata,
  );
  if (configDiffs.length > 0) {
    lines.push(
      "",
      "## Configuration Diff",
      "",
      "| Setting | Baseline (A) | Current (B) |",
      "| --- | --- | --- |",
    );
    for (const diff of configDiffs) {
      lines.push(
        `| ${escapeMarkdownCell(diff.label)} | ${escapeMarkdownCell(diff.a)} | ${escapeMarkdownCell(diff.b)} |`,
      );
    }
  }

  const p50AFinite = Number.isFinite(baseline.metrics.p50LatencyMs);
  const p50BFinite = Number.isFinite(current.metrics.p50LatencyMs);
  const p50A = p50AFinite ? Math.round(baseline.metrics.p50LatencyMs) : Number.NaN;
  const p50B = p50BFinite ? Math.round(current.metrics.p50LatencyMs) : Number.NaN;

  const p99AFinite = Number.isFinite(baseline.metrics.p99LatencyMs);
  const p99BFinite = Number.isFinite(current.metrics.p99LatencyMs);
  const p99A = p99AFinite ? Math.round(baseline.metrics.p99LatencyMs) : Number.NaN;
  const p99B = p99BFinite ? Math.round(current.metrics.p99LatencyMs) : Number.NaN;

  const errA = computeErrorRatePct(baseline);
  const errB = computeErrorRatePct(current);

  const rpsA = baseline.metrics.throughputRps;
  const rpsB = current.metrics.throughputRps;

  const okA = baseline.metrics.successCount;
  const okB = current.metrics.successCount;
  const totA = baseline.metrics.totalRequests;
  const totB = current.metrics.totalRequests;
  const okAFinite = Number.isFinite(okA) && Number.isFinite(totA);
  const okBFinite = Number.isFinite(okB) && Number.isFinite(totB);
  let okDelta = "—";
  if (okAFinite && okBFinite) {
    if (totA === totB) {
      okDelta = formatSignedDelta(okA, okB, "");
    } else {
      const rateA = computeSuccessRatePct(baseline);
      const rateB = computeSuccessRatePct(current);
      okDelta =
        rateA !== null && rateB !== null
          ? formatSignedDelta(rateA, rateB, " pp")
          : "—";
    }
  }

  lines.push(
    "",
    "## Metrics",
    "",
    "| Metric | Baseline (A) | Current (B) | Delta |",
    "| --- | ---: | ---: | ---: |",
    `| p50 Latency | ${p50AFinite ? `${p50A}ms` : "—"} | ${p50BFinite ? `${p50B}ms` : "—"} | ${formatSignedDelta(p50A, p50B, "ms")} |`,
    `| p99 Latency | ${p99AFinite ? `${p99A}ms` : "—"} | ${p99BFinite ? `${p99B}ms` : "—"} | ${formatSignedDelta(p99A, p99B, "ms")} |`,
    `| Error Rate | ${errA !== null ? `${errA.toFixed(1)}%` : "—"} | ${errB !== null ? `${errB.toFixed(1)}%` : "—"} | ${errA !== null && errB !== null ? formatSignedDelta(errA, errB, "%") : "—"} |`,
    `| Throughput | ${Number.isFinite(rpsA) ? `${formatMetricNumber(rpsA)} rps` : "—"} | ${Number.isFinite(rpsB) ? `${formatMetricNumber(rpsB)} rps` : "—"} | ${formatSignedDelta(rpsA, rpsB, " rps")} |`,
    `| Succeeded / Total | ${okAFinite ? `${okA}/${totA}` : "—"} | ${okBFinite ? `${okB}/${totB}` : "—"} | ${okDelta} |`,
  );

  const customKeys = sortCustomMetricKeys([
    ...Object.keys(baseline.customMetrics),
    ...Object.keys(current.customMetrics),
  ]);
  for (const key of customKeys) {
    const aEntry = Object.hasOwn(baseline.customMetrics, key)
      ? baseline.customMetrics[key]
      : undefined;
    const bEntry = Object.hasOwn(current.customMetrics, key)
      ? current.customMetrics[key]
      : undefined;
    const unit = bEntry?.unit ?? aEntry?.unit ?? "";
    const isRatio = unit === "ratio";
    const isMs = unit === "ms";
    const isBoolean = unit === "boolean";
    let deltaCell = "—";
    if (aEntry && bEntry) {
      if (isBoolean) {
        deltaCell = formatBooleanDeltaText(aEntry.value, bEntry.value);
      } else {
        const aNum = Number.isFinite(aEntry.value)
          ? isRatio
            ? Math.round(aEntry.value * 100)
            : isMs
              ? Math.round(aEntry.value)
              : aEntry.value
          : Number.NaN;
        const bNum = Number.isFinite(bEntry.value)
          ? isRatio
            ? Math.round(bEntry.value * 100)
            : isMs
              ? Math.round(bEntry.value)
              : bEntry.value
          : Number.NaN;
        deltaCell = formatSignedDelta(
          aNum,
          bNum,
          isRatio ? "%" : isMs ? "ms" : "",
        );
      }
    }

    lines.push(
      `| ${escapeMarkdownCell(formatCustomMetricLabel(key))} | ${aEntry ? formatCustomMetricValue(aEntry) : "—"} | ${bEntry ? formatCustomMetricValue(bEntry) : "—"} | ${deltaCell} |`,
    );
  }

  return lines.join("\n");
}

/** Format a side-by-side comparison of two run snapshots as pretty-printed JSON. */
export function formatComparisonJson(
  baseline: RunSnapshot,
  current: RunSnapshot,
): string {
  return JSON.stringify(
    {
      pattern: current.patternName || baseline.patternName,
      baseline,
      current,
    },
    null,
    2,
  );
}
