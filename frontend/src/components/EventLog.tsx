import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { SimulationEvent } from "../types.ts";
import { downloadTextFile, slugifyFilename } from "../engine/clipboard.ts";
import {
  formatEventLogJson,
  formatEventLogText,
  formatSimulationEventLine,
} from "../engine/event-export.ts";
import { resolveRovingIndex } from "../engine/shortcuts.ts";
import { useCopyFeedback } from "../hooks/useCopyFeedback.ts";
import { ChevronRightIcon } from "./UiIcons.tsx";

interface EventLogProps {
  events: SimulationEvent[];
  patternName?: string | null;
  activeStep?: number;
  onSeekStep?: (step: number) => void;
}

export type EventFilter = "all" | "flows" | "states" | "metrics" | "errors";

const MAX_VISIBLE_EVENTS = 120;

const formattedEventLineCache = new WeakMap<SimulationEvent, string>();
const lowerEventLineCache = new WeakMap<SimulationEvent, string>();

function getFormattedEventLine(event: SimulationEvent): string {
  let cached = formattedEventLineCache.get(event);
  if (cached === undefined) {
    cached = formatSimulationEventLine(event);
    formattedEventLineCache.set(event, cached);
  }
  return cached;
}

function getLowerFormattedEventLine(event: SimulationEvent): string {
  let cached = lowerEventLineCache.get(event);
  if (cached === undefined) {
    cached = getFormattedEventLine(event).toLowerCase();
    lowerEventLineCache.set(event, cached);
  }
  return cached;
}

const FILTER_OPTIONS: { id: EventFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "flows", label: "Flows" },
  { id: "states", label: "States" },
  { id: "metrics", label: "Metrics" },
  { id: "errors", label: "Errors" },
];

function matchesFilter(event: SimulationEvent, filter: EventFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "flows":
      return event.type === "request_flow" || event.type === "processing";
    case "states":
      return (
        event.type === "node_state_change" ||
        event.type === "node_start" ||
        event.type === "node_end"
      );
    case "metrics":
      return event.type === "metric" || event.type === "done";
    case "errors":
      return event.type === "error";
  }
}

function eventColor(type: SimulationEvent["type"]): string {
  switch (type) {
    case "node_start":
      return "text-[var(--color-accent)]";
    case "request_flow":
      return "text-[var(--color-text-secondary)]";
    case "node_state_change":
      return "text-amber-800 dark:text-amber-300";
    case "error":
      return "text-red-700 dark:text-red-400";
    case "done":
      return "text-emerald-700 dark:text-emerald-400 font-medium";
    case "metric":
      return "text-indigo-700 dark:text-indigo-400";
    default:
      return "text-[var(--color-text-tertiary)]";
  }
}

function eventIcon(type: SimulationEvent["type"]): string {
  switch (type) {
    case "node_start":
      return "▶";
    case "processing":
      return "⋯";
    case "request_flow":
      return "→";
    case "node_state_change":
      return "◆";
    case "node_end":
      return "■";
    case "metric":
      return "◎";
    case "error":
      return "✕";
    case "done":
      return "✓";
    default:
      return "·";
  }
}

export function filterEvents(
  events: readonly SimulationEvent[],
  filter: EventFilter,
  query: string,
): Array<{ event: SimulationEvent; step: number }> {
  const q = query.trim().toLowerCase();
  const out: Array<{ event: SimulationEvent; step: number }> = [];
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev || !matchesFilter(ev, filter)) continue;
    if (q && !getLowerFormattedEventLine(ev).includes(q)) continue;
    out.push({ event: ev, step: i + 1 });
  }
  return out;
}

export function computeEventFilterCounts(
  events: readonly SimulationEvent[],
): Record<EventFilter, number> {
  const counts: Record<EventFilter, number> = {
    all: events.length,
    flows: 0,
    states: 0,
    metrics: 0,
    errors: 0,
  };
  for (const ev of events) {
    if (ev.type === "request_flow" || ev.type === "processing") {
      counts.flows += 1;
    } else if (
      ev.type === "node_state_change" ||
      ev.type === "node_start" ||
      ev.type === "node_end"
    ) {
      counts.states += 1;
    } else if (ev.type === "metric" || ev.type === "done") {
      counts.metrics += 1;
    } else if (ev.type === "error") {
      counts.errors += 1;
    }
  }
  return counts;
}

export function shouldRestoreAutoScrollPin(
  prevCount: number,
  nextCount: number,
): boolean {
  return nextCount === 0 || nextCount < prevCount;
}

export interface EventLogListProps {
  visibleEvents: ReadonlyArray<{ event: SimulationEvent; step: number; text: string }>;
  isTruncated: boolean;
  totalFiltered: number;
  activeStep?: number;
  onSeekStep?: (step: number) => void;
  onClearFilters: () => void;
}

export const EventLogList = memo(function EventLogList({
  visibleEvents,
  isTruncated,
  totalFiltered,
  activeStep,
  onSeekStep,
  onClearFilters,
}: EventLogListProps) {
  if (visibleEvents.length === 0) {
    return (
      <div className="flex items-center justify-center gap-2 text-[11px] leading-[18px] text-[var(--color-text-tertiary)] py-1.5">
        <span>No events match the current filter.</span>
        <button
          type="button"
          onClick={onClearFilters}
          className="min-h-11 lg:min-h-6 rounded-md border border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] px-3 lg:px-2 py-2 lg:py-0.5 text-[12px] lg:text-[10px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] hover:border-[var(--color-accent)]/50 transition-colors"
        >
          Clear filters
        </button>
      </div>
    );
  }

  return (
    <>
      {isTruncated && (
        <div className="text-[10px] leading-[18px] font-medium tabular-nums text-[var(--color-text-tertiary)] border-b border-[var(--color-border-light)]">
          Showing latest {MAX_VISIBLE_EVENTS} of {totalFiltered} events
        </div>
      )}
      {visibleEvents.map(({ event, step, text }) => {
        const isActive = activeStep !== undefined && activeStep === step;
        if (onSeekStep) {
          return (
            <div
              key={step}
              className={`rounded-sm ${
                isActive
                  ? "bg-blue-50/90 dark:bg-blue-500/15 ring-1 ring-inset ring-blue-200/80 dark:ring-blue-400/35"
                  : ""
              }`}
            >
              <button
                type="button"
                onClick={() => onSeekStep(step)}
                aria-current={isActive ? "step" : undefined}
                title={`Jump timeline to step #${step}`}
                className={`w-full text-left font-mono text-[12px] lg:text-[10.5px] leading-[18px] min-h-11 lg:min-h-[18px] py-2 lg:py-0 flex items-start gap-1.5 rounded-sm px-1 hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-accent)] transition-colors ${eventColor(event.type)}`}
              >
                <span className="shrink-0 text-[9.5px] tabular-nums text-[var(--color-text-tertiary)] min-w-[24px] text-right">
                  #{step}
                </span>
                <span className="shrink-0 w-3 text-center opacity-70" aria-hidden="true">
                  {eventIcon(event.type)}
                </span>
                <span className="break-words min-w-0">{text}</span>
              </button>
            </div>
          );
        }

        return (
          <div
            key={step}
            aria-current={isActive ? "step" : undefined}
            className={`font-mono text-[10.5px] leading-[18px] min-h-[18px] flex items-start gap-1.5 rounded-sm px-1 ${
              isActive
                ? "bg-blue-50/90 dark:bg-blue-500/15 ring-1 ring-inset ring-blue-200/80 dark:ring-blue-400/35"
                : ""
            } ${eventColor(event.type)}`}
          >
            <span className="shrink-0 text-[9.5px] tabular-nums text-[var(--color-text-tertiary)] min-w-[24px] text-right">
              #{step}
            </span>
            <span className="shrink-0 w-3 text-center opacity-70" aria-hidden="true">
              {eventIcon(event.type)}
            </span>
            <span className="break-words min-w-0">{text}</span>
          </div>
        );
      })}
    </>
  );
});

export const EventLog = memo(function EventLog({
  events,
  patternName,
  activeStep,
  onSeekStep,
}: EventLogProps) {
  const logId = useId();
  const bodyId = `${logId}-body`;
  const searchId = `${logId}-search`;
  const [open, setOpen] = useState(
    () =>
      !(
        typeof window !== "undefined" &&
        window.innerWidth >= 1024 &&
        window.innerHeight < 960
      ),
  );
  const [filter, setFilter] = useState<EventFilter>("all");
  const [query, setQuery] = useState("");
  const [filterAnnouncement, setFilterAnnouncement] = useState("");
  const { feedback: copyFeedback, triggerCopy } = useCopyFeedback(patternName, 2200);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const filterButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const pinnedToBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const prevEventsLengthRef = useRef(events.length);
  const prevFilteredLengthRef = useRef(0);
  const prevOpenRef = useRef(open);
  const prevFilterKeyRef = useRef(`${filter}\0${query}`);
  const prevAnnouncedFilterRef = useRef(`${filter}\0${query}`);

  const hasActiveFilter = filter !== "all" || query.trim().length > 0;

  const filterCounts = useMemo(
    () => (open ? computeEventFilterCounts(events) : null),
    [events, open],
  );

  const filtered = useMemo(
    () => (open ? filterEvents(events, filter, query) : []),
    [events, filter, query, open],
  );

  const visibleEvents = useMemo(() => {
    if (!open) return [];
    const start = Math.max(0, filtered.length - MAX_VISIBLE_EVENTS);
    const out: Array<{ event: SimulationEvent; step: number; text: string }> = [];
    for (let i = start; i < filtered.length; i++) {
      const item = filtered[i]!;
      out.push({
        event: item.event,
        step: item.step,
        text: getFormattedEventLine(item.event),
      });
    }
    return out;
  }, [filtered, open]);

  const collapsedSummary = useMemo(() => {
    if (open) return null;
    if (events.length === 0) {
      return {
        count: 0,
        latest: null as { event: SimulationEvent; step: number; text: string } | null,
      };
    }
    if (!hasActiveFilter) {
      const last = events[events.length - 1]!;
      return {
        count: events.length,
        latest: {
          event: last,
          step: events.length,
          text: getFormattedEventLine(last),
        },
      };
    }
    const q = query.trim().toLowerCase();
    let count = 0;
    let latestEvent: SimulationEvent | null = null;
    let latestStep = 0;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev || !matchesFilter(ev, filter)) continue;
      if (q && !getLowerFormattedEventLine(ev).includes(q)) continue;
      count += 1;
      latestEvent = ev;
      latestStep = i + 1;
    }
    return {
      count,
      latest: latestEvent
        ? {
            event: latestEvent,
            step: latestStep,
            text: getFormattedEventLine(latestEvent),
          }
        : null,
    };
  }, [events, filter, query, hasActiveFilter, open]);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    if (el.scrollHeight <= el.clientHeight + 2) {
      pinnedToBottomRef.current = true;
      lastScrollTopRef.current = el.scrollTop;
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom < 24) {
      pinnedToBottomRef.current = true;
    } else if (el.scrollTop < lastScrollTopRef.current) {
      pinnedToBottomRef.current = false;
    }
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  useEffect(() => {
    const didRewind = shouldRestoreAutoScrollPin(
      prevEventsLengthRef.current,
      events.length,
    );
    const prevFilteredLength = prevFilteredLengthRef.current;
    const filterKey = `${filter}\0${query}`;
    const filterChanged = prevFilterKeyRef.current !== filterKey;
    const justOpened = open && !prevOpenRef.current;

    prevEventsLengthRef.current = events.length;
    prevFilteredLengthRef.current = filtered.length;
    prevFilterKeyRef.current = filterKey;
    prevOpenRef.current = open;

    if (didRewind || filterChanged) {
      pinnedToBottomRef.current = true;
    }

    if (!open || events.length === 0 || !pinnedToBottomRef.current) return;

    const filteredIncreased = filtered.length > prevFilteredLength;
    if (!filteredIncreased && !didRewind && !filterChanged && !justOpened) {
      return;
    }

    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
  }, [events.length, filtered.length, filter, query, open]);

  useEffect(() => {
    const key = `${filter}\0${query}`;
    if (prevAnnouncedFilterRef.current === key) return;
    prevAnnouncedFilterRef.current = key;
    if (events.length === 0) {
      setFilterAnnouncement("");
      return;
    }
    const count = open ? filtered.length : (collapsedSummary?.count ?? 0);
    setFilterAnnouncement(
      count === 0
        ? "No events match the current filter."
        : `Showing ${count} of ${events.length} events.`,
    );
  }, [filter, query, open, filtered.length, collapsedSummary?.count, events.length]);

  const handleFilterKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
      const nextIndex = resolveRovingIndex(
        event.key,
        index,
        FILTER_OPTIONS.length,
        true,
      );
      if (nextIndex === null) return;
      event.preventDefault();
      const nextOpt = FILTER_OPTIONS[nextIndex];
      if (!nextOpt) return;
      setFilter(nextOpt.id);
      filterButtonRefs.current[nextIndex]?.focus();
    },
    [],
  );

  const handleClearFilters = useCallback(() => {
    setFilter("all");
    setQuery("");
    searchInputRef.current?.focus();
  }, []);

  const handleCopyEvents = useCallback(async () => {
    if (filtered.length === 0) return;
    const payload = formatEventLogText(
      filtered.map((item) => item.event),
      {
        ...(patternName ? { patternName } : {}),
        filter,
        query,
        steps: filtered.map((item) => item.step),
      },
    );
    await triggerCopy(payload);
  }, [filtered, patternName, filter, query, triggerCopy]);

  const handleExportJson = useCallback(() => {
    if (filtered.length === 0) return;
    const json = formatEventLogJson(
      filtered.map((item) => item.event),
      {
        ...(patternName ? { patternName } : {}),
        filter,
        query,
        steps: filtered.map((item) => item.step),
      },
    );
    const slug = slugifyFilename(patternName, "simulation");
    downloadTextFile(`${slug}-events.json`, json, "application/json;charset=utf-8");
  }, [filtered, patternName, filter, query]);

  if (events.length === 0) return null;

  const filteredCount = open ? filtered.length : (collapsedSummary?.count ?? 0);
  const isTruncated = filtered.length > MAX_VISIBLE_EVENTS;
  const latestCollapsed = collapsedSummary?.latest ?? null;
  const copyAriaLabel =
    copyFeedback === "copied"
      ? "Copied — filtered events copied"
      : copyFeedback === "failed"
        ? "Unavailable — clipboard unavailable"
        : "Copy — copy filtered events";
  const statusAnnouncement =
    copyFeedback === "copied"
      ? "Filtered events copied to clipboard"
      : copyFeedback === "failed"
        ? "Clipboard copy unavailable"
        : filterAnnouncement;

  return (
    <div className="flex flex-col">
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {statusAnnouncement}
      </div>

      {/* Header with collapse toggle, filters, search, export, or collapsed 1-line preview */}
      <div
        className={`sdp-eventlog-bar shrink-0 flex items-center justify-between gap-x-2 gap-y-1.5 px-3 py-1.5 bg-[var(--color-surface-bar)] ${
          open ? "flex-wrap border-b border-[var(--color-border-light)]" : ""
        }`}
      >
        <div
          className={`flex items-center gap-1.5 ${
            open ? "shrink-0" : "min-w-0 flex-1"
          }`}
        >
          <button
            type="button"
            onClick={() => setOpen((prev) => !prev)}
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            className="min-h-11 lg:min-h-6 py-2 lg:py-0.5 inline-flex items-center gap-1 text-[11px] lg:text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)] transition-colors shrink-0 mr-0.5"
          >
            <ChevronRightIcon
              className={`h-3 w-3 transition-transform ${open ? "rotate-90" : ""}`}
            />
            <span>Events</span>
          </button>

          {!open && hasActiveFilter && (
            <span className="shrink-0 rounded bg-blue-50 dark:bg-blue-950/65 border border-blue-200/80 dark:border-blue-500/35 px-1.5 py-0 text-[9.5px] font-medium text-blue-700 dark:text-blue-200">
              {filter !== "all" ? filter : "filtered"}
            </span>
          )}

          {!open &&
            (latestCollapsed ? (
              <span
                className={`min-w-0 flex-1 truncate font-mono text-[10.5px] ${eventColor(latestCollapsed.event.type)}`}
              >
                <span className="mr-1 opacity-70" aria-hidden="true">
                  {eventIcon(latestCollapsed.event.type)}
                </span>
                <span className="mr-1 text-[var(--color-text-tertiary)] tabular-nums">
                  #{latestCollapsed.step}
                </span>
                {latestCollapsed.text}
              </span>
            ) : (
              <span className="min-w-0 flex-1 truncate text-[10.5px] italic text-[var(--color-text-tertiary)]">
                No matching events
              </span>
            ))}
        </div>

        {open && filterCounts && (
          <div
            className="order-last lg:order-none w-full lg:w-auto lg:flex-1 flex items-center gap-1 lg:gap-0.5 overflow-x-auto no-scrollbar px-1 py-1 -my-1"
            role="radiogroup"
            aria-label="Filter event log"
          >
            {FILTER_OPTIONS.map((opt, index) => {
              const active = filter === opt.id;
              const count = filterCounts[opt.id];
              const emphasizeErrors = opt.id === "errors" && count > 0 && !active;
              return (
                <button
                  key={opt.id}
                  ref={(el) => {
                    filterButtonRefs.current[index] = el;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={active ? 0 : -1}
                  onClick={() => setFilter(opt.id)}
                  onKeyDown={(event) => handleFilterKeyDown(event, index)}
                  className={`min-h-11 lg:min-h-6 inline-flex items-center shrink-0 rounded-md px-3 lg:px-2 py-2 lg:py-0.5 text-[12px] lg:text-[10px] font-medium tabular-nums transition-colors motion-safe:active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ${
                    active
                      ? "bg-[var(--color-accent-solid)] text-white focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--color-canvas)]"
                      : emphasizeErrors
                        ? "bg-red-50/85 dark:bg-red-950/65 text-red-700 dark:text-red-300 border border-red-200/80 dark:border-red-500/35 font-semibold hover:bg-red-100/80 dark:hover:bg-red-950/90"
                        : "text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)]"
                  }`}
                >
                  {opt.label} ({count})
                </button>
              );
            })}
          </div>
        )}

        <div className="flex items-center gap-1.5 min-w-0 max-w-full flex-wrap">
          {open && (
            <>
              <div className="relative flex items-center">
                <input
                  ref={searchInputRef}
                  id={searchId}
                  name="event-log-search"
                  type="text"
                  role="searchbox"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && query.length > 0) {
                      e.preventDefault();
                      e.stopPropagation();
                      setQuery("");
                    }
                  }}
                  placeholder="Filter node / req..."
                  aria-label="Search event log"
                  className={`min-h-11 lg:min-h-0 w-40 sm:w-44 lg:w-32 rounded-md bg-[var(--color-surface-tertiary)] border border-[var(--color-border-control)] pl-2.5 lg:pl-2 py-2 lg:py-0.5 text-base lg:text-[10.5px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-tertiary)] focus-visible:outline-none focus-visible:border-[var(--color-accent)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] transition-colors ${
                    query.length > 0 ? "pr-11 lg:pr-5" : "pr-2.5 lg:pr-2"
                  }`}
                />
                {query.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery("");
                      searchInputRef.current?.focus();
                    }}
                    aria-label="Clear event search"
                    className="absolute right-0 lg:right-1 inline-flex h-11 w-11 lg:h-4 lg:w-4 items-center justify-center rounded text-[14px] lg:text-[11px] text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)]"
                  >
                    ×
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => void handleCopyEvents()}
                disabled={filtered.length === 0}
                aria-label={copyAriaLabel}
                className={`min-h-11 lg:min-h-6 inline-flex items-center rounded-md border px-3 lg:px-1.5 py-2 lg:py-0.5 text-[12px] lg:text-[10px] font-medium disabled:opacity-40 transition motion-safe:active:scale-[0.98] ${
                  copyFeedback === "copied"
                    ? "border-emerald-300 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200"
                    : copyFeedback === "failed"
                      ? "border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200"
                      : "border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] hover:border-[var(--color-accent)]/50"
                }`}
              >
                {copyFeedback === "copied"
                  ? "Copied"
                  : copyFeedback === "failed"
                    ? "Unavailable"
                    : "Copy"}
              </button>

              <button
                type="button"
                onClick={handleExportJson}
                disabled={filtered.length === 0}
                aria-label="JSON — export filtered events"
                className="min-h-11 lg:min-h-6 inline-flex items-center rounded-md border border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] px-3 lg:px-1.5 py-2 lg:py-0.5 text-[12px] lg:text-[10px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-strong)] disabled:opacity-40 transition motion-safe:active:scale-[0.98]"
              >
                JSON
              </button>
            </>
          )}
          <span className="font-mono text-[10px] text-[var(--color-text-tertiary)] tabular-nums shrink-0">
            {open || hasActiveFilter ? `${filteredCount}/${events.length}` : events.length}
          </span>
        </div>
      </div>

      {/* Scrollable rows — stationary vertical padding + exact 18px line grid prevents half-clipped rows */}
      {open && (
        <div id={bodyId} className="py-1.5">
          <div
            ref={scrollContainerRef}
            onScroll={handleScroll}
            className="max-h-[160px] lg:max-h-[72px] overflow-y-auto [overflow-anchor:none] custom-scrollbar px-3"
          >
            <EventLogList
              visibleEvents={visibleEvents}
              isTruncated={isTruncated}
              totalFiltered={filtered.length}
              activeStep={activeStep}
              onSeekStep={onSeekStep}
              onClearFilters={handleClearFilters}
            />
          </div>
        </div>
      )}
    </div>
  );
});
