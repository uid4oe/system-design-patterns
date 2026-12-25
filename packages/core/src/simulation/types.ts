import type { EvalDataset } from "../eval/datasets.js";
import type { AggregateMetrics, SimulationEmitter } from "../stream/types.js";

export type PatternParamValue = number | string | boolean;

export interface ScenarioConfig {
  requestCount: number;
  requestsPerSecond: number;
  concurrency?: number;
  failureInjection?: {
    nodeFailures?: Record<string, number>;
    networkLatency?: Record<string, number>;
    partitions?: string[][];
  };
  patternParams?: Record<string, PatternParamValue>;
  seed?: number;
  /** Enable real-time pacing for visualization. Default false (fast/virtual time). */
  realTime?: boolean;
}

export interface SimulationRunOptions {
  signal?: AbortSignal;
}

export interface RequestResult {
  requestId: string;
  success: boolean;
  latencyMs: number;
  path: string[];
  error?: string;
}

export interface SimulationResult {
  totalDurationMs: number;
  requestResults: RequestResult[];
  seed?: number;
  aborted?: boolean;
}

export interface PatternSimulator {
  run(
    scenario: ScenarioConfig,
    emitter: SimulationEmitter,
    options?: SimulationRunOptions,
  ): Promise<{ result: SimulationResult; metrics: AggregateMetrics }>;
}

export interface PatternParamDefinition {
  key: string;
  label: string;
  description: string;
  type: "number" | "select" | "boolean";
  defaultValue: PatternParamValue;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: { value: string; label: string }[];
}

export interface PatternNodePreview {
  id: string;
  role: string;
  initialState?: string;
  injectable?: boolean;
  defaultLatencyMs?: number;
}

export interface PatternEdgePreview {
  from: string;
  to: string;
  label?: string;
}

export interface PatternMetadata {
  name: string;
  displayName: string;
  description: string;
  defaultConcurrency: number;
  params: PatternParamDefinition[];
  nodes: PatternNodePreview[];
  edges: PatternEdgePreview[];
}

export interface PatternModule {
  readonly name: string;
  readonly description: string;
  readonly metadata: PatternMetadata;
  readonly evalDataset: EvalDataset;
  readonly createSimulator: () => PatternSimulator;
}
