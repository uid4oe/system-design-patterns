import type {
  PatternMetadata,
  PatternParamValue,
  ScenarioConfig,
  SimulationEvent,
} from "../types.ts";
import type { SuggestedScenarioPreset } from "../data/pattern-types.ts";
import { formatMetricNumber } from "./playback.ts";
import {
  buildValidPartitionEdgeKeys,
  canonicalizePartitions,
  normalizeLatencyRecord,
  normalizeRateRecord,
  paramValuesEqual,
} from "./scenario-utils.ts";
import { DEFAULT_SEED, scenarioFromPreset } from "./url-state.ts";

export interface ShortcutTargetLike {
  id?: string;
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => unknown;
}

export type ShortcutEventTarget =
  | EventTarget
  | ShortcutTargetLike
  | null
  | undefined;

export interface SimulateShortcutContext {
  appView: string;
  workbenchTab: string;
  mobileView: string;
  isDesktop: boolean;
}

const NON_EDITABLE_INPUT_TYPES = new Set([
  "range",
  "button",
  "submit",
  "reset",
  "checkbox",
  "radio",
]);

const SPACE_BLOCKING_INPUT_TYPES = new Set([
  "button",
  "submit",
  "reset",
  "checkbox",
  "radio",
]);

const SPACE_BLOCKING_ROLES = new Set([
  "button",
  "tab",
  "switch",
  "slider",
  "checkbox",
  "radio",
]);

const ARROW_BLOCKING_ROLES = new Set([
  "tab",
  "slider",
  "radiogroup",
  "radio",
]);

const FORM_CONTROL_TAGS = new Set(["INPUT", "SELECT", "TEXTAREA"]);

function asTargetLike(target: ShortcutEventTarget): ShortcutTargetLike | null {
  if (!target || typeof target !== "object") return null;
  return target as ShortcutTargetLike;
}

function getTagName(el: ShortcutTargetLike): string {
  return typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
}

function getInputType(el: ShortcutTargetLike): string {
  if (typeof el.type === "string" && el.type.length > 0) {
    return el.type.toLowerCase();
  }
  const attr =
    typeof el.getAttribute === "function" ? el.getAttribute("type") : null;
  return typeof attr === "string" && attr.length > 0
    ? attr.toLowerCase()
    : "text";
}

function getRole(el: ShortcutTargetLike): string {
  const attr =
    typeof el.getAttribute === "function" ? el.getAttribute("role") : null;
  return typeof attr === "string" ? attr.toLowerCase() : "";
}

function getElementId(el: ShortcutTargetLike): string {
  if (typeof el.id === "string" && el.id.length > 0) {
    return el.id;
  }
  const attr =
    typeof el.getAttribute === "function" ? el.getAttribute("id") : null;
  return typeof attr === "string" ? attr : "";
}

function hasClosest(el: ShortcutTargetLike, selector: string): boolean {
  return typeof el.closest === "function" && Boolean(el.closest(selector));
}

/** True iff the target is an `<input type="range">` scrubber/slider element. */
export function isRangeInput(target: ShortcutEventTarget): boolean {
  const el = asTargetLike(target);
  if (!el) return false;
  return getTagName(el) === "INPUT" && getInputType(el) === "range";
}

/** True iff the target is the timeline playback scrubber range input. */
export function isTimelineScrubber(target: ShortcutEventTarget): boolean {
  const el = asTargetLike(target);
  if (!el || !isRangeInput(el)) return false;
  if (getElementId(el) === "timeline-scrubber") return true;
  return (
    typeof el.getAttribute === "function" &&
    el.getAttribute("data-timeline-scrubber") === "true"
  );
}

/**
 * True for text-entry / selection form controls and contenteditable regions
 * where keyboard shortcuts must never intercept user typing.
 */
export function isEditableElement(target: ShortcutEventTarget): boolean {
  const el = asTargetLike(target);
  if (!el) return false;
  if (el.isContentEditable === true) return true;
  if (el.isContentEditable !== false && typeof el.getAttribute === "function") {
    const attr = el.getAttribute("contenteditable");
    if (
      attr !== null &&
      (attr === "" ||
        attr.toLowerCase() === "true" ||
        attr.toLowerCase() === "plaintext-only")
    ) {
      return true;
    }
  }
  const tag = getTagName(el);
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    return !NON_EDITABLE_INPUT_TYPES.has(getInputType(el));
  }
  return false;
}

/**
 * True when the target is a non-empty searchbox whose own Escape handler
 * clears the query and should take precedence over global overlay dismissal.
 */
export function isNonEmptySearchInput(target: ShortcutEventTarget): boolean {
  const el = asTargetLike(target);
  if (!el || getTagName(el) !== "INPUT") return false;
  const isSearch = getInputType(el) === "search" || getRole(el) === "searchbox";
  if (!isSearch) return false;
  const value = (el as { value?: unknown }).value;
  return typeof value === "string" && value.length > 0;
}

/**
 * True when single-key character shortcuts (`1`-`7`, `r`, `o`, `?`) must be
 * suppressed because focus rests inside an editable element or a `<form>` control.
 */
export function blocksSingleKeyShortcut(target: ShortcutEventTarget): boolean {
  const el = asTargetLike(target);
  if (!el) return false;
  if (isEditableElement(el)) return true;

  if (hasClosest(el, "form")) {
    const tag = getTagName(el);
    if (FORM_CONTROL_TAGS.has(tag) || getRole(el) === "switch") {
      return true;
    }
  }

  return false;
}

/**
 * True when pressing Space on `target` should invoke the control's native
 * behavior rather than toggling simulation play/pause.
 * Exempts only the timeline playback scrubber (`#timeline-scrubber`).
 */
export function blocksSpaceShortcut(target: ShortcutEventTarget): boolean {
  const el = asTargetLike(target);
  if (!el) return false;
  if (isEditableElement(el)) return true;

  if (isRangeInput(el)) {
    return !isTimelineScrubber(el);
  }

  const tag = getTagName(el);
  if (tag === "BUTTON" || tag === "A") return true;
  if (tag === "INPUT" && SPACE_BLOCKING_INPUT_TYPES.has(getInputType(el))) {
    return true;
  }

  if (SPACE_BLOCKING_ROLES.has(getRole(el))) return true;

  return (
    hasClosest(el, "[data-chart-interactive='true']") ||
    hasClosest(el, ".react-flow")
  );
}

/**
 * True when pressing Left/Right arrow keys on `target` should remain local to
 * the focused widget instead of stepping the simulation timeline.
 * Explicitly returns false for plain `<button>` controls outside arrow-nav groups.
 */
export function blocksArrowStepShortcut(target: ShortcutEventTarget): boolean {
  const el = asTargetLike(target);
  if (!el) return false;
  if (isEditableElement(el) || isRangeInput(el)) return true;

  if (ARROW_BLOCKING_ROLES.has(getRole(el))) return true;
  if (
    typeof el.getAttribute === "function" &&
    el.getAttribute("data-arrow-nav") === "true"
  ) {
    return true;
  }

  return (
    hasClosest(el, "[role='tablist']") ||
    hasClosest(el, "[role='radiogroup']") ||
    hasClosest(el, "[data-arrow-nav='true']") ||
    hasClosest(el, "[data-chart-interactive='true']") ||
    hasClosest(el, ".react-flow")
  );
}

/** True when global simulation playback shortcuts should be active for the current view. */
export function canHandleSimulateShortcut(ctx: SimulateShortcutContext): boolean {
  return (
    ctx.appView === "lab" &&
    ctx.workbenchTab === "simulate" &&
    (ctx.isDesktop || ctx.mobileView === "lab")
  );
}

/**
 * Resolve the next focused index for roving-tabindex keyboard navigation
 * (ArrowLeft/ArrowRight, optional ArrowUp/ArrowDown, Home, End) with wrap-around.
 */
export function resolveRovingIndex(
  key: string,
  currentIndex: number,
  length: number,
  vertical = false,
): number | null {
  if (!Number.isFinite(length) || length <= 0 || !Number.isFinite(currentIndex)) {
    return null;
  }
  const size = Math.trunc(length);
  if (size <= 0) return null;
  const idx = ((Math.trunc(currentIndex) % size) + size) % size;

  if (key === "ArrowRight" || (vertical && key === "ArrowDown")) {
    return (idx + 1) % size;
  }
  if (key === "ArrowLeft" || (vertical && key === "ArrowUp")) {
    return (idx - 1 + size) % size;
  }
  if (key === "Home") {
    return 0;
  }
  if (key === "End") {
    return size - 1;
  }
  return null;
}

function recordsEqual(
  a: Record<string, number>,
  b: Record<string, number>,
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/**
 * Determine whether a scenario configuration semantically matches a guided preset
 * after normalizing defaults, non-zero faults, positive latencies, and partitions.
 */
export function configMatchesPreset(
  config: ScenarioConfig,
  preset: SuggestedScenarioPreset,
  metadata: PatternMetadata | undefined,
): boolean {
  const expected = scenarioFromPreset(preset, metadata);

  if (config.requestCount !== expected.requestCount) return false;
  if (config.requestsPerSecond !== expected.requestsPerSecond) return false;

  const defaultConcurrency = metadata?.defaultConcurrency ?? 1;
  if (
    (config.concurrency ?? defaultConcurrency) !==
    (expected.concurrency ?? defaultConcurrency)
  ) {
    return false;
  }

  if ((config.seed ?? DEFAULT_SEED) !== (expected.seed ?? DEFAULT_SEED)) {
    return false;
  }

  const paramDefaults = new Map<string, PatternParamValue>(
    (metadata?.params ?? []).map((def) => [def.key, def.defaultValue]),
  );
  const paramKeys = new Set<string>([
    ...paramDefaults.keys(),
    ...Object.keys(config.patternParams ?? {}),
    ...Object.keys(expected.patternParams ?? {}),
  ]);
  for (const key of paramKeys) {
    const valA = config.patternParams?.[key] ?? paramDefaults.get(key);
    const valB = expected.patternParams?.[key] ?? paramDefaults.get(key);
    if (!paramValuesEqual(valA, valB)) return false;
  }

  const failuresA = normalizeRateRecord(config.failureInjection?.nodeFailures);
  const failuresB = normalizeRateRecord(expected.failureInjection?.nodeFailures);
  if (!recordsEqual(failuresA, failuresB)) return false;

  const latencyA = normalizeLatencyRecord(config.failureInjection?.networkLatency);
  const latencyB = normalizeLatencyRecord(expected.failureInjection?.networkLatency);
  if (!recordsEqual(latencyA, latencyB)) return false;

  let partsA: [string, string][];
  let partsB: [string, string][];
  if (metadata) {
    const allNodeIds = new Set(metadata.nodes.map((n) => n.id));
    const validEdgeKeys = buildValidPartitionEdgeKeys(metadata);
    partsA = canonicalizePartitions(
      config.failureInjection?.partitions,
      allNodeIds,
      validEdgeKeys,
    );
    partsB = canonicalizePartitions(
      expected.failureInjection?.partitions,
      allNodeIds,
      validEdgeKeys,
    );
  } else {
    partsA = canonicalizePartitions(config.failureInjection?.partitions);
    partsB = canonicalizePartitions(expected.failureInjection?.partitions);
  }

  if (partsA.length !== partsB.length) return false;
  for (let i = 0; i < partsA.length; i++) {
    const pairA = partsA[i];
    const pairB = partsB[i];
    if (!pairA || !pairB || pairA[0] !== pairB[0] || pairA[1] !== pairB[1]) {
      return false;
    }
  }

  return true;
}

/** Return a concise human-readable summary string for a timeline event. */
export function summarizeTimelineEvent(
  event: SimulationEvent | undefined,
): string {
  if (!event) return "Ready";
  switch (event.type) {
    case "node_start":
      return `${event.node} started (${event.state ?? event.role})`;
    case "request_flow":
      return `${event.from} -> ${event.to} [${event.requestId}]${event.label ? ` (${event.label})` : ""}`;
    case "processing":
      return `${event.node}: ${event.detail} [${event.requestId}]`;
    case "node_state_change":
      return `${event.node}: ${event.from} -> ${event.to}`;
    case "node_end":
      return `${event.node} finished (${event.metrics.requestsHandled} req, ${event.metrics.errorsCount} err)`;
    case "metric":
      return `${event.name}: ${formatMetricNumber(event.value)}${event.unit ? ` ${event.unit}` : ""}`;
    case "error":
      return `${event.node}: ${event.message}`;
    case "done":
      return "Simulation complete";
    default:
      return "Event";
  }
}
