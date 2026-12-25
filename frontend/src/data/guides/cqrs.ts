import type { PatternGuideContent } from "../pattern-types.ts";
import { PATTERN_PRESETS } from "../pattern-presets.ts";

const preset = PATTERN_PRESETS["cqrs"]!;

export const cqrsGuide: PatternGuideContent = {
  name: preset.name,
  displayName: preset.displayName,
  category: preset.category,
  tagline:
    "Command/Query separation with event sourcing and eventual consistency",
  description:
    "Splits state mutations (Commands) from reads (Queries) into distinct services and storage models. Writes append immutable events to an event store while a projector asynchronously updates an optimized read model — delivering fast queries at the cost of measurable projection lag.",
  scenarioNotes: {
    "async-projection-stale-reads": {
      hypothesis:
        "Decoupling projection keeps writes responsive, but reads arriving within the 400ms lag window observe older state.",
      watchFor: [
        "query-svc serves fast 50ms reads while projector catches up",
        "stale_reads and stale_read_ratio climb above 0%",
        "Compare against Sync Projection to see the latency-freshness trade-off",
      ],
      takeaway:
        "Async projection kept writes off the projection critical path while explicitly exposing the eventual consistency window.",
    },
    "cqrs-sync-projection": {
      hypothesis:
        "Waiting for projection before acknowledging writes eliminates stale reads at the cost of slower writes.",
      watchFor: [
        "stale_read_ratio stays strictly 0%",
        "Write p99 rises because commands wait for synchronous projection before returning",
      ],
      takeaway:
        "Synchronous projection guarantees read-your-own-writes consistency by moving projection latency onto the write path.",
    },
    "cqrs-event-store-degradation": {
      hypothesis:
        "Separating command and query services insulates read traffic from write-side storage faults.",
      watchFor: [
        "event-store turns DEGRADED/FAULT on write failures",
        "query-svc → read-model continues serving reads with 0 errors",
      ],
      takeaway:
        "Read availability remained intact despite severe write-path degradation in the event store.",
    },
  },
  whenToUse: [
    "Workloads with asymmetric read/write ratios (e.g. heavy search and dashboards)",
    "Domains where read views require denormalized shapes different from transactional writes",
    "Event-sourced systems needing full audit logs and replayable projections",
    "Services requiring independent scaling and fault isolation between reads and writes",
  ],
  architectureDiagram: {
    title: "CQRS separated write command and read query pipelines",
    description:
      "Writes flow from Client through Command Service into an append-only Event Store, while a Projector asynchronously updates the Read Model served by Query Service.",
    width: 740,
    height: 224,
    nodes: [
      { id: "client", label: "Client", tone: "client", x: 14, y: 90, width: 76, height: 44 },
      {
        id: "command-svc",
        label: "Command Svc",
        sublabel: "write handler",
        tone: "coordinator",
        x: 168,
        y: 18,
        width: 124,
        height: 52,
      },
      {
        id: "event-store",
        label: "Event Store",
        sublabel: "append-only log",
        tone: "storage",
        x: 380,
        y: 18,
        width: 124,
        height: 52,
      },
      {
        id: "projector",
        label: "Projector",
        sublabel: "async lag",
        tone: "probe",
        x: 592,
        y: 18,
        width: 134,
        height: 52,
      },
      {
        id: "query-svc",
        label: "Query Svc",
        sublabel: "fast read path",
        tone: "service",
        x: 248,
        y: 154,
        width: 134,
        height: 52,
      },
      {
        id: "read-model",
        label: "Read Model",
        sublabel: "materialized view",
        tone: "storage",
        x: 592,
        y: 154,
        width: 134,
        height: 52,
      },
    ],
    edges: [
      { from: "client", to: "command-svc", label: "write", style: "normal", fromOffsetY: -10, labelOffsetY: -8 },
      { from: "command-svc", to: "event-store", label: "append", style: "normal" },
      { from: "event-store", to: "projector", label: "stream", style: "async" },
      { from: "projector", to: "read-model", label: "project", style: "async", fromSide: "bottom", toSide: "top" },
      { from: "client", to: "query-svc", label: "read", style: "normal", fromOffsetY: 10, labelOffsetY: 10 },
      { from: "query-svc", to: "read-model", label: "query", style: "normal" },
    ],
  },
  howItWorks: [
    "Incoming traffic splits between writes and reads according to writeRatio (default 0.5).",
    "Write path: Client → Command Service (150ms) → Event Store (100ms), appending a monotonically sequenced event.",
    "With asyncProjection enabled (default), the write returns as soon as the event is persisted while the Projector updates the Read Model asynchronously after projectionLagMs (default 120ms).",
    "Read path: Client → Query Service (30ms) → Read Model (20ms), serving fast queries directly from the projection.",
    "Any read arriving while the Read Model sequence lags behind the Event Store is tracked as a stale read — directly quantifying eventual consistency.",
  ],
  nodes: [
    {
      name: "command-svc",
      role: "command-handler",
      description: "Validates write commands and enforces domain invariants (150ms)",
    },
    {
      name: "event-store",
      role: "event-store",
      description: "Append-only event log assigning sequence numbers to mutations (100ms)",
    },
    {
      name: "projector",
      role: "projector",
      description: "Transforms appended events into read model updates (configurable lag)",
    },
    {
      name: "read-model",
      role: "read-model",
      description: "Pre-computed materialized view optimized for low-latency queries (20ms)",
    },
    {
      name: "query-svc",
      role: "query-handler",
      description: "Serves read requests against the read model independently of writes (30ms)",
    },
  ],
  tradeoffs: {
    pros: [
      "Read path stays fast and available even when the write path slows down or fails",
      "Independent horizontal scaling and tailored schemas for reads vs writes",
      "Event store yields an immutable audit log and supports rebuilding views from scratch",
      "Async projection decouples write tail latency from downstream view updates",
    ],
    cons: [
      "Eventual consistency causes read-your-own-writes staleness during projection lag",
      "More moving parts (command service, event store, projector, read model)",
      "Event schema versioning and projection replays add operational overhead",
      "Overkill for simple CRUD services with uniform read/write patterns",
    ],
  },
  productionFailureModes: [
    {
      mode: "Unbounded projector lag under write bursts",
      mitigation:
        "Monitor projection_lag_ms, partition projections by aggregate key, and batch read-model upserts.",
    },
    {
      mode: "Read-after-write confusion in user interfaces",
      mitigation:
        "Return the written event version token and let clients wait or apply optimistic UI updates until read-model catches up.",
    },
    {
      mode: "Out-of-order or duplicate event projection",
      mitigation:
        "Track lastProjectedSequence per projection and apply events idempotently using sequence guards.",
    },
  ],
  keyMetrics: [
    {
      name: "stale_read_ratio",
      meaning: "Fraction of successful reads served before the latest event finished projecting",
      healthySignal: "Low under sync projection; rises predictably as projectionLagMs grows",
    },
    {
      name: "projection_lag_ms",
      meaning: "Elapsed time between event persistence and read-model visibility",
      healthySignal: "Stays within product freshness SLA",
    },
    {
      name: "event_store_size",
      meaning: "Total durable events persisted on the write path",
      healthySignal: "Matches successful write_count",
    },
  ],
};
