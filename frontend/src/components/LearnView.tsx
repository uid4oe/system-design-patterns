import { memo, useEffect, useState } from "react";
import type { PatternMetadata } from "../types.ts";
import { getPatternPresetGroup } from "../data/pattern-presets.ts";
import { getCachedPatternGuide, loadPatternGuide } from "../data/guide-loader.ts";
import {
  PATTERN_CATEGORY_LABELS,
  type PatternGuideContent,
  type PatternPresetGroup,
  type ScenarioStudyNotes,
  type SuggestedScenarioPreset,
} from "../data/pattern-types.ts";
import { getPatternMetadata } from "../engine/local-registry.ts";
import { CollapsibleSection } from "./CollapsibleSection.tsx";
import { ArchitectureDiagram } from "./ArchitectureDiagram.tsx";
import { PatternIcon } from "./PatternIcons.tsx";
import { ScenarioBadges } from "./ScenarioBadges.tsx";
import { CheckIcon, PlayIcon, WarningIcon } from "./UiIcons.tsx";

/* ── Section Icons ──────────────────────────────────────────── */

const iconTarget = (
  <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M15 10.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 10.5c0 7.142-7.5 11.25-7.5 11.25S4.5 17.642 4.5 10.5a7.5 7.5 0 1 1 15 0Z" />
  </svg>
);

const iconArch = (
  <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6A2.25 2.25 0 0 1 6 3.75h2.25A2.25 2.25 0 0 1 10.5 6v2.25a2.25 2.25 0 0 1-2.25 2.25H6a2.25 2.25 0 0 1-2.25-2.25V6ZM3.75 15.75A2.25 2.25 0 0 1 6 13.5h2.25a2.25 2.25 0 0 1 2.25 2.25V18a2.25 2.25 0 0 1-2.25 2.25H6A2.25 2.25 0 0 1 3.75 18v-2.25ZM13.5 6a2.25 2.25 0 0 1 2.25-2.25H18A2.25 2.25 0 0 1 20.25 6v2.25A2.25 2.25 0 0 1 18 10.5h-2.25a2.25 2.25 0 0 1-2.25-2.25V6ZM13.5 15.75a2.25 2.25 0 0 1 2.25-2.25H18a2.25 2.25 0 0 1 2.25 2.25V18A2.25 2.25 0 0 1 18 20.25h-2.25a2.25 2.25 0 0 1-2.25-2.25v-2.25Z" />
  </svg>
);

const iconSteps = (
  <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 12h16.5m-16.5 3.75h16.5M3.75 19.5h16.5M5.625 4.5h12.75a1.875 1.875 0 0 1 0 3.75H5.625a1.875 1.875 0 0 1 0-3.75Z" />
  </svg>
);

const iconNodes = (
  <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M5.25 14.25h13.5m-13.5 0a3 3 0 0 1-3-3m3 3a3 3 0 1 0 0 6h13.5a3 3 0 1 0 0-6m-13.5 0a3 3 0 0 1-3-3m3 3h13.5m0-3a3 3 0 0 0 3-3m-3 3a3 3 0 0 1 0 6m3-9a3 3 0 0 0-3-3m3 3h-13.5a3 3 0 0 1 0-6h13.5a3 3 0 0 1 3 3" />
  </svg>
);

const iconTradeoffs = (
  <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v17.25m0 0c-1.472 0-2.882.265-4.185.75M12 20.25c1.472 0 2.882.265 4.185.75M18.75 4.97A48.416 48.416 0 0 0 12 4.5c-2.291 0-4.545.16-6.75.47m13.5 0c1.01.143 2.01.317 3 .52m-3-.52 2.62 10.726c.122.499-.106 1.028-.589 1.202a5.988 5.988 0 0 1-2.031.352 5.988 5.988 0 0 1-2.031-.352c-.483-.174-.711-.703-.59-1.202L18.75 4.971Zm-16.5.52c.99-.203 1.99-.377 3-.52m0 0 2.62 10.726c.122.499-.106 1.028-.589 1.202a5.989 5.989 0 0 1-2.031.352 5.989 5.989 0 0 1-2.031-.352c-.483-.174-.711-.703-.59-1.202L5.25 4.971Z" />
  </svg>
);

const iconFailureModes = <WarningIcon />;

const iconMetrics = (
  <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" d="M3 13.125C3 12.504 3.504 12 4.125 12h2.25c.621 0 1.125.504 1.125 1.125v6.75C7.5 20.496 6.996 21 6.375 21h-2.25A1.125 1.125 0 0 1 3 19.875v-6.75ZM9.75 8.625c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125v11.25c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V8.625ZM16.5 4.125c0-.621.504-1.125 1.125-1.125h2.25C20.496 3 21 3.504 21 4.125v15.75c0 .621-.504 1.125-1.125 1.125h-2.25a1.125 1.125 0 0 1-1.125-1.125V4.125Z" />
  </svg>
);

/* ── Guided Experiment Cards ────────────────────────────────── */

export type ExperimentRunStatus = "idle" | "running" | "paused" | "complete";

const RUN_STATUS_BADGE: Record<
  ExperimentRunStatus,
  { label: string; className: string }
> = {
  idle: {
    label: "Loaded",
    className:
      "bg-[var(--color-surface-pill)] text-[var(--color-text-secondary)] border border-[var(--color-border-strong)]",
  },
  running: {
    label: "Running",
    className: "bg-[var(--color-accent-solid)] text-white",
  },
  paused: {
    label: "Paused",
    className:
      "bg-amber-100 text-amber-900 border border-amber-200/90 dark:bg-amber-950/75 dark:text-amber-200 dark:border-amber-500/40",
  },
  complete: {
    label: "Completed",
    className:
      "bg-emerald-100 text-emerald-800 border border-emerald-200/90 dark:bg-emerald-950/75 dark:text-emerald-200 dark:border-emerald-500/40",
  },
};

interface ScenarioCardsProps {
  metadata: PatternMetadata | undefined;
  scenarios: SuggestedScenarioPreset[];
  scenarioNotes?: Record<string, ScenarioStudyNotes>;
  activeScenarioId: string | null;
  runStatus: ExperimentRunStatus;
  onTryScenario: (scenario: SuggestedScenarioPreset) => void;
  isComputing: boolean;
}

function ScenarioCards({
  metadata,
  scenarios,
  scenarioNotes,
  activeScenarioId,
  runStatus,
  onTryScenario,
  isComputing,
}: ScenarioCardsProps) {
  const showComplete = runStatus === "complete";
  const activeStatusBadge = RUN_STATUS_BADGE[runStatus];

  return (
    <div className="space-y-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--color-text-tertiary)]">
        Guided Experiments
      </h3>
      <div className="grid grid-cols-1 gap-2">
        {scenarios.map((s) => {
          const isActive = activeScenarioId === s.id;
          const notes = scenarioNotes?.[s.id];
          const watchFor = notes?.watchFor;
          const takeaway = notes?.takeaway;
          const showStudyNotes = Boolean(
            isActive &&
              notes &&
              ((watchFor && watchFor.length > 0) || (showComplete && takeaway)),
          );
          return (
            <div
              key={s.id}
              className={`sdp-experiment-card rounded-xl border overflow-hidden ${
                isActive
                  ? "sdp-experiment-card-active border-[var(--color-accent)] bg-blue-50/50 dark:bg-blue-500/12 ring-1 ring-blue-500/20 dark:ring-blue-400/25"
                  : "border-[var(--color-border-light)] glass-card hover:border-[var(--color-accent)]/50"
              }`}
            >
              <button
                type="button"
                aria-pressed={isActive}
                title={
                  isActive && runStatus === "complete"
                    ? `Replay "${s.label}" live from step 0`
                    : `Load "${s.label}" scenario`
                }
                onClick={() => onTryScenario(s)}
                disabled={isComputing}
                className={`group w-full min-h-11 flex items-start gap-2.5 px-3 py-2.5 text-left transition-transform motion-safe:active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-accent)] disabled:opacity-40 disabled:cursor-not-allowed ${
                  showStudyNotes ? "rounded-t-xl" : "rounded-xl"
                }`}
              >
                <span
                  className={`flex items-center justify-center w-7 h-7 rounded-lg shrink-0 mt-0.5 transition duration-150 ${
                    isActive
                      ? "sdp-primary-btn bg-[var(--color-accent-solid)] text-white"
                      : "bg-[var(--color-accent-light)] text-[var(--color-accent)] group-hover:bg-[var(--color-accent-solid)] group-hover:text-white group-hover:scale-105"
                  }`}
                >
                  <PlayIcon className="h-3.5 w-3.5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[13px] font-semibold text-[var(--color-text-primary)]">
                      {s.label}
                    </span>
                    {s.featured && !isActive && (
                      <span className="rounded-full bg-indigo-50 dark:bg-indigo-950/75 border border-indigo-200/80 dark:border-indigo-400/35 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-800 dark:text-indigo-200">
                        Flagship
                      </span>
                    )}
                    {isActive && (
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold ${activeStatusBadge.className}`}
                      >
                        {activeStatusBadge.label}
                      </span>
                    )}
                  </div>
                  <span className="text-[12px] text-[var(--color-text-secondary)] leading-relaxed block mt-0.5 max-w-[68ch] lg:max-w-none">
                    {s.description}
                  </span>
                  <ScenarioBadges
                    config={s}
                    metadata={metadata}
                    includeLoad
                    className="flex items-center gap-1 flex-wrap mt-1.5"
                    badgeClassName="text-[11px]"
                  />
                </div>
              </button>

              {showStudyNotes && (
                <div className="border-t border-blue-200/60 dark:border-blue-400/20 bg-[var(--color-surface-elevated)] px-3 py-2 space-y-2 animate-fade-in">
                  {watchFor && watchFor.length > 0 && (
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-blue-800 dark:text-blue-300 mb-1">
                        What to Watch
                      </div>
                      <ul className="space-y-1 max-w-[68ch] lg:max-w-none">
                        {watchFor.map((signal) => (
                          <li
                            key={signal}
                            className="flex items-start gap-1.5 text-[12px] text-[var(--color-text-secondary)] leading-snug"
                          >
                            <span
                              aria-hidden="true"
                              className="text-[var(--color-accent)] font-bold shrink-0 mt-0"
                            >
                              •
                            </span>
                            <span>{signal}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {showComplete && takeaway && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="rounded-lg border border-emerald-200/90 dark:border-emerald-500/35 bg-emerald-50/80 dark:bg-emerald-950/55 px-2.5 py-2 text-[12px] text-emerald-900 dark:text-emerald-100 leading-snug max-w-[68ch] lg:max-w-none"
                    >
                      <span className="font-bold text-emerald-800 dark:text-emerald-300">Key Takeaway: </span>
                      {takeaway}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ── Pattern content view ───────────────────────────────────── */

interface PatternContentViewProps {
  presetGroup: PatternPresetGroup;
  activeScenarioId: string | null;
  runStatus: ExperimentRunStatus;
  onTryScenario: (scenario: SuggestedScenarioPreset) => void;
  isComputing: boolean;
}

function PatternContentView({
  presetGroup,
  activeScenarioId,
  runStatus,
  onTryScenario,
  isComputing,
}: PatternContentViewProps) {
  const [guide, setGuide] = useState<PatternGuideContent | null>(
    () => getCachedPatternGuide(presetGroup.name) ?? null,
  );
  const [loadError, setLoadError] = useState(false);
  const [retrySeq, setRetrySeq] = useState(0);

  useEffect(() => {
    if (guide) return;
    let cancelled = false;
    setLoadError(false);
    void loadPatternGuide(presetGroup.name)
      .then((loaded) => {
        if (!cancelled) {
          setGuide(loaded ?? null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [guide, presetGroup.name, retrySeq]);

  const metadata = getPatternMetadata(presetGroup.name);
  const tagline = guide?.tagline;
  const description = guide?.description ?? metadata?.description;

  return (
    <div className="h-full overflow-y-auto p-3.5 sm:p-4 custom-scrollbar">
      {/* Hero */}
      <div className="mb-3.5 animate-panel-enter">
        <div className="flex items-center gap-2.5 mb-1.5">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--color-accent-light)] text-[var(--color-accent)]">
            <PatternIcon name={presetGroup.name} className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-semibold text-[var(--color-text-primary)]">
                {presetGroup.displayName}
              </h2>
              <span className="rounded-full bg-[var(--color-surface-pill)] border border-[var(--color-border-strong)] px-2 py-0.5 text-[11px] font-semibold text-[var(--color-text-secondary)]">
                {PATTERN_CATEGORY_LABELS[presetGroup.category]}
              </span>
            </div>
            {tagline && (
              <p className="text-[12px] text-[var(--color-text-tertiary)]">
                {tagline}
              </p>
            )}
          </div>
        </div>
        {description && (
          <p className="text-[13px] text-[var(--color-text-secondary)] leading-relaxed max-w-[68ch] lg:max-w-none">
            {description}
          </p>
        )}
      </div>

      <div className="space-y-2">
        {/* Guided Experiments */}
        <div className="pb-1">
          <ScenarioCards
            metadata={metadata}
            scenarios={presetGroup.suggestedScenarios}
            scenarioNotes={guide?.scenarioNotes}
            activeScenarioId={activeScenarioId}
            runStatus={runStatus}
            onTryScenario={onTryScenario}
            isComputing={isComputing}
          />
        </div>

        {guide ? (
          <>
            {/* Pure-SVG Architecture Diagram */}
            <CollapsibleSection title="Architecture" icon={iconArch} defaultOpen>
              <ArchitectureDiagram spec={guide.architectureDiagram} />
            </CollapsibleSection>

            {/* When to Use */}
            <CollapsibleSection title="When to Use" icon={iconTarget} defaultOpen>
              <ul className="space-y-1.5 max-w-[68ch] lg:max-w-none">
                {guide.whenToUse.map((item) => (
                  <li key={item} className="flex items-start gap-2 text-[13px] text-[var(--color-text-secondary)] leading-relaxed">
                    <span className="text-[var(--color-accent)] mt-0 shrink-0" aria-hidden="true">&#x2022;</span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </CollapsibleSection>

            {/* How It Works */}
            <CollapsibleSection title="How It Works" icon={iconSteps}>
              <ol className="space-y-2 max-w-[68ch] lg:max-w-none">
                {guide.howItWorks.map((step, i) => (
                  <li key={step} className="flex items-start gap-2.5 text-[13px] text-[var(--color-text-secondary)] leading-relaxed">
                    <span className="flex items-center justify-center w-5 h-5 rounded-full bg-[var(--color-accent-light)] shrink-0 mt-0">
                      <span className="text-[11px] font-bold text-[var(--color-accent)] tabular-nums">
                        {i + 1}
                      </span>
                    </span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
            </CollapsibleSection>

            {/* Node Roles */}
            <CollapsibleSection title="Node Roles" icon={iconNodes}>
              <div
                tabIndex={0}
                role="region"
                aria-label="Node roles table"
                className="overflow-x-auto rounded focus-visible:outline-2 focus-visible:outline-[var(--color-accent)] focus-visible:outline-offset-1"
              >
                <table className="w-full text-[12px]">
                  <thead>
                    <tr className="border-b border-[var(--color-border-light)]">
                      <th scope="col" className="text-left py-1.5 pr-3 font-semibold text-[var(--color-text-tertiary)] uppercase tracking-wider text-[11px]">Node</th>
                      <th scope="col" className="text-left py-1.5 pr-3 font-semibold text-[var(--color-text-tertiary)] uppercase tracking-wider text-[11px]">Role</th>
                      <th scope="col" className="text-left py-1.5 font-semibold text-[var(--color-text-tertiary)] uppercase tracking-wider text-[11px]">Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    {guide.nodes.map((node) => (
                      <tr key={node.name} className="border-b border-[var(--color-border-light)] last:border-0">
                        <td className="py-1.5 pr-3 font-mono text-[11px] text-[var(--color-accent)] whitespace-nowrap">{node.name}</td>
                        <td className="py-1.5 pr-3 text-[var(--color-text-secondary)] whitespace-nowrap">{node.role}</td>
                        <td className="py-1.5 text-[var(--color-text-secondary)]">{node.description}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CollapsibleSection>

            {/* Tradeoffs */}
            <CollapsibleSection title="Tradeoffs" icon={iconTradeoffs}>
              <div className="space-y-3 max-w-[68ch] lg:max-w-none">
                <div>
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 mb-1.5">Pros</h4>
                  <ul className="space-y-1.5">
                    {guide.tradeoffs.pros.map((pro) => (
                      <li key={pro} className="flex items-start gap-2 text-[13px] text-[var(--color-text-secondary)] leading-relaxed">
                        <CheckIcon className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-[4px]" />
                        <span>{pro}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div>
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-amber-800 dark:text-amber-300 mb-1.5">Cons</h4>
                  <ul className="space-y-1.5">
                    {guide.tradeoffs.cons.map((con) => (
                      <li key={con} className="flex items-start gap-2 text-[13px] text-[var(--color-text-secondary)] leading-relaxed">
                        <WarningIcon className="h-3.5 w-3.5 text-amber-700 dark:text-amber-400 shrink-0 mt-[4px]" />
                        <span>{con}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </CollapsibleSection>

            {/* Production Failure Modes & Mitigations */}
            <CollapsibleSection title="Production Failure Modes & Mitigations" icon={iconFailureModes}>
              <div className="space-y-2 max-w-[68ch] lg:max-w-none">
                {guide.productionFailureModes.map((item) => (
                  <div
                    key={item.mode}
                    className="rounded-lg border border-[var(--color-border-light)] bg-[var(--color-surface-card)] px-3 py-2"
                  >
                    <div className="text-[12px] font-semibold text-red-800 dark:text-red-300">
                      {item.mode}
                    </div>
                    <div className="text-[12px] text-[var(--color-text-secondary)] leading-relaxed mt-0.5">
                      <span className="font-semibold text-emerald-800 dark:text-emerald-400">Mitigation: </span>
                      {item.mitigation}
                    </div>
                  </div>
                ))}
              </div>
            </CollapsibleSection>

            {/* Key Metrics to Watch */}
            <CollapsibleSection title="Key Metrics to Watch" icon={iconMetrics}>
              <div className="space-y-2 max-w-[68ch] lg:max-w-none">
                {guide.keyMetrics.map((metric) => (
                  <div
                    key={metric.name}
                    className="rounded-lg border border-[var(--color-border-light)] bg-[var(--color-surface-card)] px-3 py-2"
                  >
                    <div className="font-mono text-[11px] font-semibold text-[var(--color-accent)]">
                      {metric.name}
                    </div>
                    <div className="text-[12px] text-[var(--color-text-secondary)] leading-relaxed mt-0.5">
                      {metric.meaning}
                    </div>
                    <div className="text-[12px] text-emerald-800 dark:text-emerald-400 mt-0.5">
                      <span className="font-semibold">Healthy signal: </span>
                      {metric.healthySignal}
                    </div>
                  </div>
                ))}
              </div>
            </CollapsibleSection>
          </>
        ) : loadError ? (
          <div
            role="alert"
            className="rounded-xl border border-red-200 dark:border-red-500/35 bg-red-50/80 dark:bg-red-950/60 px-3.5 py-3 flex items-center justify-between gap-2 text-[12px] text-red-800 dark:text-red-200"
          >
            <span>Unable to load architectural guide.</span>
            <button
              type="button"
              onClick={() => setRetrySeq((seq) => seq + 1)}
              className="shrink-0 min-h-11 lg:min-h-6 rounded-lg border border-red-300 dark:border-red-500/40 bg-[var(--color-surface-elevated)] px-3.5 lg:px-2.5 py-2 lg:py-0.5 text-[12px] lg:text-[11px] font-semibold text-red-800 dark:text-red-200 hover:bg-red-100/70 dark:hover:bg-red-900/50 transition-colors"
            >
              Retry
            </button>
          </div>
        ) : (
          <div
            role="status"
            aria-label={`Loading ${presetGroup.displayName} architecture guide...`}
            className="space-y-2"
          >
            <div className="rounded-xl border border-[var(--color-border-light)] glass-card p-3.5 space-y-2.5">
              <div className="h-3.5 w-28 rounded bg-[var(--color-border-strong)]" />
              <div className="h-32 w-full rounded-lg bg-[var(--color-surface-tertiary)]" />
            </div>
            <div className="rounded-xl border border-[var(--color-border-light)] glass-card p-3.5 space-y-2">
              <div className="h-3.5 w-24 rounded bg-[var(--color-border-strong)]" />
              <div className="h-3 w-full rounded bg-[var(--color-surface-tertiary)]" />
              <div className="h-3 w-5/6 rounded bg-[var(--color-surface-tertiary)]" />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── LearnView ──────────────────────────────────────────────── */

interface LearnViewProps {
  selectedPattern: string;
  activeScenarioId: string | null;
  runStatus?: ExperimentRunStatus;
  onTryScenario: (scenario: SuggestedScenarioPreset) => void;
  isComputing: boolean;
}

export const LearnView = memo(function LearnView({
  selectedPattern,
  activeScenarioId,
  runStatus = "idle",
  onTryScenario,
  isComputing,
}: LearnViewProps) {
  const presetGroup = getPatternPresetGroup(selectedPattern);
  if (!presetGroup) {
    return null;
  }

  return (
    <PatternContentView
      key={presetGroup.name}
      presetGroup={presetGroup}
      activeScenarioId={activeScenarioId}
      runStatus={runStatus}
      onTryScenario={onTryScenario}
      isComputing={isComputing}
    />
  );
});
