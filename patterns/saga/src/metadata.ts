import type { PatternMetadata } from "@system-design-patterns/core";

export const name = "saga";
export const description =
  "Distributed transactions with compensating actions for rollback";

export const metadata: PatternMetadata = {
  name,
  displayName: "Saga",
  description,
  defaultConcurrency: 1,
  params: [
    {
      key: "compensationRetries",
      label: "Compensation Retries",
      description: "Retry attempts per failed compensating action before failing rollback",
      type: "number",
      defaultValue: 1,
      min: 0,
      max: 3,
      step: 1,
    },
    {
      key: "stepLatencyMs",
      label: "Step Latency",
      description: "Base processing latency for each saga service step",
      type: "number",
      defaultValue: 80,
      min: 10,
      max: 500,
      step: 10,
      unit: "ms",
    },
  ],
  nodes: [
    { id: "orchestrator", role: "saga-orchestrator", initialState: "idle", injectable: false, defaultLatencyMs: 0 },
    { id: "order", role: "service", initialState: "idle", injectable: true, defaultLatencyMs: 80 },
    { id: "payment", role: "service", initialState: "idle", injectable: true, defaultLatencyMs: 80 },
    { id: "inventory", role: "service", initialState: "idle", injectable: true, defaultLatencyMs: 80 },
    { id: "shipping", role: "service", initialState: "idle", injectable: true, defaultLatencyMs: 80 },
  ],
  edges: [
    { from: "client", to: "orchestrator" },
    { from: "orchestrator", to: "order" },
    { from: "orchestrator", to: "payment" },
    { from: "orchestrator", to: "inventory" },
    { from: "orchestrator", to: "shipping" },
  ],
};
