import type { PatternGuideContent } from "../pattern-types.ts";
import { PATTERN_PRESETS } from "../pattern-presets.ts";

const preset = PATTERN_PRESETS["circuit-breaker"]!;

export const circuitBreakerGuide: PatternGuideContent = {
  name: preset.name,
  displayName: preset.displayName,
  category: preset.category,
  tagline: "Failure isolation via Closed → Open → Half-Open state machine",
  description:
    "Prevents cascading failures by wrapping downstream calls in a state machine that tracks consecutive errors. After hitting the configured failure threshold, the breaker opens and fast-fails traffic immediately — shielding the downstream service and freeing caller threads until a half-open probe confirms recovery.",
  scenarioNotes: {
    "cascade-vs-circuit-breaker": {
      hypothesis:
        "Opening the breaker after 2 consecutive failures blocks downstream load and keeps latency near zero.",
      watchFor: [
        "breaker transitions CLOSED → OPEN after 2 backend faults",
        "backend stops receiving traffic while fast_fail_count climbs",
        "p50 drops to 0ms because rejected calls never wait on the backend",
      ],
      takeaway:
        "Fast-failing protected the downstream service from 12 redundant calls and collapsed median failure latency to 0ms.",
    },
    "intermittent-trip-and-probe": {
      hypothesis:
        "After cooldown elapses, a single half-open probe tests backend health without unleashing a retry storm.",
      watchFor: [
        "Purple probe edge fires once cooldownMs expires",
        "breaker toggles OPEN → HALF-OPEN → CLOSED on successful probe",
        "recovery_detected flips to Yes after recovery",
      ],
      takeaway:
        "Bounded half-open probing lets callers verify backend recovery automatically while keeping outage traffic shielded.",
    },
    "healthy-closed-traffic": {
      hypothesis:
        "With a healthy downstream service, the breaker introduces zero overhead and stays CLOSED.",
      watchFor: [
        "breaker stays CLOSED and green throughout playback",
        "fast_fail_ratio remains 0%",
        "Every request completes through backend cleanly",
      ],
      takeaway:
        "Under healthy operation, the circuit breaker stays transparent with 0% fast-fails and steady backend latency.",
    },
  },
  whenToUse: [
    "Calling unreliable downstream services that can stall or time out",
    "Preventing cascading thread-pool exhaustion across microservice boundaries",
    "Protecting recovering dependencies from thundering-herd retries",
    "Any RPC boundary where fast failure with fallback beats waiting on timeouts",
  ],
  architectureDiagram: {
    title: "Circuit Breaker state machine flow",
    description:
      "Client requests enter the Circuit Breaker, routing to Backend when Closed, sending bounded recovery checks when Half-Open, or rejecting in 0ms when Open.",
    width: 680,
    height: 244,
    nodes: [
      { id: "client", label: "Client", tone: "client", x: 16, y: 100, width: 84, height: 44 },
      {
        id: "breaker",
        label: "Circuit Breaker",
        sublabel: "Closed · Open · Half-Open",
        tone: "coordinator",
        x: 178,
        y: 90,
        width: 182,
        height: 64,
      },
      {
        id: "backend",
        label: "Backend Service",
        sublabel: "downstream RPC",
        tone: "service",
        x: 500,
        y: 16,
        width: 164,
        height: 54,
      },
      {
        id: "probe",
        label: "Half-Open Probe",
        sublabel: "bounded health check",
        tone: "probe",
        x: 500,
        y: 95,
        width: 164,
        height: 54,
      },
      {
        id: "fastfail",
        label: "Fast Fail",
        sublabel: "0ms local rejection",
        tone: "reject",
        x: 500,
        y: 174,
        width: 164,
        height: 54,
      },
    ],
    edges: [
      { from: "client", to: "breaker", label: "call", style: "normal" },
      { from: "breaker", to: "backend", label: "CLOSED", style: "normal", fromOffsetY: -14 },
      { from: "breaker", to: "probe", label: "HALF-OPEN", style: "probe" },
      { from: "breaker", to: "fastfail", label: "OPEN", style: "error", fromOffsetY: 14 },
    ],
  },
  howItWorks: [
    "In CLOSED state, requests forward normally to the backend while the breaker counts consecutive errors (a success resets the counter).",
    "Once consecutive failures reach failureThreshold (default 3), the breaker trips OPEN and rejects incoming requests in 0ms without calling the backend.",
    "After cooldownMs elapses (default 3000ms), the breaker transitions to HALF-OPEN and allows limited probe requests (halfOpenMaxProbes, default 1).",
    "If all probes succeed, the breaker closes and resumes normal traffic; if any probe fails, it re-opens immediately for another cooldown cycle.",
  ],
  nodes: [
    {
      name: "breaker",
      role: "circuit-breaker",
      description:
        "State machine (Closed → Open → Half-Open) gating external client traffic and fast-failing when open",
    },
    {
      name: "backend",
      role: "service",
      description:
        "Downstream service (30ms base latency) with injectable failure rate and network latency",
    },
  ],
  tradeoffs: {
    pros: [
      "Stops cascading failures and frees caller resources during outages",
      "Fast-fail latency drops near zero while open instead of blocking on timeouts",
      "Self-healing recovery detection via bounded half-open probes",
      "Simple 3-state mental model that pairs naturally with fallbacks",
    ],
    cons: [
      "Threshold and cooldown tuning varies per endpoint; too sensitive causes false trips",
      "Legitimate traffic is rejected during cooldown even if the backend recovers early",
      "Consecutive-failure thresholds behave differently under low vs high traffic",
      "Requires idempotent fallbacks or graceful degradation at the caller",
    ],
  },
  productionFailureModes: [
    {
      mode: "Flapping breaker under intermittent errors",
      mitigation:
        "Increase halfOpenMaxProbes (>1) and use sliding-window error rates rather than a single probe.",
    },
    {
      mode: "Half-open probe storm under high concurrency",
      mitigation:
        "Cap in-flight probes strictly to halfOpenMaxProbes and reject concurrent arrivals while probing.",
    },
    {
      mode: "Breaker trips on client 4xx errors",
      mitigation:
        "Classify domain validation errors separately from infrastructure 5xx/timeouts before incrementing failures.",
    },
  ],
  keyMetrics: [
    {
      name: "fast_fail_ratio",
      meaning: "Fraction of total requests rejected immediately while the breaker is OPEN",
      healthySignal: "0% when healthy; high during outage proves downstream protection",
    },
    {
      name: "p99_latency_ms",
      meaning: "Tail request latency including fast-fail short-circuits",
      healthySignal: "Stays bounded during outages instead of spiking to RPC timeout ceilings",
    },
    {
      name: "recovery_detected",
      meaning: "Indicates a half-open probe succeeded and closed the circuit",
      healthySignal: "1 after transient faults clear",
    },
  ],
};
