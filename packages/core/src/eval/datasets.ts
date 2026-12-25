import type { AggregateMetrics, SimulationEmitter, SimulationEvent } from "../stream/types.js";
import type { PatternSimulator, ScenarioConfig } from "../simulation/types.js";
import { SimulationAbortedError } from "../simulation/clock.js";
import { isPlainObject, validateScenarioConfig } from "../simulation/validation.js";
import type { ScenarioBounds } from "../simulation/validation.js";

export const DEFAULT_MAX_SCENARIOS = 100;
export const DEFAULT_MAX_CRITERIA_PER_SCENARIO = 50;

export interface DatasetParseOptions {
  bounds?: ScenarioBounds;
  maxScenarios?: number;
  maxCriteriaPerScenario?: number;
}

export interface EvalCriteria {
  name: string;
  threshold: number;
  comparator: "lt" | "gt" | "eq";
  weight: number;
}

export interface EvalScenario {
  name: string;
  config: ScenarioConfig;
  criteria: EvalCriteria[];
}

export interface EvalDataset {
  name: string;
  scenarios: EvalScenario[];
}

export interface ScenarioScore {
  scenarioName: string;
  passed: boolean;
  criteriaResults: CriteriaResult[];
}

export interface CriteriaResult {
  name: string;
  passed: boolean;
  actual: number;
  threshold: number;
  comparator: "lt" | "gt" | "eq";
  missing?: boolean;
}

export interface EvalResult {
  datasetName: string;
  scenarioScores: ScenarioScore[];
  overallPassed: boolean;
  overallScore: number;
}

function isValidCriteria(c: unknown): c is EvalCriteria {
  if (!isPlainObject(c)) return false;
  return (
    typeof c["name"] === "string" &&
    c["name"].trim().length > 0 &&
    typeof c["threshold"] === "number" &&
    Number.isFinite(c["threshold"]) &&
    typeof c["comparator"] === "string" &&
    ["lt", "gt", "eq"].includes(c["comparator"]) &&
    typeof c["weight"] === "number" &&
    Number.isFinite(c["weight"]) &&
    c["weight"] > 0
  );
}

/** Validate and normalize an eval dataset from an unknown parsed JSON object. */
export function parseDataset(
  data: unknown,
  sourceLabel = "dataset",
  options?: DatasetParseOptions,
): EvalDataset {
  if (
    !isPlainObject(data) ||
    typeof data["name"] !== "string" ||
    data["name"].trim().length === 0 ||
    !Array.isArray(data["scenarios"])
  ) {
    throw new Error(`Invalid dataset at ${sourceLabel}: missing name or scenarios`);
  }

  const rawMaxScenarios = options?.maxScenarios;
  const maxScenarios =
    rawMaxScenarios !== undefined &&
    Number.isInteger(rawMaxScenarios) &&
    rawMaxScenarios >= 0
      ? rawMaxScenarios
      : DEFAULT_MAX_SCENARIOS;

  const rawMaxCriteria = options?.maxCriteriaPerScenario;
  const maxCriteriaPerScenario =
    rawMaxCriteria !== undefined &&
    Number.isInteger(rawMaxCriteria) &&
    rawMaxCriteria >= 0
      ? rawMaxCriteria
      : DEFAULT_MAX_CRITERIA_PER_SCENARIO;

  const rawScenarios = data["scenarios"] as unknown[];
  if (rawScenarios.length > maxScenarios) {
    throw new Error(
      `Invalid dataset at ${sourceLabel}: too many scenarios (max ${maxScenarios})`,
    );
  }

  const scenarios: EvalScenario[] = [];
  for (let i = 0; i < rawScenarios.length; i++) {
    const scenario = i in rawScenarios ? rawScenarios[i] : undefined;
    if (!isPlainObject(scenario)) {
      throw new Error(`Invalid scenario in dataset ${data["name"]}: not an object`);
    }
    const validatedConfig = validateScenarioConfig(scenario["config"], options?.bounds);
    if (
      typeof scenario["name"] !== "string" ||
      scenario["name"].trim().length === 0 ||
      !validatedConfig.ok ||
      !Array.isArray(scenario["criteria"])
    ) {
      const detail = !validatedConfig.ok ? `: ${validatedConfig.error}` : "";
      throw new Error(
        `Invalid scenario "${String(scenario["name"] ?? "unknown")}" in dataset ${data["name"]}${detail}`,
      );
    }
    const rawCriteria = scenario["criteria"] as unknown[];
    if (rawCriteria.length > maxCriteriaPerScenario) {
      throw new Error(
        `Invalid scenario "${scenario["name"]}" in dataset ${data["name"]}: too many criteria (max ${maxCriteriaPerScenario})`,
      );
    }
    const normalizedCriteria: EvalCriteria[] = [];
    for (let j = 0; j < rawCriteria.length; j++) {
      const criteria = j in rawCriteria ? rawCriteria[j] : undefined;
      if (!isValidCriteria(criteria)) {
        throw new Error(
          `Invalid criteria in scenario "${scenario["name"]}" of dataset ${data["name"]}`,
        );
      }
      normalizedCriteria.push({
        name: criteria.name,
        threshold: criteria.threshold,
        comparator: criteria.comparator,
        weight: criteria.weight,
      });
    }
    scenarios.push({
      name: scenario["name"],
      config: validatedConfig.value,
      criteria: normalizedCriteria,
    });
  }

  return { name: data["name"], scenarios };
}

/** Score a metric value against a criterion. */
export function scoreCriteria(
  actual: number,
  criteria: EvalCriteria,
): CriteriaResult {
  if (!Number.isFinite(actual)) {
    return {
      name: criteria.name,
      passed: false,
      actual,
      threshold: criteria.threshold,
      comparator: criteria.comparator,
      missing: true,
    };
  }

  let passed = false;
  switch (criteria.comparator) {
    case "lt":
      passed = actual < criteria.threshold;
      break;
    case "gt":
      passed = actual > criteria.threshold;
      break;
    case "eq":
      passed = Math.abs(actual - criteria.threshold) < 0.001;
      break;
  }
  return {
    name: criteria.name,
    passed,
    actual,
    threshold: criteria.threshold,
    comparator: criteria.comparator,
  };
}

/**
 * Collecting emitter that stores all events for post-run analysis.
 * Used by the eval runner and browser engine to inspect simulation output.
 */
export class CollectingEmitter implements SimulationEmitter {
  readonly events: SimulationEvent[] = [];

  emit(event: SimulationEvent): void {
    this.events.push(event);
  }

  /** Extract the latest value of a named metric from collected events. */
  getMetricValue(name: string): number | undefined {
    for (let i = this.events.length - 1; i >= 0; i--) {
      const event = this.events[i];
      if (event !== undefined && event.type === "metric" && event.name === name) {
        return event.value;
      }
    }
    return undefined;
  }

  /** Get the aggregate metrics from the done event. */
  getAggregateMetrics(): AggregateMetrics | undefined {
    for (let i = this.events.length - 1; i >= 0; i--) {
      const event = this.events[i];
      if (event !== undefined && event.type === "done") {
        return event.aggregateMetrics;
      }
    }
    return undefined;
  }
}

/** Well-known metric names that can be derived from aggregate metrics. */
const AGGREGATE_METRIC_MAP = new Map<string, (m: AggregateMetrics) => number>([
  ["error_rate", (m) => (m.totalRequests > 0 ? m.errorCount / m.totalRequests : 0)],
  ["success_rate", (m) => (m.totalRequests > 0 ? m.successCount / m.totalRequests : 0)],
  ["p50_latency_ms", (m) => m.p50LatencyMs],
  ["p99_latency_ms", (m) => m.p99LatencyMs],
  ["throughput_rps", (m) => m.throughputRps],
  ["total_requests", (m) => m.totalRequests],
]);

/** Resolve a metric value, preferring final aggregate metrics over intermediate snapshots. */
function resolveMetric(
  name: string,
  collectorEmitter: CollectingEmitter,
): number | undefined {
  const deriveFn = AGGREGATE_METRIC_MAP.get(name);
  if (deriveFn) {
    const aggregate = collectorEmitter.getAggregateMetrics();
    if (aggregate) return deriveFn(aggregate);
  }

  return collectorEmitter.getMetricValue(name);
}

/**
 * Run an eval suite: execute each scenario against the simulator,
 * collect metrics, and score against criteria.
 */
export async function runEval(params: {
  simulator: PatternSimulator;
  dataset: EvalDataset;
  signal?: AbortSignal;
}): Promise<EvalResult> {
  const { simulator, dataset, signal } = params;
  if (signal?.aborted) {
    throw new SimulationAbortedError("Eval aborted");
  }
  const scenarioScores: ScenarioScore[] = [];

  for (const scenario of dataset.scenarios) {
    if (signal?.aborted) {
      throw new SimulationAbortedError("Eval aborted");
    }

    const emitter = new CollectingEmitter();
    const runOutput = await simulator.run(
      scenario.config,
      emitter,
      signal ? { signal } : undefined,
    );

    if (signal?.aborted || runOutput?.result?.aborted) {
      throw new SimulationAbortedError("Eval aborted");
    }

    const criteriaResults: CriteriaResult[] = scenario.criteria.map(
      (criteria) => {
        const actual = resolveMetric(criteria.name, emitter);
        if (actual === undefined) {
          return {
            name: criteria.name,
            passed: false,
            actual: Number.NaN,
            threshold: criteria.threshold,
            comparator: criteria.comparator,
            missing: true,
          };
        }
        return scoreCriteria(actual, criteria);
      },
    );

    scenarioScores.push({
      scenarioName: scenario.name,
      passed: criteriaResults.length > 0 && criteriaResults.every((r) => r.passed),
      criteriaResults,
    });
  }

  let totalWeight = 0;
  let passedWeight = 0;
  let totalCriteria = 0;
  let passedCriteria = 0;
  for (let si = 0; si < dataset.scenarios.length; si++) {
    const scenario = dataset.scenarios[si];
    const score = scenarioScores[si];
    if (!scenario || !score) continue;
    for (let ci = 0; ci < scenario.criteria.length; ci++) {
      const criterion = scenario.criteria[ci];
      const result = score.criteriaResults[ci];
      if (!criterion || !result) continue;
      totalCriteria++;
      if (result.passed) {
        passedCriteria++;
      }
      const weight =
        Number.isFinite(criterion.weight) && criterion.weight > 0
          ? criterion.weight
          : 0;
      totalWeight += weight;
      if (result.passed) {
        passedWeight += weight;
      }
    }
  }

  const overallScore =
    totalWeight > 0
      ? passedWeight / totalWeight
      : totalCriteria > 0
        ? passedCriteria / totalCriteria
        : 0;

  return {
    datasetName: dataset.name,
    scenarioScores,
    overallPassed:
      scenarioScores.length > 0 && scenarioScores.every((s) => s.passed),
    overallScore,
  };
}
