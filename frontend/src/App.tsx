import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSimulation } from "./hooks/useSimulation.ts";
import { usePrefersReducedMotion } from "./hooks/usePrefersReducedMotion.ts";
import { useTheme } from "./hooks/useTheme.ts";
import {
  IS_STANDALONE,
  LOCAL_PATTERNS,
  getPatternEntry,
  getPatternMetadata,
  runLocalSimulation,
} from "./engine/local-registry.ts";
import { reduceEventsUpTo } from "./engine/playback.ts";
import {
  buildDefaultScenarioConfig,
  decodeUrlState,
  encodeUrlState,
  resolveUrlSyncAction,
  scenarioFromPreset,
  type AppView,
  type UrlSyncNavState,
  type WorkbenchTab,
} from "./engine/url-state.ts";
import {
  blocksArrowStepShortcut,
  blocksSingleKeyShortcut,
  blocksSpaceShortcut,
  canHandleSimulateShortcut,
  configMatchesPreset,
  isEditableElement,
  summarizeTimelineEvent,
} from "./engine/shortcuts.ts";
import { getSignatureScenario, getSuggestedScenarios } from "./data/pattern-presets.ts";
import { getCachedPatternGuide, loadPatternGuide } from "./data/guide-loader.ts";
import type {
  PatternGuideContent,
  SuggestedScenarioPreset,
} from "./data/pattern-types.ts";
import { AppHeader, type MobileView } from "./components/AppHeader.tsx";
import { TimelinePlaybackBar, WorkbenchToolbar } from "./components/WorkbenchToolbar.tsx";
import { PatternSelector } from "./components/PatternSelector.tsx";
import { LearnView, type ExperimentRunStatus } from "./components/LearnView.tsx";
import { ConfigCard } from "./components/ConfigCard.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { CloseIcon } from "./components/UiIcons.tsx";
import type {
  EngineMode,
  EvalResult,
  PlaybackSpeed,
  RunSnapshot,
  ScenarioConfig,
} from "./types.ts";

const TopologyView = lazy(() => import("./components/TopologyView.tsx").then((m) => ({ default: m.TopologyView })));
const MetricsPanel = lazy(() => import("./components/MetricsPanel.tsx").then((m) => ({ default: m.MetricsPanel })));
const EventLog = lazy(() => import("./components/EventLog.tsx").then((m) => ({ default: m.EventLog })));
const ComparisonPanel = lazy(() => import("./components/ComparisonPanel.tsx").then((m) => ({ default: m.ComparisonPanel })));
const EvalPanel = lazy(() => import("./components/EvalPanel.tsx").then((m) => ({ default: m.EvalPanel })));
const PatternMatrix = lazy(() => import("./components/PatternMatrix.tsx").then((m) => ({ default: m.PatternMatrix })));
const ShortcutsDialog = lazy(() => import("./components/ShortcutsDialog.tsx").then((m) => ({ default: m.ShortcutsDialog })));

const VALID_PATTERN_NAMES = LOCAL_PATTERNS.map((p) => p.name);
const URL_REPLACE_DEBOUNCE_MS = 180;
const SHORTCUTS_STORAGE_KEY = "sdp-shortcuts-enabled";

/** Safely update browser history while normalizing protocol-relative paths and catching SecurityError. */
export function safeHistoryUpdate(
  mode: "pushState" | "replaceState",
  url: string,
): boolean {
  if (typeof window === "undefined" || !window.history) return false;
  const normalizedUrl = url.replace(/^\/{2,}/, "/");
  try {
    window.history[mode](null, "", normalizedUrl);
    return true;
  } catch {
    return false;
  }
}

function readShortcutsEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const stored = window.localStorage.getItem(SHORTCUTS_STORAGE_KEY);
    return stored === "false" ? false : true;
  } catch {
    return true;
  }
}

function writeShortcutsEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SHORTCUTS_STORAGE_KEY, String(enabled));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function applyNodeFailureUpdate(
  base: ScenarioConfig,
  nodeId: string,
  failureRate: number,
): ScenarioConfig {
  const nextNodeFailures: Record<string, number> = {
    ...(base.failureInjection?.nodeFailures ?? {}),
  };
  if (Number.isFinite(failureRate) && failureRate > 0) {
    nextNodeFailures[nodeId] = Math.round(Math.min(1, failureRate) * 100) / 100;
  } else {
    delete nextNodeFailures[nodeId];
  }

  const nextLatency = base.failureInjection?.networkLatency;
  const nextPartitions = base.failureInjection?.partitions;
  const hasFailures = Object.keys(nextNodeFailures).length > 0;
  const hasLatency = Boolean(nextLatency && Object.keys(nextLatency).length > 0);
  const hasPartitions = Boolean(nextPartitions && nextPartitions.length > 0);

  return {
    requestCount: base.requestCount,
    requestsPerSecond: base.requestsPerSecond,
    ...(base.concurrency !== undefined ? { concurrency: base.concurrency } : {}),
    ...(base.seed !== undefined ? { seed: base.seed } : {}),
    ...(base.patternParams ? { patternParams: { ...base.patternParams } } : {}),
    ...(hasFailures || hasLatency || hasPartitions
      ? {
          failureInjection: {
            ...(hasFailures ? { nodeFailures: nextNodeFailures } : {}),
            ...(hasLatency ? { networkLatency: { ...nextLatency } } : {}),
            ...(hasPartitions ? { partitions: [...nextPartitions!] } : {}),
          },
        }
      : {}),
  };
}

function PanelLoadingFallback({
  label,
  compact = false,
}: {
  label: string;
  compact?: boolean;
}) {
  const reducedMotion = usePrefersReducedMotion();
  return (
    <div
      role="status"
      aria-label={label}
      className={
        compact
          ? "flex items-center justify-center px-4 py-4"
          : "flex-1 min-h-[220px] flex items-center justify-center p-6"
      }
    >
      <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--color-text-tertiary)]">
        {reducedMotion ? (
          <span
            aria-hidden="true"
            className="h-2.5 w-2.5 rounded-full bg-[var(--color-accent)]"
          />
        ) : (
          <span
            aria-hidden="true"
            className="h-4 w-4 rounded-full border-2 border-[var(--color-accent-light)] border-t-[var(--color-accent)] animate-spin-slow"
          />
        )}
        <span>{label}</span>
      </div>
    </div>
  );
}

export function resolveInitialScenarioSelection(
  initialUrl: ReturnType<typeof decodeUrlState>,
  allowAutoDefault = true,
): {
  presetId: string | null;
  config: ScenarioConfig | null;
  isAutoDefault: boolean;
} {
  if (initialUrl.presetId || initialUrl.config || initialUrl.autorun) {
    return {
      presetId: initialUrl.presetId,
      config: initialUrl.config,
      isAutoDefault: false,
    };
  }
  if (!allowAutoDefault) {
    return { presetId: null, config: null, isAutoDefault: false };
  }
  const sig = getSignatureScenario(initialUrl.pattern);
  if (!sig) {
    return { presetId: null, config: null, isAutoDefault: false };
  }
  return {
    presetId: sig.id,
    config: scenarioFromPreset(sig, getPatternMetadata(initialUrl.pattern)),
    isAutoDefault: true,
  };
}

export function App() {
  const { theme, toggleTheme } = useTheme();
  const initialUrl = useMemo(
    () =>
      decodeUrlState(
        typeof window !== "undefined" ? window.location.search : "",
        VALID_PATTERN_NAMES,
        getPatternMetadata,
      ),
    [],
  );
  const initialSelection = useMemo(
    () => resolveInitialScenarioSelection(initialUrl),
    [initialUrl],
  );

  const [appView, setAppView] = useState<AppView>(initialUrl.view);
  const [selectedPattern, setSelectedPattern] = useState<string>(initialUrl.pattern);
  const [engineMode, setEngineMode] = useState<EngineMode>("browser");
  const [workbenchTab, setWorkbenchTab] = useState<WorkbenchTab>(initialUrl.tab);
  const [mobileView, setMobileView] = useState<MobileView>("lab");
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [shortcutsEnabled, setShortcutsEnabled] = useState<boolean>(readShortcutsEnabled);
  const [appAnnouncement, setAppAnnouncement] = useState("");

  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(
    initialSelection.presetId,
  );
  const [presetConfig, setPresetConfig] = useState<ScenarioConfig | null>(
    initialSelection.config,
  );
  const [presetVersion, setPresetVersion] = useState(initialSelection.config ? 1 : 0);
  const [draftConfig, setDraftConfig] = useState<ScenarioConfig | null>(
    initialSelection.config,
  );
  const [isAutoDefaultSelection, setIsAutoDefaultSelection] = useState<boolean>(
    initialSelection.isAutoDefault,
  );
  const [urlStepParam, setUrlStepParam] = useState<number | undefined>(
    initialUrl.view === "overview" ? undefined : initialUrl.step,
  );
  const [pendingAutorun, setPendingAutorun] = useState<boolean>(
    initialUrl.autorun &&
      initialUrl.view === "lab" &&
      initialUrl.tab === "simulate" &&
      initialUrl.step === undefined,
  );
  const [pendingHydration, setPendingHydration] = useState<{
    pattern: string;
    config: ScenarioConfig;
    label?: string;
    step: "end" | number;
  } | null>(() => {
    if (
      initialUrl.autorun &&
      initialUrl.view === "lab" &&
      initialUrl.tab === "simulate" &&
      initialUrl.step === undefined
    ) {
      return null;
    }
    if (initialUrl.view === "overview") {
      return null;
    }
    const meta = getPatternMetadata(initialUrl.pattern);
    const sig = getSignatureScenario(initialUrl.pattern);
    const config =
      initialSelection.config ?? buildDefaultScenarioConfig(meta);
    const matchedPreset = initialSelection.presetId
      ? (getSuggestedScenarios(initialUrl.pattern)?.find(
          (s) => s.id === initialSelection.presetId,
        ) ?? sig)
      : undefined;
    const label =
      matchedPreset && configMatchesPreset(config, matchedPreset, meta)
        ? matchedPreset.label
        : undefined;
    return {
      pattern: initialUrl.pattern,
      config,
      ...(label ? { label } : {}),
      step: initialUrl.step !== undefined ? initialUrl.step : "end",
    };
  });
  const [dismissedTakeawayKey, setDismissedTakeawayKey] = useState<string | null>(null);
  const [loadedGuide, setLoadedGuide] = useState<PatternGuideContent | null>(
    () => getCachedPatternGuide(initialUrl.pattern) ?? null,
  );
  const [popstateSeq, setPopstateSeq] = useState(0);
  const silentHydrationRef = useRef(false);
  const pendingCrossPatternRunRef = useRef<{
    pattern: string;
    config: ScenarioConfig;
    label: string;
  } | null>(null);

  // Per-pattern Comparison snapshots (Baseline A + Current B) and cached eval results
  const [baselineByPattern, setBaselineByPattern] = useState<Record<string, RunSnapshot | null>>(
    {},
  );
  const [overrideCurrentByPattern, setOverrideCurrentByPattern] = useState<
    Record<string, RunSnapshot | null>
  >({});
  const [evalCacheByPattern, setEvalCacheByPattern] = useState<
    Record<string, { result: EvalResult; mode: EngineMode; elapsedMs: number }>
  >({});

  const effectiveMode: EngineMode = IS_STANDALONE ? "browser" : engineMode;
  const patternEntry = getPatternEntry(selectedPattern);
  const suggestedScenarios = useMemo(
    () => getSuggestedScenarios(selectedPattern) ?? [],
    [selectedPattern],
  );

  const sim = useSimulation(selectedPattern, effectiveMode, initialUrl.speed);
  const simCompleteRef = useRef(sim.isComplete);
  simCompleteRef.current = sim.isComplete;
  const {
    run: simRun,
    hydrate: simHydrate,
    reset: simReset,
    play: simPlay,
    pause: simPause,
    stepForward: simStepForward,
    stepBack: simStepBack,
    seek: simSeek,
    replay: simReplay,
    setSpeed: simSetSpeed,
  } = sim;

  const activeScenario = useMemo(() => {
    if (!activeScenarioId) return null;
    return suggestedScenarios.find((s) => s.id === activeScenarioId) ?? null;
  }, [activeScenarioId, suggestedScenarios]);

  const effectiveConfig = useMemo(
    () => draftConfig ?? presetConfig ?? buildDefaultScenarioConfig(patternEntry?.metadata),
    [draftConfig, presetConfig, patternEntry?.metadata],
  );

  const isActiveScenarioExact = useMemo(
    () =>
      Boolean(
        activeScenario &&
          configMatchesPreset(effectiveConfig, activeScenario, patternEntry?.metadata),
      ),
    [activeScenario, effectiveConfig, patternEntry?.metadata],
  );

  const injectableNodeIds = useMemo(
    () =>
      (patternEntry?.metadata.nodes ?? [])
        .filter((n) => n.injectable !== false)
        .map((n) => n.id),
    [patternEntry?.metadata],
  );

  // Auto-pause active playback when navigating away from Simulate (preserving timeline cursor)
  useEffect(() => {
    if ((appView === "overview" || workbenchTab !== "simulate") && sim.isPlaying) {
      simPause();
    }
  }, [appView, workbenchTab, sim.isPlaying, simPause]);

  // Dynamic document title synced with active view / pattern
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (appView === "overview") {
      document.title = "Pattern Comparison Matrix — System Design Patterns";
    } else if (patternEntry?.displayName) {
      document.title = `${patternEntry.displayName} — System Design Patterns`;
    } else {
      document.title = "System Design Patterns";
    }
  }, [appView, patternEntry?.displayName]);

  // Clear comparison override whenever a fresh live simulation completes
  useEffect(() => {
    if (!sim.latestSnapshot) return;
    setOverrideCurrentByPattern((prev) =>
      prev[selectedPattern] == null ? prev : { ...prev, [selectedPattern]: null },
    );
  }, [sim.latestSnapshot, selectedPattern]);

  // Hydrate completed simulation state silently in browser/static demo mode so visitors
  // immediately see populated topology, metrics curves, event log, and educational takeaway.
  useEffect(() => {
    if (!pendingHydration) return;
    if (pendingHydration.pattern !== selectedPattern) return;
    if (effectiveMode !== "browser") {
      setPendingHydration(null);
      return;
    }
    const target = pendingHydration;
    setPendingHydration(null);
    silentHydrationRef.current = !simCompleteRef.current;
    void simHydrate(target.config, {
      ...(target.label ? { label: target.label } : {}),
      step: target.step,
    });
  }, [pendingHydration, selectedPattern, effectiveMode, simHydrate]);

  // Clear explicit ?step=N URL pin once the user interacts with playback or runs a new scenario
  const handleSeek = useCallback(
    (step: number) => {
      setUrlStepParam(undefined);
      silentHydrationRef.current = false;
      simSeek(step);
    },
    [simSeek],
  );

  const handlePlay = useCallback(() => {
    setUrlStepParam(undefined);
    silentHydrationRef.current = false;
    if (sim.speed === "instant" && sim.cursor >= sim.totalSteps) {
      simSetSpeed(1);
    }
    simPlay();
  }, [sim.speed, sim.cursor, sim.totalSteps, simSetSpeed, simPlay]);

  const handlePlayAgain = useCallback(() => {
    setUrlStepParam(undefined);
    silentHydrationRef.current = false;
    if (sim.speed === "instant") {
      simSetSpeed(1);
    }
    simReplay();
  }, [sim.speed, simSetSpeed, simReplay]);

  const handleStepForward = useCallback(() => {
    setUrlStepParam(undefined);
    silentHydrationRef.current = false;
    simStepForward();
  }, [simStepForward]);

  const handleStepBack = useCallback(() => {
    setUrlStepParam(undefined);
    silentHydrationRef.current = false;
    simStepBack();
  }, [simStepBack]);

  const handleReset = useCallback(() => {
    setUrlStepParam(undefined);
    silentHydrationRef.current = false;
    simReset();
  }, [simReset]);

  const handleSelectSpeed = useCallback(
    (nextSpeed: PlaybackSpeed) => {
      if (nextSpeed === "instant") {
        setUrlStepParam(undefined);
        silentHydrationRef.current = false;
      }
      simSetSpeed(nextSpeed);
    },
    [simSetSpeed],
  );

  // Autorun URL-hydrated scenario cleanly on initial load (StrictMode-safe)
  useEffect(() => {
    if (!pendingAutorun) return;
    if (appView !== "lab" || workbenchTab !== "simulate") {
      setPendingAutorun(false);
      return;
    }
    const timer = setTimeout(() => {
      setPendingAutorun(false);
      silentHydrationRef.current = false;
      const configToRun =
        presetConfig ?? buildDefaultScenarioConfig(patternEntry?.metadata);
      const matchesPreset = Boolean(
        activeScenario &&
          configMatchesPreset(configToRun, activeScenario, patternEntry?.metadata),
      );
      if (!matchesPreset && activeScenarioId !== null) {
        setActiveScenarioId(null);
      }
      void simRun(
        configToRun,
        matchesPreset && activeScenario ? { label: activeScenario.label } : undefined,
      );
    }, 0);
    return () => clearTimeout(timer);
  }, [
    pendingAutorun, appView, workbenchTab, presetConfig,
    patternEntry?.metadata, activeScenario, activeScenarioId, simRun,
  ]);

  // Sync URL state: immediate pushState on view/pattern switches, debounced replaceState
  // on tuning/tab/speed edits with immediate flush before pushState or unmount.
  const prevNavRef = useRef<UrlSyncNavState>({
    view: initialUrl.view,
    pattern: initialUrl.pattern,
  });
  const lastHandledPopstateSeqRef = useRef(0);
  const lastAppliedSearchRef = useRef<string>(
    typeof window !== "undefined" ? window.location.search : "",
  );
  const replaceStateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingReplaceUrlRef = useRef<string | null>(null);

  const clearReplaceTimer = useCallback(() => {
    if (replaceStateTimerRef.current !== null) {
      clearTimeout(replaceStateTimerRef.current);
      replaceStateTimerRef.current = null;
    }
  }, []);

  const clearPendingReplaceState = useCallback(() => {
    clearReplaceTimer();
    pendingReplaceUrlRef.current = null;
  }, [clearReplaceTimer]);

  const flushPendingReplaceState = useCallback(() => {
    clearReplaceTimer();
    const pendingUrl = pendingReplaceUrlRef.current;
    pendingReplaceUrlRef.current = null;
    if (pendingUrl && typeof window !== "undefined") {
      const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (pendingUrl !== currentUrl) {
        safeHistoryUpdate("replaceState", pendingUrl);
        lastAppliedSearchRef.current = window.location.search;
      }
    }
  }, [clearReplaceTimer]);

  useEffect(() => () => flushPendingReplaceState(), [flushPendingReplaceState]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const encodeAutoDefault = isAutoDefaultSelection && isActiveScenarioExact;
    const query = encodeUrlState(
      {
        view: appView,
        pattern: selectedPattern,
        tab: workbenchTab,
        presetId: encodeAutoDefault ? null : activeScenarioId,
        config: encodeAutoDefault ? null : draftConfig,
        speed: sim.speed,
        autorun: false,
        ...(urlStepParam !== undefined ? { step: urlStepParam } : {}),
      },
      patternEntry?.metadata,
      encodeAutoDefault ? undefined : (activeScenario ?? undefined),
    );

    const nextUrl = `${window.location.pathname}${query}${window.location.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;

    const decision = resolveUrlSyncAction({
      popstateSeq,
      lastHandledPopstateSeq: lastHandledPopstateSeqRef.current,
      prevNav: prevNavRef.current,
      currentNav: { view: appView, pattern: selectedPattern },
      currentUrl,
      nextUrl,
    });

    lastHandledPopstateSeqRef.current = decision.nextHandledPopstateSeq;
    prevNavRef.current = decision.nextPrevNav;

    if (decision.action === "pushState") {
      flushPendingReplaceState();
      safeHistoryUpdate("pushState", nextUrl);
      lastAppliedSearchRef.current = window.location.search;
    } else if (decision.action === "replaceState") {
      clearReplaceTimer();
      pendingReplaceUrlRef.current = nextUrl;
      replaceStateTimerRef.current = setTimeout(() => {
        replaceStateTimerRef.current = null;
        const urlToCommit = pendingReplaceUrlRef.current;
        pendingReplaceUrlRef.current = null;
        if (urlToCommit) {
          safeHistoryUpdate("replaceState", urlToCommit);
          lastAppliedSearchRef.current = window.location.search;
        }
      }, URL_REPLACE_DEBOUNCE_MS);
    } else {
      clearPendingReplaceState();
    }
  }, [
    popstateSeq, appView, selectedPattern, workbenchTab, activeScenarioId,
    isAutoDefaultSelection, isActiveScenarioExact, urlStepParam,
    draftConfig, sim.speed, patternEntry?.metadata, activeScenario,
    clearReplaceTimer, clearPendingReplaceState, flushPendingReplaceState,
  ]);

  // Browser Back / Forward navigation support
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handlePopstate = () => {
      if (window.location.search === lastAppliedSearchRef.current) {
        return;
      }
      lastAppliedSearchRef.current = window.location.search;
      clearPendingReplaceState();
      setPendingAutorun(false);
      pendingCrossPatternRunRef.current = null;
      const next = decodeUrlState(
        window.location.search,
        VALID_PATTERN_NAMES,
        getPatternMetadata,
      );
      const nextSel = resolveInitialScenarioSelection(
        next,
        effectiveMode === "browser",
      );
      setPopstateSeq((s) => s + 1);
      setAppView(next.view);
      setSelectedPattern(next.pattern);
      setWorkbenchTab(next.tab);
      setActiveScenarioId(nextSel.presetId);
      setPresetConfig(nextSel.config);
      setDraftConfig(nextSel.config);
      setIsAutoDefaultSelection(nextSel.isAutoDefault);
      setUrlStepParam(next.view === "overview" ? undefined : next.step);
      setPresetVersion((v) => v + 1);
      setDismissedTakeawayKey(null);
      simSetSpeed(next.speed);

      if (effectiveMode === "browser" && next.view === "lab") {
        const meta = getPatternMetadata(next.pattern);
        const cfg = nextSel.config ?? buildDefaultScenarioConfig(meta);
        const matchedPreset = nextSel.presetId
          ? getSuggestedScenarios(next.pattern)?.find((s) => s.id === nextSel.presetId)
          : undefined;
        const label =
          matchedPreset && configMatchesPreset(cfg, matchedPreset, meta)
            ? matchedPreset.label
            : undefined;
        setPendingHydration({
          pattern: next.pattern,
          config: cfg,
          ...(label ? { label } : {}),
          step: next.step !== undefined ? next.step : "end",
        });
      } else {
        setPendingHydration(null);
      }
    };
    window.addEventListener("popstate", handlePopstate);
    return () => window.removeEventListener("popstate", handlePopstate);
  }, [effectiveMode, simSetSpeed, clearPendingReplaceState]);

  const currentSnapshot = overrideCurrentByPattern[selectedPattern] ?? sim.latestSnapshot;
  const baselineSnapshot = baselineByPattern[selectedPattern] ?? null;

  const applyScenarioConfig = useCallback(
    (
      config: ScenarioConfig,
      scenarioId: string | null,
      openSimulateLab = false,
      autoDefault = false,
    ) => {
      setActiveScenarioId(scenarioId);
      setIsAutoDefaultSelection(autoDefault);
      setUrlStepParam(undefined);
      setDismissedTakeawayKey(null);
      setPresetConfig(config);
      setDraftConfig(config);
      setPresetVersion((v) => v + 1);
      if (openSimulateLab) {
        setAppView("lab");
        setWorkbenchTab("simulate");
        setMobileView("lab");
      }
    },
    [],
  );

  const switchToPattern = useCallback(
    (name: string) => {
      const sig = getSignatureScenario(name);
      const meta = getPatternMetadata(name);
      setSelectedPattern(name);
      setUrlStepParam(undefined);
      setDismissedTakeawayKey(null);
      if (sig && effectiveMode === "browser") {
        const cfg = scenarioFromPreset(sig, meta);
        setActiveScenarioId(sig.id);
        setIsAutoDefaultSelection(true);
        setPresetConfig(cfg);
        setDraftConfig(cfg);
        setPresetVersion((v) => v + 1);
        setPendingHydration({
          pattern: name,
          config: cfg,
          label: sig.label,
          step: "end",
        });
      } else {
        setActiveScenarioId(null);
        setIsAutoDefaultSelection(false);
        setPresetConfig(null);
        setDraftConfig(null);
        setPresetVersion(0);
      }
    },
    [effectiveMode],
  );

  const handleChangeAppView = useCallback(
    (nextView: AppView) => {
      setAppView(nextView);
      if (
        nextView === "lab" &&
        effectiveMode === "browser" &&
        sim.totalSteps === 0 &&
        !sim.isComputing
      ) {
        setUrlStepParam(undefined);
        const sig = getSignatureScenario(selectedPattern);
        const meta = getPatternMetadata(selectedPattern);
        const usingSignatureFallback = !draftConfig && !presetConfig && Boolean(sig);
        const cfg =
          draftConfig ??
          presetConfig ??
          (sig ? scenarioFromPreset(sig, meta) : buildDefaultScenarioConfig(meta));
        if (usingSignatureFallback && sig) {
          setActiveScenarioId(sig.id);
          setIsAutoDefaultSelection(true);
          setPresetConfig(cfg);
          setDraftConfig(cfg);
          setPresetVersion((v) => v + 1);
        }
        const matchedPreset = activeScenario ?? sig;
        const label =
          matchedPreset && configMatchesPreset(cfg, matchedPreset, meta)
            ? matchedPreset.label
            : undefined;
        setPendingHydration({
          pattern: selectedPattern,
          config: cfg,
          ...(label ? { label } : {}),
          step: "end",
        });
      }
    },
    [
      effectiveMode,
      sim.totalSteps,
      sim.isComputing,
      selectedPattern,
      draftConfig,
      presetConfig,
      activeScenario,
    ],
  );

  const handleTryScenario = useCallback(
    (scenario: SuggestedScenarioPreset) => {
      if (sim.isComputing) return;
      const executedMatchesScenario = Boolean(
        sim.latestSnapshot &&
          sim.latestSnapshot.patternName === selectedPattern &&
          configMatchesPreset(
            sim.latestSnapshot.scenario,
            scenario,
            patternEntry?.metadata,
          ),
      );
      const isAlreadyCompletedSameScenario =
        isActiveScenarioExact &&
        activeScenarioId === scenario.id &&
        sim.isComplete &&
        sim.lastEngineMode === effectiveMode &&
        executedMatchesScenario;

      if (isAlreadyCompletedSameScenario) {
        setAppView("lab");
        setWorkbenchTab("simulate");
        setMobileView("lab");
        handlePlayAgain();
        return;
      }

      const config = scenarioFromPreset(scenario, patternEntry?.metadata);
      applyScenarioConfig(config, scenario.id, true, false);
      if (effectiveMode === "browser") {
        silentHydrationRef.current = !sim.isComplete;
        void simHydrate(config, { label: scenario.label, step: "end" });
        setAppAnnouncement(
          `Loaded ${scenario.label} for ${patternEntry?.displayName ?? selectedPattern}.`,
        );
      } else {
        silentHydrationRef.current = false;
        void simRun(config, { label: scenario.label });
      }
    },
    [
      sim.isComputing,
      sim.isComplete,
      sim.lastEngineMode,
      sim.latestSnapshot,
      isActiveScenarioExact,
      activeScenarioId,
      handlePlayAgain,
      patternEntry?.metadata,
      patternEntry?.displayName,
      selectedPattern,
      applyScenarioConfig,
      effectiveMode,
      simHydrate,
      simRun,
    ],
  );

  // Launch an experiment for ANY pattern (from PatternMatrix overview cards/table)
  useEffect(() => {
    const pending = pendingCrossPatternRunRef.current;
    if (!pending || pending.pattern !== selectedPattern) return;
    pendingCrossPatternRunRef.current = null;
    if (effectiveMode === "browser") {
      silentHydrationRef.current = !simCompleteRef.current;
      void simHydrate(pending.config, { label: pending.label, step: "end" });
      setAppAnnouncement(
        `Loaded ${pending.label} for ${getPatternEntry(pending.pattern)?.displayName ?? pending.pattern}.`,
      );
    } else {
      silentHydrationRef.current = false;
      void simRun(pending.config, { label: pending.label });
    }
  }, [selectedPattern, effectiveMode, simHydrate, simRun]);

  const handleMatrixTryExperiment = useCallback(
    (patternName: string, scenario: SuggestedScenarioPreset) => {
      if (sim.isComputing) return;
      const config = scenarioFromPreset(scenario, getPatternMetadata(patternName));
      applyScenarioConfig(config, scenario.id, true, false);

      if (patternName === selectedPattern) {
        if (effectiveMode === "browser") {
          silentHydrationRef.current = !sim.isComplete;
          void simHydrate(config, { label: scenario.label, step: "end" });
          setAppAnnouncement(
            `Loaded ${scenario.label} for ${patternEntry?.displayName ?? patternName}.`,
          );
        } else {
          silentHydrationRef.current = false;
          void simRun(config, { label: scenario.label });
        }
      } else {
        pendingCrossPatternRunRef.current = {
          pattern: patternName,
          config,
          label: scenario.label,
        };
        setSelectedPattern(patternName);
      }
    },
    [
      selectedPattern,
      sim.isComputing,
      sim.isComplete,
      effectiveMode,
      patternEntry?.displayName,
      simHydrate,
      simRun,
      applyScenarioConfig,
    ],
  );

  const handleMatrixOpenLab = useCallback(
    (patternName: string) => {
      if (sim.isComputing) return;
      if (patternName !== selectedPattern) {
        switchToPattern(patternName);
      } else if (effectiveMode === "browser" && sim.totalSteps === 0) {
        switchToPattern(patternName);
      }
      setAppView("lab");
      setWorkbenchTab("simulate");
      setMobileView("lab");
    },
    [selectedPattern, sim.isComputing, sim.totalSteps, effectiveMode, switchToPattern],
  );

  const handleRunCustom = useCallback(
    (config: ScenarioConfig) => {
      if (sim.isComputing) return;
      setDraftConfig(config);
      setIsAutoDefaultSelection(false);
      setUrlStepParam(undefined);
      setDismissedTakeawayKey(null);
      silentHydrationRef.current = false;
      const matchesActivePreset = Boolean(
        activeScenario &&
          configMatchesPreset(config, activeScenario, patternEntry?.metadata),
      );
      if (!matchesActivePreset) {
        setActiveScenarioId(null);
      }
      void simRun(
        config,
        matchesActivePreset && activeScenario ? { label: activeScenario.label } : undefined,
      );
    },
    [sim.isComputing, simRun, activeScenario, patternEntry?.metadata],
  );

  const handleResetDefaults = useCallback(() => {
    const defaults = buildDefaultScenarioConfig(patternEntry?.metadata);
    applyScenarioConfig(defaults, null, false, false);
    if (effectiveMode === "browser" && sim.totalSteps > 0) {
      silentHydrationRef.current = !sim.isComplete;
      void simHydrate(defaults, { step: "end" });
      setAppAnnouncement(
        `Restored default configuration for ${patternEntry?.displayName ?? selectedPattern}.`,
      );
    }
  }, [
    patternEntry?.metadata,
    patternEntry?.displayName,
    selectedPattern,
    applyScenarioConfig,
    effectiveMode,
    sim.totalSteps,
    sim.isComplete,
    simHydrate,
  ]);

  const handleDraftConfigChange = useCallback((nextConfig: ScenarioConfig) => {
    setDraftConfig(nextConfig);
    setIsAutoDefaultSelection(false);
  }, []);

  const handleQuickNodeFailure = useCallback(
    (nodeId: string, failureRate: number) => {
      if (sim.isComputing) return;
      const base =
        draftConfig ?? presetConfig ?? buildDefaultScenarioConfig(patternEntry?.metadata);
      const nextConfig = applyNodeFailureUpdate(base, nodeId, failureRate);
      const keepScenarioId =
        activeScenario &&
        configMatchesPreset(nextConfig, activeScenario, patternEntry?.metadata)
          ? activeScenarioId
          : null;
      applyScenarioConfig(nextConfig, keepScenarioId);
    },
    [
      sim.isComputing, draftConfig, presetConfig, patternEntry?.metadata,
      activeScenario, activeScenarioId, applyScenarioConfig,
    ],
  );

  const handleLoadEvalScenario = useCallback(
    (config: ScenarioConfig, label: string) => {
      if (sim.isComputing) return;
      applyScenarioConfig(config, null, true, false);
      if (effectiveMode === "browser") {
        silentHydrationRef.current = !sim.isComplete;
        void simHydrate(config, { label, step: "end" });
        setAppAnnouncement(
          `Loaded ${label} for ${patternEntry?.displayName ?? selectedPattern}.`,
        );
      } else {
        silentHydrationRef.current = false;
        void simRun(config, { label });
      }
    },
    [
      sim.isComputing,
      effectiveMode,
      sim.isComplete,
      patternEntry?.displayName,
      selectedPattern,
      simHydrate,
      simRun,
      applyScenarioConfig,
    ],
  );

  const handlePatternSelect = useCallback(
    (name: string) => {
      if (name !== selectedPattern && !sim.isComputing) {
        switchToPattern(name);
        if (appView !== "lab") {
          setAppView("lab");
        }
      } else if (appView !== "lab") {
        handleChangeAppView("lab");
      }
    },
    [selectedPattern, sim.isComputing, appView, switchToPattern, handleChangeAppView],
  );

  const getShareUrl = useCallback(() => {
    if (typeof window === "undefined") return "";
    const query = encodeUrlState(
      {
        view: appView,
        pattern: selectedPattern,
        tab: workbenchTab,
        presetId: isActiveScenarioExact ? activeScenarioId : null,
        config: draftConfig,
        speed: sim.speed,
        autorun: appView === "lab" && workbenchTab === "simulate",
      },
      patternEntry?.metadata,
      isActiveScenarioExact && activeScenario ? activeScenario : undefined,
    );
    return `${window.location.origin}${window.location.pathname}${query}`;
  }, [
    appView, selectedPattern, workbenchTab, isActiveScenarioExact,
    activeScenarioId, draftConfig, sim.speed, patternEntry?.metadata, activeScenario,
  ]);

  const handlePinLatestSimulation = useCallback(() => {
    if (!sim.latestSnapshot) return;
    setBaselineByPattern((prev) => ({ ...prev, [selectedPattern]: sim.latestSnapshot }));
    setAppAnnouncement("Pinned simulation run as Baseline A.");
  }, [sim.latestSnapshot, selectedPattern]);

  const handlePinBaseline = useCallback(() => {
    if (!currentSnapshot) return;
    setBaselineByPattern((prev) => ({ ...prev, [selectedPattern]: currentSnapshot }));
  }, [currentSnapshot, selectedPattern]);

  const prevComputingRef = useRef(sim.isComputing);
  const prevCompleteRef = useRef(sim.isComplete);
  useEffect(() => {
    const wasComputing = prevComputingRef.current;
    prevComputingRef.current = sim.isComputing;
    if (!wasComputing && sim.isComputing) {
      setAppAnnouncement(
        `Simulation started for ${patternEntry?.displayName ?? selectedPattern}.`,
      );
    }
  }, [sim.isComputing, patternEntry?.displayName, selectedPattern]);

  useEffect(() => {
    const wasComplete = prevCompleteRef.current;
    prevCompleteRef.current = sim.isComplete;
    if (!wasComplete && sim.isComplete && sim.state.metrics) {
      if (silentHydrationRef.current) {
        silentHydrationRef.current = false;
        return;
      }
      const { totalRequests, successCount, errorCount } = sim.state.metrics;
      const faultSuffix =
        sim.state.recoverableFaults > 0
          ? ` ${sim.state.recoverableFaults} recoverable ${sim.state.recoverableFaults === 1 ? "fault" : "faults"}.`
          : "";
      setAppAnnouncement(
        `Simulation complete for ${patternEntry?.displayName ?? selectedPattern}: ${totalRequests} requests, ${successCount} succeeded, ${errorCount} failed.${faultSuffix}`,
      );
    }
  }, [
    sim.isComplete,
    sim.state.metrics,
    sim.state.recoverableFaults,
    patternEntry?.displayName,
    selectedPattern,
  ]);

  const handleEvalComplete = useCallback(
    (result: EvalResult, mode: EngineMode, elapsedMs: number) => {
      setEvalCacheByPattern((prev) => ({
        ...prev,
        [selectedPattern]: { result, mode, elapsedMs },
      }));
    },
    [selectedPattern],
  );

  const handleSwapComparison = useCallback(() => {
    if (!baselineSnapshot || !currentSnapshot) return;
    setBaselineByPattern((prev) => ({ ...prev, [selectedPattern]: currentSnapshot }));
    setOverrideCurrentByPattern((prev) => ({ ...prev, [selectedPattern]: baselineSnapshot }));
  }, [baselineSnapshot, currentSnapshot, selectedPattern]);

  const handleClearBaseline = useCallback(() => {
    setBaselineByPattern((prev) => ({ ...prev, [selectedPattern]: null }));
  }, [selectedPattern]);

  const compareSeqRef = useRef(0);
  const compareAbortRef = useRef<AbortController | null>(null);

  const handleCancelCompare = useCallback(() => {
    compareSeqRef.current += 1;
    compareAbortRef.current?.abort();
    compareAbortRef.current = null;
  }, []);

  useEffect(() => handleCancelCompare, [selectedPattern, handleCancelCompare]);

  const shortcutsTriggerRef = useRef<HTMLElement | null>(null);
  const handleOpenShortcuts = useCallback(() => {
    if (
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
    ) {
      shortcutsTriggerRef.current = document.activeElement;
    }
    setShortcutsOpen(true);
  }, []);
  const handleCloseShortcuts = useCallback(() => {
    setShortcutsOpen(false);
    const prev = shortcutsTriggerRef.current;
    shortcutsTriggerRef.current = null;
    if (prev && prev.isConnected) {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          if (prev.isConnected) {
            prev.focus();
          }
        });
      } else {
        prev.focus();
      }
    }
  }, []);
  const handleToggleShortcutsEnabled = useCallback((enabled: boolean) => {
    setShortcutsEnabled(enabled);
    writeShortcutsEnabled(enabled);
  }, []);

  const handleCompareFirstTwoPresets = useCallback(async () => {
    const first = suggestedScenarios[0];
    const second = suggestedScenarios[1];
    if (!first || !second) return;

    const seq = ++compareSeqRef.current;
    compareAbortRef.current?.abort();
    const controller = new AbortController();
    compareAbortRef.current = controller;

    const targetPattern = selectedPattern;
    const targetMetadata = patternEntry?.metadata;
    const cfgA = scenarioFromPreset(first, targetMetadata);
    const cfgB = scenarioFromPreset(second, targetMetadata);

    let outA;
    let outB;
    try {
      [outA, outB] = await Promise.all([
        runLocalSimulation(targetPattern, cfgA, controller.signal),
        runLocalSimulation(targetPattern, cfgB, controller.signal),
      ]);
    } catch (err) {
      if (compareSeqRef.current !== seq || controller.signal.aborted) return;
      throw err;
    } finally {
      if (compareAbortRef.current === controller) {
        compareAbortRef.current = null;
      }
    }

    if (compareSeqRef.current !== seq || controller.signal.aborted) return;

    const now = Date.now();
    const toSnapshot = (
      id: number,
      label: string,
      scenario: ScenarioConfig,
      out: Awaited<ReturnType<typeof runLocalSimulation>>,
    ): RunSnapshot => ({
      id,
      label,
      patternName: targetPattern,
      scenario,
      metrics: out.metrics,
      customMetrics: reduceEventsUpTo(out.events, out.events.length, targetMetadata).customMetrics,
      timestamp: now,
    });

    setBaselineByPattern((prev) => ({
      ...prev,
      [targetPattern]: toSnapshot(now, first.label, cfgA, outA),
    }));
    setOverrideCurrentByPattern((prev) => ({
      ...prev,
      [targetPattern]: toSnapshot(now + 1, second.label, cfgB, outB),
    }));
  }, [suggestedScenarios, patternEntry?.metadata, selectedPattern]);

  // Global keyboard shortcuts (registered once; reads volatile state from ref to avoid per-tick listener churn)
  const shortcutState = {
    shortcutsOpen,
    shortcutsEnabled,
    appView,
    workbenchTab,
    mobileView,
    isComputing: sim.isComputing,
    isPlaying: sim.isPlaying,
    totalSteps: sim.totalSteps,
    draftConfig,
    presetConfig,
    metadata: patternEntry?.metadata,
    handlePatternSelect,
    handleRunCustom,
    handleOpenShortcuts,
    handleCloseShortcuts,
    handleChangeAppView,
    simPlay: handlePlay,
    simPause,
    simStepBack: handleStepBack,
    simStepForward: handleStepForward,
    simReset: handleReset,
    simReplay: handlePlayAgain,
  };
  const shortcutStateRef = useRef(shortcutState);
  shortcutStateRef.current = shortcutState;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableElement(event.target)) return;

      const s = shortcutStateRef.current;
      const allowSingleKey =
        s.shortcutsEnabled && !blocksSingleKeyShortcut(event.target);

      if (event.key === "?") {
        if (!allowSingleKey) return;
        event.preventDefault();
        if (s.shortcutsOpen) {
          s.handleCloseShortcuts();
        } else {
          s.handleOpenShortcuts();
        }
        return;
      }

      if (s.shortcutsOpen) return;

      if (event.key === "o" || event.key === "O") {
        if (!allowSingleKey) return;
        event.preventDefault();
        s.handleChangeAppView(s.appView === "overview" ? "lab" : "overview");
        return;
      }

      if (/^[1-7]$/.test(event.key)) {
        if (!allowSingleKey) return;
        const target = LOCAL_PATTERNS[Number(event.key) - 1];
        if (target && !s.isComputing) {
          event.preventDefault();
          s.handlePatternSelect(target.name);
        }
        return;
      }

      const isDesktop =
        typeof window !== "undefined" && typeof window.matchMedia === "function"
          ? window.matchMedia("(min-width: 1024px)").matches
          : true;

      if (
        !canHandleSimulateShortcut({
          appView: s.appView,
          workbenchTab: s.workbenchTab,
          mobileView: s.mobileView,
          isDesktop,
        })
      ) {
        return;
      }

      if (event.key === " " || event.code === "Space") {
        if (blocksSpaceShortcut(event.target)) return;
        event.preventDefault();
        if (s.totalSteps > 0) {
          if (s.isPlaying) {
            s.simPause();
          } else {
            s.simPlay();
          }
        } else if (!s.isComputing) {
          const cfg =
            s.draftConfig ?? s.presetConfig ?? buildDefaultScenarioConfig(s.metadata);
          s.handleRunCustom(cfg);
        }
        return;
      }

      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (s.totalSteps === 0 || blocksArrowStepShortcut(event.target)) return;
        event.preventDefault();
        if (event.key === "ArrowLeft") {
          s.simStepBack();
        } else {
          s.simStepForward();
        }
        return;
      }

      if (event.key === "r" || event.key === "R") {
        if (!allowSingleKey) return;
        event.preventDefault();
        if (event.shiftKey) {
          s.simReset();
        } else if (s.totalSteps > 0) {
          s.simReplay();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const exactActiveScenario = isActiveScenarioExact ? activeScenario : null;
  const cachedGuide = getCachedPatternGuide(selectedPattern);
  const activeGuide =
    cachedGuide ?? (loadedGuide?.name === selectedPattern ? loadedGuide : null);

  useEffect(() => {
    if (!sim.isComplete || !exactActiveScenario || activeGuide) return;
    let cancelled = false;
    void loadPatternGuide(selectedPattern)
      .then((guide) => {
        if (!cancelled && guide) {
          setLoadedGuide(guide);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [sim.isComplete, exactActiveScenario, activeGuide, selectedPattern]);

  const activeScenarioTakeaway = exactActiveScenario
    ? activeGuide?.scenarioNotes[exactActiveScenario.id]?.takeaway
    : undefined;
  const takeawayKey = exactActiveScenario
    ? `${selectedPattern}:${exactActiveScenario.id}`
    : null;
  const showWorkbenchTakeaway = Boolean(
    exactActiveScenario &&
      activeScenarioTakeaway &&
      sim.isComplete &&
      takeawayKey !== dismissedTakeawayKey,
  );
  const experimentRunStatus: ExperimentRunStatus = sim.isComplete
    ? "complete"
    : sim.isComputing || sim.isPlaying
      ? "running"
      : sim.totalSteps > 0
        ? "paused"
        : "idle";
  const latestTimelineSummary = summarizeTimelineEvent(
    sim.state.events[sim.state.events.length - 1],
  );
  const timelineScrubberText = `Step ${sim.cursor} of ${sim.totalSteps}${
    latestTimelineSummary ? `: ${latestTimelineSummary}` : ""
  }`;
  const cachedEval = evalCacheByPattern[selectedPattern] ?? null;

  return (
    <>
      <div
        inert={shortcutsOpen || undefined}
        className="sdp-app-shell flex flex-col min-h-dvh lg:h-dvh lg:overflow-hidden overflow-x-hidden p-2 lg:p-2.5 gap-2"
      >
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-xl focus:bg-[var(--color-accent-solid)] focus:px-4 focus:py-2.5 focus:text-[13px] focus:font-semibold focus:text-white focus:shadow-lg focus:outline-2 focus:outline-offset-2 focus:outline-[var(--color-text-primary)]"
        >
          Skip to main content
        </a>

        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="sr-only"
        >
          {appAnnouncement}
        </div>

        <AppHeader
          appView={appView}
          mobileView={mobileView}
          effectiveMode={effectiveMode}
          isComputing={sim.isComputing}
          theme={theme}
          onToggleTheme={toggleTheme}
          onChangeAppView={handleChangeAppView}
          onChangeMobileView={setMobileView}
          onChangeEngineMode={setEngineMode}
          onOpenShortcuts={handleOpenShortcuts}
        />

        {appView === "overview" ? (
          <main
            id="main-content"
            tabIndex={-1}
            className="flex flex-1 min-h-0 flex-col focus:outline-none"
          >
            <ErrorBoundary
              sectionName="Pattern Comparison Matrix"
              resetKeys={[appView]}
            >
              <Suspense
                fallback={
                  <PanelLoadingFallback label="Loading comparison matrix..." />
                }
              >
                <PatternMatrix
                  onOpenLab={handleMatrixOpenLab}
                  onTryExperiment={handleMatrixTryExperiment}
                  isComputing={sim.isComputing}
                />
              </Suspense>
            </ErrorBoundary>
          </main>
        ) : (
          <main
            id="main-content"
            tabIndex={-1}
            className="flex flex-1 min-h-0 flex-col lg:flex-row gap-2 lg:gap-2.5 focus:outline-none"
          >
            {/* LEFT — Educational content */}
            <section
              id="panel-learn"
              aria-label="Pattern guide"
              className={`${
                mobileView === "learn" ? "flex" : "hidden"
              } lg:flex flex-1 lg:flex-[5] min-h-0 flex-col glass rounded-2xl overflow-hidden`}
            >
              <LearnView
                selectedPattern={selectedPattern}
                activeScenarioId={isActiveScenarioExact ? activeScenarioId : null}
                runStatus={experimentRunStatus}
                onTryScenario={handleTryScenario}
                isComputing={sim.isComputing}
              />
            </section>

            {/* RIGHT — Interactive Simulation Lab Workbench */}
            <section
              id="panel-workbench"
              aria-label="Simulation workbench"
              className={`${
                mobileView === "lab" ? "flex" : "hidden"
              } lg:flex flex-1 lg:flex-[6] min-h-0 flex-col gap-2`}
            >
              <div className="flex-1 min-h-0 glass-strong rounded-2xl overflow-hidden flex flex-col">
                <WorkbenchToolbar
                  selectedPattern={selectedPattern}
                  workbenchTab={workbenchTab}
                  onSelectTab={setWorkbenchTab}
                  hasBaseline={Boolean(baselineSnapshot)}
                  speed={sim.speed}
                  onSelectSpeed={handleSelectSpeed}
                  getShareUrl={getShareUrl}
                />

                {workbenchTab === "simulate" && (
                  <div
                    id="wb-panel-simulate"
                    role="tabpanel"
                    aria-labelledby="wb-tab-simulate"
                    className="flex-1 min-h-0 flex flex-col overflow-y-auto custom-scrollbar"
                  >
                    <h2 className="sr-only">
                      {patternEntry?.displayName ?? selectedPattern} Interactive Simulation
                    </h2>

                    <ErrorBoundary
                      sectionName="Topology Canvas"
                      resetKeys={[selectedPattern, workbenchTab]}
                    >
                      <Suspense
                        fallback={
                          <PanelLoadingFallback label="Loading topology canvas..." />
                        }
                      >
                        <TopologyView
                          patternName={selectedPattern}
                          activeScenarioLabel={exactActiveScenario?.label ?? null}
                          nodes={sim.state.nodes}
                          edges={sim.state.edges}
                          events={sim.state.events}
                          activeEdgeKeys={sim.state.activeEdgeKeys}
                          activeNodeIds={sim.state.activeNodeIds}
                          failureInjection={draftConfig?.failureInjection}
                          injectableNodeIds={injectableNodeIds}
                          onQuickNodeFailure={handleQuickNodeFailure}
                          isComputing={sim.isComputing}
                        />
                      </Suspense>
                    </ErrorBoundary>

                    {sim.totalSteps > 0 && (
                      <TimelinePlaybackBar
                        cursor={sim.cursor}
                        totalSteps={sim.totalSteps}
                        isPlaying={sim.isPlaying}
                        isComplete={sim.isComplete}
                        scrubberText={timelineScrubberText}
                        onStepBack={handleStepBack}
                        onPlay={handlePlay}
                        onPause={simPause}
                        onStepForward={handleStepForward}
                        onReplay={handlePlayAgain}
                        onSeek={handleSeek}
                      />
                    )}

                    {/* Post-run Guided Experiment Key Takeaway Callout (mobile/tablet only; desktop shows inside LearnView) */}
                    {showWorkbenchTakeaway &&
                      exactActiveScenario &&
                      activeScenarioTakeaway && (
                        <div
                          role="status"
                          aria-live="polite"
                          className="lg:hidden shrink-0 flex items-start justify-between gap-2 border-t border-emerald-200/80 dark:border-emerald-500/25 bg-emerald-50/85 dark:bg-emerald-950/55 px-3 py-1.5 text-[11px] text-emerald-950 dark:text-emerald-100 animate-fade-in"
                        >
                          <p className="m-0 leading-snug">
                            <span className="font-bold text-emerald-800 dark:text-emerald-300">
                              Takeaway ({exactActiveScenario.label}):{" "}
                            </span>
                            {activeScenarioTakeaway}
                          </p>
                          <button
                            type="button"
                            onClick={() => setDismissedTakeawayKey(takeawayKey)}
                            aria-label="Dismiss takeaway"
                            className="min-h-11 min-w-11 lg:min-h-7 lg:min-w-7 inline-flex items-center justify-center shrink-0 rounded-md text-emerald-800 dark:text-emerald-300 hover:bg-emerald-200/60 dark:hover:bg-emerald-500/20 transition-colors motion-safe:active:scale-[0.95]"
                          >
                            <CloseIcon className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}

                    {(sim.state.metrics || sim.state.isRunning) && (
                      <div className="shrink-0 border-t border-[var(--color-border-light)]">
                        <ErrorBoundary
                          sectionName="Metrics Panel"
                          compact
                          resetKeys={[selectedPattern, workbenchTab]}
                        >
                          <Suspense
                            fallback={
                              <PanelLoadingFallback
                                label="Loading metrics..."
                                compact
                              />
                            }
                          >
                            <MetricsPanel
                              patternName={selectedPattern}
                              metrics={sim.state.metrics}
                              customMetrics={sim.state.customMetrics}
                              latencySeries={sim.state.latencySeries}
                              rateSeries={sim.state.rateSeries}
                              patternSeries={sim.state.patternSeries}
                              isRunning={sim.state.isRunning}
                              recoverableFaults={sim.state.recoverableFaults}
                              lastFaultMessage={sim.state.lastFaultMessage}
                              canPinBaseline={Boolean(sim.latestSnapshot)}
                              isBaselinePinned={Boolean(
                                baselineSnapshot &&
                                  sim.latestSnapshot &&
                                  baselineSnapshot.id === sim.latestSnapshot.id,
                              )}
                              onPinBaseline={handlePinLatestSimulation}
                            />
                          </Suspense>
                        </ErrorBoundary>
                      </div>
                    )}

                    {(sim.totalSteps > 0 || sim.state.events.length > 0) && (
                      <div className="shrink-0 border-t border-[var(--color-border-light)]">
                        <ErrorBoundary
                          sectionName="Event Log"
                          compact
                          resetKeys={[selectedPattern, workbenchTab]}
                        >
                          <Suspense
                            fallback={
                              <PanelLoadingFallback
                                label="Loading event log..."
                                compact
                              />
                            }
                          >
                            <EventLog
                              key={selectedPattern}
                              events={sim.state.events}
                              patternName={selectedPattern}
                              activeStep={sim.cursor}
                              onSeekStep={handleSeek}
                            />
                          </Suspense>
                        </ErrorBoundary>
                      </div>
                    )}
                  </div>
                )}

                {workbenchTab === "compare" && (
                  <div
                    id="wb-panel-compare"
                    role="tabpanel"
                    aria-labelledby="wb-tab-compare"
                    className="flex-1 min-h-0 flex flex-col"
                  >
                    <ErrorBoundary
                      sectionName="Comparison Panel"
                      resetKeys={[selectedPattern, workbenchTab]}
                    >
                      <Suspense
                        fallback={
                          <PanelLoadingFallback label="Loading comparison view..." />
                        }
                      >
                        <ComparisonPanel
                          patternName={selectedPattern}
                          metadata={patternEntry?.metadata}
                          baseline={baselineSnapshot}
                          current={currentSnapshot}
                          onPinCurrent={handlePinBaseline}
                          onSwap={handleSwapComparison}
                          onClearBaseline={handleClearBaseline}
                          onCompareFirstTwoPresets={handleCompareFirstTwoPresets}
                          onCancelCompare={handleCancelCompare}
                          hasTwoPresets={suggestedScenarios.length >= 2}
                        />
                      </Suspense>
                    </ErrorBoundary>
                  </div>
                )}

                {workbenchTab === "evals" && (
                  <div
                    id="wb-panel-evals"
                    role="tabpanel"
                    aria-labelledby="wb-tab-evals"
                    className="flex-1 min-h-0 flex flex-col"
                  >
                    <ErrorBoundary
                      sectionName="Evaluation Suite"
                      resetKeys={[selectedPattern, workbenchTab]}
                    >
                      <Suspense
                        fallback={
                          <PanelLoadingFallback label="Loading evaluation suite..." />
                        }
                      >
                        <EvalPanel
                          patternName={selectedPattern}
                          engineMode={effectiveMode}
                          cachedResult={cachedEval?.result ?? null}
                          cachedExecutedMode={cachedEval?.mode ?? null}
                          cachedElapsedMs={cachedEval?.elapsedMs ?? null}
                          onEvalComplete={handleEvalComplete}
                          onLoadScenarioInLab={handleLoadEvalScenario}
                        />
                      </Suspense>
                    </ErrorBoundary>
                  </div>
                )}
              </div>

              {workbenchTab === "simulate" && (
                <div className="relative z-20 shrink-0 glass-strong rounded-2xl">
                  <ConfigCard
                    key={selectedPattern}
                    isComputing={sim.isComputing}
                    isRunning={sim.state.isRunning}
                    hasRun={sim.totalSteps > 0 || Boolean(sim.state.fatalError)}
                    metadata={patternEntry?.metadata}
                    initialConfig={draftConfig ?? presetConfig}
                    presetConfig={presetConfig}
                    presetVersion={presetVersion}
                    onRun={handleRunCustom}
                    onReset={handleReset}
                    onResetDefaults={handleResetDefaults}
                    onConfigChange={handleDraftConfigChange}
                  />
                </div>
              )}

              {sim.state.fatalError && !sim.isComputing && (
                <div
                  role="alert"
                  className="shrink-0 rounded-xl border border-red-200 dark:border-red-500/35 bg-red-50 dark:bg-red-950/60 px-3.5 py-2.5 text-[12px] text-red-800 dark:text-red-200 animate-fade-in"
                >
                  {sim.state.fatalError}
                </div>
              )}
            </section>
          </main>
        )}

        {appView === "lab" && (
          <footer className="shrink-0">
            <div className="max-w-full w-fit mx-auto rounded-2xl glass-strong px-2.5 py-1.5">
              <div className="flex items-center gap-2 max-w-full">
                <PatternSelector
                  selected={selectedPattern}
                  onSelect={handlePatternSelect}
                  isComputing={sim.isComputing}
                  isRunning={sim.state.isRunning}
                />
                {sim.state.isRunning &&
                  (workbenchTab !== "simulate" || mobileView === "learn") && (
                    <button
                      type="button"
                      onClick={handleReset}
                      aria-label="Cancel simulation"
                      className={`min-h-11 lg:min-h-7 shrink-0 rounded-lg px-3 lg:px-2.5 py-2 lg:py-1 text-[12px] lg:text-[11.5px] font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/15 transition motion-safe:active:scale-[0.98] ${
                        workbenchTab === "simulate" ? "lg:hidden" : ""
                      }`}
                    >
                      Cancel
                    </button>
                  )}
              </div>
            </div>
          </footer>
        )}
      </div>

      {shortcutsOpen && (
        <Suspense fallback={null}>
          <ShortcutsDialog
            open={shortcutsOpen}
            onClose={handleCloseShortcuts}
            shortcutsEnabled={shortcutsEnabled}
            onToggleShortcutsEnabled={handleToggleShortcutsEnabled}
          />
        </Suspense>
      )}
    </>
  );
}
