import type {
  SimulationEvent,
  AggregateMetrics,
  ScenarioConfig,
  PatternMetadata,
  PatternParamDefinition,
  PatternParamValue,
  EvalDataset,
  EvalResult,
} from "@system-design-patterns/core";

export type {
  SimulationEvent,
  AggregateMetrics,
  ScenarioConfig,
  PatternMetadata,
  PatternParamDefinition,
  PatternParamValue,
  EvalDataset,
  EvalResult,
};

export type EngineMode = "browser" | "server";

export type PlaybackSpeed = 0.5 | 1 | 2 | 4 | "instant";

export type NodeVisualState = "idle" | "active" | "healthy" | "degraded" | "failed";

export interface TopologyNode {
  id: string;
  role: string;
  state: NodeVisualState;
  rawState?: string;
  statusLabel?: string;
  metrics?: { requests: number; avgLatencyMs: number; errors: number };
  [key: string]: unknown;
}

export type EdgeKind = "normal" | "compensation" | "probe";

export interface TopologyEdge {
  from: string;
  to: string;
  active: boolean;
  requestCount: number;
  label?: string;
  kind?: EdgeKind;
}

export interface CustomMetricEntry {
  value: number;
  unit: string;
  node?: string;
}

export interface LatencyPoint {
  step: number;
  p50: number;
  p99: number;
}

export interface RatePoint {
  step: number;
  throughput: number;
  errorRate: number;
}

export interface RunSnapshot {
  id: number;
  label: string;
  patternName: string;
  scenario: ScenarioConfig;
  metrics: AggregateMetrics;
  customMetrics: Record<string, CustomMetricEntry>;
  timestamp: number;
}

export interface SimulationState {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  metrics: AggregateMetrics | null;
  customMetrics: Record<string, CustomMetricEntry>;
  latencySeries: LatencyPoint[];
  rateSeries: RatePoint[];
  patternSeries: Record<string, number[]>;
  isRunning: boolean;
  /** Unrecoverable simulation fault or transport/validation error */
  fatalError: string | null;
  /** Count of recoverable simulation faults (e.g. injected node failures, throttling) */
  recoverableFaults: number;
  /** Most recent recoverable fault message */
  lastFaultMessage: string | null;
  events: SimulationEvent[];
  /** Edge keys ("from->to") currently active — supports parallel highlighting */
  activeEdgeKeys: string[];
  /** Nodes currently processing requests — supports parallel highlighting */
  activeNodeIds: string[];
}

export const INITIAL_STATE: SimulationState = {
  nodes: [],
  edges: [],
  metrics: null,
  customMetrics: {},
  latencySeries: [],
  rateSeries: [],
  patternSeries: {},
  isRunning: false,
  fatalError: null,
  recoverableFaults: 0,
  lastFaultMessage: null,
  events: [],
  activeEdgeKeys: [],
  activeNodeIds: [],
};
