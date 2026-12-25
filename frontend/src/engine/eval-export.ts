import type { EvalDataset, EvalResult } from "../types.ts";
import { escapeMarkdownCell, sanitizeInlineText } from "./export-sanitize.ts";
import { formatMetricNumber } from "./playback.ts";

function finiteNumber(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

export function formatComparatorSymbol(comparator: "lt" | "gt" | "eq"): string {
  switch (comparator) {
    case "lt":
      return "<";
    case "gt":
      return ">";
    case "eq":
      return "=";
  }
}

export function formatScenarioHeading(name: string): string {
  return name
    .replace(/(\d+)pct\b/gi, "$1%")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

/** Format an evaluation suite run result as a GitHub-flavored Markdown scorecard. */
export function formatEvalReportMarkdown(
  result: EvalResult,
  dataset?: EvalDataset | null,
): string {
  const suiteName = sanitizeInlineText(dataset?.name || result.datasetName);
  const passedScenarios = result.scenarioScores.filter((s) => s.passed).length;
  const scorePct = Math.round(finiteNumber(result.overallScore) * 100);

  const lines: string[] = [
    `# Evaluation Report — ${suiteName}`,
    "",
    `- **Overall:** ${result.overallPassed ? "PASS" : "FAIL"}`,
    `- **Weighted Score:** ${scorePct}%`,
    `- **Scenarios Passed:** ${passedScenarios} / ${result.scenarioScores.length}`,
  ];

  for (const scenario of result.scenarioScores) {
    lines.push(
      "",
      `## ${sanitizeInlineText(formatScenarioHeading(scenario.scenarioName))} — ${scenario.passed ? "PASS" : "FAIL"}`,
      "",
      "| Metric | Actual | Operator | Expected | Status |",
      "| --- | ---: | :---: | ---: | :---: |",
    );

    for (const c of scenario.criteriaResults) {
      const isMissing = Boolean(c.missing) || !Number.isFinite(c.actual);
      const actualText = isMissing ? "missing" : formatMetricNumber(c.actual);
      const expectedText = Number.isFinite(c.threshold)
        ? formatMetricNumber(c.threshold)
        : "missing";
      lines.push(
        `| ${escapeMarkdownCell(c.name)} | ${actualText} | ${formatComparatorSymbol(c.comparator)} | ${expectedText} | ${c.passed ? "PASS" : "FAIL"} |`,
      );
    }
  }

  return lines.join("\n");
}

/** Format an evaluation suite run result as pretty-printed JSON. */
export function formatEvalReportJson(
  result: EvalResult,
  dataset?: EvalDataset | null,
): string {
  const suiteName = dataset?.name || result.datasetName;
  const safeScore = Math.round(finiteNumber(result.overallScore) * 10000) / 10000;

  return JSON.stringify(
    {
      suiteName,
      passed: result.overallPassed,
      score: safeScore,
      results: result.scenarioScores.map((scenario, idx) => {
        const metaScenario =
          dataset?.scenarios.find((s) => s.name === scenario.scenarioName) ??
          dataset?.scenarios[idx];
        return {
          scenarioName: scenario.scenarioName,
          passed: scenario.passed,
          ...(metaScenario ? { config: metaScenario.config } : {}),
          assertions: scenario.criteriaResults.map((c) => {
            const isMissing = Boolean(c.missing) || !Number.isFinite(c.actual);
            return {
              metric: c.name,
              actual: isMissing ? null : c.actual,
              missing: isMissing,
              operator: formatComparatorSymbol(c.comparator),
              comparator: c.comparator,
              expected: Number.isFinite(c.threshold) ? c.threshold : null,
              passed: c.passed,
            };
          }),
        };
      }),
    },
    null,
    2,
  );
}
