import type {
  FeaturedExperiment,
  PatternContent,
  PatternGuideContent,
  SuggestedScenario,
} from "./pattern-types.ts";
import { PATTERN_PRESETS } from "./pattern-presets.ts";
import {
  FEATURED_EXPERIMENTS as MATRIX_FEATURED_EXPERIMENTS,
  PATTERN_MATRIX_DATA,
} from "./pattern-matrix-data.ts";
import { sagaGuide } from "./guides/saga.ts";
import { cqrsGuide } from "./guides/cqrs.ts";
import { loadBalancerGuide } from "./guides/load-balancer.ts";
import { pubSubGuide } from "./guides/pub-sub.ts";
import { circuitBreakerGuide } from "./guides/circuit-breaker.ts";
import { bulkheadGuide } from "./guides/bulkhead.ts";
import { rateLimiterGuide } from "./guides/rate-limiter.ts";

export {
  PATTERN_CATEGORY_LABELS,
  type ArchitectureDiagramEdge,
  type ArchitectureDiagramNode,
  type ArchitectureDiagramSpec,
  type DiagramEdgeStyle,
  type DiagramNodeTone,
  type FeaturedExperiment,
  type FeaturedExperimentPreset,
  type KeyMetricDoc,
  type PatternCategory,
  type PatternComplexity,
  type PatternContent,
  type PatternGuideContent,
  type PatternMatrixSummary,
  type PatternNodeDoc,
  type PatternPresetGroup,
  type ProductionFailureMode,
  type ScenarioStudyNotes,
  type SuggestedScenario,
  type SuggestedScenarioPreset,
} from "./pattern-types.ts";

export {
  PATTERN_PRESETS,
  PATTERN_PRESET_LIST,
  getPatternPresetGroup,
  getSignatureScenario,
  getSuggestedScenarios,
} from "./pattern-presets.ts";

export {
  PATTERN_MATRIX_DATA,
  PATTERN_MATRIX_LIST,
} from "./pattern-matrix-data.ts";

function assembleSuggestedScenarios(
  slug: string,
  guide: PatternGuideContent,
): SuggestedScenario[] {
  const presets = PATTERN_PRESETS[slug]!.suggestedScenarios;
  const presetIds = new Set(presets.map((p) => p.id));
  for (const noteId of Object.keys(guide.scenarioNotes)) {
    if (!presetIds.has(noteId)) {
      throw new Error(
        `Unexpected scenarioNotes key "${noteId}" in guide "${slug}"`,
      );
    }
  }
  return presets.map((preset) => {
    const notes = guide.scenarioNotes[preset.id];
    if (!notes) {
      throw new Error(
        `Missing scenarioNotes for pattern "${slug}" scenario "${preset.id}"`,
      );
    }
    return {
      ...preset,
      ...notes,
    };
  });
}

function assemblePatternContent(
  slug: string,
  guide: PatternGuideContent,
): PatternContent {
  const matrix = PATTERN_MATRIX_DATA[slug]!;
  if (matrix.tagline !== guide.tagline || matrix.description !== guide.description) {
    throw new Error(
      `Matrix summary tagline/description drifted from guide for pattern "${slug}"`,
    );
  }
  return {
    ...matrix,
    ...guide,
    suggestedScenarios: assembleSuggestedScenarios(slug, guide),
  };
}

export const PATTERN_CONTENT: Record<string, PatternContent> = {
  saga: assemblePatternContent("saga", sagaGuide),
  cqrs: assemblePatternContent("cqrs", cqrsGuide),
  "load-balancer": assemblePatternContent("load-balancer", loadBalancerGuide),
  "pub-sub": assemblePatternContent("pub-sub", pubSubGuide),
  "circuit-breaker": assemblePatternContent(
    "circuit-breaker",
    circuitBreakerGuide,
  ),
  bulkhead: assemblePatternContent("bulkhead", bulkheadGuide),
  "rate-limiter": assemblePatternContent("rate-limiter", rateLimiterGuide),
};

export const PATTERN_CONTENT_LIST: readonly PatternContent[] =
  Object.values(PATTERN_CONTENT);

export const FEATURED_EXPERIMENTS: readonly FeaturedExperiment[] =
  MATRIX_FEATURED_EXPERIMENTS.map(({ pattern, scenario }) => {
    const fullScenario = PATTERN_CONTENT[pattern.name]!.suggestedScenarios.find(
      (s) => s.id === scenario.id,
    );
    if (!fullScenario) {
      throw new Error(
        `Featured experiment "${scenario.id}" missing from PATTERN_CONTENT["${pattern.name}"]`,
      );
    }
    if (fullScenario.hypothesis !== scenario.hypothesis) {
      throw new Error(
        `Featured experiment hypothesis drifted from guide for "${pattern.name}:${scenario.id}"`,
      );
    }
    return {
      pattern,
      scenario: fullScenario,
    };
  });
