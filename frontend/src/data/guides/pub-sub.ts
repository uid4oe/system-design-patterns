import type { PatternGuideContent } from "../pattern-types.ts";
import { PATTERN_PRESETS } from "../pattern-presets.ts";

const preset = PATTERN_PRESETS["pub-sub"]!;

export const pubSubGuide: PatternGuideContent = {
  name: preset.name,
  displayName: preset.displayName,
  category: preset.category,
  tagline: "Event-driven fan-out and consumer-group routing over topics",
  description:
    "Decouples event producers from consumers through a topic-routing message broker. Publishers emit events to named topics without knowing who consumes them; the broker delivers either via full fan-out (every subscriber gets every message) or competing consumer groups (one member per group handles each message).",
  scenarioNotes: {
    "topic-fan-out-broadcast": {
      hypothesis:
        "Publishing 6 order events once produces 18 independent subscriber deliveries without coupling the publisher.",
      watchFor: [
        "All 3 broker → subscriber edges activate concurrently per message",
        "total_deliveries climbs to 18 (3× fan-out) with 0 failed deliveries",
      ],
      takeaway:
        "Topic fan-out tripled delivery reach while keeping the publisher completely unaware of downstream subscribers.",
    },
    "pubsub-consumer-group": {
      hypothesis:
        "Competing consumer groups partition work across subscribers so each message processes once.",
      watchFor: [
        "Only one subscriber receives each published event",
        "total_deliveries matches the 9 published messages (1× fan-out)",
      ],
      takeaway:
        "Consumer-group routing scaled topic processing horizontally without duplicate work across consumers.",
    },
    "pubsub-subscriber-outage": {
      hypothesis:
        "A completely down consumer cannot block or corrupt deliveries to healthy sibling subscribers.",
      watchFor: [
        "sub-2 turns FAILED while sub-1 and sub-3 stay HEALTHY",
        "12 deliveries succeed across sub-1 and sub-3 while failed_deliveries records 6",
      ],
      takeaway:
        "Broker-mediated isolation kept 2 of 3 subscribers completely unaffected during a total sub-2 outage.",
    },
  },
  whenToUse: [
    "Broadcasting domain events so multiple independent services react asynchronously",
    "Scaling message processing horizontally via competing consumer groups",
    "Decoupling producer availability and throughput from slower downstream consumers",
    "Multi-topic event streams (orders, payments, notifications) with selective subscriptions",
  ],
  architectureDiagram: {
    title: "Pub/Sub broker topic fan-out and consumer groups",
    description:
      "Publisher sends topic-tagged events to the Message Broker, which fans out or load-shares deliveries across three independent subscribers.",
    width: 710,
    height: 224,
    nodes: [
      {
        id: "publisher",
        label: "Publisher",
        sublabel: "topic producer",
        tone: "client",
        x: 16,
        y: 86,
        width: 128,
        height: 52,
      },
      {
        id: "broker",
        label: "Message Broker",
        sublabel: "fan-out / group",
        tone: "coordinator",
        x: 234,
        y: 78,
        width: 158,
        height: 68,
      },
      { id: "sub-1", label: "Subscriber 1", sublabel: "orders · notify", tone: "service", x: 536, y: 18, width: 158, height: 48 },
      { id: "sub-2", label: "Subscriber 2", sublabel: "orders · pay", tone: "service", x: 536, y: 88, width: 158, height: 48 },
      { id: "sub-3", label: "Subscriber 3", sublabel: "payments · notify", tone: "service", x: 536, y: 158, width: 158, height: 48 },
    ],
    edges: [
      { from: "publisher", to: "broker", label: "publish", style: "normal" },
      { from: "broker", to: "sub-1", label: "orders", style: "async", fromOffsetY: -14 },
      { from: "broker", to: "sub-2", label: "orders / pay", style: "async" },
      { from: "broker", to: "sub-3", label: "fan-out", style: "async", fromOffsetY: 14 },
    ],
  },
  howItWorks: [
    "Publisher creates messages tagged across active topics (1–3 topics: orders, payments, notifications).",
    "Broker inspects topic subscriptions and resolves targets based on deliveryMode.",
    "In fan-out mode, every subscriber registered on the topic receives the message concurrently.",
    "In consumer-group mode, each message is routed round-robin to a single member of the group so consumers share the workload.",
    "Subscriber failures are isolated: healthy subscribers still receive deliveries while failed deliveries are counted separately.",
  ],
  nodes: [
    { name: "publisher", role: "publisher", description: "Produces topic-tagged domain events (30ms)" },
    { name: "broker", role: "message-broker", description: "Routes topic events via fan-out or consumer groups (20ms)" },
    { name: "sub-1", role: "subscriber", description: "Consumer 1 subscribed to orders & notifications (80ms)" },
    { name: "sub-2", role: "subscriber", description: "Consumer 2 subscribed to orders & payments (100ms)" },
    { name: "sub-3", role: "subscriber", description: "Consumer 3 subscribed to payments & notifications (60ms; orders in 1-topic mode)" },
  ],
  tradeoffs: {
    pros: [
      "Zero direct coupling — add or retire subscribers without touching publishers",
      "Supports both broadcast fan-out and horizontal work distribution via consumer groups",
      "Smooths traffic spikes and isolates slow or failing consumers",
      "Natural backbone for event-driven microservices and reactive analytics",
    ],
    cons: [
      "At-least-once delivery semantics require idempotent consumer handlers",
      "Strict global ordering is difficult across partitioned topics and concurrent consumers",
      "Broker cluster becomes critical infrastructure requiring replication and monitoring",
      "End-to-end distributed tracing is required to follow asynchronous event flows",
    ],
  },
  productionFailureModes: [
    {
      mode: "Poison-pill message crashing consumers in a loop",
      mitigation:
        "Cap delivery retries and route unprocessable events to a dead-letter topic with failure metadata.",
    },
    {
      mode: "Slow subscriber causing broker memory/disk pressure",
      mitigation:
        "Enforce bounded consumer offsets, disk-backed retention logs, and alert on consumer lag.",
    },
    {
      mode: "Duplicate deliveries causing double-processing",
      mitigation:
        "Include deterministic event IDs and deduplicate via an idempotency key store at each subscriber.",
    },
  ],
  keyMetrics: [
    {
      name: "total_deliveries",
      meaning: "Total successful message deliveries across all subscribers",
      healthySignal: "3× requestCount in 1-topic fan-out; 1× requestCount in consumer-group mode",
    },
    {
      name: "failed_deliveries",
      meaning: "Subscriber delivery attempts that failed or hit a partition",
      healthySignal: "0 when all subscribers are healthy",
    },
    {
      name: "fan_out_count",
      meaning: "Successful deliveries per published message",
      healthySignal: "Matches active subscriber count per topic",
    },
  ],
};
