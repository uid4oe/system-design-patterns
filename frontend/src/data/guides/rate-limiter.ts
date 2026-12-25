import type { PatternGuideContent } from "../pattern-types.ts";
import { PATTERN_PRESETS } from "../pattern-presets.ts";

const preset = PATTERN_PRESETS["rate-limiter"]!;

export const rateLimiterGuide: PatternGuideContent = {
  name: preset.name,
  displayName: preset.displayName,
  category: preset.category,
  tagline: "Token bucket throttling with controlled burst allowance",
  description:
    "Protects backend services from traffic spikes using a token bucket algorithm. By default, the bucket holds up to 5 tokens and refills at 3 tokens/second: bursts up to capacity are absorbed immediately, while sustained overload is throttled cleanly to preserve backend health.",
  scenarioNotes: {
    "traffic-burst-throttling": {
      hypothesis:
        "The first 5 burst requests pass immediately while overflow requests are rejected at the edge to protect the backend.",
      watchFor: [
        "Bucket Tokens chart drains rapidly down to 0%",
        "limiter enters DEGRADED throttling state while backend stays healthy",
        "Both Admitted and Throttled counters climb cleanly",
      ],
      takeaway:
        "The token bucket absorbed the initial 5-request burst and shed sustained overload immediately without stressing the backend.",
    },
    "rate-limiter-steady-under-quota": {
      hypothesis:
        "When arrival rate matches refill rate, the bucket never empties and zero requests are throttled.",
      watchFor: [
        "accept_ratio stays 100% and total_rejected stays 0",
        "Bucket Tokens stays healthy throughout the run",
      ],
      takeaway:
        "Matching steady traffic to refillRate keeps 100% admission while preserving full burst headroom.",
    },
    "rate-limiter-high-capacity-bucket": {
      hypothesis:
        "Raising maxTokens and refillRate increases burst absorption before throttling kicks in.",
      watchFor: [
        "Significantly higher accept_ratio compared to the 5-token default bucket",
        "Pin Baseline A and Compare to measure the exact admission delta",
      ],
      takeaway:
        "Tuning bucket capacity and refill rate lets operators balance burst tolerance against backend concurrency ceilings.",
    },
  },
  whenToUse: [
    "Enforcing API quotas per tenant, API key, or IP address at an edge gateway",
    "Shielding downstream databases and services from flash crowds or abusive traffic",
    "Allowing short bursts while capping long-term average throughput",
    "Guaranteeing fair capacity sharing across heterogeneous API clients",
  ],
  architectureDiagram: {
    title: "Token Bucket Rate Limiter admission and 429 shedding",
    description:
      "Incoming bursts consume tokens from the bucket to reach Backend Service, while requests arriving when the bucket is empty are rejected immediately with HTTP 429.",
    width: 680,
    height: 196,
    nodes: [
      { id: "client", label: "Client", tone: "client", x: 16, y: 76, width: 84, height: 44 },
      {
        id: "limiter",
        label: "Rate Limiter",
        sublabel: "token bucket · refill/s",
        tone: "coordinator",
        x: 178,
        y: 66,
        width: 174,
        height: 64,
      },
      {
        id: "backend",
        label: "Backend Service",
        sublabel: "protected upstream",
        tone: "service",
        x: 502,
        y: 22,
        width: 162,
        height: 54,
      },
      {
        id: "reject",
        label: "Reject (429)",
        sublabel: "bucket empty · shed",
        tone: "reject",
        x: 502,
        y: 120,
        width: 162,
        height: 54,
      },
    ],
    edges: [
      { from: "client", to: "limiter", label: "burst", style: "normal" },
      { from: "limiter", to: "backend", label: "token ok", style: "normal", fromOffsetY: -12 },
      { from: "limiter", to: "reject", label: "bucket empty", style: "error", fromOffsetY: 12 },
    ],
  },
  howItWorks: [
    "The token bucket starts full at maxTokens (default 5 tokens) and refills continuously at refillRate (default 3 tokens/sec).",
    "Each arriving request refills elapsed tokens up to maxTokens, then checks whether at least 1 token is available.",
    "If a token is available, 1 token is consumed and the request forwards to the backend (50ms base latency).",
    "If the bucket is empty, the limiter enters degraded/throttling state and immediately rejects the request (HTTP 429).",
    "Once arrival rate drops below refillRate, tokens accumulate back toward maxTokens and normal acceptance resumes.",
  ],
  nodes: [
    {
      name: "limiter",
      role: "rate-limiter",
      description:
        "Token bucket (default 5 max tokens, 3/sec refill rate) gating requests to the backend",
    },
    {
      name: "backend",
      role: "service",
      description: "Protected downstream service (50ms base latency)",
    },
  ],
  tradeoffs: {
    pros: [
      "Absorbs legitimate short bursts without unnecessary rejections",
      "Enforces a strict, predictable long-term steady-state throughput ceiling",
      "O(1) memory and CPU per bucket — only stores token count and last refill timestamp",
      "Immediate 429 rejection protects backend queues and preserves p99 latency",
    ],
    cons: [
      "Single-node in-memory buckets do not enforce global limits across multiple gateways without Redis/sync",
      "No built-in priority differentiation unless separate tiers/buckets are configured",
      "Poorly tuned capacity either drops healthy bursts or lets spikes overwhelm the backend",
      "Clients must implement Retry-After backoff or rejected retries amplify edge load",
    ],
  },
  productionFailureModes: [
    {
      mode: "Retry storm from un-jittered clients hitting 429s",
      mitigation:
        "Return Retry-After headers and enforce exponential backoff with jitter on SDK clients.",
    },
    {
      mode: "Race conditions in distributed multi-instance rate limiting",
      mitigation:
        "Use atomic Redis Lua token-bucket scripts or local token-lease batching per gateway.",
    },
    {
      mode: "Single noisy tenant exhausting a global shared bucket",
      mitigation:
        "Key buckets per tenant/API key on top of a coarse global safety-net limiter.",
    },
  ],
  keyMetrics: [
    {
      name: "bucket_level",
      meaning: "Current fraction of maxTokens remaining in the bucket (0–100%)",
      healthySignal: "> 20% in steady state; hits 0% when bursts exceed capacity",
    },
    {
      name: "accept_ratio",
      meaning: "Proportion of total requests admitted vs rejected by the limiter",
      healthySignal: "100% under quota; drops proportionally under overload",
    },
    {
      name: "total_rejected",
      meaning: "Count of requests shed with rate-limit-exceeded errors",
      healthySignal: "0 under normal traffic; spikes prove burst protection is active",
    },
  ],
};
