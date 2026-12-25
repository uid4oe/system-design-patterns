import type { EvalResult } from "../types.ts";

const VALID_COMPARATORS = /*#__PURE__*/ new Set(["lt", "gt", "eq"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validate an untrusted evaluation JSON payload from the server before storing it. */
export function isEvalResult(raw: unknown): raw is EvalResult {
  if (!isPlainRecord(raw)) return false;
  if (typeof raw["datasetName"] !== "string" || raw["datasetName"].trim().length === 0) {
    return false;
  }
  if (typeof raw["overallPassed"] !== "boolean") return false;
  if (typeof raw["overallScore"] !== "number" || !Number.isFinite(raw["overallScore"])) {
    return false;
  }
  if (!Array.isArray(raw["scenarioScores"])) return false;

  for (const score of raw["scenarioScores"]) {
    if (!isPlainRecord(score)) return false;
    if (typeof score["scenarioName"] !== "string" || score["scenarioName"].length === 0) {
      return false;
    }
    if (typeof score["passed"] !== "boolean") return false;
    if (!Array.isArray(score["criteriaResults"])) return false;

    for (const criterion of score["criteriaResults"]) {
      if (!isPlainRecord(criterion)) return false;
      if (typeof criterion["name"] !== "string" || criterion["name"].length === 0) {
        return false;
      }
      if (typeof criterion["passed"] !== "boolean") return false;
      if (
        typeof criterion["threshold"] !== "number" ||
        !Number.isFinite(criterion["threshold"])
      ) {
        return false;
      }
      if (
        typeof criterion["comparator"] !== "string" ||
        !VALID_COMPARATORS.has(criterion["comparator"])
      ) {
        return false;
      }
      const missing = criterion["missing"];
      if (missing !== undefined && typeof missing !== "boolean") return false;

      const actual = criterion["actual"];
      if (missing === true) {
        if (actual !== null && typeof actual !== "number") return false;
      } else if (typeof actual !== "number" || !Number.isFinite(actual)) {
        return false;
      }
    }
  }

  return true;
}
