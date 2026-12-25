import type { PatternMetadata } from "@system-design-patterns/core";

export const name = "circuit-breaker";
export const description =
  "Failure isolation via Closed → Open → Half-Open state machine";

export const metadata: PatternMetadata = {
  name,
  displayName: "Circuit Breaker",
  description,
  defaultConcurrency: 2,
  params: [
    {
      key: "failureThreshold",
      label: "Failure Threshold",
      description: "Consecutive backend failures required to trip the circuit open",
      type: "number",
      defaultValue: 3,
      min: 1,
      max: 10,
      step: 1,
      unit: "failures",
    },
    {
      key: "cooldownMs",
      label: "Open Cooldown",
      description: "Wait duration in open state before allowing half-open probes",
      type: "number",
      defaultValue: 3000,
      min: 200,
      max: 15000,
      step: 100,
      unit: "ms",
    },
    {
      key: "halfOpenMaxProbes",
      label: "Half-Open Probes",
      description: "Number of consecutive successful probes required to close the circuit",
      type: "number",
      defaultValue: 1,
      min: 1,
      max: 5,
      step: 1,
      unit: "probes",
    },
  ],
  nodes: [
    { id: "breaker", role: "circuit-breaker", initialState: "closed", injectable: false, defaultLatencyMs: 0 },
    { id: "backend", role: "service", initialState: "idle", injectable: true, defaultLatencyMs: 30 },
  ],
  edges: [
    { from: "breaker", to: "backend" },
  ],
};
