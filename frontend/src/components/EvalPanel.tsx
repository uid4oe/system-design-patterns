import { memo, useCallback, useEffect, useRef, useState } from "react";
import type {
  EngineMode,
  EvalDataset,
  EvalResult,
  ScenarioConfig,
} from "../types.ts";
import {
  IS_STANDALONE,
  getPatternMetadata,
  loadPatternEvalDataset,
  runLocalEval,
} from "../engine/local-registry.ts";
import { downloadTextFile, slugifyFilename } from "../engine/clipboard.ts";
import {
  formatComparatorSymbol,
  formatEvalReportJson,
  formatEvalReportMarkdown,
  formatScenarioHeading,
} from "../engine/eval-export.ts";
import { isEvalResult } from "../engine/eval-validation.ts";
import { formatMetricNumber } from "../engine/playback.ts";
import { useCopyFeedback } from "../hooks/useCopyFeedback.ts";
import { usePrefersReducedMotion } from "../hooks/usePrefersReducedMotion.ts";
import { ScenarioBadges } from "./ScenarioBadges.tsx";
import { CheckIcon } from "./UiIcons.tsx";

function normalizeServerEvalResult(result: EvalResult): EvalResult {
  return {
    ...result,
    scenarioScores: result.scenarioScores.map((score) => ({
      ...score,
      criteriaResults: score.criteriaResults.map((c) => ({
        ...c,
        actual: c.missing && c.actual === null ? Number.NaN : c.actual,
      })),
    })),
  };
}

interface EvalPanelProps {
  patternName: string | null;
  engineMode: EngineMode;
  onLoadScenarioInLab: (config: ScenarioConfig, label: string) => void;
  cachedResult?: EvalResult | null;
  cachedExecutedMode?: EngineMode | null;
  cachedElapsedMs?: number | null;
  onEvalComplete?: (result: EvalResult, mode: EngineMode, elapsedMs: number) => void;
}

function formatEvalValue(value: number, missing?: boolean): string {
  return !missing && Number.isFinite(value) ? formatMetricNumber(value) : "missing";
}

export const EvalPanel = memo(function EvalPanel({
  patternName,
  engineMode,
  onLoadScenarioInLab,
  cachedResult = null,
  cachedExecutedMode = null,
  cachedElapsedMs = null,
  onEvalComplete,
}: EvalPanelProps) {
  const reducedMotion = usePrefersReducedMotion();
  const [dataset, setDataset] = useState<EvalDataset | null>(null);
  const [loadingDataset, setLoadingDataset] = useState(false);
  const [result, setResult] = useState<EvalResult | null>(null);
  const [executedMode, setExecutedMode] = useState<EngineMode | null>(null);
  const [running, setRunning] = useState(false);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [evalAnnouncement, setEvalAnnouncement] = useState("");
  const { feedback: copyFeedback, triggerCopy } = useCopyFeedback(patternName, 2200);
  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  const fetchDataset = useCallback((targetPattern: string) => {
    const seq = ++requestSeqRef.current;
    setLoadingDataset(true);
    setError(null);
    void loadPatternEvalDataset(targetPattern)
      .then((loaded) => {
        if (requestSeqRef.current !== seq) return;
        setDataset(loaded);
        setLoadingDataset(false);
      })
      .catch((err: unknown) => {
        if (requestSeqRef.current !== seq) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoadingDataset(false);
      });
  }, []);

  useEffect(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    requestSeqRef.current += 1;
    setRunning(false);
    setResult(null);
    setExecutedMode(null);
    setElapsedMs(null);
    setError(null);
    setEvalAnnouncement("");
    setDataset(null);

    if (!patternName) {
      setLoadingDataset(false);
      return;
    }

    fetchDataset(patternName);
  }, [patternName, fetchDataset]);

  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const handleCancelEval = () => {
    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setRunning(false);
    setEvalAnnouncement("Evaluation suite cancelled.");
  };

  const handleRunEval = async () => {
    if (!patternName) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const reqId = ++requestSeqRef.current;

    setRunning(true);
    setError(null);
    setEvalAnnouncement("Running evaluation suite...");

    const datasetRecoveryPromise = dataset
      ? Promise.resolve(dataset)
      : loadPatternEvalDataset(patternName).catch(() => null);

    try {
      let evalResult: EvalResult;
      const runMode: EngineMode =
        import.meta.env.VITE_STANDALONE === "true" || engineMode === "browser"
          ? "browser"
          : "server";

      let start = performance.now();

      if (import.meta.env.VITE_STANDALONE === "true" || engineMode === "browser") {
        // Yield one macrotask so "Running Suite..." paints before synchronous virtual-time eval.
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (controller.signal.aborted || requestSeqRef.current !== reqId) {
          return;
        }
        start = performance.now();
        evalResult = await runLocalEval(patternName, controller.signal);
      } else if (import.meta.env.VITE_STANDALONE !== "true") {
        const response = await fetch(
          `/api/evals/${encodeURIComponent(patternName)}/run`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({}),
            signal: controller.signal,
          },
        );
        if (!response.ok) {
          let message = `Eval request failed (HTTP ${response.status})`;
          try {
            const body = (await response.json()) as { error?: string };
            if (body.error) message = body.error;
          } catch {
            // Keep HTTP status message
          }
          throw new Error(message);
        }
        const parsed: unknown = await response.json();
        if (!isEvalResult(parsed)) {
          throw new Error("Received malformed evaluation response from server");
        }
        evalResult = normalizeServerEvalResult(parsed);
      } else {
        return;
      }

      const elapsed = Math.max(1, Math.round(performance.now() - start));
      const recoveredDataset = await datasetRecoveryPromise;

      if (requestSeqRef.current !== reqId || controller.signal.aborted) {
        return;
      }
      if (!dataset && recoveredDataset) {
        setDataset(recoveredDataset);
      }
      setResult(evalResult);
      setExecutedMode(runMode);
      setElapsedMs(elapsed);
      const passedCount = evalResult.scenarioScores.filter((s) => s.passed).length;
      const scorePct = Number.isFinite(evalResult.overallScore)
        ? Math.round(evalResult.overallScore * 100)
        : 0;
      setEvalAnnouncement(
        `Evaluation suite ${evalResult.overallPassed ? "passed" : "failed"}: ${passedCount} of ${evalResult.scenarioScores.length} scenarios passed, weighted score ${scorePct}%.`,
      );
      onEvalComplete?.(evalResult, runMode, elapsed);
    } catch (err) {
      if (
        requestSeqRef.current !== reqId ||
        controller.signal.aborted ||
        (err instanceof Error && err.name === "AbortError")
      ) {
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
      setEvalAnnouncement("Evaluation suite failed with an error.");
    } finally {
      if (requestSeqRef.current === reqId && !controller.signal.aborted) {
        setRunning(false);
      }
    }
  };

  const activeResult = result ?? cachedResult ?? null;
  const activeExecutedMode = executedMode ?? cachedExecutedMode ?? null;
  const activeElapsedMs = elapsedMs ?? cachedElapsedMs ?? null;
  const metadata = patternName ? getPatternMetadata(patternName) : undefined;

  const handleCopyMarkdown = () => {
    if (!activeResult) return;
    void triggerCopy(formatEvalReportMarkdown(activeResult, dataset));
  };

  const handleExportJson = () => {
    if (!activeResult) return;
    const json = formatEvalReportJson(activeResult, dataset);
    const slug = slugifyFilename(patternName || activeResult.datasetName, "eval");
    downloadTextFile(`${slug}-eval-report.json`, json, "application/json;charset=utf-8");
  };

  const scenarioCount = dataset?.scenarios.length ?? 0;
  const criteriaCount =
    dataset?.scenarios.reduce((acc, s) => acc + s.criteria.length, 0) ?? 0;

  const liveStatusText =
    copyFeedback === "copied"
      ? "Evaluation report Markdown copied to clipboard"
      : copyFeedback === "failed"
        ? "Clipboard copy unavailable"
        : evalAnnouncement;

  return (
    <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-4 space-y-3.5 animate-panel-enter">
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {liveStatusText}
      </div>

      {/* Header & trigger */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="text-[13px] font-semibold text-[var(--color-text-primary)]">
            Evaluation Suite
          </h2>
          <p className="text-[11px] text-[var(--color-text-tertiary)] tabular-nums">
            {dataset
              ? `${dataset.name} · ${scenarioCount} scenarios · ${criteriaCount} assertions`
              : loadingDataset
                ? "Loading pattern evaluation dataset..."
                : "Verify deterministic pattern invariants against scenario thresholds."}
          </p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => void handleRunEval()}
            disabled={running || loadingDataset || !patternName}
            className="sdp-primary-btn min-w-[126px] min-h-11 lg:min-h-7 inline-flex items-center justify-center rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 px-3.5 py-2.5 lg:py-1.5 text-[12.5px] lg:text-[11.5px] font-semibold text-white hover:brightness-110 disabled:opacity-40 transition motion-safe:active:scale-[0.98]"
          >
            {running ? (
              <span className="flex items-center gap-1.5">
                {reducedMotion ? (
                  <span className="sdp-status-dot h-2 w-2 rounded-full bg-current opacity-90" aria-hidden="true" />
                ) : (
                  <span className="sdp-spinner h-3 w-3 rounded-full border-[1.5px] border-current/30 border-t-current animate-spin-slow" aria-hidden="true" />
                )}
                Running Suite...
              </span>
            ) : (
              "Run Eval Suite"
            )}
          </button>

          {running && (
            <button
              type="button"
              onClick={handleCancelEval}
              className="min-h-11 lg:min-h-7 rounded-xl border border-red-200 dark:border-red-500/35 bg-red-50/80 dark:bg-red-950/65 px-3 lg:px-2.5 py-2.5 lg:py-1.5 text-[12.5px] lg:text-[11px] font-medium text-red-700 dark:text-red-300 hover:bg-red-100/80 dark:hover:bg-red-950/90 transition motion-safe:active:scale-[0.98]"
            >
              Cancel
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 dark:border-red-500/35 bg-red-50 dark:bg-red-950/60 px-3 py-2 text-[11.5px] text-red-800 dark:text-red-200 flex items-center justify-between gap-2"
        >
          <span>{error}</span>
          {!dataset && !loadingDataset && patternName && (
            <button
              type="button"
              onClick={() => fetchDataset(patternName)}
              className="shrink-0 min-h-11 lg:min-h-6 rounded-lg border border-red-300 dark:border-red-500/40 bg-[var(--color-surface-elevated)] px-3 lg:px-2.5 py-2 lg:py-0.5 text-[12px] lg:text-[10.5px] font-semibold text-red-800 dark:text-red-200 hover:bg-red-100/70 dark:hover:bg-red-900/50 transition-colors"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {/* Overall Score Banner */}
      {activeResult && (
        <div
          className={`rounded-xl border p-3.5 space-y-2.5 ${
            activeResult.overallPassed
              ? "border-emerald-200/90 dark:border-emerald-500/35 bg-emerald-50/75 dark:bg-emerald-950/50"
              : "border-red-200/90 dark:border-red-500/35 bg-red-50/75 dark:bg-red-950/50"
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                    activeResult.overallPassed
                      ? "bg-emerald-700 text-white"
                      : "bg-red-700 text-white"
                  }`}
                >
                  {activeResult.overallPassed ? "Passed" : "Failed"}
                </span>
                <span className="text-[12px] font-semibold text-[var(--color-text-primary)] tabular-nums">
                  {activeResult.scenarioScores.filter((s) => s.passed).length} /{" "}
                  {activeResult.scenarioScores.length} scenarios passed
                </span>
              </div>
              <div className="text-[10.5px] text-[var(--color-text-secondary)] tabular-nums">
                Executed{" "}
                {IS_STANDALONE
                  ? "locally in browser"
                  : (activeExecutedMode ?? engineMode) === "server"
                    ? "on live server"
                    : "locally in browser"}
                {activeElapsedMs !== null ? ` in ${activeElapsedMs}ms` : ""}
              </div>
            </div>

            <div className="text-right">
              <div
                className={`font-mono text-2xl font-bold tabular-nums ${
                  activeResult.overallPassed
                    ? "text-emerald-800 dark:text-emerald-300"
                    : "text-red-800 dark:text-red-300"
                }`}
              >
                {Number.isFinite(activeResult.overallScore)
                  ? Math.round(activeResult.overallScore * 100)
                  : 0}
                %
              </div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--color-text-tertiary)]">
                Weighted Score
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-[var(--color-border)]">
            <button
              type="button"
              onClick={handleCopyMarkdown}
              className={`min-h-11 lg:min-h-6 inline-flex items-center gap-1 rounded-lg border px-3 lg:px-2.5 py-2 lg:py-0.5 text-[12px] lg:text-[10.5px] font-medium transition motion-safe:active:scale-[0.98] ${
                copyFeedback === "copied"
                  ? "border-emerald-300 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200"
                  : copyFeedback === "failed"
                    ? "border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200"
                    : "border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] hover:border-[var(--color-accent)]/50"
              }`}
            >
              {copyFeedback === "copied" && (
                <CheckIcon className="h-3 w-3 shrink-0" />
              )}
              <span>
                {copyFeedback === "copied"
                  ? "Copied"
                  : copyFeedback === "failed"
                    ? "Copy unavailable"
                    : "Copy MD"}
              </span>
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="min-h-11 lg:min-h-6 rounded-lg border border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] px-3 lg:px-2.5 py-2 lg:py-0.5 text-[12px] lg:text-[10.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-strong)] transition motion-safe:active:scale-[0.98]"
            >
              Export JSON
            </button>
          </div>
        </div>
      )}

      {/* Scenario list */}
      {dataset && (
        <div className="space-y-2.5">
          {dataset.scenarios.map((scenario, idx) => {
            const score =
              activeResult?.scenarioScores.find(
                (s) => s.scenarioName === scenario.name,
              ) ?? activeResult?.scenarioScores[idx];
            const scenarioTitle = formatScenarioHeading(scenario.name);
            return (
              <div
                key={scenario.name}
                className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface-card)] overflow-hidden"
              >
                <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--color-border-light)] bg-[var(--color-surface-table-head)] flex-wrap">
                  <div className="flex items-center gap-2 min-w-0">
                    {score ? (
                      <span
                        className={`inline-flex items-center justify-center w-4 h-4 rounded-full text-[10px] font-bold shrink-0 ${
                          score.passed
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/80 dark:text-emerald-300"
                            : "bg-red-100 text-red-800 dark:bg-red-950/80 dark:text-red-300"
                        }`}
                      >
                        <span aria-hidden="true">{score.passed ? "✓" : "✕"}</span>
                        <span className="sr-only">
                          {score.passed ? "Scenario passed" : "Scenario failed"}
                        </span>
                      </span>
                    ) : (
                      <span className="inline-block w-2 h-2 rounded-full bg-zinc-400 dark:bg-zinc-500 shrink-0" aria-hidden="true" />
                    )}
                    <h3 className="m-0 text-[12px] font-semibold text-[var(--color-text-primary)] truncate">
                      {scenarioTitle}
                    </h3>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 ml-auto">
                    <span className="font-mono text-[10px] text-[var(--color-text-tertiary)] tabular-nums">
                      {scenario.config.requestCount} req ·{" "}
                      {formatMetricNumber(scenario.config.requestsPerSecond)} rps
                    </span>
                    <button
                      type="button"
                      onClick={() => onLoadScenarioInLab(scenario.config, scenarioTitle)}
                      className="min-h-11 lg:min-h-6 inline-flex items-center rounded-lg border border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] px-3 lg:px-2.5 py-2 lg:py-1 text-[12px] lg:text-[10.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-accent)] hover:border-[var(--color-accent)]/50 transition motion-safe:active:scale-[0.98]"
                    >
                      Run in Lab
                    </button>
                  </div>
                </div>

                <ScenarioBadges
                  config={scenario.config}
                  metadata={metadata}
                  includeSeed
                  skipDefaultParams
                  className="flex items-center gap-1 flex-wrap px-3 py-1.5 border-b border-[var(--color-border-light)] bg-[var(--color-surface-bar)]"
                  badgeClassName="text-[10px]"
                />

                <div className="divide-y divide-[var(--color-border-light)]">
                  {scenario.criteria.map((criterion, cIdx) => {
                    const cResult = score?.criteriaResults[cIdx];
                    return (
                      <div
                        key={`${scenario.name}-${criterion.name}-${cIdx}`}
                        className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px] font-mono tabular-nums"
                      >
                        <span
                          title={criterion.name}
                          className="text-[var(--color-text-secondary)] break-words sm:truncate min-w-0"
                        >
                          {criterion.name}
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          {cResult ? (
                            <span
                              className={
                                cResult.passed
                                  ? "text-emerald-700 dark:text-emerald-400 font-semibold"
                                  : "text-red-700 dark:text-red-400 font-semibold"
                              }
                            >
                              {formatEvalValue(cResult.actual, cResult.missing)}
                            </span>
                          ) : (
                            <span className="text-[var(--color-text-tertiary)]">—</span>
                          )}
                          <span className="text-[var(--color-text-tertiary)]">
                            {formatComparatorSymbol(criterion.comparator)}{" "}
                            {formatEvalValue(criterion.threshold)}
                          </span>
                          {cResult && (
                            <span
                              className={`text-[10px] font-sans font-semibold ${
                                cResult.passed
                                  ? "text-emerald-700 dark:text-emerald-400"
                                  : "text-red-700 dark:text-red-400"
                              }`}
                            >
                              {cResult.passed ? "PASS" : "FAIL"}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});
