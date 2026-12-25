import type { PatternMetadata } from "@system-design-patterns/core";

export const name = "pub-sub";
export const description =
  "Event-driven fan-out with topic routing and consumer groups";

export const metadata: PatternMetadata = {
  name,
  displayName: "Pub/Sub",
  description,
  defaultConcurrency: 2,
  params: [
    {
      key: "deliveryMode",
      label: "Delivery Mode",
      description: "Deliver each message to every topic subscriber or one consumer-group member",
      type: "select",
      defaultValue: "fan-out",
      options: [
        { value: "fan-out", label: "Fan-out" },
        { value: "consumer-group", label: "Consumer Group" },
      ],
    },
    {
      key: "topicCount",
      label: "Topics",
      description: "Number of active topics routed through the broker",
      type: "number",
      defaultValue: 1,
      min: 1,
      max: 3,
      step: 1,
    },
  ],
  nodes: [
    { id: "publisher", role: "publisher", initialState: "idle", injectable: true, defaultLatencyMs: 30 },
    { id: "broker", role: "message-broker", initialState: "active", injectable: true, defaultLatencyMs: 20 },
    { id: "sub-1", role: "subscriber", initialState: "idle", injectable: true, defaultLatencyMs: 80 },
    { id: "sub-2", role: "subscriber", initialState: "idle", injectable: true, defaultLatencyMs: 100 },
    { id: "sub-3", role: "subscriber", initialState: "idle", injectable: true, defaultLatencyMs: 60 },
  ],
  edges: [
    { from: "publisher", to: "broker", label: "orders" },
    { from: "broker", to: "sub-1" },
    { from: "broker", to: "sub-2" },
    { from: "broker", to: "sub-3" },
  ],
};
