import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  FEATURED_EXPERIMENTS,
  PATTERN_MATRIX_LIST,
} from "../data/pattern-matrix-data.ts";
import {
  PATTERN_PRESETS,
  getSignatureScenario,
} from "../data/pattern-presets.ts";
import {
  PATTERN_CATEGORY_LABELS,
  type PatternCategory,
  type PatternComplexity,
  type PatternMatrixSummary,
  type SuggestedScenarioPreset,
} from "../data/pattern-types.ts";
import { resolveRovingIndex } from "../engine/shortcuts.ts";
import { PatternIcon } from "./PatternIcons.tsx";
import { CloseIcon, PlayIcon } from "./UiIcons.tsx";

export type PatternCategoryFilter = "all" | PatternCategory;

export function filterPatternMatrix<T extends PatternMatrixSummary>(
  patterns: readonly T[],
  category: PatternCategoryFilter,
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  const tokens = q ? q.split(/\s+/) : [];

  return patterns.filter((pattern) => {
    if (category !== "all" && pattern.category !== category) {
      return false;
    }
    if (tokens.length === 0) return true;

    const searchable = [
      pattern.name,
      pattern.displayName,
      PATTERN_CATEGORY_LABELS[pattern.category],
      pattern.tagline,
      pattern.description,
      pattern.failureIsolationRole,
      pattern.consistencyLatencyTradeoff,
      pattern.keyFailureModesSummary,
      pattern.complexity,
      ...pattern.productionUseCases,
      ...pattern.pairsWellWith.flatMap((slug) => {
        const displayName = PATTERN_PRESETS[slug]?.displayName;
        return displayName ? [slug, displayName] : [slug];
      }),
      ...pattern.suggestedScenarios.map((s) => s.label),
    ]
      .join(" ")
      .toLowerCase();

    return tokens.every((token) => searchable.includes(token));
  });
}

const COMPLEXITY_BADGES: Record<PatternComplexity, string> = {
  Low: "bg-emerald-50 text-emerald-800 border-emerald-200/90 dark:bg-emerald-950/65 dark:text-emerald-200 dark:border-emerald-500/35",
  Medium: "bg-amber-50 text-amber-800 border-amber-200/90 dark:bg-amber-950/65 dark:text-amber-200 dark:border-amber-500/35",
  High: "bg-rose-50 text-rose-800 border-rose-200/90 dark:bg-rose-950/65 dark:text-rose-200 dark:border-rose-500/35",
};

const CATEGORY_BADGES: Record<PatternCategory, string> = {
  resilience: "bg-blue-50 text-blue-800 border-blue-200/80 dark:bg-blue-950/65 dark:text-blue-200 dark:border-blue-500/35",
  "traffic-messaging": "bg-indigo-50 text-indigo-800 border-indigo-200/80 dark:bg-indigo-950/65 dark:text-indigo-200 dark:border-indigo-500/35",
  "data-transactions": "bg-violet-50 text-violet-800 border-violet-200/80 dark:bg-violet-950/65 dark:text-violet-200 dark:border-violet-500/35",
};

interface PatternMatrixProps {
  onOpenLab: (patternName: string) => void;
  onTryExperiment: (patternName: string, scenario: SuggestedScenarioPreset) => void;
  isComputing?: boolean;
}

export const PatternMatrix = memo(function PatternMatrix({
  onOpenLab,
  onTryExperiment,
  isComputing = false,
}: PatternMatrixProps) {
  const [category, setCategory] = useState<PatternCategoryFilter>("all");
  const [query, setQuery] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const categoryButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const focusRafRef = useRef<number | null>(null);
  const actionsDisabled = Boolean(isComputing);

  useEffect(() => {
    return () => {
      if (
        focusRafRef.current !== null &&
        typeof cancelAnimationFrame === "function"
      ) {
        cancelAnimationFrame(focusRafRef.current);
        focusRafRef.current = null;
      }
    };
  }, []);

  const categoryCounts = useMemo(() => {
    const counts: Record<PatternCategoryFilter, number> = {
      all: PATTERN_MATRIX_LIST.length,
      resilience: 0,
      "traffic-messaging": 0,
      "data-transactions": 0,
    };
    for (const p of PATTERN_MATRIX_LIST) {
      counts[p.category] += 1;
    }
    return counts;
  }, []);

  const filtered = useMemo(
    () => filterPatternMatrix(PATTERN_MATRIX_LIST, category, query),
    [category, query],
  );

  const filterOptions = useMemo<{ id: PatternCategoryFilter; label: string }[]>(
    () => [
      { id: "all", label: `All (${categoryCounts.all})` },
      { id: "resilience", label: `Resilience (${categoryCounts.resilience})` },
      {
        id: "traffic-messaging",
        label: `Traffic & Messaging (${categoryCounts["traffic-messaging"]})`,
      },
      {
        id: "data-transactions",
        label: `Data & Transactions (${categoryCounts["data-transactions"]})`,
      },
    ],
    [categoryCounts],
  );

  const handleCategoryKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
      const nextIndex = resolveRovingIndex(
        event.key,
        index,
        filterOptions.length,
        true,
      );
      if (nextIndex === null) return;
      event.preventDefault();
      const nextOpt = filterOptions[nextIndex];
      if (!nextOpt) return;
      setCategory(nextOpt.id);
      categoryButtonRefs.current[nextIndex]?.focus();
    },
    [filterOptions],
  );

  const handleTrySignature = (patternName: string) => {
    const scenario = getSignatureScenario(patternName);
    if (scenario) {
      onTryExperiment(patternName, scenario);
    } else {
      onOpenLab(patternName);
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar glass rounded-2xl p-4 sm:p-5 space-y-5 animate-panel-enter">
      {/* Intro & Featured Guided Experiments */}
      <section aria-labelledby="overview-experiments-heading" className="space-y-3">
        <div>
          <h2
            id="overview-experiments-heading"
            className="text-base sm:text-[17px] font-bold text-[var(--color-text-primary)] tracking-tight"
          >
            Try a Flagship Experiment
          </h2>
          <p className="text-[12.5px] text-[var(--color-text-secondary)] mt-0.5">
            Launch a deterministic fault-injection scenario directly in the interactive topology lab.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
          {FEATURED_EXPERIMENTS.map(({ pattern, scenario }) => (
            <div
              key={scenario.id}
              className="sdp-experiment-card rounded-xl border border-[var(--color-border)] glass-card p-3.5 flex flex-col justify-between gap-3 hover:border-[var(--color-accent)]/50"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--color-accent)]">
                    <PatternIcon name={pattern.name} className="h-3.5 w-3.5 shrink-0" />
                    {pattern.displayName}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${CATEGORY_BADGES[pattern.category]}`}
                  >
                    {PATTERN_CATEGORY_LABELS[pattern.category]}
                  </span>
                </div>
                <h3 className="text-[13px] font-bold text-[var(--color-text-primary)] leading-snug">
                  {scenario.label}
                </h3>
                <p className="text-[12px] text-[var(--color-text-secondary)] leading-relaxed">
                  {scenario.hypothesis}
                </p>
              </div>

              <button
                type="button"
                disabled={actionsDisabled}
                onClick={() => onTryExperiment(pattern.name, scenario)}
                aria-label={`Run Experiment: ${scenario.label} for ${pattern.displayName}`}
                className="w-full min-h-11 lg:min-h-8 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--color-accent)]/25 bg-[var(--color-accent-subtle)] px-3 py-2 lg:py-1.5 text-[12.5px] lg:text-[11.5px] font-semibold text-[var(--color-accent)] hover:bg-[var(--color-accent-solid)] hover:text-white hover:border-[var(--color-accent-solid)] transition motion-safe:active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <PlayIcon className="h-3.5 w-3.5" strokeWidth={2.2} />
                Run Experiment
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* Comparison Matrix Controls */}
      <section aria-labelledby="pattern-matrix-heading" className="space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
          <div>
            <h2
              id="pattern-matrix-heading"
              className="text-base sm:text-[17px] font-bold text-[var(--color-text-primary)] tracking-tight"
            >
              Pattern Comparison Matrix
            </h2>
            <p className="text-[12px] text-[var(--color-text-secondary)]">
              Compare failure-isolation roles, latency trade-offs, production use cases, and complementary patterns.
            </p>
          </div>

          <div className="flex items-center w-full sm:w-80 lg:w-72 rounded-xl bg-[var(--color-surface-elevated)] border border-[var(--color-border-control)] focus-within:border-[var(--color-accent)] focus-within:ring-2 focus-within:ring-[var(--color-accent)] transition-colors">
            <div className="relative flex-1 min-w-0 flex items-center">
              <svg
                className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[var(--color-text-tertiary)]"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
                aria-hidden="true"
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="m21 21-4.35-4.35m0 0A7.5 7.5 0 1 0 6.04 6.04a7.5 7.5 0 0 0 10.61 10.61Z" />
              </svg>
              <input
                ref={searchInputRef}
                id="matrix-search"
                name="matrix-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && query.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    setQuery("");
                  }
                }}
                placeholder="Search patterns..."
                aria-label="Search pattern comparison matrix"
                className="w-full min-w-0 min-h-11 lg:min-h-0 bg-transparent pl-8 pr-2 py-2 lg:py-1.5 text-base lg:text-[12px] text-[var(--color-text-primary)] placeholder:text-[var(--color-text-tertiary)] focus-visible:outline-none [&::-webkit-search-cancel-button]:appearance-none"
              />
              {query.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery("");
                    searchInputRef.current?.focus();
                  }}
                  aria-label="Clear search query"
                  title="Clear search (Esc)"
                  className="shrink-0 mr-0 lg:mr-1 inline-flex h-11 w-11 lg:h-5 lg:w-5 items-center justify-center rounded-md text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)] transition-colors"
                >
                  <CloseIcon className="h-3.5 w-3.5 lg:h-3 lg:w-3" strokeWidth={2.2} />
                </button>
              )}
            </div>
            <span
              role="status"
              aria-live="polite"
              className="shrink-0 border-l border-[var(--color-border-light)] px-2.5 font-mono text-[11px] text-[var(--color-text-tertiary)] tabular-nums"
            >
              {filtered.length}/{PATTERN_MATRIX_LIST.length}
              <span className="sr-only"> patterns shown</span>
            </span>
          </div>
        </div>

        {/* Category Filter Pills */}
        <div
          role="radiogroup"
          aria-label="Filter patterns by category"
          className="flex items-center gap-1.5 flex-wrap"
        >
          {filterOptions.map((opt, index) => {
            const active = category === opt.id;
            return (
              <button
                key={opt.id}
                ref={(el) => {
                  categoryButtonRefs.current[index] = el;
                }}
                type="button"
                role="radio"
                aria-checked={active}
                tabIndex={active ? 0 : -1}
                onClick={() => setCategory(opt.id)}
                onKeyDown={(event) => handleCategoryKeyDown(event, index)}
                className={`min-h-11 lg:min-h-7 rounded-xl border px-3.5 lg:px-3 py-2 lg:py-1 text-[12.5px] lg:text-[11.5px] font-semibold tabular-nums transition motion-safe:active:scale-[0.98] ${
                  active
                    ? "sdp-primary-btn border-transparent bg-[var(--color-accent-solid)] text-white"
                    : "border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-strong)]"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Empty state */}
        {filtered.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--color-border-strong)] bg-[var(--color-surface-card)] px-4 py-10 text-center space-y-2.5">
            <p className="text-[13px] font-semibold text-[var(--color-text-primary)]">
              {category !== "all"
                ? query.trim()
                  ? `No patterns in ${PATTERN_CATEGORY_LABELS[category]} match “${query.trim()}”.`
                  : `No patterns in ${PATTERN_CATEGORY_LABELS[category]}.`
                : `No patterns match “${query.trim()}”.`}
            </p>
            <p className="text-[12px] text-[var(--color-text-secondary)]">
              Try clearing your search query or switching back to All categories.
            </p>
            <button
              type="button"
              onClick={() => {
                setCategory("all");
                setQuery("");
                const focusSearch = () => {
                  focusRafRef.current = null;
                  searchInputRef.current?.focus();
                };
                if (typeof requestAnimationFrame === "function") {
                  if (
                    focusRafRef.current !== null &&
                    typeof cancelAnimationFrame === "function"
                  ) {
                    cancelAnimationFrame(focusRafRef.current);
                  }
                  focusRafRef.current = requestAnimationFrame(focusSearch);
                } else {
                  queueMicrotask(focusSearch);
                }
              }}
              className="min-h-11 lg:min-h-8 rounded-xl bg-[var(--color-accent-solid)] px-4 lg:px-3.5 py-2.5 lg:py-1.5 text-[12.5px] lg:text-[11.5px] font-semibold text-white hover:bg-[var(--color-accent-solid-hover)] transition motion-safe:active:scale-[0.98]"
            >
              Reset Filters
            </button>
          </div>
        ) : (
          <>
            {/* Desktop Comparison Table (>= xl) */}
            <div className="hidden xl:block rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-card)] overflow-hidden">
              <div
                tabIndex={0}
                role="region"
                aria-label="Pattern comparison matrix table"
                className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-[var(--color-accent)] focus-visible:outline-offset-[-2px]"
              >
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--color-border)] bg-[var(--color-surface-table-head)] text-[10.5px] font-bold uppercase tracking-wider text-[var(--color-text-tertiary)]">
                      <th scope="col" className="py-2.5 px-3 w-[15%]">Pattern</th>
                      <th scope="col" className="py-2.5 px-3 w-[17%]">Failure-Isolation Role</th>
                      <th scope="col" className="py-2.5 px-3 w-[16%]">Consistency &amp; Latency</th>
                      <th scope="col" className="py-2.5 px-3 w-[16%]">Production Use Cases</th>
                      <th scope="col" className="py-2.5 px-3 w-[13%]">Key Failure Modes</th>
                      <th scope="col" className="py-2.5 px-3 w-[13%] whitespace-nowrap">Complexity &amp; Pairs</th>
                      <th scope="col" className="py-2.5 px-3 text-right w-[10%] whitespace-nowrap">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border-light)] text-[12px]">
                    {filtered.map((pattern) => (
                      <tr
                        key={pattern.name}
                        className="hover:bg-[var(--color-accent-subtle)] transition-colors align-top"
                      >
                        <td className="py-3 px-3">
                          <div className="flex items-start gap-2">
                            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--color-accent-light)] text-[var(--color-accent)]">
                              <PatternIcon name={pattern.name} className="h-4 w-4" />
                            </span>
                            <div className="min-w-0">
                              <div className="font-semibold text-[var(--color-text-primary)]">
                                {pattern.displayName}
                              </div>
                              <span
                                className={`mt-1 inline-block rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${CATEGORY_BADGES[pattern.category]}`}
                              >
                                {PATTERN_CATEGORY_LABELS[pattern.category]}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-[var(--color-text-secondary)] leading-snug">
                          {pattern.failureIsolationRole}
                        </td>
                        <td className="py-3 px-3 text-[var(--color-text-secondary)] leading-snug">
                          {pattern.consistencyLatencyTradeoff}
                        </td>
                        <td className="py-3 px-3">
                          <ul className="space-y-1 text-[11.5px] text-[var(--color-text-secondary)]">
                            {pattern.productionUseCases.map((useCase) => (
                              <li key={useCase} className="flex items-start gap-1.5">
                                <span
                                  aria-hidden="true"
                                  className="text-[var(--color-accent)] shrink-0"
                                >
                                  •
                                </span>
                                <span>{useCase}</span>
                              </li>
                            ))}
                          </ul>
                        </td>
                        <td className="py-3 px-3 text-[11.5px] text-[var(--color-text-secondary)] leading-snug">
                          {pattern.keyFailureModesSummary}
                        </td>
                        <td className="py-3 px-3 space-y-1.5">
                          <span
                            className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold ${COMPLEXITY_BADGES[pattern.complexity]}`}
                          >
                            {pattern.complexity}
                          </span>
                          <div className="flex flex-wrap gap-1">
                            {pattern.pairsWellWith.map((slug) => {
                              const pairName = PATTERN_PRESETS[slug]?.displayName ?? slug;
                              return (
                                <button
                                  key={slug}
                                  type="button"
                                  disabled={actionsDisabled}
                                  onClick={() => onOpenLab(slug)}
                                  title={`Open ${pairName} in Lab`}
                                  aria-label={`${pairName} — open in Lab`}
                                  className="min-h-6 inline-flex items-center rounded-md border border-[var(--color-border-control)] bg-[var(--color-surface-tertiary)] px-2 py-0.5 text-[10px] font-medium text-[var(--color-text-secondary)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)] transition motion-safe:active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed"
                                >
                                  {pairName}
                                </button>
                              );
                            })}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right">
                          <div className="flex flex-col items-end gap-1.5">
                            <button
                              type="button"
                              disabled={actionsDisabled}
                              onClick={() => handleTrySignature(pattern.name)}
                              aria-label={`Try Experiment: signature scenario for ${pattern.displayName}`}
                              className="w-full min-h-7 whitespace-nowrap rounded-lg border border-[var(--color-accent)]/25 bg-[var(--color-accent-subtle)] px-2.5 py-1 text-[11px] font-semibold text-[var(--color-accent)] hover:bg-[var(--color-accent-solid)] hover:text-white hover:border-[var(--color-accent-solid)] transition motion-safe:active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              Try Experiment
                            </button>
                            <button
                              type="button"
                              disabled={actionsDisabled}
                              onClick={() => onOpenLab(pattern.name)}
                              aria-label={`Open Lab: ${pattern.displayName}`}
                              className="w-full min-h-7 whitespace-nowrap rounded-lg border border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] hover:border-[var(--color-accent)]/50 transition motion-safe:active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              Open Lab
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Responsive Cards (< xl) — zero horizontal overflow */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:hidden gap-3">
              {filtered.map((pattern) => (
                <article
                  key={pattern.name}
                  className="rounded-xl border border-[var(--color-border)] glass-card p-3.5 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--color-accent-light)] text-[var(--color-accent)]">
                        <PatternIcon name={pattern.name} className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <h3 className="text-[13.5px] font-bold text-[var(--color-text-primary)] truncate">
                          {pattern.displayName}
                        </h3>
                        <span
                          className={`inline-block rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${CATEGORY_BADGES[pattern.category]}`}
                        >
                          {PATTERN_CATEGORY_LABELS[pattern.category]}
                        </span>
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${COMPLEXITY_BADGES[pattern.complexity]}`}
                    >
                      {pattern.complexity}
                    </span>
                  </div>

                  <dl className="space-y-1.5 text-[11.5px]">
                    <div>
                      <dt className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-tertiary)]">
                        Failure Isolation
                      </dt>
                      <dd className="text-[var(--color-text-secondary)]">
                        {pattern.failureIsolationRole}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-tertiary)]">
                        Consistency &amp; Latency
                      </dt>
                      <dd className="text-[var(--color-text-secondary)]">
                        {pattern.consistencyLatencyTradeoff}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-tertiary)]">
                        Production Use Cases
                      </dt>
                      <dd className="text-[var(--color-text-secondary)]">
                        {pattern.productionUseCases.join(" · ")}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] font-bold uppercase tracking-wider text-[var(--color-text-tertiary)]">
                        Key Failure Modes
                      </dt>
                      <dd className="text-[var(--color-text-secondary)]">
                        {pattern.keyFailureModesSummary}
                      </dd>
                    </div>
                  </dl>

                  <div className="flex items-center gap-1.5 lg:gap-1 flex-wrap pt-1">
                    <span className="text-[10px] font-semibold text-[var(--color-text-tertiary)] mr-0.5">
                      Pairs well:
                    </span>
                    {pattern.pairsWellWith.map((slug) => {
                      const pairName = PATTERN_PRESETS[slug]?.displayName ?? slug;
                      return (
                        <button
                          key={slug}
                          type="button"
                          disabled={actionsDisabled}
                          onClick={() => onOpenLab(slug)}
                          title={`Open ${pairName} in Lab`}
                          aria-label={`${pairName} — open in Lab`}
                          className="min-h-11 lg:min-h-6 inline-flex items-center rounded-md border border-[var(--color-border-control)] bg-[var(--color-surface-tertiary)] px-3 lg:px-2 py-2 lg:py-0.5 text-[12px] lg:text-[10px] font-medium text-[var(--color-text-secondary)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)] transition motion-safe:active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          {pairName}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={actionsDisabled}
                      onClick={() => handleTrySignature(pattern.name)}
                      aria-label={`Try Experiment: signature scenario for ${pattern.displayName}`}
                      className="flex-1 min-h-11 lg:min-h-8 rounded-lg border border-[var(--color-accent)]/25 bg-[var(--color-accent-subtle)] px-3 py-2 lg:py-1.5 text-[12.5px] lg:text-[11.5px] font-semibold text-[var(--color-accent)] hover:bg-[var(--color-accent-solid)] hover:text-white hover:border-[var(--color-accent-solid)] transition motion-safe:active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Try Experiment
                    </button>
                    <button
                      type="button"
                      disabled={actionsDisabled}
                      onClick={() => onOpenLab(pattern.name)}
                      aria-label={`Open Lab: ${pattern.displayName}`}
                      className="flex-1 min-h-11 lg:min-h-8 rounded-lg border border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] px-3 py-2 lg:py-1.5 text-[12.5px] lg:text-[11.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] hover:border-[var(--color-accent)]/50 transition motion-safe:active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      Open Lab
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
});
