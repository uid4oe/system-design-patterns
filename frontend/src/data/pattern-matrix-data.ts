import type {
  FeaturedExperimentPreset,
  PatternMatrixSummary,
} from "./pattern-types.ts";
import { PATTERN_PRESETS } from "./pattern-presets.ts";

export const PATTERN_MATRIX_DATA: Record<string, PatternMatrixSummary> = {
  saga: {
    ...PATTERN_PRESETS["saga"]!,
    tagline: "Distributed transactions with compensating rollbacks",
    description:
      "Coordinates multi-service business transactions without distributed locks or two-phase commit. An orchestrator executes local transactions step by step; whenever a step fails, it runs compensating actions in reverse order with bounded retries to undo completed work.",
    failureIsolationRole:
      "Reverse-order compensating rollbacks across multi-service workflows",
    consistencyLatencyTradeoff:
      "Eventual atomicity without 2PC locks; higher multi-hop workflow latency",
    productionUseCases: [
      "E-commerce checkout fulfillment",
      "Travel booking pipelines",
      "Multi-ledger transfers",
    ],
    keyFailureModesSummary:
      "Compensation failures, dirty reads of in-flight state, orchestrator crash",
    complexity: "High",
    pairsWellWith: ["pub-sub", "cqrs", "circuit-breaker"],
  },
  cqrs: {
    ...PATTERN_PRESETS["cqrs"]!,
    tagline:
      "Command/Query separation with event sourcing and eventual consistency",
    description:
      "Splits state mutations (Commands) from reads (Queries) into distinct services and storage models. Writes append immutable events to an event store while a projector asynchronously updates an optimized read model — delivering fast queries at the cost of measurable projection lag.",
    failureIsolationRole:
      "Decouples read-path availability from write-path stalls or outages",
    consistencyLatencyTradeoff:
      "Fast isolated reads (~50ms) in exchange for eventual consistency & stale reads",
    productionUseCases: [
      "Analytics & reporting dashboards",
      "Order history read views",
      "Audit-logged financial ledgers",
    ],
    keyFailureModesSummary:
      "Unbounded projector lag, read-your-own-write staleness, duplicate projections",
    complexity: "High",
    pairsWellWith: ["pub-sub", "saga", "load-balancer"],
  },
  "load-balancer": {
    ...PATTERN_PRESETS["load-balancer"]!,
    tagline:
      "Traffic distribution via round-robin, least-connections, and consistent hashing",
    description:
      "Distributes client requests across a pool of backend instances to achieve horizontal scalability and high availability. Supports stateless round-robin, load-aware least-connections, and sticky consistent-hash ring routing — automatically ejecting unhealthy backends and probing them for recovery.",
    failureIsolationRole:
      "Health-checked traffic steering and automatic ejection of failing replicas",
    consistencyLatencyTradeoff:
      "Low routing overhead (~10ms); consistent hashing preserves cache affinity",
    productionUseCases: [
      "Stateless web & API fleets",
      "Sharded in-memory cache rings",
      "Multi-AZ edge proxies",
    ],
    keyFailureModesSummary:
      "Gray latency failures under round-robin, over-ejection cascade, cold-start storms",
    complexity: "Low",
    pairsWellWith: ["circuit-breaker", "rate-limiter", "bulkhead"],
  },
  "pub-sub": {
    ...PATTERN_PRESETS["pub-sub"]!,
    tagline: "Event-driven fan-out and consumer-group routing over topics",
    description:
      "Decouples event producers from consumers through a topic-routing message broker. Publishers emit events to named topics without knowing who consumes them; the broker delivers either via full fan-out (every subscriber gets every message) or competing consumer groups (one member per group handles each message).",
    failureIsolationRole:
      "Asynchronous broker decoupling producers from slow or failing consumers",
    consistencyLatencyTradeoff:
      "At-least-once eventual delivery; isolates producer latency from consumer speed",
    productionUseCases: [
      "Domain event streaming (Kafka)",
      "Webhook & notification fan-out",
      "Competing job worker queues",
    ],
    keyFailureModesSummary:
      "Poison-pill retry loops, consumer lag memory pressure, duplicate deliveries",
    complexity: "Medium",
    pairsWellWith: ["cqrs", "saga", "bulkhead"],
  },
  "circuit-breaker": {
    ...PATTERN_PRESETS["circuit-breaker"]!,
    tagline: "Failure isolation via Closed → Open → Half-Open state machine",
    description:
      "Prevents cascading failures by wrapping downstream calls in a state machine that tracks consecutive errors. After hitting the configured failure threshold, the breaker opens and fast-fails traffic immediately — shielding the downstream service and freeing caller threads until a half-open probe confirms recovery.",
    failureIsolationRole:
      "Fast-fail RPC state machine shielding callers from downstream outages",
    consistencyLatencyTradeoff:
      "Trades temporary request availability for near-0ms bounded tail latency",
    productionUseCases: [
      "Payment gateway RPCs",
      "Checkout recommendation APIs",
      "External auth providers",
    ],
    keyFailureModesSummary:
      "Flapping under noisy errors, probe storms, tripping on 4xx validation",
    complexity: "Low",
    pairsWellWith: ["bulkhead", "rate-limiter", "load-balancer"],
  },
  bulkhead: {
    ...PATTERN_PRESETS["bulkhead"]!,
    tagline:
      "Isolated resource pools preventing cascading failures across services",
    description:
      "Partitions execution capacity into separate bounded pools — like watertight ship compartments. Each downstream service gets its own isolated thread pool (default 3 concurrent slots). When one service slows down or saturates its pool, excess traffic to that service is shed while sibling pools stay completely responsive.",
    failureIsolationRole:
      "Per-dependency concurrency caps containing noisy-neighbor saturation",
    consistencyLatencyTradeoff:
      "Preserves sibling p99 latency; sacrifices idle cross-pool capacity sharing",
    productionUseCases: [
      "API gateway upstream pools",
      "Multi-tenant worker queues",
      "Third-party SDK isolation",
    ],
    keyFailureModesSummary:
      "Hidden shared bottlenecks (DB/DNS), unbounded queues, mis-sized pools",
    complexity: "Medium",
    pairsWellWith: ["circuit-breaker", "rate-limiter", "load-balancer"],
  },
  "rate-limiter": {
    ...PATTERN_PRESETS["rate-limiter"]!,
    tagline: "Token bucket throttling with controlled burst allowance",
    description:
      "Protects backend services from traffic spikes using a token bucket algorithm. By default, the bucket holds up to 5 tokens and refills at 3 tokens/second: bursts up to capacity are absorbed immediately, while sustained overload is throttled cleanly to preserve backend health.",
    failureIsolationRole:
      "Edge admission control shedding excess bursts before backend queuing",
    consistencyLatencyTradeoff:
      "O(1) local enforcement (<5ms); rejects excess calls with 429 to protect p99",
    productionUseCases: [
      "Public REST & GraphQL API gateways",
      "Per-tenant SaaS quotas",
      "Login brute-force protection",
    ],
    keyFailureModesSummary:
      "Un-jittered 429 retry storms, distributed bucket drift, shared global bucket starvation",
    complexity: "Low",
    pairsWellWith: ["load-balancer", "circuit-breaker", "bulkhead"],
  },
};

export const PATTERN_MATRIX_LIST: readonly PatternMatrixSummary[] =
  Object.values(PATTERN_MATRIX_DATA);

function createFeaturedExperiment(
  patternSlug: string,
  scenarioId: string,
  hypothesis: string,
): FeaturedExperimentPreset {
  const pattern = PATTERN_PRESETS[patternSlug]!;
  const scenario = pattern.suggestedScenarios.find((s) => s.id === scenarioId)!;
  return {
    pattern,
    scenario: {
      ...scenario,
      hypothesis,
    },
  };
}

export const FEATURED_EXPERIMENTS: readonly FeaturedExperimentPreset[] = [
  createFeaturedExperiment(
    "circuit-breaker",
    "cascade-vs-circuit-breaker",
    "Opening the breaker after 2 consecutive failures blocks downstream load and keeps latency near zero.",
  ),
  createFeaturedExperiment(
    "rate-limiter",
    "traffic-burst-throttling",
    "The first 5 burst requests pass immediately while overflow requests are rejected at the edge to protect the backend.",
  ),
  createFeaturedExperiment(
    "saga",
    "saga-rollback-partition",
    "Cutting the link to inventory halts forward progress at step 3 and cleanly refunds payment and cancels order.",
  ),
  createFeaturedExperiment(
    "bulkhead",
    "bulkhead-noisy-neighbor",
    "Bounded 2-slot pools force Pool A to shed overflow while Pool B and Pool C experience zero rejections.",
  ),
];
