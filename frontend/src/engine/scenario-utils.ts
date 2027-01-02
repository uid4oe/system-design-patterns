import type { PatternMetadata, PatternParamValue } from "../types.ts";

export const FRONTEND_SCENARIO_BOUNDS = {
  requestCount: { min: 1, max: 500 },
  requestsPerSecond: { min: 1, max: 200 },
  concurrency: { min: 1, max: 20 },
  seed: { min: 0, max: 999999 },
  latencyMs: { min: 0, max: 2000 },
} as const;

export type ScenarioBadgeTone = "neutral" | "danger" | "amber" | "accent";

export const SCENARIO_BADGE_TONE_CLASSES: Record<ScenarioBadgeTone, string> = {
  neutral:
    "bg-[var(--color-surface-pill)] text-[var(--color-text-secondary)] border-[var(--color-border-strong)]",
  danger:
    "bg-red-50 text-red-800 border-red-200/90 dark:bg-red-950/65 dark:text-red-200 dark:border-red-500/35",
  amber:
    "bg-amber-50 text-amber-900 border-amber-200/90 dark:bg-amber-950/65 dark:text-amber-200 dark:border-amber-500/35",
  accent:
    "bg-blue-50 text-blue-800 border-blue-200/90 dark:bg-blue-950/65 dark:text-blue-200 dark:border-blue-500/35",
};

const SINGULAR_UNIT_MAP: Record<string, string> = {
  probes: "probe",
  failures: "failure",
  slots: "slot",
  tokens: "token",
  "tokens/s": "token/s",
  nodes: "node",
  links: "link",
  faults: "fault",
};

export function clamp(
  value: number,
  min: number,
  max: number,
  fallback = min,
): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function clampInt(
  value: number,
  min: number,
  max: number,
  fallback = min,
): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.round(Math.min(max, Math.max(min, value)));
}

export function parseClampedInt(
  raw: string | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.round(Math.min(max, Math.max(min, parsed)));
}

export function roundDecimal(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function snapToStep(
  value: number,
  min: number,
  max: number,
  step?: number,
): number {
  const clamped = clamp(value, min, max, min);
  if (!step || !Number.isFinite(step) || step <= 0) {
    return roundDecimal(clamped, 4);
  }
  const origin = Number.isFinite(min) ? min : 0;
  const snapped = origin + Math.round((clamped - origin) / step) * step;
  return roundDecimal(clamp(snapped, min, max, min), 4);
}

export function buildDefaultPatternParams(
  metadata: PatternMetadata | undefined,
): Record<string, PatternParamValue> {
  const defaults: Record<string, PatternParamValue> = {};
  if (!metadata) return defaults;
  for (const param of metadata.params) {
    defaults[param.key] = param.defaultValue;
  }
  return defaults;
}

export function sanitizePatternParams(
  rawParams: Record<string, PatternParamValue> | undefined,
  metadata: PatternMetadata | undefined,
): Record<string, PatternParamValue> {
  const sanitized = buildDefaultPatternParams(metadata);
  if (!metadata || !rawParams) return sanitized;

  for (const def of metadata.params) {
    const raw = rawParams[def.key];
    if (raw === undefined) continue;

    if (def.type === "select") {
      const allowed = new Set((def.options ?? []).map((opt) => opt.value));
      if (typeof raw === "string" && allowed.has(raw)) {
        sanitized[def.key] = raw;
      }
      continue;
    }

    if (def.type === "boolean") {
      if (typeof raw === "boolean") {
        sanitized[def.key] = raw;
      } else if (raw === "true") {
        sanitized[def.key] = true;
      } else if (raw === "false") {
        sanitized[def.key] = false;
      }
      continue;
    }

    if (typeof raw === "boolean") continue;
    const parsed =
      typeof raw === "number"
        ? raw
        : typeof raw === "string" && raw.trim() !== ""
          ? Number(raw)
          : Number.NaN;
    if (!Number.isFinite(parsed)) continue;
    const min = def.min ?? -Infinity;
    const max = def.max ?? Infinity;
    sanitized[def.key] = snapToStep(parsed, min, max, def.step);
  }

  return sanitized;
}

/**
 * Build canonical `"a:b"` keys for all partitionable node-to-node links defined in `metadata.edges`.
 */
export function buildValidPartitionEdgeKeys(
  metadata: PatternMetadata | undefined,
): Set<string> | undefined {
  if (!metadata) return undefined;
  const nodeIds = new Set(metadata.nodes.map((n) => n.id));
  const edgeKeys = new Set<string>();
  for (const edge of metadata.edges) {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to) || edge.from === edge.to) {
      continue;
    }
    const [a, b] = edge.from < edge.to ? [edge.from, edge.to] : [edge.to, edge.from];
    edgeKeys.add(`${a}:${b}`);
  }
  return edgeKeys;
}

/**
 * Canonicalize, optionally validate, deduplicate, and sort network partition pairs.
 * Each pair is stored as `[a, b]` with `a < b`. When `validNodeIds` or `validEdgeKeys`
 * are supplied, pairs outside those sets are discarded.
 */
export function canonicalizePartitions(
  partitions: readonly (readonly string[])[] | undefined,
  validNodeIds?: ReadonlySet<string>,
  validEdgeKeys?: ReadonlySet<string>,
): [string, string][] {
  if (!partitions || partitions.length === 0) return [];
  const seen = new Set<string>();
  const out: [string, string][] = [];

  for (const pair of partitions) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const rawA = pair[0]?.trim();
    const rawB = pair[1]?.trim();
    if (!rawA || !rawB || rawA === rawB) continue;
    if (validNodeIds && (!validNodeIds.has(rawA) || !validNodeIds.has(rawB))) {
      continue;
    }
    const [a, b] = rawA < rawB ? [rawA, rawB] : [rawB, rawA];
    const key = `${a}:${b}`;
    if (validEdgeKeys && !validEdgeKeys.has(key)) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([a, b]);
  }

  out.sort((p1, p2) => `${p1[0]}:${p1[1]}`.localeCompare(`${p2[0]}:${p2[1]}`));
  return out;
}

export function normalizeFailureRate(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.round(Math.min(1, raw) * 10000) / 10000;
}

export function normalizeLatencyMs(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.round(raw);
}

export function normalizeRateRecord(
  record: Record<string, number> | undefined,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!record) return out;
  for (const [key, value] of Object.entries(record)) {
    const normalized = normalizeFailureRate(value);
    if (normalized > 0) {
      out[key] = normalized;
    }
  }
  return out;
}

export function normalizeLatencyRecord(
  record: Record<string, number> | undefined,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!record) return out;
  for (const [key, value] of Object.entries(record)) {
    const normalized = normalizeLatencyMs(value);
    if (normalized > 0) {
      out[key] = normalized;
    }
  }
  return out;
}

export function paramValuesEqual(
  a: PatternParamValue | undefined,
  b: PatternParamValue | undefined,
): boolean {
  if (typeof a === "number" && typeof b === "number") {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return Math.abs(a - b) < 1e-6;
  }
  return a === b;
}

export function pluralizeUnit(count: number, unit: string): string {
  const trimmed = unit.trim();
  if (!trimmed) return "";
  if (count !== 1) return trimmed;
  return SINGULAR_UNIT_MAP[trimmed.toLowerCase()] ?? trimmed;
}

export function formatScenarioParamBadge(
  paramKey: string,
  value: PatternParamValue,
  metadata?: PatternMetadata,
): string {
  const def = metadata?.params.find((p) => p.key === paramKey);
  if (!def) {
    return `${paramKey}: ${String(value)}`;
  }

  if (def.type === "select") {
    const matched = def.options?.find((opt) => opt.value === String(value));
    return `${def.label}: ${matched ? matched.label : String(value)}`;
  }

  if (def.type === "boolean") {
    return `${def.label}: ${value ? "On" : "Off"}`;
  }

  const numVal = typeof value === "number" ? value : Number(value);
  const unit =
    def.unit && Number.isFinite(numVal) ? pluralizeUnit(numVal, def.unit) : "";
  return unit ? `${def.label}: ${numVal} ${unit}` : `${def.label}: ${String(value)}`;
}
