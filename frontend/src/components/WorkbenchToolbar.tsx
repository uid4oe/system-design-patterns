import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { copyTextToClipboard } from "../engine/clipboard.ts";
import { isEditableElement, resolveRovingIndex } from "../engine/shortcuts.ts";
import type { WorkbenchTab } from "../engine/url-state.ts";
import type { PlaybackSpeed } from "../types.ts";
import { CheckIcon, CloseIcon, PlayIcon } from "./UiIcons.tsx";

const WORKBENCH_TABS: readonly { id: WorkbenchTab; label: string }[] = [
  { id: "simulate", label: "Simulate" },
  { id: "compare", label: "Compare" },
  { id: "evals", label: "Evals" },
];

const SPEED_OPTIONS: readonly { value: PlaybackSpeed; label: string }[] = [
  { value: 0.5, label: "0.5x" },
  { value: 1, label: "1x" },
  { value: 2, label: "2x" },
  { value: 4, label: "4x" },
  { value: "instant", label: "Instant" },
];

export interface WorkbenchToolbarProps {
  selectedPattern: string;
  workbenchTab: WorkbenchTab;
  onSelectTab: (tab: WorkbenchTab) => void;
  hasBaseline: boolean;
  speed: PlaybackSpeed;
  onSelectSpeed: (speed: PlaybackSpeed) => void;
  getShareUrl: () => string;
}

export const WorkbenchToolbar = memo(function WorkbenchToolbar({
  selectedPattern,
  workbenchTab,
  onSelectTab,
  hasBaseline,
  speed,
  onSelectSpeed,
  getShareUrl,
}: WorkbenchToolbarProps) {
  const [shareFeedback, setShareFeedback] = useState<"copied" | "fallback" | null>(null);
  const [shareFallbackUrl, setShareFallbackUrl] = useState<string | null>(null);

  const shareFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shareReqSeqRef = useRef(0);
  const shareContainerRef = useRef<HTMLDivElement>(null);
  const sharePopoverRef = useRef<HTMLDivElement | null>(null);
  const shareButtonRef = useRef<HTMLButtonElement>(null);
  const shareFallbackInputRef = useRef<HTMLInputElement>(null);
  const speedButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const workbenchTabRefs = useRef<Record<WorkbenchTab, HTMLButtonElement | null>>({
    simulate: null,
    compare: null,
    evals: null,
  });

  const clearShareFeedbackTimer = useCallback(() => {
    if (shareFeedbackTimerRef.current !== null) {
      clearTimeout(shareFeedbackTimerRef.current);
      shareFeedbackTimerRef.current = null;
    }
  }, []);

  const dismissShareFallback = useCallback(
    (restoreFocus = false) => {
      shareReqSeqRef.current += 1;
      clearShareFeedbackTimer();
      setShareFallbackUrl(null);
      setShareFeedback(null);
      if (restoreFocus) {
        shareButtonRef.current?.focus();
      }
    },
    [clearShareFeedbackTimer],
  );

  useEffect(() => {
    return () => {
      shareReqSeqRef.current += 1;
      clearShareFeedbackTimer();
    };
  }, [clearShareFeedbackTimer]);

  useEffect(() => {
    shareReqSeqRef.current += 1;
    clearShareFeedbackTimer();
    setShareFallbackUrl(null);
    setShareFeedback(null);
  }, [selectedPattern, workbenchTab, clearShareFeedbackTimer]);

  useEffect(() => {
    if (!shareFallbackUrl) return;
    const input = shareFallbackInputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [shareFallbackUrl]);

  useEffect(() => {
    if (!shareFallbackUrl) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      const activeEl = event.target instanceof Node ? event.target : document.activeElement;
      const focusInSelf =
        Boolean(sharePopoverRef.current?.contains(activeEl)) ||
        Boolean(shareContainerRef.current?.contains(activeEl));
      const activeOverlay =
        activeEl instanceof Element
          ? activeEl.closest('[data-dismissible-overlay="true"]')
          : null;
      const hasOpenTooltip = Boolean(
        document.querySelector('[data-overlay-layer="tooltip"]'),
      );
      if (
        !focusInSelf &&
        (activeOverlay || hasOpenTooltip || isEditableElement(activeEl))
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      dismissShareFallback(true);
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (!(event.target instanceof Node)) return;
      const target = event.target;
      if (
        !shareContainerRef.current?.contains(target) &&
        !sharePopoverRef.current?.contains(target)
      ) {
        dismissShareFallback(false);
      }
    };

    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [shareFallbackUrl, dismissShareFallback]);

  const handleSharePopoverBlur = useCallback(
    (event: ReactFocusEvent<HTMLDivElement>) => {
      if (!shareFallbackUrl) return;
      const next = event.relatedTarget;
      if (
        next instanceof Node &&
        !sharePopoverRef.current?.contains(next) &&
        !shareContainerRef.current?.contains(next)
      ) {
        dismissShareFallback(false);
      }
    },
    [shareFallbackUrl, dismissShareFallback],
  );

  const handleShareLink = useCallback(async () => {
    const shareUrl = getShareUrl();
    if (!shareUrl) return;
    const seq = ++shareReqSeqRef.current;
    const copied = await copyTextToClipboard(shareUrl);
    if (shareReqSeqRef.current !== seq) return;

    clearShareFeedbackTimer();
    if (copied) {
      setShareFallbackUrl(null);
      setShareFeedback("copied");
      shareFeedbackTimerRef.current = setTimeout(() => {
        if (shareReqSeqRef.current !== seq) return;
        shareFeedbackTimerRef.current = null;
        setShareFeedback((prev) => (prev === "copied" ? null : prev));
      }, 2400);
    } else {
      setShareFeedback("fallback");
      setShareFallbackUrl(shareUrl);
      const input = shareFallbackInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    }
  }, [getShareUrl, clearShareFeedbackTimer]);

  const handleWorkbenchTabKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
      const nextIndex = resolveRovingIndex(event.key, index, WORKBENCH_TABS.length);
      if (nextIndex === null) return;
      event.preventDefault();
      const nextTab = WORKBENCH_TABS[nextIndex];
      if (!nextTab) return;
      onSelectTab(nextTab.id);
      workbenchTabRefs.current[nextTab.id]?.focus();
    },
    [onSelectTab],
  );

  const handleSpeedKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
      const nextIndex = resolveRovingIndex(
        event.key,
        index,
        SPEED_OPTIONS.length,
        true,
      );
      if (nextIndex === null) return;
      event.preventDefault();
      const nextOpt = SPEED_OPTIONS[nextIndex];
      if (!nextOpt) return;
      onSelectSpeed(nextOpt.value);
      speedButtonRefs.current[nextIndex]?.focus();
    },
    [onSelectSpeed],
  );

  const shareAriaLabel =
    shareFeedback === "copied"
      ? "Copied — link copied"
      : shareFeedback === "fallback"
        ? "Copy URL — open link box"
        : "Share — copy link";

  return (
    <div className="relative z-30 shrink-0 flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--color-border-light)] bg-[var(--color-surface-bar)] flex-wrap">
      <div role="tablist" aria-label="Workbench mode" className="flex items-center gap-1">
        {WORKBENCH_TABS.map((tab, index) => {
          const active = workbenchTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                workbenchTabRefs.current[tab.id] = el;
              }}
              id={`wb-tab-${tab.id}`}
              type="button"
              role="tab"
              tabIndex={active ? 0 : -1}
              aria-selected={active}
              aria-controls={active ? `wb-panel-${tab.id}` : undefined}
              onClick={() => onSelectTab(tab.id)}
              onKeyDown={(event) => handleWorkbenchTabKeyDown(event, index)}
              className={`min-h-11 lg:min-h-0 rounded-lg px-3 lg:px-2.5 py-2 lg:py-1 text-[12.5px] lg:text-[11.5px] font-semibold transition motion-safe:active:scale-[0.98] flex items-center gap-1.5 ${
                active
                  ? "sdp-primary-btn bg-[var(--color-accent-solid)] text-white"
                  : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)]"
              }`}
            >
              {tab.label}
              {tab.id === "compare" && hasBaseline && (
                <span
                  className={`sdp-tab-badge rounded-full px-1 text-[10px] font-bold ${
                    active
                      ? "bg-white text-blue-700"
                      : "bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-200"
                  }`}
                >
                  A
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-1.5 flex-wrap">
        {workbenchTab === "simulate" && (
          <div className="flex items-center gap-1 lg:gap-0.5 flex-wrap" role="radiogroup" aria-label="Playback speed">
            {SPEED_OPTIONS.map((opt, index) => {
              const active = speed === opt.value;
              return (
                <button
                  key={String(opt.value)}
                  ref={(el) => {
                    speedButtonRefs.current[index] = el;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={active ? 0 : -1}
                  onClick={() => onSelectSpeed(opt.value)}
                  onKeyDown={(event) => handleSpeedKeyDown(event, index)}
                  className={`min-h-11 min-w-11 lg:min-h-6 lg:min-w-0 inline-flex items-center justify-center rounded-md px-2 lg:px-1.5 py-1.5 lg:py-1 text-[11.5px] lg:text-[10px] font-medium transition motion-safe:active:scale-[0.96] ${
                    opt.value === "instant" ? "font-sans" : "font-mono tabular-nums"
                  } ${
                    active
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                      : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}

        <div
          ref={shareContainerRef}
          data-dismissible-overlay={shareFallbackUrl !== null ? "true" : undefined}
          data-overlay-layer={shareFallbackUrl !== null ? "popover" : undefined}
          onBlur={handleSharePopoverBlur}
          className="relative flex items-center"
        >
          <button
            ref={shareButtonRef}
            type="button"
            onClick={() => void handleShareLink()}
            aria-label={shareAriaLabel}
            aria-expanded={shareFallbackUrl !== null ? true : undefined}
            title="Copy shareable URL with current parameters & autorun"
            className={`min-w-[74px] min-h-11 lg:min-h-6 inline-flex items-center justify-center gap-1 rounded-lg border px-3 lg:px-2 py-2 lg:py-1 text-[12px] lg:text-[10.5px] font-semibold transition motion-safe:active:scale-[0.98] ${
              shareFeedback === "copied"
                ? "border-emerald-300 dark:border-emerald-500/40 bg-emerald-50/85 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200"
                : shareFeedback === "fallback"
                  ? "border-amber-300 dark:border-amber-500/40 bg-amber-50/90 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200"
                  : "border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] hover:border-[var(--color-accent)]/50"
            }`}
          >
            {shareFeedback === "copied" ? (
              <CheckIcon className="h-3 w-3 shrink-0" />
            ) : (
              <svg
                className="h-3 w-3 shrink-0"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244"
                />
              </svg>
            )}
            <span>
              {shareFeedback === "copied"
                ? "Copied"
                : shareFeedback === "fallback"
                  ? "Copy URL"
                  : "Share"}
            </span>
          </button>
          <span className="sr-only" role="status" aria-live="polite">
            {shareFeedback === "copied"
              ? "Shareable link copied to clipboard"
              : shareFeedback === "fallback"
                ? "Clipboard unavailable. Copy the selected shareable URL manually."
                : ""}
          </span>
        </div>
      </div>

      {shareFallbackUrl !== null && (
        <div
          ref={sharePopoverRef}
          role="region"
          aria-label="Shareable scenario URL"
          data-dismissible-overlay="true"
          data-overlay-layer="popover"
          onBlur={handleSharePopoverBlur}
          className="absolute top-full right-3 z-40 mt-1.5 w-72 max-w-[calc(100%-1.5rem)] rounded-xl border border-amber-300/90 dark:border-amber-500/40 sdp-popover-surface p-2.5 backdrop-blur-md space-y-1.5 animate-fade-in"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-amber-950 dark:text-amber-200">
              Copy shareable URL
            </span>
            <button
              type="button"
              onClick={() => dismissShareFallback(true)}
              aria-label="Close shareable URL popover"
              className="min-h-11 min-w-11 lg:min-h-6 lg:min-w-6 inline-flex items-center justify-center rounded-md text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)] transition-colors"
            >
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
          <input
            ref={shareFallbackInputRef}
            type="text"
            readOnly
            value={shareFallbackUrl}
            aria-label="Shareable scenario URL"
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.currentTarget.select()}
            className="w-full min-h-11 lg:min-h-0 rounded-lg border border-[var(--color-border-control)] bg-[var(--color-surface-tertiary)] px-2 py-1 font-mono text-base lg:text-[11px] text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:border-[var(--color-accent)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          />
          <p className="m-0 text-[10.5px] text-[var(--color-text-secondary)]">
            Press ⌘C / Ctrl+C to copy
          </p>
        </div>
      )}
    </div>
  );
});

export interface TimelinePlaybackBarProps {
  cursor: number;
  totalSteps: number;
  isPlaying: boolean;
  isComplete?: boolean;
  scrubberText: string;
  onStepBack: () => void;
  onPlay: () => void;
  onPause: () => void;
  onStepForward: () => void;
  onReplay: () => void;
  onSeek: (step: number) => void;
}

export const TimelinePlaybackBar = memo(function TimelinePlaybackBar({
  cursor,
  totalSteps,
  isPlaying,
  isComplete,
  scrubberText,
  onStepBack,
  onPlay,
  onPause,
  onStepForward,
  onReplay,
  onSeek,
}: TimelinePlaybackBarProps) {
  const showPlayAgain =
    isComplete ?? (totalSteps > 0 && cursor >= totalSteps && !isPlaying);

  return (
    <div className="sdp-timeline-bar shrink-0 flex items-center gap-1.5 sm:gap-2 px-3 py-1.5 border-t border-[var(--color-border-light)] bg-[var(--color-surface-bar)] flex-wrap sm:flex-nowrap">
      <div className="flex items-center gap-1 lg:gap-1">
        {showPlayAgain ? (
          <button
            type="button"
            onClick={onReplay}
            aria-label="Play again — replay simulation from step 0"
            title="Play again from step 0 (Space or R)"
            className="sdp-primary-btn min-h-11 lg:min-h-6 inline-flex items-center gap-1.5 rounded-lg bg-[var(--color-accent-solid)] px-3 lg:px-2.5 py-2 lg:py-0.5 text-[12px] lg:text-[11px] font-semibold text-white hover:bg-[var(--color-accent-solid-hover)] transition motion-safe:active:scale-[0.98] shrink-0"
          >
            <svg
              className="h-3.5 w-3.5 lg:h-3 lg:w-3 shrink-0"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2.2}
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3" />
            </svg>
            <span>Play again</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={isPlaying ? onPause : onPlay}
            aria-label={isPlaying ? "Pause playback" : "Play timeline"}
            title={isPlaying ? "Pause (Space)" : "Play (Space)"}
            className={`min-h-11 lg:min-h-6 inline-flex items-center gap-1.5 rounded-lg px-3 lg:px-2.5 py-2 lg:py-0.5 text-[12px] lg:text-[11px] font-semibold transition motion-safe:active:scale-[0.98] shrink-0 ${
              isPlaying
                ? "border border-blue-200/90 dark:border-blue-400/35 bg-blue-50 dark:bg-blue-500/15 text-[var(--color-accent)] hover:bg-blue-100/80 dark:hover:bg-blue-500/25"
                : "sdp-primary-btn bg-[var(--color-accent-solid)] text-white hover:bg-[var(--color-accent-solid-hover)]"
            }`}
          >
            {isPlaying ? (
              <>
                <svg className="h-3.5 w-3.5 lg:h-3 lg:w-3 shrink-0" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6.75 5.25a.75.75 0 0 1 .75-.75H9a.75.75 0 0 1 .75.75v13.5a.75.75 0 0 1-.75.75H7.5a.75.75 0 0 1-.75-.75V5.25Zm7.5 0A.75.75 0 0 1 15 4.5h1.5a.75.75 0 0 1 .75.75v13.5a.75.75 0 0 1-.75.75H15a.75.75 0 0 1-.75-.75V5.25Z" />
                </svg>
                <span>Pause</span>
              </>
            ) : (
              <>
                <PlayIcon filled className="h-3.5 w-3.5 lg:h-3 lg:w-3 shrink-0" />
                <span>Play</span>
              </>
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onStepBack}
          disabled={cursor <= 0}
          aria-label="Step back"
          title="Step back (←)"
          className="min-h-11 min-w-11 lg:min-h-6 lg:min-w-6 inline-flex items-center justify-center rounded-md text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] disabled:opacity-30 transition motion-safe:active:scale-[0.94]"
        >
          <svg
            className="h-4 w-4 lg:h-3.5 lg:w-3.5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden="true"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5 8.25 12l7.5-7.5" />
          </svg>
        </button>

        <button
          type="button"
          onClick={onStepForward}
          disabled={cursor >= totalSteps}
          aria-label="Step forward"
          title="Step forward (→)"
          className="min-h-11 min-w-11 lg:min-h-6 lg:min-w-6 inline-flex items-center justify-center rounded-md text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] disabled:opacity-30 transition motion-safe:active:scale-[0.94]"
        >
          <svg
            className="h-4 w-4 lg:h-3.5 lg:w-3.5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden="true"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" />
          </svg>
        </button>

        {!showPlayAgain && (
          <button
            type="button"
            onClick={onReplay}
            aria-label="Replay simulation"
            title="Replay timeline from step 0 (R)"
            className="min-h-11 min-w-11 lg:min-h-6 lg:min-w-6 inline-flex items-center justify-center rounded-md text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] transition motion-safe:active:scale-[0.94]"
          >
            <svg
              className="h-4 w-4 lg:h-3.5 lg:w-3.5"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 15 3 9m0 0 6-6M3 9h12a6 6 0 0 1 0 12h-3" />
            </svg>
          </button>
        )}
      </div>

      <div className="flex-1 min-w-[120px] flex items-center min-h-11 lg:min-h-7">
        <input
          id="timeline-scrubber"
          name="timeline-scrubber"
          data-timeline-scrubber="true"
          type="range"
          min={0}
          max={totalSteps}
          value={cursor}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label="Timeline scrubber"
          aria-valuetext={scrubberText}
          title={scrubberText}
          style={
            {
              "--range-pct": `${totalSteps > 0 ? (cursor / totalSteps) * 100 : 0}%`,
            } as CSSProperties
          }
          className="sdp-range w-full"
        />
      </div>

      <span className="font-mono text-[10.5px] lg:text-[10px] text-[var(--color-text-secondary)] tabular-nums shrink-0">
        step {cursor} / {totalSteps}
      </span>
    </div>
  );
});
