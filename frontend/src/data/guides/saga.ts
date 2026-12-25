import type { PatternGuideContent } from "../pattern-types.ts";
import { PATTERN_PRESETS } from "../pattern-presets.ts";

const preset = PATTERN_PRESETS["saga"]!;

export const sagaGuide: PatternGuideContent = {
  name: preset.name,
  displayName: preset.displayName,
  category: preset.category,
  tagline: "Distributed transactions with compensating rollbacks",
  description:
    "Coordinates multi-service business transactions without distributed locks or two-phase commit. An orchestrator executes local transactions step by step; whenever a step fails, it runs compensating actions in reverse order with bounded retries to undo completed work.",
  scenarioNotes: {
    "saga-rollback-partition": {
      hypothesis:
        "Cutting the link to inventory halts forward progress at step 3 and cleanly refunds payment and cancels order.",
      watchFor: [
        "Amber dashed compensate edges unwind payment then order in reverse",
        "shipping receives 0 requests because step 3 failed",
        "rollback_rate reaches 100% with 0 compensation failures",
      ],
      takeaway:
        "Even under a hard network partition to inventory, deterministic reverse compensations left zero orphaned charges or orders.",
    },
    "saga-inventory-partial-fault": {
      hypothesis:
        "Transient downstream faults roll back only affected sagas while healthy sagas finish all four steps.",
      watchFor: [
        "Completed and rolled-back counts diverge in the Saga chart",
        "orchestrator alternates between COMPLETED and ROLLED BACK",
        "compensation_failures stays 0",
      ],
      takeaway:
        "Per-saga isolation lets healthy orders finish end-to-end while failing transactions unwind cleanly.",
    },
    "saga-happy-path": {
      hypothesis:
        "With all services healthy, every saga executes Order → Payment → Inventory → Shipping sequentially.",
      watchFor: [
        "Each service handles all 4 forward steps with 0 errors",
        "completion_rate stays 100% and rollback_rate stays 0%",
      ],
      takeaway:
        "All four local transactions committed sequentially with zero distributed locks and 100% completion.",
    },
  },
  whenToUse: [
    "Multi-service order fulfillment (order → payment → inventory → shipping)",
    "Long-running workflows where holding database locks across services is infeasible",
    "Microservices with independent databases requiring atomic business outcomes",
    "External partner integrations (payment gateways, carriers) lacking XA transactions",
  ],
  architectureDiagram: {
    title: "Saga Orchestrator forward steps and reverse compensation",
    description:
      "The orchestrator drives Order, Payment, Inventory, and Shipping sequentially, triggering reverse compensations on completed steps if a downstream service fails or partitions.",
    width: 696,
    height: 274,
    nodes: [
      { id: "client", label: "Client", tone: "client", x: 16, y: 115, width: 80, height: 44 },
      {
        id: "orchestrator",
        label: "Orchestrator",
        sublabel: "saga coordinator",
        tone: "coordinator",
        x: 176,
        y: 105,
        width: 158,
        height: 64,
      },
      {
        id: "order",
        label: "Order Service",
        sublabel: "create / cancel",
        tone: "service",
        x: 514,
        y: 14,
        width: 166,
        height: 48,
      },
      {
        id: "payment",
        label: "Payment Service",
        sublabel: "charge / refund",
        tone: "probe",
        x: 514,
        y: 80,
        width: 166,
        height: 48,
      },
      {
        id: "inventory",
        label: "Inventory Service",
        sublabel: "reserve / partition",
        tone: "reject",
        x: 514,
        y: 146,
        width: 166,
        height: 48,
      },
      {
        id: "shipping",
        label: "Shipping Service",
        sublabel: "schedule / void",
        tone: "service",
        x: 514,
        y: 212,
        width: 166,
        height: 48,
      },
    ],
    edges: [
      { from: "client", to: "orchestrator", label: "order", style: "normal" },
      { from: "orchestrator", to: "order", label: "1 · create", style: "normal", fromOffsetY: -24, labelT: 0.56, labelOffsetY: -4 },
      { from: "orchestrator", to: "payment", label: "2 · charge", style: "normal", fromOffsetY: -12, toOffsetY: -11, labelT: 0.7 },
      { from: "orchestrator", to: "payment", label: "compensate", style: "compensation", fromOffsetY: 4, toOffsetY: 16, labelT: 0.5, labelOffsetY: 4 },
      { from: "orchestrator", to: "inventory", label: "3 · fault", style: "error", fromOffsetY: 14, labelT: 0.64 },
      { from: "orchestrator", to: "shipping", label: "4 · ship", style: "normal", fromOffsetY: 24, labelT: 0.56, labelOffsetY: 6 },
    ],
  },
  howItWorks: [
    "The orchestrator receives a request and executes four local transactions in sequence: Order → Payment → Inventory → Shipping.",
    "Each service processes its step (default 80ms base latency) and reports success or failure to the orchestrator.",
    "If every step succeeds, the orchestrator records a completed saga and returns to idle.",
    "If any step fails, the orchestrator enters compensating mode and invokes reverse compensations on every completed step.",
    "Failed compensations are retried up to compensationRetries (default 1); exhausted retries emit an unrecoverable compensation-failed state requiring manual reconciliation.",
  ],
  nodes: [
    {
      name: "orchestrator",
      role: "saga-orchestrator",
      description:
        "Coordinates step execution and runs reverse compensating actions with retries on failure",
    },
    {
      name: "order",
      role: "service",
      description: "Creates orders (forward) and cancels orders (compensate)",
    },
    {
      name: "payment",
      role: "service",
      description: "Charges payments (forward) and issues refunds (compensate)",
    },
    {
      name: "inventory",
      role: "service",
      description: "Reserves stock (forward) and releases reservations (compensate)",
    },
    {
      name: "shipping",
      role: "service",
      description: "Schedules shipments (forward) and cancels labels (compensate)",
    },
  ],
  tradeoffs: {
    pros: [
      "Eliminates distributed locks and two-phase commit coordinator bottlenecks",
      "Each microservice retains autonomy over its own database and transaction scope",
      "Explicit reverse compensations model real-world business rollbacks (refunds, cancellations)",
      "Scales naturally across asynchronous queues and external APIs",
    ],
    cons: [
      "No ACID isolation — concurrent readers can observe intermediate uncommitted states",
      "Every forward action requires an idempotent compensating action",
      "Compensation failures require retries, dead-letter queues, or human intervention",
      "Observing and debugging multi-step partial failures requires correlation IDs",
    ],
  },
  productionFailureModes: [
    {
      mode: "Compensation itself fails (partial rollback)",
      mitigation:
        "Make compensations strictly idempotent, retry with exponential backoff, and route exhausted failures to a reconciliation queue.",
    },
    {
      mode: "Dirty reads of in-flight saga state",
      mitigation:
        "Use semantic locks (e.g. PENDING status on orders) until the final saga step confirms completion.",
    },
    {
      mode: "Orchestrator crash mid-flight",
      mitigation:
        "Persist saga execution logs in a durable state store before invoking each step so recovery resumes cleanly.",
    },
  ],
  keyMetrics: [
    {
      name: "completion_rate",
      meaning: "Share of sagas completing all four steps without rollback",
      healthySignal: "> 95% under normal operations",
    },
    {
      name: "rollback_rate",
      meaning: "Share of sagas cleanly undone via reverse compensation",
      healthySignal: "Matches downstream failure rate with zero compensation failures",
    },
    {
      name: "compensation_failures",
      meaning: "Compensating actions that still failed after all configured retries",
      healthySignal: "0 (non-zero indicates orphaned partial state)",
    },
  ],
};
