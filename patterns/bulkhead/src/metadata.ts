import type { PatternMetadata } from "@system-design-patterns/core";

export const name = "bulkhead";
export const description =
  "Isolated resource pools preventing cascading failures across services";

export const metadata: PatternMetadata = {
  name,
  displayName: "Bulkhead",
  description,
  defaultConcurrency: 3,
  params: [
    {
      key: "maxConcurrency",
      label: "Pool Max Concurrency",
      description: "Maximum concurrent in-flight requests allowed per isolated thread pool",
      type: "number",
      defaultValue: 3,
      min: 1,
      max: 10,
      step: 1,
      unit: "slots",
    },
    {
      key: "poolRouting",
      label: "Pool Routing",
      description: "How incoming traffic is distributed across service pools",
      type: "select",
      defaultValue: "round-robin",
      options: [
        { value: "round-robin", label: "Round-robin (33/33/33%)" },
        { value: "weighted-a", label: "Weighted Service A (60/20/20%)" },
      ],
    },
  ],
  nodes: [
    { id: "gateway", role: "gateway", initialState: "active", injectable: false, defaultLatencyMs: 5 },
    { id: "pool-a", role: "thread-pool", initialState: "active", injectable: false, defaultLatencyMs: 5 },
    { id: "pool-b", role: "thread-pool", initialState: "active", injectable: false, defaultLatencyMs: 5 },
    { id: "pool-c", role: "thread-pool", initialState: "active", injectable: false, defaultLatencyMs: 5 },
    { id: "service-a", role: "backend-service", initialState: "idle", injectable: true, defaultLatencyMs: 150 },
    { id: "service-b", role: "backend-service", initialState: "idle", injectable: true, defaultLatencyMs: 100 },
    { id: "service-c", role: "backend-service", initialState: "idle", injectable: true, defaultLatencyMs: 80 },
  ],
  edges: [
    { from: "gateway", to: "pool-a" },
    { from: "gateway", to: "pool-b" },
    { from: "gateway", to: "pool-c" },
    { from: "pool-a", to: "service-a" },
    { from: "pool-b", to: "service-b" },
    { from: "pool-c", to: "service-c" },
  ],
};
