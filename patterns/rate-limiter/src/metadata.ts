import type { PatternMetadata } from "@system-design-patterns/core";

export const name = "rate-limiter";
export const description =
  "Token bucket rate limiting with burst handling and steady-state throughput";

export const metadata: PatternMetadata = {
  name,
  displayName: "Rate Limiter",
  description,
  defaultConcurrency: 3,
  params: [
    {
      key: "maxTokens",
      label: "Bucket Capacity",
      description: "Maximum tokens stored in the bucket (burst allowance)",
      type: "number",
      defaultValue: 5,
      min: 1,
      max: 50,
      step: 1,
      unit: "tokens",
    },
    {
      key: "refillRate",
      label: "Refill Rate",
      description: "Steady-state token replenishment rate per second",
      type: "number",
      defaultValue: 3,
      min: 1,
      max: 50,
      step: 1,
      unit: "tokens/s",
    },
  ],
  nodes: [
    { id: "limiter", role: "rate-limiter", initialState: "active", injectable: false, defaultLatencyMs: 5 },
    { id: "backend", role: "service", initialState: "idle", injectable: true, defaultLatencyMs: 50 },
  ],
  edges: [
    { from: "limiter", to: "backend" },
  ],
};
