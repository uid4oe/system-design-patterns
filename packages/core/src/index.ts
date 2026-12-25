// Stream types and helpers
export type {
  SimulationEvent,
  SimulationEmitter,
  NodeMetrics,
  AggregateMetrics,
} from "./stream/types.js";
export { createPathTrackingEmitter } from "./stream/emitter.js";

// Node types and classes
export type { NodeConfig, SimulationRequest, NodeResult } from "./node/types.js";
export { BaseNode } from "./node/base-node.js";
export { SimpleNode } from "./node/simple-node.js";

// Simulation types and utilities
export type {
  PatternParamValue,
  ScenarioConfig,
  SimulationRunOptions,
  SimulationResult,
  RequestResult,
  PatternSimulator,
  PatternParamDefinition,
  PatternNodePreview,
  PatternEdgePreview,
  PatternMetadata,
  PatternModule,
} from "./simulation/types.js";
export { SeededRandom } from "./simulation/random.js";
export { SimulationClock, SimulationAbortedError } from "./simulation/clock.js";
export { SimulationRunner } from "./simulation/runner.js";
export type { SimulationContext } from "./simulation/runner.js";
export {
  MIN_REQUESTS_PER_SECOND,
  isPlainObject,
  validateScenarioConfig,
} from "./simulation/validation.js";
export type {
  ScenarioBounds,
  ScenarioValidationResult,
} from "./simulation/validation.js";
export {
  applyFaultInjection,
  readNumberParam,
  readStringParam,
  readBooleanParam,
} from "./simulation/faults.js";

// Browser-safe eval utilities (Node file loader lives in @system-design-patterns/core/node)
export { MetricCollector } from "./eval/metrics.js";
export {
  parseDataset,
  runEval,
  scoreCriteria,
  CollectingEmitter,
} from "./eval/datasets.js";
export type {
  DatasetParseOptions,
  EvalCriteria,
  EvalScenario,
  EvalDataset,
  EvalResult,
  ScenarioScore,
  CriteriaResult,
} from "./eval/datasets.js";
