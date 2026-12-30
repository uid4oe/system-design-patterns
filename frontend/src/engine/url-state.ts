import type {
  PatternMetadata,
  PatternParamValue,
  PlaybackSpeed,
  ScenarioConfig,
} from "../types.ts";
import type { SuggestedScenarioPreset } from "../data/pattern-types.ts";
import { getSuggestedScenarios } from "../data/pattern-presets.ts";
import {
  FRONTEND_SCENARIO_BOUNDS,
  buildValidPartitionEdgeKeys,
  canonicalizePartitions,
  clamp,
  clampInt,
  roundDecimal,
  snapToStep,
} from "./scenario-utils.ts";

export type AppView = "lab" | "overview";
export type WorkbenchTab = "simulate" | "compare" | "evals";

export interface UrlSyncNavState {
  view: AppView;
  pattern: string;
}

export interface UrlSyncInput {
  popstateSeq: number;
  lastHandledPopstateSeq: number;
  prevNav: UrlSyncNavState;
  currentNav: UrlSyncNavState;
  currentUrl: string;
  nextUrl: string;
}

export type UrlSyncAction = "skip-popstate" | "none" | "pushState" | "replaceState";

export interface UrlSyncDecision {
  action: UrlSyncAction;
  nextHandledPopstateSeq: number;
  nextPrevNav: UrlSyncNavState;
}

/**
 * Resolve how the URL-sync effect should update browser history.
 * Tracking a monotonic `popstateSeq` counter ensures even a no-op `popstate`
 * (one that decodes to identical React state) runs the effect and resets cleanly,
 * so the subsequent user navigation still calls `pushState`.
 */
export function resolveUrlSyncAction(input: UrlSyncInput): UrlSyncDecision {
  const nextPrevNav: UrlSyncNavState = {
    view: input.currentNav.view,
    pattern: input.currentNav.pattern,
  };

  if (input.popstateSeq !== input.lastHandledPopstateSeq) {
    return {
      action: "skip-popstate",
      nextHandledPopstateSeq: input.popstateSeq,
      nextPrevNav,
    };
  }

  if (input.nextUrl === input.currentUrl) {
    return {
      action: "none",
      nextHandledPopstateSeq: input.lastHandledPopstateSeq,
      nextPrevNav,
    };
  }

  const navChanged =
    input.prevNav.view !== input.currentNav.view ||
    input.prevNav.pattern !== input.currentNav.pattern;

  return {
    action: navChanged ? "pushState" : "replaceState",
    nextHandledPopstateSeq: input.lastHandledPopstateSeq,
    nextPrevNav,
  };
}

export interface UrlAppState {
  view: AppView;
  pattern: string;
  tab: WorkbenchTab;
  presetId: string | null;
  config: ScenarioConfig | null;
  speed: PlaybackSpeed;
  autorun: boolean;
  step?: number;
}

export const DEFAULT_PATTERN = "saga";
export const DEFAULT_REQUEST_COUNT = 12;
export const DEFAULT_RPS = 6;
export const DEFAULT_SEED = 42;
export const MAX_URL_SEARCH_LENGTH = 8192;
export const MAX_URL_STEP = 50_000;

const MAX_PARTITION_TOKENS = 64;
const FORBIDDEN_URL_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const VALID_SPEEDS = new Map<string, PlaybackSpeed>([
  ["0.5", 0.5],
  ["1", 1],
  ["2", 2],
  ["4", 4],
  ["instant", "instant"],
]);

function partitionsKey(partitions: readonly [string, string][]): string {
  return partitions.map(([a, b]) => `${a}:${b}`).join(",");
}

export function buildDefaultScenarioConfig(
  metadata: PatternMetadata | undefined,
): ScenarioConfig {
  const params: Record<string, PatternParamValue> = {};
  if (metadata) {
    for (const def of metadata.params) {
      params[def.key] = def.defaultValue;
    }
  }
  return {
    requestCount: DEFAULT_REQUEST_COUNT,
    requestsPerSecond: DEFAULT_RPS,
    concurrency: metadata?.defaultConcurrency ?? 1,
    seed: DEFAULT_SEED,
    ...(Object.keys(params).length > 0 ? { patternParams: params } : {}),
  };
}

export function scenarioFromPreset(
  preset: SuggestedScenarioPreset,
  metadata: PatternMetadata | undefined,
): ScenarioConfig {
  const base = buildDefaultScenarioConfig(metadata);
  const mergedParams: Record<string, PatternParamValue> = {
    ...(base.patternParams ?? {}),
    ...(preset.patternParams ?? {}),
  };

  let failureInjection: ScenarioConfig["failureInjection"] | undefined;
  if (preset.failureInjection) {
    const allNodeIds = new Set((metadata?.nodes ?? []).map((n) => n.id));
    const validEdgeKeys = buildValidPartitionEdgeKeys(metadata);
    const canonicalParts = metadata
      ? canonicalizePartitions(preset.failureInjection.partitions, allNodeIds, validEdgeKeys)
      : preset.failureInjection.partitions;
    const hasFail =
      preset.failureInjection.nodeFailures &&
      Object.keys(preset.failureInjection.nodeFailures).length > 0;
    const hasLat =
      preset.failureInjection.networkLatency &&
      Object.keys(preset.failureInjection.networkLatency).length > 0;
    const hasParts = Boolean(canonicalParts && canonicalParts.length > 0);
    if (hasFail || hasLat || hasParts) {
      failureInjection = {
        ...(hasFail ? { nodeFailures: { ...preset.failureInjection.nodeFailures } } : {}),
        ...(hasLat ? { networkLatency: { ...preset.failureInjection.networkLatency } } : {}),
        ...(hasParts ? { partitions: canonicalParts } : {}),
      };
    }
  }

  return {
    requestCount: preset.requestCount,
    requestsPerSecond: preset.requestsPerSecond,
    concurrency: preset.concurrency ?? metadata?.defaultConcurrency ?? 1,
    seed: preset.seed ?? DEFAULT_SEED,
    ...(Object.keys(mergedParams).length > 0 ? { patternParams: mergedParams } : {}),
    ...(failureInjection ? { failureInjection } : {}),
  };
}

function defaultPresetsForPattern(pattern: string): readonly SuggestedScenarioPreset[] | undefined {
  return getSuggestedScenarios(pattern);
}

/**
 * Encode application view, selected pattern, workbench tab, playback speed,
 * guided preset, and any custom config/fault overrides into a compact URL query string.
 * Omits defaults for clean shareable links.
 */
export function encodeUrlState(
  state: UrlAppState,
  metadata?: PatternMetadata,
  preset?: SuggestedScenarioPreset,
): string {
  const params = new URLSearchParams();

  if (state.view === "overview") {
    params.set("view", "overview");
    if (state.pattern && state.pattern !== DEFAULT_PATTERN) {
      params.set("pattern", state.pattern);
    }
    const qs = params.toString();
    return qs ? `?${qs}` : "";
  }

  const hasNonDefaultLabState =
    state.pattern !== DEFAULT_PATTERN ||
    state.tab !== "simulate" ||
    Boolean(state.presetId) ||
    state.speed !== 1 ||
    state.autorun ||
    state.step !== undefined;

  if (hasNonDefaultLabState && state.pattern) {
    params.set("pattern", state.pattern);
  }

  if (state.tab !== "simulate") {
    params.set("tab", state.tab);
  }

  if (state.presetId) {
    params.set("preset", state.presetId);
  }

  if (state.speed !== 1) {
    params.set("speed", String(state.speed));
  }

  if (state.config) {
    const base = preset
      ? scenarioFromPreset(preset, metadata)
      : buildDefaultScenarioConfig(metadata);

    const req = clampInt(
      state.config.requestCount,
      FRONTEND_SCENARIO_BOUNDS.requestCount.min,
      FRONTEND_SCENARIO_BOUNDS.requestCount.max,
      base.requestCount,
    );
    if (req !== base.requestCount) {
      params.set("req", String(req));
    }

    const rps = clampInt(
      state.config.requestsPerSecond,
      FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.min,
      FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.max,
      base.requestsPerSecond,
    );
    if (rps !== base.requestsPerSecond) {
      params.set("rps", String(rps));
    }

    const baseConc = base.concurrency ?? metadata?.defaultConcurrency ?? 1;
    const conc = clampInt(
      state.config.concurrency ?? baseConc,
      FRONTEND_SCENARIO_BOUNDS.concurrency.min,
      FRONTEND_SCENARIO_BOUNDS.concurrency.max,
      baseConc,
    );
    if (conc !== baseConc) {
      params.set("c", String(conc));
    }

    const baseSeed = base.seed ?? DEFAULT_SEED;
    const seed = clampInt(
      state.config.seed ?? baseSeed,
      FRONTEND_SCENARIO_BOUNDS.seed.min,
      FRONTEND_SCENARIO_BOUNDS.seed.max,
      baseSeed,
    );
    if (seed !== baseSeed) {
      params.set("seed", String(seed));
    }

    if (metadata) {
      const baseParams = base.patternParams ?? {};
      const curParams = state.config.patternParams ?? {};
      for (const def of metadata.params) {
        const rawCur = curParams[def.key] ?? def.defaultValue;
        const baseVal = baseParams[def.key] ?? def.defaultValue;
        if (def.type === "number") {
          const min = def.min ?? -Infinity;
          const max = def.max ?? Infinity;
          const fallbackNum = typeof baseVal === "number" && Number.isFinite(baseVal)
            ? baseVal
            : Number(def.defaultValue);
          const safeNum =
            typeof rawCur === "number" && Number.isFinite(rawCur)
              ? snapToStep(rawCur, min, max, def.step)
              : fallbackNum;
          const safeBase =
            typeof baseVal === "number" && Number.isFinite(baseVal)
              ? snapToStep(baseVal, min, max, def.step)
              : fallbackNum;
          if (safeNum !== safeBase) {
            params.set(`p.${def.key}`, String(safeNum));
          }
        } else if (rawCur !== baseVal) {
          if (def.type === "boolean") {
            params.set(`p.${def.key}`, rawCur ? "1" : "0");
          } else {
            params.set(`p.${def.key}`, String(rawCur));
          }
        }
      }

      const injectableIds = new Set(
        metadata.nodes.filter((n) => n.injectable !== false).map((n) => n.id),
      );
      const allNodeIds = new Set(metadata.nodes.map((n) => n.id));
      const validEdgeKeys = buildValidPartitionEdgeKeys(metadata);

      const baseFail = base.failureInjection?.nodeFailures ?? {};
      const curFail = state.config.failureInjection?.nodeFailures ?? {};
      const failNodes = new Set([...Object.keys(baseFail), ...Object.keys(curFail)]);
      for (const nodeId of Array.from(failNodes).sort()) {
        if (!injectableIds.has(nodeId)) continue;
        const curRate = roundDecimal(clamp(curFail[nodeId] ?? 0, 0, 1, 0), 2);
        const baseRate = roundDecimal(clamp(baseFail[nodeId] ?? 0, 0, 1, 0), 2);
        if (curRate !== baseRate) {
          params.set(`fail.${nodeId}`, String(curRate));
        }
      }

      const baseLat = base.failureInjection?.networkLatency ?? {};
      const curLat = state.config.failureInjection?.networkLatency ?? {};
      const latNodes = new Set([...Object.keys(baseLat), ...Object.keys(curLat)]);
      for (const nodeId of Array.from(latNodes).sort()) {
        if (!injectableIds.has(nodeId)) continue;
        const curMs = clampInt(
          curLat[nodeId] ?? 0,
          FRONTEND_SCENARIO_BOUNDS.latencyMs.min,
          FRONTEND_SCENARIO_BOUNDS.latencyMs.max,
          0,
        );
        const baseMs = clampInt(
          baseLat[nodeId] ?? 0,
          FRONTEND_SCENARIO_BOUNDS.latencyMs.min,
          FRONTEND_SCENARIO_BOUNDS.latencyMs.max,
          0,
        );
        if (curMs !== baseMs) {
          params.set(`lat.${nodeId}`, String(curMs));
        }
      }

      const baseParts = canonicalizePartitions(
        base.failureInjection?.partitions,
        allNodeIds,
        validEdgeKeys,
      );
      const curParts = canonicalizePartitions(
        state.config.failureInjection?.partitions,
        allNodeIds,
        validEdgeKeys,
      );
      const basePartKey = partitionsKey(baseParts);
      const curPartKey = partitionsKey(curParts);
      if (curPartKey !== basePartKey) {
        params.set("part", curParts.length > 0 ? curPartKey : "none");
      }
    }
  }

  if (state.autorun) {
    params.set("autorun", "1");
  }

  if (state.step !== undefined && Number.isFinite(state.step)) {
    params.set("step", String(clampInt(state.step, 0, MAX_URL_STEP, 0)));
  }

  // If query has config overrides on the default pattern, keep `pattern` explicit and first
  if (params.size > 0 && !params.has("pattern") && state.pattern) {
    const ordered = new URLSearchParams();
    ordered.set("pattern", state.pattern);
    for (const [k, v] of params.entries()) {
      ordered.set(k, v);
    }
    return `?${ordered.toString()}`;
  }

  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

/**
 * Strictly parse, allowlist, and clamp URL search parameters into a safe UrlAppState.
 */
export function decodeUrlState(
  search: string,
  validPatterns: readonly string[],
  getMetadata: (name: string) => PatternMetadata | undefined,
  getPresets: (name: string) => readonly SuggestedScenarioPreset[] | undefined = defaultPresetsForPattern,
): UrlAppState {
  const validSet = new Set(validPatterns);
  const fallbackPattern = validPatterns.includes(DEFAULT_PATTERN)
    ? DEFAULT_PATTERN
    : (validPatterns[0] ?? DEFAULT_PATTERN);

  if (search.length > MAX_URL_SEARCH_LENGTH) {
    return {
      view: "lab",
      pattern: fallbackPattern,
      tab: "simulate",
      presetId: null,
      config: null,
      speed: 1,
      autorun: false,
    };
  }

  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);

  const rawView = params.get("view");
  const view: AppView = rawView === "overview" ? "overview" : "lab";

  const rawPattern = params.get("pattern");
  const pattern = rawPattern && validSet.has(rawPattern) ? rawPattern : fallbackPattern;
  const metadata = getMetadata(pattern);

  const rawTab = params.get("tab");
  const tab: WorkbenchTab =
    rawTab === "compare" || rawTab === "evals" ? rawTab : "simulate";

  const rawSpeed = params.get("speed");
  const speed: PlaybackSpeed = (rawSpeed ? VALID_SPEEDS.get(rawSpeed) : undefined) ?? 1;

  const rawAutorun = params.get("autorun");
  const autorun = rawAutorun === "1" || rawAutorun === "true";

  const rawStep = params.get("step");
  let step: number | undefined;
  if (rawStep !== null && rawStep.trim() !== "") {
    const parsedStep = Number(rawStep);
    if (Number.isFinite(parsedStep)) {
      step = clampInt(parsedStep, 0, MAX_URL_STEP, 0);
    }
  }

  // Resolve preset if valid for this pattern
  const rawPreset = params.get("preset");
  const patternPresets = getPresets(pattern) ?? [];
  const matchedPreset = rawPreset
    ? patternPresets.find((s) => s.id === rawPreset)
    : undefined;
  const presetId = matchedPreset ? matchedPreset.id : null;

  // Start from preset or pattern defaults, tracking whether any explicit config param appeared
  const baseConfig = matchedPreset
    ? scenarioFromPreset(matchedPreset, metadata)
    : buildDefaultScenarioConfig(metadata);

  let hasExplicitConfig = Boolean(matchedPreset);

  const nextParams: Record<string, PatternParamValue> = {
    ...(baseConfig.patternParams ?? {}),
  };
  const nextFailures: Record<string, number> = {
    ...(baseConfig.failureInjection?.nodeFailures ?? {}),
  };
  const nextLatency: Record<string, number> = {
    ...(baseConfig.failureInjection?.networkLatency ?? {}),
  };

  const allNodeIds = new Set((metadata?.nodes ?? []).map((n) => n.id));
  const validEdgeKeys = buildValidPartitionEdgeKeys(metadata);
  const injectableIds = new Set(
    (metadata?.nodes ?? []).filter((n) => n.injectable !== false).map((n) => n.id),
  );
  let nextPartitions = canonicalizePartitions(
    baseConfig.failureInjection?.partitions,
    allNodeIds,
    validEdgeKeys,
  );

  let requestCount = baseConfig.requestCount;
  let requestsPerSecond = baseConfig.requestsPerSecond;
  let concurrency = baseConfig.concurrency ?? metadata?.defaultConcurrency ?? 1;
  let seed = baseConfig.seed ?? DEFAULT_SEED;

  const rawReq = params.get("req");
  if (rawReq !== null && rawReq.trim() !== "") {
    const parsed = Number(rawReq);
    if (Number.isFinite(parsed)) {
      requestCount = clampInt(
        parsed,
        FRONTEND_SCENARIO_BOUNDS.requestCount.min,
        FRONTEND_SCENARIO_BOUNDS.requestCount.max,
      );
      hasExplicitConfig = true;
    }
  }

  const rawRps = params.get("rps");
  if (rawRps !== null && rawRps.trim() !== "") {
    const parsed = Number(rawRps);
    if (Number.isFinite(parsed)) {
      requestsPerSecond = clampInt(
        parsed,
        FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.min,
        FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.max,
      );
      hasExplicitConfig = true;
    }
  }

  const rawConc = params.get("c");
  if (rawConc !== null && rawConc.trim() !== "") {
    const parsed = Number(rawConc);
    if (Number.isFinite(parsed)) {
      concurrency = clampInt(
        parsed,
        FRONTEND_SCENARIO_BOUNDS.concurrency.min,
        FRONTEND_SCENARIO_BOUNDS.concurrency.max,
      );
      hasExplicitConfig = true;
    }
  }

  const rawSeed = params.get("seed");
  if (rawSeed !== null && rawSeed.trim() !== "") {
    const parsed = Number(rawSeed);
    if (Number.isFinite(parsed)) {
      seed = clampInt(
        parsed,
        FRONTEND_SCENARIO_BOUNDS.seed.min,
        FRONTEND_SCENARIO_BOUNDS.seed.max,
      );
      hasExplicitConfig = true;
    }
  }

  if (metadata) {
    const paramDefs = new Map(metadata.params.map((d) => [d.key, d]));
    const seenPrefixedKeys = new Set<string>();

    for (const [key, rawVal] of params.entries()) {
      if (key.startsWith("p.")) {
        if (seenPrefixedKeys.has(key)) continue;
        seenPrefixedKeys.add(key);
        const paramKey = key.slice(2);
        if (FORBIDDEN_URL_KEYS.has(paramKey)) continue;
        const def = paramDefs.get(paramKey);
        if (!def) continue;

        if (def.type === "number") {
          if (rawVal.trim() === "") continue;
          const parsed = Number(rawVal);
          if (!Number.isFinite(parsed)) continue;
          const min = def.min ?? -Infinity;
          const max = def.max ?? Infinity;
          nextParams[paramKey] = snapToStep(parsed, min, max, def.step);
          hasExplicitConfig = true;
        } else if (def.type === "boolean") {
          if (rawVal === "true" || rawVal === "1") {
            nextParams[paramKey] = true;
            hasExplicitConfig = true;
          } else if (rawVal === "false" || rawVal === "0") {
            nextParams[paramKey] = false;
            hasExplicitConfig = true;
          }
        } else if (def.type === "select") {
          const allowed = new Set((def.options ?? []).map((o) => o.value));
          if (allowed.has(rawVal)) {
            nextParams[paramKey] = rawVal;
            hasExplicitConfig = true;
          }
        }
      } else if (key.startsWith("fail.")) {
        if (seenPrefixedKeys.has(key)) continue;
        seenPrefixedKeys.add(key);
        const nodeId = key.slice(5);
        if (
          FORBIDDEN_URL_KEYS.has(nodeId) ||
          !injectableIds.has(nodeId) ||
          rawVal.trim() === ""
        ) {
          continue;
        }
        const parsed = Number(rawVal);
        if (!Number.isFinite(parsed)) continue;
        const clamped = roundDecimal(clamp(parsed, 0, 1), 2);
        if (clamped > 0) {
          nextFailures[nodeId] = clamped;
        } else {
          delete nextFailures[nodeId];
        }
        hasExplicitConfig = true;
      } else if (key.startsWith("lat.")) {
        if (seenPrefixedKeys.has(key)) continue;
        seenPrefixedKeys.add(key);
        const nodeId = key.slice(4);
        if (
          FORBIDDEN_URL_KEYS.has(nodeId) ||
          !injectableIds.has(nodeId) ||
          rawVal.trim() === ""
        ) {
          continue;
        }
        const parsed = Number(rawVal);
        if (!Number.isFinite(parsed)) continue;
        const clamped = clampInt(
          parsed,
          FRONTEND_SCENARIO_BOUNDS.latencyMs.min,
          FRONTEND_SCENARIO_BOUNDS.latencyMs.max,
        );
        if (clamped > 0) {
          nextLatency[nodeId] = clamped;
        } else {
          delete nextLatency[nodeId];
        }
        hasExplicitConfig = true;
      }
    }

    const rawPart = params.get("part");
    if (rawPart !== null && rawPart.trim() !== "") {
      if (rawPart.trim().toLowerCase() === "none") {
        nextPartitions = [];
        hasExplicitConfig = true;
      } else {
        const parsedPairs: string[][] = rawPart
          .split(",", MAX_PARTITION_TOKENS)
          .map((token) => token.split(":").map((s) => s.trim()))
          .filter(
            (pair) =>
              pair.length === 2 &&
              !FORBIDDEN_URL_KEYS.has(pair[0] ?? "") &&
              !FORBIDDEN_URL_KEYS.has(pair[1] ?? ""),
          );
        const canonical = canonicalizePartitions(parsedPairs, allNodeIds, validEdgeKeys);
        if (canonical.length > 0) {
          nextPartitions = canonical;
          hasExplicitConfig = true;
        }
      }
    }
  }

  let config: ScenarioConfig | null = null;
  if (hasExplicitConfig) {
    const cleanFail: Record<string, number> = {};
    for (const [k, v] of Object.entries(nextFailures)) {
      if (v > 0) cleanFail[k] = v;
    }
    const cleanLat: Record<string, number> = {};
    for (const [k, v] of Object.entries(nextLatency)) {
      if (v > 0) cleanLat[k] = v;
    }

    const hasFaults =
      Object.keys(cleanFail).length > 0 ||
      Object.keys(cleanLat).length > 0 ||
      nextPartitions.length > 0;

    config = {
      requestCount,
      requestsPerSecond,
      concurrency,
      seed,
      ...(Object.keys(nextParams).length > 0 ? { patternParams: nextParams } : {}),
      ...(hasFaults
        ? {
            failureInjection: {
              ...(Object.keys(cleanFail).length > 0 ? { nodeFailures: cleanFail } : {}),
              ...(Object.keys(cleanLat).length > 0 ? { networkLatency: cleanLat } : {}),
              ...(nextPartitions.length > 0 ? { partitions: nextPartitions } : {}),
            },
          }
        : {}),
    };
  }

  return {
    view,
    pattern,
    tab,
    presetId,
    config,
    speed,
    autorun,
    ...(step !== undefined ? { step } : {}),
  };
}
