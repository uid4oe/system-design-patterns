import type { ScenarioConfig } from "../types.ts";

export type PatternCategory =
  | "resilience"
  | "traffic-messaging"
  | "data-transactions";

export type PatternComplexity = "Low" | "Medium" | "High";

export const PATTERN_CATEGORY_LABELS: Record<PatternCategory, string> = {
  resilience: "Resilience",
  "traffic-messaging": "Traffic & Messaging",
  "data-transactions": "Data & Transactions",
};

export type DiagramNodeTone =
  | "client"
  | "coordinator"
  | "service"
  | "storage"
  | "reject"
  | "probe"
  | "pool";

export type DiagramEdgeStyle =
  | "normal"
  | "compensation"
  | "probe"
  | "async"
  | "error";

export interface ArchitectureDiagramNode {
  id: string;
  label: string;
  sublabel?: string;
  tone: DiagramNodeTone;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ArchitectureDiagramEdge {
  from: string;
  to: string;
  label?: string;
  style: DiagramEdgeStyle;
  fromSide?: "right" | "left" | "top" | "bottom";
  toSide?: "left" | "right" | "top" | "bottom";
  fromOffsetY?: number;
  toOffsetY?: number;
  labelT?: number;
  labelOffsetX?: number;
  labelOffsetY?: number;
}

export interface ArchitectureDiagramSpec {
  title: string;
  description: string;
  width: number;
  height: number;
  nodes: ArchitectureDiagramNode[];
  edges: ArchitectureDiagramEdge[];
}

export interface PatternNodeDoc {
  name: string;
  role: string;
  description: string;
}

export interface ProductionFailureMode {
  mode: string;
  mitigation: string;
}

export interface KeyMetricDoc {
  name: string;
  meaning: string;
  healthySignal: string;
}

export interface ScenarioStudyNotes {
  hypothesis: string;
  watchFor: string[];
  takeaway: string;
}

export interface SuggestedScenario {
  id: string;
  label: string;
  description: string;
  hypothesis: string;
  watchFor: string[];
  takeaway: string;
  featured?: boolean;
  requestCount: number;
  requestsPerSecond: number;
  concurrency?: number;
  seed?: number;
  failureInjection?: ScenarioConfig["failureInjection"];
  patternParams?: ScenarioConfig["patternParams"];
}

export type SuggestedScenarioPreset = Omit<
  SuggestedScenario,
  "hypothesis" | "watchFor" | "takeaway"
>;

export interface PatternPresetGroup {
  name: string;
  displayName: string;
  category: PatternCategory;
  signatureScenarioId: string;
  suggestedScenarios: SuggestedScenarioPreset[];
}

export interface PatternMatrixSummary extends PatternPresetGroup {
  tagline: string;
  description: string;
  failureIsolationRole: string;
  consistencyLatencyTradeoff: string;
  productionUseCases: string[];
  keyFailureModesSummary: string;
  complexity: PatternComplexity;
  pairsWellWith: string[];
}

export interface PatternGuideContent {
  name: string;
  displayName: string;
  category: PatternCategory;
  tagline: string;
  description: string;
  scenarioNotes: Record<string, ScenarioStudyNotes>;
  whenToUse: string[];
  architectureDiagram: ArchitectureDiagramSpec;
  howItWorks: string[];
  nodes: PatternNodeDoc[];
  tradeoffs: {
    pros: string[];
    cons: string[];
  };
  productionFailureModes: ProductionFailureMode[];
  keyMetrics: KeyMetricDoc[];
}

export interface PatternContent
  extends PatternMatrixSummary,
    PatternGuideContent {
  suggestedScenarios: SuggestedScenario[];
}

export interface FeaturedExperimentPreset {
  pattern: PatternPresetGroup;
  scenario: SuggestedScenarioPreset & { hypothesis: string };
}

export interface FeaturedExperiment {
  pattern: PatternPresetGroup;
  scenario: SuggestedScenario;
}
