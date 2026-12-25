import type { PatternGuideContent } from "../pattern-types.ts";
import { PATTERN_PRESETS } from "../pattern-presets.ts";

const preset = PATTERN_PRESETS["bulkhead"]!;

export const bulkheadGuide: PatternGuideContent = {
  name: preset.name,
  displayName: preset.displayName,
  category: preset.category,
  tagline:
    "Isolated resource pools preventing cascading failures across services",
  description:
    "Partitions execution capacity into separate bounded pools — like watertight ship compartments. Each downstream service gets its own isolated thread pool (default 3 concurrent slots). When one service slows down or saturates its pool, excess traffic to that service is shed while sibling pools stay completely responsive.",
  scenarioNotes: {
    "bulkhead-noisy-neighbor": {
      hypothesis:
        "Bounded 2-slot pools force Pool A to shed overflow while Pool B and Pool C experience zero rejections.",
      watchFor: [
        "pool-a hits 100% utilization, turns DEGRADED, and increments pool-a_rejected",
        "pool-b and pool-c stay HEALTHY with 0 rejections",
        "service-b and service-c complete every request at normal latency",
      ],
      takeaway:
        "Pool A absorbed the entire noisy-neighbor blast radius while sibling services stayed 100% healthy and unblocked.",
    },
    "bulkhead-balanced-healthy": {
      hypothesis:
        "Under steady load well below pool concurrency caps, all three compartments admit 100% of traffic.",
      watchFor: [
        "All three pools stay healthy with 0 rejections",
        "Each service handles 3 requests evenly",
      ],
      takeaway:
        "Properly sized bulkheads add minimal overhead while keeping clean isolation boundaries ready for spikes.",
    },
    "bulkhead-service-a-outage": {
      hypothesis:
        "Hard failures in Service A affect only traffic routed to Pool A while Pools B and C continue normally.",
      watchFor: [
        "service-a turns FAILED while service-b and service-c remain HEALTHY",
        "Two-thirds of gateway traffic succeeds uninterrupted",
      ],
      takeaway:
        "Compartmentalized pools turned a total dependency outage into partial degradation limited strictly to Service A.",
    },
  },
  whenToUse: [
    "Isolating slow or flaky third-party APIs from core latency-sensitive endpoints",
    "Multi-tenant platforms preventing one noisy tenant from starving shared worker pools",
    "Preventing slow downstream latencies from exhausting a global thread/connection pool",
    "Pairing with circuit breakers to enforce hard concurrency ceilings proactively",
  ],
  architectureDiagram: {
    title: "Bulkhead isolated thread pools protecting sibling services",
    description:
      "Gateway routes requests into three separate bounded thread pools so saturation in Pool A never starves Pool B or Pool C.",
    width: 680,
    height: 224,
    nodes: [
      { id: "client", label: "Client", tone: "client", x: 16, y: 90, width: 72, height: 44 },
      {
        id: "gateway",
        label: "Gateway",
        sublabel: "pool router",
        tone: "coordinator",
        x: 124,
        y: 86,
        width: 110,
        height: 52,
      },
      { id: "pool-a", label: "Pool A", sublabel: "bounded slots", tone: "reject", x: 310, y: 18, width: 122, height: 48 },
      { id: "pool-b", label: "Pool B", sublabel: "bounded slots", tone: "pool", x: 310, y: 88, width: 122, height: 48 },
      { id: "pool-c", label: "Pool C", sublabel: "bounded slots", tone: "pool", x: 310, y: 158, width: 122, height: 48 },
      { id: "svc-a", label: "Service A", sublabel: "slow · isolated", tone: "reject", x: 516, y: 18, width: 148, height: 48 },
      { id: "svc-b", label: "Service B", sublabel: "healthy · 100ms", tone: "service", x: 516, y: 88, width: 148, height: 48 },
      { id: "svc-c", label: "Service C", sublabel: "healthy · 80ms", tone: "service", x: 516, y: 158, width: 148, height: 48 },
    ],
    edges: [
      { from: "client", to: "gateway", style: "normal" },
      { from: "gateway", to: "pool-a", label: "shed", style: "error", fromOffsetY: -12 },
      { from: "gateway", to: "pool-b", style: "normal" },
      { from: "gateway", to: "pool-c", style: "normal", fromOffsetY: 12 },
      { from: "pool-a", to: "svc-a", label: "full", style: "error" },
      { from: "pool-b", to: "svc-b", label: "ok", style: "normal" },
      { from: "pool-c", to: "svc-c", label: "ok", style: "normal" },
    ],
  },
  howItWorks: [
    "The gateway receives incoming client requests and routes each to pool-a, pool-b, or pool-c according to poolRouting.",
    "Each pool enforces a strict concurrency cap (maxConcurrency, default 3 slots per pool).",
    "Requests acquire a slot while calling their backend service (150ms / 100ms / 80ms base latency) and release it on completion.",
    "When all slots in a pool are occupied, new arrivals for that service are immediately rejected (degraded state) without touching sibling pools.",
    "Even if Service A stalls at 450ms latency under heavy load, Pool B and Pool C keep serving Service B and Service C with zero rejections.",
  ],
  nodes: [
    {
      name: "gateway",
      role: "gateway",
      description: "Routes incoming requests to the matching isolated service pool (5ms)",
    },
    {
      name: "pool-a",
      role: "thread-pool",
      description: "Isolated thread pool (default 3 concurrent threads) protecting Service A",
    },
    {
      name: "pool-b",
      role: "thread-pool",
      description: "Isolated thread pool (default 3 concurrent threads) protecting Service B",
    },
    {
      name: "pool-c",
      role: "thread-pool",
      description: "Isolated thread pool (default 3 concurrent threads) protecting Service C",
    },
    { name: "service-a", role: "backend-service", description: "Backend service A (150ms base latency)" },
    { name: "service-b", role: "backend-service", description: "Backend service B (100ms base latency)" },
    { name: "service-c", role: "backend-service", description: "Backend service C (80ms base latency)" },
  ],
  tradeoffs: {
    pros: [
      "Strictly contains blast radius — slow dependencies cannot starve healthy endpoints",
      "Provides predictable worst-case memory and thread footprints per dependency",
      "Enables graceful partial degradation instead of total gateway outage",
      "Works proactively on latency slowdowns, not just hard errors",
    ],
    cons: [
      "Idle capacity in Pool B cannot be borrowed by bursty traffic in Pool A",
      "Sizing each pool accurately requires load testing and ongoing tuning",
      "Overly tight pools cause unnecessary rejections during benign traffic bursts",
      "Multiplies operational configuration as downstream service count grows",
    ],
  },
  productionFailureModes: [
    {
      mode: "Hidden shared bottleneck below the pools (shared DB / DNS)",
      mitigation:
        "Audit every transitive dependency (connection pools, DNS resolvers, event loop) so bulkheads isolate real bottlenecks.",
    },
    {
      mode: "Unbounded queue in front of a bounded pool",
      mitigation:
        "Keep queue depth tiny or zero (fail fast) so waiting requests do not pile up memory and blow latency budgets.",
    },
    {
      mode: "Mis-sized pool causing constant shedding",
      mitigation:
        "Size pools using Little's Law (concurrency ≈ RPS × p95 latency) with headroom, and monitor utilization.",
    },
  ],
  keyMetrics: [
    {
      name: "pool-a_utilization",
      meaning: "Fraction of Pool A's maxConcurrency slots currently occupied",
      healthySignal: "< 80% in steady state; 100% triggers isolation shedding",
    },
    {
      name: "pool-a_rejected",
      meaning: "Requests shed by Pool A due to slot exhaustion",
      healthySignal: "0 normally; rises during Service A slowdown while pool-b/c stay at 0",
    },
    {
      name: "pool-b_accepted",
      meaning: "Requests successfully admitted through healthy sibling Pool B",
      healthySignal: "Unaffected even when Pool A is saturated",
    },
  ],
};
