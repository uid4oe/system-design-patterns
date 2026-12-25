import type { PatternMetadata } from "@system-design-patterns/core";

export const name = "cqrs";
export const description =
  "Command/Query separation with event sourcing and eventual consistency";

export const metadata: PatternMetadata = {
  name,
  displayName: "CQRS",
  description,
  defaultConcurrency: 1,
  params: [
    {
      key: "writeRatio",
      label: "Write Ratio",
      description: "Fraction of requests routed through the write command path",
      type: "number",
      defaultValue: 0.5,
      min: 0.1,
      max: 0.9,
      step: 0.1,
    },
    {
      key: "projectionLagMs",
      label: "Projection Lag",
      description: "Delay in milliseconds before projected events become visible in the read model",
      type: "number",
      defaultValue: 120,
      min: 0,
      max: 1000,
      step: 20,
      unit: "ms",
    },
    {
      key: "asyncProjection",
      label: "Async Projection",
      description: "Project events asynchronously after persistence to model eventual consistency",
      type: "boolean",
      defaultValue: true,
    },
  ],
  nodes: [
    { id: "command-svc", role: "command-handler", initialState: "idle", injectable: true, defaultLatencyMs: 150 },
    { id: "event-store", role: "event-store", initialState: "idle", injectable: true, defaultLatencyMs: 100 },
    { id: "projector", role: "projector", initialState: "idle", injectable: true, defaultLatencyMs: 120 },
    { id: "read-model", role: "read-model", initialState: "idle", injectable: true, defaultLatencyMs: 20 },
    { id: "query-svc", role: "query-handler", initialState: "idle", injectable: true, defaultLatencyMs: 30 },
  ],
  edges: [
    { from: "client", to: "command-svc", label: "write" },
    { from: "command-svc", to: "event-store" },
    { from: "event-store", to: "projector" },
    { from: "projector", to: "read-model", label: "project" },
    { from: "client", to: "query-svc", label: "read" },
    { from: "query-svc", to: "read-model" },
  ],
};
