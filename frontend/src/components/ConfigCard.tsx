import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
} from "react";
import type {
  PatternMetadata,
  PatternParamValue,
  ScenarioConfig,
} from "../types.ts";
import {
  FRONTEND_SCENARIO_BOUNDS,
  buildValidPartitionEdgeKeys,
  canonicalizePartitions,
  clamp,
  parseClampedInt,
  pluralizeUnit,
  sanitizePatternParams,
} from "../engine/scenario-utils.ts";
import {
  DEFAULT_REQUEST_COUNT,
  DEFAULT_RPS,
  DEFAULT_SEED,
  buildDefaultScenarioConfig,
} from "../engine/url-state.ts";
import { usePrefersReducedMotion } from "../hooks/usePrefersReducedMotion.ts";
import {
  isEditableElement,
  isNonEmptySearchInput,
} from "../engine/shortcuts.ts";
import {
  ChevronDownIcon,
  ChevronRightIcon,
} from "./UiIcons.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";

const FaultInjectionDrawer = lazy(() =>
  import("./FaultInjectionDrawer.tsx").then((m) => ({
    default: m.FaultInjectionDrawer,
  })),
);

interface ConfigCardProps {
  /** True only while computing simulation output (disables inputs/Run) */
  isComputing: boolean;
  /** True while computing OR playing timeline (switches Reset → Stop) */
  isRunning: boolean;
  /** True when a simulation run exists to reset (defaults to true for backward compatibility) */
  hasRun?: boolean;
  metadata: PatternMetadata | undefined;
  /** Initial config preserved across tab/view switches */
  initialConfig: ScenarioConfig | null;
  /** External scenario applied when user clicks a preset, loads eval, or hydrates URL */
  presetConfig: ScenarioConfig | null;
  presetVersion: number;
  onRun: (config: ScenarioConfig) => void;
  onReset: () => void;
  onResetDefaults?: () => void;
  onConfigChange?: (config: ScenarioConfig) => void;
}

function getInjectableNodeIds(metadata: PatternMetadata | undefined): Set<string> {
  return new Set(
    (metadata?.nodes ?? [])
      .filter((node) => node.injectable !== false)
      .map((node) => node.id),
  );
}

function failureInjectionsEqual(
  a: ScenarioConfig["failureInjection"],
  b: ScenarioConfig["failureInjection"],
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;

  const failA = a.nodeFailures ?? {};
  const failB = b.nodeFailures ?? {};
  const failKeys = Object.keys(failA);
  if (failKeys.length !== Object.keys(failB).length) return false;
  for (const key of failKeys) {
    if (failA[key] !== failB[key]) return false;
  }

  const latA = a.networkLatency ?? {};
  const latB = b.networkLatency ?? {};
  const latKeys = Object.keys(latA);
  if (latKeys.length !== Object.keys(latB).length) return false;
  for (const key of latKeys) {
    if (latA[key] !== latB[key]) return false;
  }

  const partsA = a.partitions ?? [];
  const partsB = b.partitions ?? [];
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

export interface FormState {
  requestCount: string;
  requestsPerSecond: string;
  concurrency: string;
  seed: string;
  patternParams: Record<string, PatternParamValue>;
  nodeFailures: Record<string, string>;
  networkLatency: Record<string, string>;
  partitions: [string, string][];
}

export function deriveFormState(
  metadata: PatternMetadata | undefined,
  source: ScenarioConfig | null,
): FormState {
  const defaultConc = metadata?.defaultConcurrency ?? 1;
  const mergedParams = sanitizePatternParams(source?.patternParams, metadata);

  if (!source) {
    return {
      requestCount: String(DEFAULT_REQUEST_COUNT),
      requestsPerSecond: String(DEFAULT_RPS),
      concurrency: String(defaultConc),
      seed: String(DEFAULT_SEED),
      patternParams: mergedParams,
      nodeFailures: {},
      networkLatency: {},
      partitions: [],
    };
  }

  const injectableIds = getInjectableNodeIds(metadata);

  const nextFailures: Record<string, string> = {};
  if (source.failureInjection?.nodeFailures) {
    for (const [node, rate] of Object.entries(source.failureInjection.nodeFailures)) {
      if (!injectableIds.has(node)) continue;
      if (Number.isFinite(rate) && rate > 0) {
        const pct = Math.round(clamp(rate, 0, 1, 0) * 100);
        if (pct > 0) {
          nextFailures[node] = String(pct);
        }
      }
    }
  }

  const nextLatency: Record<string, string> = {};
  if (source.failureInjection?.networkLatency) {
    for (const [node, ms] of Object.entries(source.failureInjection.networkLatency)) {
      if (!injectableIds.has(node)) continue;
      if (Number.isFinite(ms) && ms > 0) {
        const clampedMs = Math.round(
          clamp(
            ms,
            FRONTEND_SCENARIO_BOUNDS.latencyMs.min,
            FRONTEND_SCENARIO_BOUNDS.latencyMs.max,
            0,
          ),
        );
        if (clampedMs > 0) {
          nextLatency[node] = String(clampedMs);
        }
      }
    }
  }

  const allNodeIds = new Set((metadata?.nodes ?? []).map((n) => n.id));
  const validEdgeKeys = buildValidPartitionEdgeKeys(metadata);
  const nextPartitions = canonicalizePartitions(
    source.failureInjection?.partitions,
    allNodeIds,
    validEdgeKeys,
  );

  return {
    requestCount: String(
      Math.round(
        clamp(
          source.requestCount,
          FRONTEND_SCENARIO_BOUNDS.requestCount.min,
          FRONTEND_SCENARIO_BOUNDS.requestCount.max,
          DEFAULT_REQUEST_COUNT,
        ),
      ),
    ),
    requestsPerSecond: String(
      Math.round(
        clamp(
          source.requestsPerSecond,
          FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.min,
          FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.max,
          DEFAULT_RPS,
        ),
      ),
    ),
    concurrency: String(
      Math.round(
        clamp(
          source.concurrency ?? defaultConc,
          FRONTEND_SCENARIO_BOUNDS.concurrency.min,
          FRONTEND_SCENARIO_BOUNDS.concurrency.max,
          defaultConc,
        ),
      ),
    ),
    seed: String(
      Math.round(
        clamp(
          source.seed ?? DEFAULT_SEED,
          FRONTEND_SCENARIO_BOUNDS.seed.min,
          FRONTEND_SCENARIO_BOUNDS.seed.max,
          DEFAULT_SEED,
        ),
      ),
    ),
    patternParams: mergedParams,
    nodeFailures: nextFailures,
    networkLatency: nextLatency,
    partitions: nextPartitions,
  };
}

export function buildScenarioFromForm(
  form: FormState,
  metadata: PatternMetadata | undefined,
): ScenarioConfig {
  const defaultConc = metadata?.defaultConcurrency ?? 1;
  const validReqCount = parseClampedInt(
    form.requestCount,
    FRONTEND_SCENARIO_BOUNDS.requestCount.min,
    FRONTEND_SCENARIO_BOUNDS.requestCount.max,
    DEFAULT_REQUEST_COUNT,
  );
  const validRps = parseClampedInt(
    form.requestsPerSecond,
    FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.min,
    FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.max,
    DEFAULT_RPS,
  );
  const validConcurrency = parseClampedInt(
    form.concurrency,
    FRONTEND_SCENARIO_BOUNDS.concurrency.min,
    FRONTEND_SCENARIO_BOUNDS.concurrency.max,
    defaultConc,
  );
  const validSeed = parseClampedInt(
    form.seed,
    FRONTEND_SCENARIO_BOUNDS.seed.min,
    FRONTEND_SCENARIO_BOUNDS.seed.max,
    DEFAULT_SEED,
  );

  const cleanParams = sanitizePatternParams(form.patternParams, metadata);
  const injectableIds = getInjectableNodeIds(metadata);

  const cleanFailures: Record<string, number> = {};
  for (const [node, rawPct] of Object.entries(form.nodeFailures)) {
    if (!injectableIds.has(node)) continue;
    const clampedPct = parseClampedInt(rawPct, 0, 100, 0);
    if (clampedPct > 0) {
      cleanFailures[node] = clampedPct / 100;
    }
  }

  const cleanLatency: Record<string, number> = {};
  for (const [node, rawMs] of Object.entries(form.networkLatency)) {
    if (!injectableIds.has(node)) continue;
    const clampedMs = parseClampedInt(
      rawMs,
      FRONTEND_SCENARIO_BOUNDS.latencyMs.min,
      FRONTEND_SCENARIO_BOUNDS.latencyMs.max,
      0,
    );
    if (clampedMs > 0) {
      cleanLatency[node] = clampedMs;
    }
  }

  const allNodeIds = new Set((metadata?.nodes ?? []).map((n) => n.id));
  const validEdgeKeys = buildValidPartitionEdgeKeys(metadata);
  const cleanPartitions = canonicalizePartitions(
    form.partitions,
    allNodeIds,
    validEdgeKeys,
  );

  const hasFaults =
    Object.keys(cleanFailures).length > 0 ||
    Object.keys(cleanLatency).length > 0 ||
    cleanPartitions.length > 0;

  return {
    requestCount: validReqCount,
    requestsPerSecond: validRps,
    concurrency: validConcurrency,
    seed: validSeed,
    ...(Object.keys(cleanParams).length > 0 ? { patternParams: cleanParams } : {}),
    ...(hasFaults
      ? {
          failureInjection: {
            ...(Object.keys(cleanFailures).length > 0
              ? { nodeFailures: cleanFailures }
              : {}),
            ...(Object.keys(cleanLatency).length > 0
              ? { networkLatency: cleanLatency }
              : {}),
            ...(cleanPartitions.length > 0 ? { partitions: cleanPartitions } : {}),
          },
        }
      : {}),
  };
}

export function isScenarioModifiedFromDefaults(
  current: ScenarioConfig,
  metadata: PatternMetadata | undefined,
): boolean {
  const defaults = buildDefaultScenarioConfig(metadata);
  const normalized = buildScenarioFromForm(deriveFormState(metadata, current), metadata);
  const defaultConc = metadata?.defaultConcurrency ?? 1;

  if (
    normalized.requestCount !== defaults.requestCount ||
    normalized.requestsPerSecond !== defaults.requestsPerSecond ||
    (normalized.concurrency ?? defaultConc) !== (defaults.concurrency ?? defaultConc) ||
    (normalized.seed ?? DEFAULT_SEED) !== (defaults.seed ?? DEFAULT_SEED)
  ) {
    return true;
  }

  if (metadata) {
    for (const def of metadata.params) {
      const curVal = normalized.patternParams?.[def.key] ?? def.defaultValue;
      const defaultVal = defaults.patternParams?.[def.key] ?? def.defaultValue;
      if (curVal !== defaultVal) {
        return true;
      }
    }
  }

  const fi = normalized.failureInjection;
  if (
    fi &&
    (Object.keys(fi.nodeFailures ?? {}).length > 0 ||
      Object.keys(fi.networkLatency ?? {}).length > 0 ||
      (fi.partitions?.length ?? 0) > 0)
  ) {
    return true;
  }

  return false;
}

interface AccessibleHintProps {
  id: string;
  label: string;
  text: string;
  positionClass?: string;
  anchorToParent?: boolean;
}

function AccessibleHint({
  id,
  label,
  text,
  positionClass = "left-1/2 -translate-x-1/2 sm:left-0 sm:translate-x-0",
  anchorToParent = false,
}: AccessibleHintProps) {
  const containerRef = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const isOpen = (pinned || hovered || focused) && !dismissed;

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      const activeEl = event.target instanceof Node ? event.target : document.activeElement;
      const focusInSelf = Boolean(containerRef.current?.contains(activeEl));
      const activeOverlay =
        activeEl instanceof Element
          ? activeEl.closest('[data-dismissible-overlay="true"]')
          : null;
      if (!focusInSelf && (activeOverlay || isNonEmptySearchInput(activeEl))) return;
      event.preventDefault();
      event.stopPropagation();
      setPinned(false);
      setDismissed(true);
    };
    const onPointerDown = (event: PointerEvent) => {
      const container = containerRef.current;
      if (container && event.target instanceof Node && !container.contains(event.target)) {
        setPinned(false);
        setHovered(false);
        setFocused(false);
        setDismissed(false);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [isOpen]);

  return (
    <span
      ref={containerRef}
      data-dismissible-overlay={isOpen ? "true" : undefined}
      data-overlay-layer={isOpen ? "tooltip" : undefined}
      className={`${anchorToParent ? "" : "relative "}inline-flex items-center`}
      onMouseEnter={() => {
        setDismissed(false);
        setHovered(true);
      }}
      onMouseLeave={() => {
        setHovered(false);
        setDismissed(false);
      }}
    >
      <button
        type="button"
        aria-label={`About ${label}`}
        aria-describedby={id}
        onClick={() => {
          if (isOpen && (pinned || (focused && !hovered))) {
            setPinned(false);
            setHovered(false);
            setDismissed(true);
          } else {
            setPinned(true);
            setDismissed(false);
          }
        }}
        onFocus={() => {
          setDismissed(false);
          setFocused(true);
        }}
        onBlur={(event) => {
          setFocused(false);
          setDismissed(false);
          if (event.relatedTarget) {
            setPinned(false);
          }
        }}
        onKeyDown={(event) => {
          if (
            isOpen &&
            event.key === "Escape" &&
            !event.defaultPrevented &&
            !document.querySelector('[role="dialog"]')
          ) {
            event.preventDefault();
            event.stopPropagation();
            setPinned(false);
            setDismissed(true);
          }
        }}
        className="group min-h-11 min-w-11 -mb-1 lg:mb-0 lg:min-h-6 lg:min-w-6 lg:-m-1 inline-flex items-end pb-1 lg:items-center lg:pb-0 justify-center rounded-full focus-visible:outline-none"
      >
        <span className="inline-flex h-4 w-4 lg:h-3.5 lg:w-3.5 items-center justify-center rounded-full border border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] text-[10px] lg:text-[9.5px] font-bold text-[var(--color-text-tertiary)] group-hover:border-[var(--color-accent)] group-hover:text-[var(--color-accent)] group-focus-visible:border-[var(--color-accent)] group-focus-visible:text-[var(--color-accent)] group-focus-visible:ring-2 group-focus-visible:ring-[var(--color-accent)] transition-colors">
          ?
        </span>
      </button>
      <span
        id={id}
        role="tooltip"
        className={`absolute bottom-full ${positionClass} z-40 pb-1.5 transition-opacity ${
          isOpen
            ? "visible opacity-100 pointer-events-auto"
            : "invisible opacity-0 pointer-events-none"
        }`}
      >
        <span className="block w-max max-w-[min(220px,calc(100vw-2rem))] rounded-lg bg-zinc-900 dark:bg-zinc-100 px-2.5 py-1.5 text-[10.5px] font-normal normal-case tracking-normal leading-snug text-white dark:text-zinc-950 shadow-md">
          {text}
        </span>
      </span>
    </span>
  );
}

export const ConfigCard = memo(function ConfigCard({
  isComputing,
  isRunning,
  hasRun = true,
  metadata,
  initialConfig,
  presetConfig,
  presetVersion,
  onRun,
  onReset,
  onResetDefaults,
  onConfigChange,
}: ConfigCardProps) {
  const baseId = useId();
  const reducedMotion = usePrefersReducedMotion();
  const [form, setForm] = useState<FormState>(() =>
    deriveFormState(metadata, initialConfig ?? presetConfig),
  );
  const [faultDrawerOpen, setFaultDrawerOpen] = useState(false);
  const [isDesktopPopover, setIsDesktopPopover] = useState<boolean>(() =>
    typeof window === "undefined" || typeof window.matchMedia !== "function"
      ? true
      : window.matchMedia("(min-width: 1024px)").matches,
  );
  const [clampAnnouncement, setClampAnnouncement] = useState("");

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => setIsDesktopPopover(mq.matches);
    sync();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", sync);
      return () => mq.removeEventListener("change", sync);
    }
    mq.addListener(sync);
    return () => mq.removeListener(sync);
  }, []);

  const drawerContainerRef = useRef<HTMLDivElement>(null);
  const faultToggleRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<FormState>(form);
  formRef.current = form;
  const prevPatternRef = useRef<string | undefined>(metadata?.name);
  const prevPresetVersionRef = useRef<number>(presetVersion);
  const lastEmittedFormRef = useRef<FormState>(form);
  const lastFailureInjectionRef = useRef<ScenarioConfig["failureInjection"]>(
    (initialConfig ?? presetConfig)?.failureInjection,
  );

  const injectableNodes = useMemo(
    () => (metadata?.nodes ?? []).filter((n) => n.injectable !== false),
    [metadata],
  );

  const partitionableLinks = useMemo<[string, string][]>(() => {
    if (!metadata) return [];
    const nodeIds = new Set(metadata.nodes.map((n) => n.id));
    const validEdgeKeys = buildValidPartitionEdgeKeys(metadata);
    const pairs = metadata.edges
      .filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to))
      .map((e) => [e.from, e.to]);
    return canonicalizePartitions(pairs, nodeIds, validEdgeKeys);
  }, [metadata]);

  const defaultConc = metadata?.defaultConcurrency ?? 1;

  // Report live draft scenario changes upward for URL sync & Share button.
  // Skips the initial-mount no-op emission and preserves failureInjection object identity
  // across non-fault edits so TopologyView's flowEdges memo stays warm.
  const currentScenario = useMemo(
    () => buildScenarioFromForm(form, metadata),
    [form, metadata],
  );
  const onConfigChangeRef = useRef(onConfigChange);
  onConfigChangeRef.current = onConfigChange;

  const stabilizeFailureInjection = useCallback((scenario: ScenarioConfig): ScenarioConfig => {
    const prev = lastFailureInjectionRef.current;
    if (failureInjectionsEqual(scenario.failureInjection, prev)) {
      if (prev === scenario.failureInjection) {
        return scenario;
      }
      return prev ? { ...scenario, failureInjection: prev } : scenario;
    }
    lastFailureInjectionRef.current = scenario.failureInjection;
    return scenario;
  }, []);

  useEffect(() => {
    if (
      prevPatternRef.current !== metadata?.name ||
      prevPresetVersionRef.current !== presetVersion
    ) {
      return;
    }
    if (lastEmittedFormRef.current === form) {
      return;
    }
    lastEmittedFormRef.current = form;
    onConfigChangeRef.current?.(stabilizeFailureInjection(currentScenario));
  }, [form, currentScenario, metadata?.name, presetVersion, stabilizeFailureInjection]);

  // Unified hydration: handles pattern changes AND preset/URL updates without
  // wiping user draft edits on tab/view remounts.
  useEffect(() => {
    const patternChanged = prevPatternRef.current !== metadata?.name;
    const presetChanged = prevPresetVersionRef.current !== presetVersion;

    if (!patternChanged && !presetChanged) {
      return;
    }

    prevPatternRef.current = metadata?.name;
    prevPresetVersionRef.current = presetVersion;

    const hydratedForm = deriveFormState(metadata, presetConfig);
    const hydratedScenario = buildScenarioFromForm(hydratedForm, metadata);
    if (
      presetConfig?.failureInjection &&
      failureInjectionsEqual(
        hydratedScenario.failureInjection,
        presetConfig.failureInjection,
      )
    ) {
      lastFailureInjectionRef.current = presetConfig.failureInjection;
    } else if (patternChanged) {
      lastFailureInjectionRef.current = hydratedScenario.failureInjection;
    }
    if (patternChanged) {
      setFaultDrawerOpen(false);
    }
    lastEmittedFormRef.current = hydratedForm;
    setForm(hydratedForm);
  }, [metadata, presetConfig, presetVersion]);

  useEffect(() => {
    if (!faultDrawerOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      const isPopover =
        typeof window.matchMedia !== "function" ||
        window.matchMedia("(min-width: 1024px)").matches;
      const targetNode =
        event.target instanceof Node ? event.target : document.activeElement;
      const focusInDrawer = Boolean(drawerContainerRef.current?.contains(targetNode));
      const activeOverlay =
        targetNode instanceof Element
          ? targetNode.closest('[data-dismissible-overlay="true"]')
          : null;
      const hasOpenTooltip = Boolean(
        document.querySelector('[data-overlay-layer="tooltip"]'),
      );
      if (
        !focusInDrawer &&
        (!isPopover ||
          activeOverlay ||
          hasOpenTooltip ||
          isEditableElement(targetNode))
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setFaultDrawerOpen(false);
      faultToggleRef.current?.focus();
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (
        typeof window.matchMedia === "function" &&
        !window.matchMedia("(min-width: 1024px)").matches
      ) {
        return;
      }
      const container = drawerContainerRef.current;
      if (container && event.target instanceof Node && !container.contains(event.target)) {
        setFaultDrawerOpen(false);
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [faultDrawerOpen]);

  const activeFaultCount = useMemo(() => {
    const fi = currentScenario.failureInjection;
    if (!fi) return 0;
    return (
      Object.keys(fi.nodeFailures ?? {}).length +
      Object.keys(fi.networkLatency ?? {}).length +
      (fi.partitions?.length ?? 0)
    );
  }, [currentScenario]);

  const isModifiedFromDefaults = useMemo(
    () => Boolean(metadata) && isScenarioModifiedFromDefaults(currentScenario, metadata),
    [currentScenario, metadata],
  );

  const isResetDisabled = !isRunning && !hasRun;

  const handleParamChange = (key: string, value: PatternParamValue) => {
    setForm((prev) => ({
      ...prev,
      patternParams: { ...prev.patternParams, [key]: value },
    }));
  };

  const handleTogglePartition = useCallback((pair: [string, string]) => {
    const key = `${pair[0]}:${pair[1]}`;
    setForm((prev) => {
      const exists = prev.partitions.some(([a, b]) => `${a}:${b}` === key);
      const next = exists
        ? prev.partitions.filter(([a, b]) => `${a}:${b}` !== key)
        : [...prev.partitions, pair].sort((p1, p2) =>
            `${p1[0]}:${p1[1]}`.localeCompare(`${p2[0]}:${p2[1]}`),
          );
      return { ...prev, partitions: next };
    });
  }, []);

  const announceIfClamped = useCallback(
    (label: string, raw: string | undefined, clamped: number, min: number, max: number, unit = "") => {
      const trimmed = (raw ?? "").trim();
      if (trimmed.length === 0) return;
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
        setClampAnnouncement(
          `${label} adjusted to ${clamped}${unit} (valid range ${min}${unit} to ${max}${unit}).`,
        );
      }
    },
    [],
  );

  const handleNodeFailureChange = useCallback((nodeId: string, value: string) => {
    setClampAnnouncement("");
    setForm((prev) => ({
      ...prev,
      nodeFailures: {
        ...prev.nodeFailures,
        [nodeId]: value,
      },
    }));
  }, []);

  const handleNodeFailureBlur = useCallback(
    (nodeId: string) => {
      const raw = formRef.current.nodeFailures[nodeId];
      const clamped = parseClampedInt(raw, 0, 100, 0);
      announceIfClamped(`${nodeId} failure rate`, raw, clamped, 0, 100, "%");
      setForm((prev) => {
        const currentRaw = prev.nodeFailures[nodeId];
        const nextClamped = parseClampedInt(currentRaw, 0, 100, 0);
        if (nextClamped > 0) {
          const clampedStr = String(nextClamped);
          if (currentRaw === clampedStr) return prev;
          return {
            ...prev,
            nodeFailures: { ...prev.nodeFailures, [nodeId]: clampedStr },
          };
        }
        if (!(nodeId in prev.nodeFailures)) return prev;
        const next = { ...prev.nodeFailures };
        delete next[nodeId];
        return { ...prev, nodeFailures: next };
      });
    },
    [announceIfClamped],
  );

  const handleNetworkLatencyChange = useCallback((nodeId: string, value: string) => {
    setClampAnnouncement("");
    setForm((prev) => ({
      ...prev,
      networkLatency: {
        ...prev.networkLatency,
        [nodeId]: value,
      },
    }));
  }, []);

  const handleNetworkLatencyBlur = useCallback(
    (nodeId: string) => {
      const raw = formRef.current.networkLatency[nodeId];
      const clamped = parseClampedInt(
        raw,
        FRONTEND_SCENARIO_BOUNDS.latencyMs.min,
        FRONTEND_SCENARIO_BOUNDS.latencyMs.max,
        0,
      );
      announceIfClamped(
        `${nodeId} latency override`,
        raw,
        clamped,
        FRONTEND_SCENARIO_BOUNDS.latencyMs.min,
        FRONTEND_SCENARIO_BOUNDS.latencyMs.max,
        "ms",
      );
      setForm((prev) => {
        const currentRaw = prev.networkLatency[nodeId];
        const nextClamped = parseClampedInt(
          currentRaw,
          FRONTEND_SCENARIO_BOUNDS.latencyMs.min,
          FRONTEND_SCENARIO_BOUNDS.latencyMs.max,
          0,
        );
        if (nextClamped > 0) {
          const clampedStr = String(nextClamped);
          if (currentRaw === clampedStr) return prev;
          return {
            ...prev,
            networkLatency: { ...prev.networkLatency, [nodeId]: clampedStr },
          };
        }
        if (!(nodeId in prev.networkLatency)) return prev;
        const next = { ...prev.networkLatency };
        delete next[nodeId];
        return { ...prev, networkLatency: next };
      });
    },
    [announceIfClamped],
  );

  const handleRun = () => {
    const scenario = stabilizeFailureInjection(buildScenarioFromForm(form, metadata));
    setForm(deriveFormState(metadata, scenario));
    onRun(scenario);
  };

  const handleResetDefaults = () => {
    setForm(deriveFormState(metadata, null));
    onResetDefaults?.();
  };

  const handleRandomSeed = () => {
    setForm((prev) => ({
      ...prev,
      seed: String(Math.floor(Math.random() * 9000) + 100),
    }));
  };

  const handleClearFaults = useCallback(() => {
    setForm((prev) => ({
      ...prev,
      nodeFailures: {},
      networkLatency: {},
      partitions: [],
    }));
  }, []);

  const handleClearFaultsInline = useCallback(() => {
    handleClearFaults();
    faultToggleRef.current?.focus();
  }, [handleClearFaults]);

  const handleCloseFaultDrawer = useCallback(() => {
    setFaultDrawerOpen(false);
    faultToggleRef.current?.focus();
  }, []);

  const handleDrawerBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!faultDrawerOpen) return;
    if (
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function" ||
      !window.matchMedia("(min-width: 1024px)").matches
    ) {
      return;
    }
    if (
      typeof Node !== "undefined" &&
      event.relatedTarget instanceof Node &&
      !drawerContainerRef.current?.contains(event.relatedTarget)
    ) {
      setFaultDrawerOpen(false);
    }
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!isComputing && metadata) {
          handleRun();
        }
      }}
      className="relative px-3.5 py-2.5 lg:py-2 space-y-2.5 lg:space-y-2"
    >
      {/* Top row: Load & Determinism + Run/Reset actions */}
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {clampAnnouncement}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 items-end lg:flex gap-2 lg:gap-2.5 lg:flex-wrap">
        <div className="flex flex-col gap-0.5">
          <div className="min-h-[18px] sm:min-h-11 lg:min-h-[18px] flex items-end pb-1 lg:items-center lg:pb-0">
            <label
              htmlFor={`${baseId}-requests`}
              className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-tertiary)]"
            >
              Requests
            </label>
          </div>
          <input
            id={`${baseId}-requests`}
            type="number"
            min={FRONTEND_SCENARIO_BOUNDS.requestCount.min}
            max={FRONTEND_SCENARIO_BOUNDS.requestCount.max}
            value={form.requestCount}
            onChange={(e) => {
              setClampAnnouncement("");
              setForm((prev) => ({ ...prev, requestCount: e.target.value }));
            }}
            onBlur={(e) => {
              const raw = e.currentTarget.value;
              const clamped = parseClampedInt(
                raw,
                FRONTEND_SCENARIO_BOUNDS.requestCount.min,
                FRONTEND_SCENARIO_BOUNDS.requestCount.max,
                DEFAULT_REQUEST_COUNT,
              );
              announceIfClamped(
                "Requests",
                raw,
                clamped,
                FRONTEND_SCENARIO_BOUNDS.requestCount.min,
                FRONTEND_SCENARIO_BOUNDS.requestCount.max,
              );
              setForm((prev) => ({ ...prev, requestCount: String(clamped) }));
            }}
            disabled={isComputing}
            className="h-11 lg:h-7 w-full lg:w-15 bg-[var(--color-surface-tertiary)] text-[var(--color-text-primary)] px-2.5 lg:px-2 rounded-lg text-base lg:text-[11.5px] font-mono tabular-nums border border-[var(--color-border-control)] focus-visible:outline-none focus-visible:border-[var(--color-accent)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] transition-colors disabled:opacity-40"
          />
        </div>

        <div className="flex flex-col gap-0.5">
          <div className="min-h-[18px] sm:min-h-11 lg:min-h-[18px] flex items-end pb-1 lg:items-center lg:pb-0">
            <label
              htmlFor={`${baseId}-rps`}
              className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-tertiary)]"
            >
              RPS
            </label>
          </div>
          <input
            id={`${baseId}-rps`}
            type="number"
            min={FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.min}
            max={FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.max}
            value={form.requestsPerSecond}
            onChange={(e) => {
              setClampAnnouncement("");
              setForm((prev) => ({ ...prev, requestsPerSecond: e.target.value }));
            }}
            onBlur={(e) => {
              const raw = e.currentTarget.value;
              const clamped = parseClampedInt(
                raw,
                FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.min,
                FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.max,
                DEFAULT_RPS,
              );
              announceIfClamped(
                "RPS",
                raw,
                clamped,
                FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.min,
                FRONTEND_SCENARIO_BOUNDS.requestsPerSecond.max,
              );
              setForm((prev) => ({ ...prev, requestsPerSecond: String(clamped) }));
            }}
            disabled={isComputing}
            className="h-11 lg:h-7 w-full lg:w-14 bg-[var(--color-surface-tertiary)] text-[var(--color-text-primary)] px-2.5 lg:px-2 rounded-lg text-base lg:text-[11.5px] font-mono tabular-nums border border-[var(--color-border-control)] focus-visible:outline-none focus-visible:border-[var(--color-accent)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] transition-colors disabled:opacity-40"
          />
        </div>

        <div className="flex flex-col gap-0.5">
          <div className="relative min-h-11 lg:min-h-[18px] flex items-end pb-1 lg:items-center lg:pb-0 gap-1">
            <label
              htmlFor={`${baseId}-concurrency`}
              className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-tertiary)]"
            >
              Conc.
            </label>
            <AccessibleHint
              id={`${baseId}-conc-hint`}
              label="Concurrency"
              text="Maximum concurrent in-flight request workers driving the simulation alongside RPS arrival pacing."
              positionClass="left-0"
              anchorToParent
            />
          </div>
          <input
            id={`${baseId}-concurrency`}
            type="number"
            min={FRONTEND_SCENARIO_BOUNDS.concurrency.min}
            max={FRONTEND_SCENARIO_BOUNDS.concurrency.max}
            value={form.concurrency}
            aria-describedby={`${baseId}-conc-hint`}
            onChange={(e) => {
              setClampAnnouncement("");
              setForm((prev) => ({ ...prev, concurrency: e.target.value }));
            }}
            onBlur={(e) => {
              const raw = e.currentTarget.value;
              const clamped = parseClampedInt(
                raw,
                FRONTEND_SCENARIO_BOUNDS.concurrency.min,
                FRONTEND_SCENARIO_BOUNDS.concurrency.max,
                defaultConc,
              );
              announceIfClamped(
                "Concurrency",
                raw,
                clamped,
                FRONTEND_SCENARIO_BOUNDS.concurrency.min,
                FRONTEND_SCENARIO_BOUNDS.concurrency.max,
              );
              setForm((prev) => ({ ...prev, concurrency: String(clamped) }));
            }}
            disabled={isComputing}
            className="h-11 lg:h-7 w-full lg:w-14 bg-[var(--color-surface-tertiary)] text-[var(--color-text-primary)] px-2.5 lg:px-2 rounded-lg text-base lg:text-[11.5px] font-mono tabular-nums border border-[var(--color-border-control)] focus-visible:outline-none focus-visible:border-[var(--color-accent)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] transition-colors disabled:opacity-40"
          />
        </div>

        <div className="flex flex-col gap-0.5">
          <div className="min-h-11 lg:min-h-[18px] flex items-end pb-1 lg:items-center lg:pb-0">
            <label
              htmlFor={`${baseId}-seed`}
              className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-tertiary)]"
            >
              Seed
            </label>
          </div>
          <div className="flex items-center gap-1">
            <input
              id={`${baseId}-seed`}
              type="number"
              min={FRONTEND_SCENARIO_BOUNDS.seed.min}
              max={FRONTEND_SCENARIO_BOUNDS.seed.max}
              value={form.seed}
              onChange={(e) => {
                setClampAnnouncement("");
                setForm((prev) => ({ ...prev, seed: e.target.value }));
              }}
              onBlur={(e) => {
                const raw = e.currentTarget.value;
                const clamped = parseClampedInt(
                  raw,
                  FRONTEND_SCENARIO_BOUNDS.seed.min,
                  FRONTEND_SCENARIO_BOUNDS.seed.max,
                  DEFAULT_SEED,
                );
                announceIfClamped(
                  "Seed",
                  raw,
                  clamped,
                  FRONTEND_SCENARIO_BOUNDS.seed.min,
                  FRONTEND_SCENARIO_BOUNDS.seed.max,
                );
                setForm((prev) => ({ ...prev, seed: String(clamped) }));
              }}
              disabled={isComputing}
              className="h-11 lg:h-7 w-full min-w-0 lg:w-16 bg-[var(--color-surface-tertiary)] text-[var(--color-text-primary)] px-2.5 lg:px-2 rounded-lg text-base lg:text-[11.5px] font-mono tabular-nums border border-[var(--color-border-control)] focus-visible:outline-none focus-visible:border-[var(--color-accent)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] transition-colors disabled:opacity-40"
            />
            <button
              type="button"
              onClick={handleRandomSeed}
              disabled={isComputing}
              title="Randomize deterministic seed"
              aria-label="Randomize seed"
              className="h-11 w-11 lg:h-7 lg:w-7 shrink-0 inline-flex items-center justify-center rounded-lg border border-[var(--color-border-control)] bg-[var(--color-surface-tertiary)] text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] hover:border-[var(--color-accent)]/50 disabled:opacity-40 transition motion-safe:active:scale-[0.95]"
            >
              <svg className="h-4 w-4 lg:h-3.5 lg:w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99" />
              </svg>
            </button>
          </div>
        </div>

        <div className="col-span-2 sm:col-span-4 lg:col-span-1 flex items-center gap-1.5 lg:ml-auto lg:w-auto">
          <button
            type="submit"
            disabled={isComputing || !metadata}
            aria-label={isComputing ? "Running simulation" : "Run simulation"}
            className="sdp-primary-btn flex-1 lg:flex-initial min-h-11 lg:min-h-0 min-w-[80px] lg:min-w-[88px] inline-flex items-center justify-center rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-3.5 lg:px-3 py-2.5 lg:py-1.5 text-[13px] lg:text-[11.5px] font-semibold text-white hover:brightness-110 disabled:opacity-35 disabled:cursor-not-allowed transition motion-safe:active:scale-[0.98]"
          >
            {isComputing ? (
              <span className="flex items-center justify-center gap-1.5">
                {reducedMotion ? (
                  <span className="sdp-status-dot h-2 w-2 rounded-full bg-current opacity-90" aria-hidden="true" />
                ) : (
                  <span className="sdp-spinner h-3 w-3 rounded-full border-[1.5px] border-current/30 border-t-current animate-spin-slow" aria-hidden="true" />
                )}
                Running
              </span>
            ) : (
              "Run"
            )}
          </button>
          <button
            type="button"
            onClick={onReset}
            disabled={isResetDisabled}
            title={
              isRunning
                ? "Stop running simulation"
                : isResetDisabled
                  ? "No simulation run to reset"
                  : "Reset simulation timeline and metrics"
            }
            aria-label={isRunning ? "Stop simulation" : "Reset simulation"}
            className={`min-h-11 lg:min-h-0 rounded-xl px-3.5 lg:px-2.5 py-2.5 lg:py-1.5 text-[13px] lg:text-[11.5px] font-medium transition motion-safe:active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed ${
              isRunning
                ? "text-red-700 dark:text-red-300 bg-red-50/90 dark:bg-red-950/65 hover:bg-red-100/90 dark:hover:bg-red-950/90"
                : isResetDisabled
                  ? "text-[var(--color-text-tertiary)]"
                  : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)]"
            }`}
          >
            {isRunning ? "Stop" : "Reset"}
          </button>
          {isModifiedFromDefaults && !isComputing && (
            <button
              type="button"
              onClick={handleResetDefaults}
              title="Restore pattern default parameters and clear faults"
              aria-label="Defaults — restore default configuration"
              className="min-h-11 lg:min-h-0 shrink-0 rounded-xl border border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] px-3 lg:px-2.5 py-2.5 lg:py-1.5 text-[12.5px] lg:text-[11px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-strong)] transition motion-safe:active:scale-[0.98]"
            >
              Defaults
            </button>
          )}
        </div>
      </div>

      {/* Dynamic Pattern Parameters */}
      {metadata && metadata.params.length > 0 && (
        <div
          className={`pt-2 lg:pt-1.5 border-t border-[var(--color-border-light)] grid grid-cols-1 ${
            metadata.params.length === 2 ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-3"
          } gap-x-5 gap-y-2.5 lg:gap-y-1.5 items-start`}
        >
          {metadata.params.map((param, paramIndex) => {
            const inputId = `${baseId}-param-${param.key}`;
            const hintId = `${baseId}-hint-${param.key}`;
            const currentVal = form.patternParams[param.key] ?? param.defaultValue;
            // Align tooltip cleanly across 1-col (<sm), 2-col (sm / 2-param lg), and 3-col (lg) grids
            const isTwoColLg = metadata.params.length === 2;
            const colIn2 = paramIndex % 2;
            const colIn3 = paramIndex % 3;
            const smAlign = colIn2 === 1 ? "sm:left-auto sm:right-0" : "sm:left-0";
            const lgAlign = isTwoColLg
              ? colIn2 === 1
                ? "lg:left-auto lg:right-0 lg:translate-x-0"
                : "lg:left-0 lg:right-auto lg:translate-x-0"
              : colIn3 === 0
                ? "lg:left-0 lg:right-auto lg:translate-x-0"
                : colIn3 === 2
                  ? "lg:left-auto lg:right-0 lg:translate-x-0"
                  : "lg:left-1/2 lg:right-auto lg:-translate-x-1/2";
            const hintPositionClass = `left-0 ${smAlign} ${lgAlign}`;

            if (param.type === "select") {
              return (
                <div key={param.key} className="flex flex-col gap-0.5">
                  <div className="relative flex items-end pb-1 lg:items-center lg:pb-0 gap-1 min-h-11 lg:min-h-[18px]">
                    <label
                      htmlFor={inputId}
                      className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-tertiary)] truncate"
                    >
                      {param.label}
                    </label>
                    <AccessibleHint
                      id={hintId}
                      label={param.label}
                      text={param.description}
                      positionClass={hintPositionClass}
                      anchorToParent
                    />
                  </div>
                  <div className="relative">
                    <select
                      id={inputId}
                      aria-describedby={hintId}
                      value={String(currentVal)}
                      onChange={(e) => handleParamChange(param.key, e.target.value)}
                      disabled={isComputing}
                      className="w-full h-11 lg:h-7 appearance-none bg-[var(--color-surface-tertiary)] text-[var(--color-text-primary)] pl-2.5 pr-8 lg:pr-7 rounded-lg text-base lg:text-[11px] font-medium border border-[var(--color-border-control)] focus-visible:outline-none focus-visible:border-[var(--color-accent)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      {(param.options ?? []).map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDownIcon className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--color-text-tertiary)]" />
                  </div>
                </div>
              );
            }

            if (param.type === "boolean") {
              const checked = Boolean(currentVal);
              return (
                <div key={param.key} className="flex flex-col gap-0.5">
                  <div className="relative flex items-end pb-1 lg:items-center lg:pb-0 gap-1 min-h-11 lg:min-h-[18px]">
                    <label
                      htmlFor={inputId}
                      className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-tertiary)] cursor-pointer truncate"
                    >
                      {param.label}
                    </label>
                    <AccessibleHint
                      id={hintId}
                      label={param.label}
                      text={param.description}
                      positionClass={hintPositionClass}
                      anchorToParent
                    />
                  </div>
                  <div className="min-h-11 lg:min-h-7 flex items-center justify-between gap-2 rounded-lg bg-[var(--color-surface-tertiary)]/75 border border-[var(--color-border-control)] px-2.5">
                    <span className="text-[12.5px] lg:text-[11px] font-medium text-[var(--color-text-secondary)]">
                      {checked ? "Enabled" : "Disabled"}
                    </span>
                    <button
                      id={inputId}
                      type="button"
                      role="switch"
                      aria-checked={checked}
                      aria-describedby={hintId}
                      disabled={isComputing}
                      onClick={() => handleParamChange(param.key, !checked)}
                      className="group inline-flex min-h-11 min-w-11 lg:min-h-6 lg:min-w-0 items-center justify-end shrink-0 rounded-full focus-visible:outline-none disabled:opacity-40"
                    >
                      <span
                        className={`relative inline-flex h-[18px] w-8 items-center rounded-full transition-colors group-focus-visible:ring-2 group-focus-visible:ring-[var(--color-accent)] group-focus-visible:ring-offset-1 group-focus-visible:ring-offset-[var(--color-canvas)] ${
                          checked ? "bg-[var(--color-accent-solid)]" : "bg-zinc-500 dark:bg-zinc-600"
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-xs transition-transform ${
                            checked ? "translate-x-4" : "translate-x-0.5"
                          }`}
                        />
                      </span>
                    </button>
                  </div>
                </div>
              );
            }

            const min = param.min ?? 0;
            const max = param.max ?? 100;
            const step = param.step ?? 1;
            const fallbackNum =
              typeof param.defaultValue === "number" && Number.isFinite(param.defaultValue)
                ? param.defaultValue
                : min;
            const numVal =
              typeof currentVal === "number" && Number.isFinite(currentVal)
                ? currentVal
                : fallbackNum;
            const displayUnit = param.unit ? pluralizeUnit(numVal, param.unit) : "";
            const rangePct = max > min ? clamp(((numVal - min) / (max - min)) * 100, 0, 100, 0) : 0;

            return (
              <div key={param.key} className="flex flex-col gap-0.5">
                <div className="relative flex items-end justify-between pb-1 lg:items-center lg:pb-0 gap-1 min-h-11 lg:min-h-[18px]">
                  <div className="flex items-end lg:items-center gap-1 min-w-0">
                    <label
                      htmlFor={inputId}
                      className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-tertiary)] truncate"
                    >
                      {param.label}
                    </label>
                    <AccessibleHint
                      id={hintId}
                      label={param.label}
                      text={param.description}
                      positionClass={hintPositionClass}
                      anchorToParent
                    />
                  </div>
                  <span className="font-mono text-[11px] lg:text-[10.5px] font-semibold text-[var(--color-text-primary)] tabular-nums shrink-0">
                    {numVal}
                    {displayUnit ? ` ${displayUnit}` : ""}
                  </span>
                </div>
                <div className="min-h-11 lg:min-h-7 flex items-center">
                  <input
                    id={inputId}
                    type="range"
                    aria-describedby={hintId}
                    aria-valuetext={displayUnit ? `${numVal} ${displayUnit}` : String(numVal)}
                    min={min}
                    max={max}
                    step={step}
                    value={numVal}
                    onChange={(e) => handleParamChange(param.key, Number(e.target.value))}
                    disabled={isComputing}
                    style={{ "--range-pct": `${rangePct}%` } as CSSProperties}
                    className="sdp-range w-full"
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Multi-Node Fault, Latency & Partition Injection Drawer / Anchored Popover */}
      {(injectableNodes.length > 0 || partitionableLinks.length > 0) && (
        <div
          ref={drawerContainerRef}
          data-dismissible-overlay={faultDrawerOpen ? "true" : undefined}
          data-overlay-layer={
            faultDrawerOpen
              ? isDesktopPopover
                ? "popover"
                : "inline"
              : undefined
          }
          onBlur={handleDrawerBlur}
          className="pt-1.5 border-t border-[var(--color-border-light)]"
        >
          <div className="flex items-center justify-between gap-2">
            <button
              ref={faultToggleRef}
              type="button"
              onClick={() => setFaultDrawerOpen((prev) => !prev)}
              aria-expanded={faultDrawerOpen}
              aria-controls={faultDrawerOpen ? `${baseId}-fault-drawer` : undefined}
              className="min-h-11 lg:min-h-6 min-w-0 inline-flex items-center gap-1.5 text-left text-[12px] lg:text-[11px] font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] transition-colors"
            >
              <ChevronRightIcon
                className={`h-3 w-3 shrink-0 text-[var(--color-text-tertiary)] transition-transform ${
                  faultDrawerOpen ? "rotate-90 lg:-rotate-90" : ""
                }`}
              />
              <span className="truncate">Fault, Latency &amp; Partitions</span>
              <span className="hidden sm:inline shrink-0 whitespace-nowrap text-[10px] font-normal text-[var(--color-text-tertiary)] tabular-nums">
                ({injectableNodes.length} {pluralizeUnit(injectableNodes.length, "nodes")})
              </span>
              {activeFaultCount > 0 && (
                <span className="shrink-0 whitespace-nowrap rounded-full bg-amber-100 dark:bg-amber-950/75 border border-amber-300/70 dark:border-amber-500/40 text-amber-900 dark:text-amber-200 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
                  {activeFaultCount} active
                </span>
              )}
            </button>

            {activeFaultCount > 0 && (
              <button
                type="button"
                onClick={handleClearFaultsInline}
                disabled={isComputing}
                className={`min-h-11 lg:min-h-6 shrink-0 whitespace-nowrap inline-flex items-center rounded-md px-2.5 lg:px-1.5 text-[12px] lg:text-[10.5px] font-medium text-[var(--color-text-tertiary)] hover:text-red-700 dark:hover:text-red-400 hover:bg-red-50/70 dark:hover:bg-red-500/15 disabled:opacity-40 transition-colors ${
                  faultDrawerOpen ? "lg:hidden" : ""
                }`}
              >
                Clear faults
              </button>
            )}
          </div>

          {faultDrawerOpen && (
            <ErrorBoundary
              sectionName="Fault Injection Controls"
              compact
              resetKeys={[metadata?.name, faultDrawerOpen]}
            >
              <Suspense fallback={null}>
                <FaultInjectionDrawer
                  baseId={baseId}
                  injectableNodes={injectableNodes}
                  partitionableLinks={partitionableLinks}
                  nodeFailures={form.nodeFailures}
                  networkLatency={form.networkLatency}
                  partitions={form.partitions}
                  activeFaultCount={activeFaultCount}
                  isComputing={isComputing}
                  onClearFaults={handleClearFaults}
                  onClose={handleCloseFaultDrawer}
                  onNodeFailureChange={handleNodeFailureChange}
                  onNodeFailureBlur={handleNodeFailureBlur}
                  onNetworkLatencyChange={handleNetworkLatencyChange}
                  onNetworkLatencyBlur={handleNetworkLatencyBlur}
                  onTogglePartition={handleTogglePartition}
                />
              </Suspense>
            </ErrorBoundary>
          )}
        </div>
      )}
    </form>
  );
});
