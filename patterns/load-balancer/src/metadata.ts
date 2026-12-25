import type { PatternMetadata } from "@system-design-patterns/core";

export const name = "load-balancer";
export const description =
  "Request distribution with round-robin, least-connections, and consistent hashing";

export const metadata: PatternMetadata = {
  name,
  displayName: "Load Balancer",
  description,
  defaultConcurrency: 3,
  params: [
    {
      key: "algorithm",
      label: "Routing Algorithm",
      description: "Strategy used to pick a healthy backend instance per request",
      type: "select",
      defaultValue: "round-robin",
      options: [
        { value: "round-robin", label: "Round-robin" },
        { value: "least-connections", label: "Least Connections" },
        { value: "consistent-hash", label: "Consistent Hash Ring" },
      ],
    },
    {
      key: "failureThreshold",
      label: "Failure Threshold",
      description: "Consecutive failures before removing a backend from rotation",
      type: "number",
      defaultValue: 3,
      min: 1,
      max: 10,
      step: 1,
      unit: "failures",
    },
    {
      key: "recoveryCooldownMs",
      label: "Recovery Cooldown",
      description: "Time before probing an unhealthy backend to restore it to rotation",
      type: "number",
      defaultValue: 4000,
      min: 500,
      max: 20000,
      step: 250,
      unit: "ms",
    },
  ],
  nodes: [
    { id: "lb", role: "load-balancer", initialState: "active", injectable: false, defaultLatencyMs: 10 },
    { id: "backend-1", role: "backend-instance", initialState: "healthy", injectable: true, defaultLatencyMs: 100 },
    { id: "backend-2", role: "backend-instance", initialState: "healthy", injectable: true, defaultLatencyMs: 100 },
    { id: "backend-3", role: "backend-instance", initialState: "healthy", injectable: true, defaultLatencyMs: 100 },
    { id: "backend-4", role: "backend-instance", initialState: "healthy", injectable: true, defaultLatencyMs: 100 },
  ],
  edges: [
    { from: "lb", to: "backend-1" },
    { from: "lb", to: "backend-2" },
    { from: "lb", to: "backend-3" },
    { from: "lb", to: "backend-4" },
  ],
};
