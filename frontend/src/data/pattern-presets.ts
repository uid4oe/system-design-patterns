import type {
  PatternPresetGroup,
  SuggestedScenarioPreset,
} from "./pattern-types.ts";

const sagaPresets: PatternPresetGroup = {
  name: "saga",
  displayName: "Saga",
  category: "data-transactions",
  signatureScenarioId: "saga-rollback-partition",
  suggestedScenarios: [
    {
      id: "saga-rollback-partition",
      label: "Saga Rollback Under Partition",
      description:
        "Partition between orchestrator & inventory triggers reverse compensation across payment and order",
      featured: true,
      requestCount: 5,
      requestsPerSecond: 4,
      concurrency: 1,
      seed: 42,
      failureInjection: { partitions: [["orchestrator", "inventory"]] },
      patternParams: { compensationRetries: 1, stepLatencyMs: 80 },
    },
    {
      id: "saga-inventory-partial-fault",
      label: "Inventory Failure & Rollback",
      description:
        "Inventory fails 60% — mix of completed sagas and reverse compensations",
      requestCount: 5,
      requestsPerSecond: 4,
      seed: 42,
      failureInjection: { nodeFailures: { inventory: 0.6 } },
    },
    {
      id: "saga-happy-path",
      label: "Happy Path",
      description:
        "4 requests — all 4 steps complete cleanly with zero rollbacks",
      requestCount: 4,
      requestsPerSecond: 5,
      seed: 42,
    },
  ],
};

const cqrsPresets: PatternPresetGroup = {
  name: "cqrs",
  displayName: "CQRS",
  category: "data-transactions",
  signatureScenarioId: "async-projection-stale-reads",
  suggestedScenarios: [
    {
      id: "async-projection-stale-reads",
      label: "Async Projection Lag (Stale Reads)",
      description:
        "16 rapid requests with 400ms async projection — observe fast writes and measurable stale reads",
      requestCount: 16,
      requestsPerSecond: 15,
      seed: 42,
      patternParams: {
        writeRatio: 0.5,
        projectionLagMs: 400,
        asyncProjection: true,
      },
    },
    {
      id: "cqrs-sync-projection",
      label: "Balanced Sync Projection",
      description:
        "10 requests with synchronous projection — zero stale reads at higher write latency",
      requestCount: 10,
      requestsPerSecond: 6,
      seed: 42,
      patternParams: {
        writeRatio: 0.5,
        projectionLagMs: 80,
        asyncProjection: false,
      },
    },
    {
      id: "cqrs-event-store-degradation",
      label: "Event Store Degradation",
      description:
        "Event store fails 60% — writes fail while read queries keep succeeding",
      requestCount: 10,
      requestsPerSecond: 6,
      seed: 42,
      failureInjection: { nodeFailures: { "event-store": 0.6 } },
    },
  ],
};

const loadBalancerPresets: PatternPresetGroup = {
  name: "load-balancer",
  displayName: "Load Balancer",
  category: "traffic-messaging",
  signatureScenarioId: "backend-outage-failover",
  suggestedScenarios: [
    {
      id: "backend-outage-failover",
      label: "Backend-3 Outage & Health Failover",
      description:
        "Backend-3 fails 100% — ejected after 2 failures while 3 healthy peers absorb traffic",
      requestCount: 16,
      requestsPerSecond: 10,
      seed: 42,
      failureInjection: { nodeFailures: { "backend-3": 1.0 } },
      patternParams: {
        algorithm: "round-robin",
        failureThreshold: 2,
        recoveryCooldownMs: 4000,
      },
    },
    {
      id: "lb-least-connections-latency",
      label: "Least-Connections vs Uneven Latency",
      description:
        "Backend-1 slows to 450ms latency — least-connections steers traffic to faster peers",
      requestCount: 16,
      requestsPerSecond: 15,
      concurrency: 4,
      seed: 42,
      failureInjection: { networkLatency: { "backend-1": 450 } },
      patternParams: { algorithm: "least-connections" },
    },
    {
      id: "lb-round-robin-healthy",
      label: "Round-Robin Healthy Fleet",
      description: "12 requests evenly distributed across all 4 healthy backends",
      requestCount: 12,
      requestsPerSecond: 8,
      seed: 42,
      patternParams: { algorithm: "round-robin" },
    },
    {
      id: "lb-consistent-hash-ring",
      label: "Consistent Hash Ring",
      description:
        "12 requests mapped deterministically via 100-vnode consistent hash ring",
      requestCount: 12,
      requestsPerSecond: 8,
      seed: 42,
      patternParams: { algorithm: "consistent-hash" },
    },
  ],
};

const pubSubPresets: PatternPresetGroup = {
  name: "pub-sub",
  displayName: "Pub/Sub",
  category: "traffic-messaging",
  signatureScenarioId: "topic-fan-out-broadcast",
  suggestedScenarios: [
    {
      id: "topic-fan-out-broadcast",
      label: "Fan-Out Delivery (1 Topic)",
      description:
        "6 order events fan out concurrently to all 3 subscribers (18 deliveries)",
      requestCount: 6,
      requestsPerSecond: 4,
      seed: 42,
      patternParams: { deliveryMode: "fan-out", topicCount: 1 },
    },
    {
      id: "pubsub-consumer-group",
      label: "Consumer Group Mode (3 Topics)",
      description:
        "9 events across orders, payments & notifications — each handled by one group member",
      requestCount: 9,
      requestsPerSecond: 5,
      seed: 42,
      patternParams: { deliveryMode: "consumer-group", topicCount: 3 },
    },
    {
      id: "pubsub-subscriber-outage",
      label: "Subscriber-2 Outage",
      description:
        "Sub-2 fails 100% — broker still delivers cleanly to sub-1 and sub-3",
      requestCount: 6,
      requestsPerSecond: 4,
      seed: 42,
      failureInjection: { nodeFailures: { "sub-2": 1.0 } },
      patternParams: { deliveryMode: "fan-out", topicCount: 1 },
    },
  ],
};

const circuitBreakerPresets: PatternPresetGroup = {
  name: "circuit-breaker",
  displayName: "Circuit Breaker",
  category: "resilience",
  signatureScenarioId: "cascade-vs-circuit-breaker",
  suggestedScenarios: [
    {
      id: "cascade-vs-circuit-breaker",
      label: "Cascade Failure vs Circuit Breaker",
      description:
        "100% backend outage with threshold 2 — breaker trips open and sheds load in 0ms",
      featured: true,
      requestCount: 14,
      requestsPerSecond: 10,
      concurrency: 2,
      seed: 42,
      failureInjection: { nodeFailures: { backend: 1.0 } },
      patternParams: {
        failureThreshold: 2,
        cooldownMs: 3000,
        halfOpenMaxProbes: 1,
      },
    },
    {
      id: "intermittent-trip-and-probe",
      label: "50% Backend Failures (Trip & Probe)",
      description:
        "Intermittent faults trip the breaker open and trigger half-open probes after cooldown",
      requestCount: 18,
      requestsPerSecond: 5,
      seed: 42,
      failureInjection: { nodeFailures: { backend: 0.5 } },
      patternParams: {
        failureThreshold: 3,
        cooldownMs: 1200,
        halfOpenMaxProbes: 1,
      },
    },
    {
      id: "healthy-closed-traffic",
      label: "Healthy Traffic",
      description:
        "10 requests with zero failures — circuit stays closed end-to-end",
      requestCount: 10,
      requestsPerSecond: 8,
      seed: 42,
    },
  ],
};

const bulkheadPresets: PatternPresetGroup = {
  name: "bulkhead",
  displayName: "Bulkhead",
  category: "resilience",
  signatureScenarioId: "bulkhead-noisy-neighbor",
  suggestedScenarios: [
    {
      id: "bulkhead-noisy-neighbor",
      label: "Bulkhead Noisy Neighbor",
      description:
        "Slow Service A (450ms) under 60% weighted load saturates Pool A while Pools B & C stay healthy",
      featured: true,
      requestCount: 18,
      requestsPerSecond: 20,
      concurrency: 5,
      seed: 42,
      failureInjection: { networkLatency: { "service-a": 450 } },
      patternParams: { maxConcurrency: 2, poolRouting: "weighted-a" },
    },
    {
      id: "bulkhead-balanced-healthy",
      label: "Balanced Healthy Pools",
      description:
        "9 requests distributed evenly across all 3 pools — zero rejections",
      requestCount: 9,
      requestsPerSecond: 5,
      seed: 42,
      patternParams: { maxConcurrency: 3, poolRouting: "round-robin" },
    },
    {
      id: "bulkhead-service-a-outage",
      label: "Service A Total Outage (Isolated)",
      description:
        "Service A fails 100% — blast radius stays locked inside Pool A",
      requestCount: 12,
      requestsPerSecond: 6,
      seed: 42,
      failureInjection: { nodeFailures: { "service-a": 1.0 } },
      patternParams: { maxConcurrency: 3, poolRouting: "round-robin" },
    },
  ],
};

const rateLimiterPresets: PatternPresetGroup = {
  name: "rate-limiter",
  displayName: "Rate Limiter",
  category: "traffic-messaging",
  signatureScenarioId: "traffic-burst-throttling",
  suggestedScenarios: [
    {
      id: "traffic-burst-throttling",
      label: "Traffic Burst Throttling",
      description:
        "14 requests at 40 rps hit a 5-token / 3-rps bucket — burst drains bucket and excess is throttled",
      featured: true,
      requestCount: 14,
      requestsPerSecond: 40,
      concurrency: 3,
      seed: 42,
      patternParams: { maxTokens: 5, refillRate: 3 },
    },
    {
      id: "rate-limiter-steady-under-quota",
      label: "Steady Traffic Under Limit",
      description:
        "8 requests at 3 rps against 5-token / 3-rps bucket — 100% accepted",
      requestCount: 8,
      requestsPerSecond: 3,
      seed: 42,
      patternParams: { maxTokens: 5, refillRate: 3 },
    },
    {
      id: "rate-limiter-high-capacity-bucket",
      label: "Custom High-Capacity Bucket",
      description:
        "18 requests at 25 rps with 12-token bucket & 8/sec refill — absorbs much larger burst",
      requestCount: 18,
      requestsPerSecond: 25,
      seed: 42,
      patternParams: { maxTokens: 12, refillRate: 8 },
    },
  ],
};

export const PATTERN_PRESETS: Record<string, PatternPresetGroup> = {
  saga: sagaPresets,
  cqrs: cqrsPresets,
  "load-balancer": loadBalancerPresets,
  "pub-sub": pubSubPresets,
  "circuit-breaker": circuitBreakerPresets,
  bulkhead: bulkheadPresets,
  "rate-limiter": rateLimiterPresets,
};

export const PATTERN_PRESET_LIST: readonly PatternPresetGroup[] =
  Object.values(PATTERN_PRESETS);

export function getPatternPresetGroup(
  patternName: string,
): PatternPresetGroup | undefined {
  return Object.hasOwn(PATTERN_PRESETS, patternName)
    ? PATTERN_PRESETS[patternName]
    : undefined;
}

export function getSuggestedScenarios(
  patternName: string,
): readonly SuggestedScenarioPreset[] | undefined {
  return getPatternPresetGroup(patternName)?.suggestedScenarios;
}

export function getSignatureScenario(
  patternName: string,
): SuggestedScenarioPreset | undefined {
  const group = getPatternPresetGroup(patternName);
  if (!group) return undefined;
  return (
    group.suggestedScenarios.find((s) => s.id === group.signatureScenarioId) ??
    group.suggestedScenarios[0]
  );
}
