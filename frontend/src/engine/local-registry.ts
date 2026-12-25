import type {
  AggregateMetrics,
  EvalDataset,
  EvalResult,
  PatternMetadata,
  PatternModule,
  ScenarioConfig,
  SimulationEvent,
  SimulationResult,
} from "@system-design-patterns/core";
import { metadata as sagaMetadata } from "@system-design-patterns/saga/metadata";
import { metadata as cqrsMetadata } from "@system-design-patterns/cqrs/metadata";
import { metadata as loadBalancerMetadata } from "@system-design-patterns/load-balancer/metadata";
import { metadata as pubSubMetadata } from "@system-design-patterns/pub-sub/metadata";
import { metadata as circuitBreakerMetadata } from "@system-design-patterns/circuit-breaker/metadata";
import { metadata as bulkheadMetadata } from "@system-design-patterns/bulkhead/metadata";
import { metadata as rateLimiterMetadata } from "@system-design-patterns/rate-limiter/metadata";

export const IS_STANDALONE = import.meta.env.VITE_STANDALONE === "true";

interface PatternDefinition {
  readonly metadata: PatternMetadata;
  readonly load: () => Promise<PatternModule>;
}

const PATTERN_DEFINITIONS: readonly PatternDefinition[] = [
  { metadata: sagaMetadata, load: () => import("@system-design-patterns/saga") },
  { metadata: cqrsMetadata, load: () => import("@system-design-patterns/cqrs") },
  { metadata: loadBalancerMetadata, load: () => import("@system-design-patterns/load-balancer") },
  { metadata: pubSubMetadata, load: () => import("@system-design-patterns/pub-sub") },
  { metadata: circuitBreakerMetadata, load: () => import("@system-design-patterns/circuit-breaker") },
  { metadata: bulkheadMetadata, load: () => import("@system-design-patterns/bulkhead") },
  { metadata: rateLimiterMetadata, load: () => import("@system-design-patterns/rate-limiter") },
];

const PATTERN_LOADER_MAP = new Map<string, () => Promise<PatternModule>>(
  PATTERN_DEFINITIONS.map((def) => [def.metadata.name, def.load]),
);

const moduleCache = new Map<string, Promise<PatternModule>>();

function loadPatternModule(patternName: string): Promise<PatternModule> {
  const cached = moduleCache.get(patternName);
  if (cached) return cached;

  const loader = PATTERN_LOADER_MAP.get(patternName);
  if (!loader) {
    return Promise.reject(new Error(`Unknown pattern "${patternName}"`));
  }

  const promise = loader().catch((err: unknown) => {
    moduleCache.delete(patternName);
    throw err;
  });
  moduleCache.set(patternName, promise);
  return promise;
}

export interface LocalPatternEntry {
  name: string;
  displayName: string;
  description: string;
  metadata: PatternMetadata;
  loadEvalDataset: () => Promise<EvalDataset>;
}

export const LOCAL_PATTERNS: readonly LocalPatternEntry[] = PATTERN_DEFINITIONS.map(
  ({ metadata }) => ({
    name: metadata.name,
    displayName: metadata.displayName,
    description: metadata.description,
    metadata,
    loadEvalDataset: async () => (await loadPatternModule(metadata.name)).evalDataset,
  }),
);

const PATTERN_MAP = new Map<string, LocalPatternEntry>(
  LOCAL_PATTERNS.map((entry) => [entry.name, entry]),
);

export function getPatternEntry(name: string): LocalPatternEntry | undefined {
  return PATTERN_MAP.get(name);
}

export function getPatternMetadata(name: string): PatternMetadata | undefined {
  return PATTERN_MAP.get(name)?.metadata;
}

export async function loadPatternEvalDataset(
  patternName: string,
): Promise<EvalDataset> {
  const mod = await loadPatternModule(patternName);
  return mod.evalDataset;
}

export interface LocalSimulationOutput {
  events: SimulationEvent[];
  result: SimulationResult;
  metrics: AggregateMetrics;
}

/**
 * Execute a deterministic pattern simulator natively in the browser
 * in virtual time (`realTime: false`), lazy-loading its module on demand
 * and collecting all emitted events for deterministic timeline playback.
 */
export async function runLocalSimulation(
  patternName: string,
  scenario: ScenarioConfig,
  signal?: AbortSignal,
): Promise<LocalSimulationOutput> {
  const [mod, core] = await Promise.all([
    loadPatternModule(patternName),
    import("@system-design-patterns/core"),
  ]);

  const collector = new core.CollectingEmitter();
  const simulator = mod.createSimulator();
  const { result, metrics } = await simulator.run(
    { ...scenario, realTime: false },
    collector,
    signal ? { signal } : undefined,
  );

  return {
    events: collector.events,
    result,
    metrics,
  };
}

/**
 * Execute a pattern's full evaluation dataset natively in the browser.
 */
export async function runLocalEval(
  patternName: string,
  signal?: AbortSignal,
): Promise<EvalResult> {
  const [mod, core] = await Promise.all([
    loadPatternModule(patternName),
    import("@system-design-patterns/core"),
  ]);

  return core.runEval({
    simulator: mod.createSimulator(),
    dataset: mod.evalDataset,
    ...(signal ? { signal } : {}),
  });
}
