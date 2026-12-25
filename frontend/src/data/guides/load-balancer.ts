import type { PatternGuideContent } from "../pattern-types.ts";
import { PATTERN_PRESETS } from "../pattern-presets.ts";

const preset = PATTERN_PRESETS["load-balancer"]!;

export const loadBalancerGuide: PatternGuideContent = {
  name: preset.name,
  displayName: preset.displayName,
  category: preset.category,
  tagline:
    "Traffic distribution via round-robin, least-connections, and consistent hashing",
  description:
    "Distributes client requests across a pool of backend instances to achieve horizontal scalability and high availability. Supports stateless round-robin, load-aware least-connections, and sticky consistent-hash ring routing — automatically ejecting unhealthy backends and probing them for recovery.",
  scenarioNotes: {
    "backend-outage-failover": {
      hypothesis:
        "Active health ejection removes the dead replica after 2 failures so remaining requests succeed cleanly.",
      watchFor: [
        "backend-3 switches to FAILED and healthy_backends drops from 4 to 3",
        "backend-1, backend-2, and backend-4 absorb all subsequent requests",
        "Overall success rate stays high despite a total node crash",
      ],
      takeaway:
        "Automatic ejection contained a 100% replica outage to just 2 failed requests while 3 peers served the rest of the workload.",
    },
    "lb-least-connections-latency": {
      hypothesis:
        "Tracking in-flight concurrency naturally shifts traffic away from a slow node even when it returns 200 OK.",
      watchFor: [
        "backend-1 handles fewer requests than backends 2, 3, and 4",
        "request_spread_stddev rises intentionally to protect p50/p99 latency",
      ],
      takeaway:
        "Least-connections mitigates gray latency failures without waiting for hard error health checks to trip.",
    },
    "lb-round-robin-healthy": {
      hypothesis:
        "Stateless round-robin achieves zero variance across identical healthy replicas.",
      watchFor: [
        "Each backend handles exactly 3 requests",
        "request_spread_stddev equals 0",
      ],
      takeaway:
        "With homogeneous healthy nodes, round-robin delivers perfectly uniform load distribution.",
    },
    "lb-consistent-hash-ring": {
      hypothesis:
        "Hashing request keys onto virtual nodes preserves deterministic backend affinity.",
      watchFor: [
        "All 4 backends remain healthy with deterministic key-to-node routing",
        "Re-running with the same seed yields identical per-backend counts",
      ],
      takeaway:
        "Consistent hashing pins related keys to stable backends, preserving local cache hit rates across fleet changes.",
    },
  },
  whenToUse: [
    "Horizontally scaling stateless or cache-partitioned services across multiple nodes",
    "Absorbing single-instance crashes transparently via health checks and rotation removal",
    "Steering traffic away from slow/degraded instances with least-connections routing",
    "Preserving cache locality across restarts using consistent hashing",
  ],
  architectureDiagram: {
    title: "Load Balancer routing pool and health-probe recovery",
    description:
      "The Load Balancer distributes client traffic across four backend instances, ejecting failed replicas and sending periodic recovery probes.",
    width: 700,
    height: 266,
    nodes: [
      { id: "client", label: "Client", tone: "client", x: 16, y: 111, width: 76, height: 44 },
      {
        id: "lb",
        label: "Load Balancer",
        sublabel: "RR · Least-Conn · Hash",
        tone: "coordinator",
        x: 182,
        y: 98,
        width: 166,
        height: 70,
      },
      { id: "b1", label: "Backend 1", sublabel: "healthy · 100ms", tone: "service", x: 520, y: 14, width: 164, height: 46 },
      { id: "b2", label: "Backend 2", sublabel: "healthy · 100ms", tone: "service", x: 520, y: 78, width: 164, height: 46 },
      { id: "b3", label: "Backend 3", sublabel: "ejected · probing", tone: "probe", x: 520, y: 142, width: 164, height: 46 },
      { id: "b4", label: "Backend 4", sublabel: "healthy · 100ms", tone: "service", x: 520, y: 206, width: 164, height: 46 },
    ],
    edges: [
      { from: "client", to: "lb", label: "traffic", style: "normal" },
      { from: "lb", to: "b1", label: "route", style: "normal", fromOffsetY: -18 },
      { from: "lb", to: "b2", label: "route", style: "normal", fromOffsetY: -6 },
      { from: "lb", to: "b3", label: "health probe", style: "probe", fromOffsetY: 6, labelT: 0.6, labelOffsetY: -2 },
      { from: "lb", to: "b4", label: "route", style: "normal", fromOffsetY: 18 },
    ],
  },
  howItWorks: [
    "All external client requests enter the load balancer (10ms overhead) which selects a healthy backend.",
    "Round-robin cycles evenly; least-connections picks the healthy backend with fewest in-flight requests; consistent-hash maps request keys onto a 100-vnode hash ring.",
    "Consecutive failures on a backend are counted; reaching failureThreshold (default 3) ejects the backend from active rotation.",
    "After recoveryCooldownMs (default 4000ms), the LB sends a single health-probe request; on success, the backend rejoins rotation.",
  ],
  nodes: [
    {
      name: "lb",
      role: "load-balancer",
      description:
        "Routes traffic via round-robin, least-connections, or consistent-hash and manages health checks",
    },
    { name: "backend-1", role: "backend-instance", description: "Backend instance 1 (100ms base latency)" },
    { name: "backend-2", role: "backend-instance", description: "Backend instance 2 (100ms base latency)" },
    { name: "backend-3", role: "backend-instance", description: "Backend instance 3 (100ms base latency)" },
    { name: "backend-4", role: "backend-instance", description: "Backend instance 4 (100ms base latency)" },
  ],
  tradeoffs: {
    pros: [
      "Seamless horizontal scaling and automatic failover around unhealthy instances",
      "Least-connections adapts automatically when one backend experiences latency spikes",
      "Consistent hashing preserves cache affinity while minimizing key remapping on failure",
      "Centralizes TLS termination, observability, and traffic shaping",
    ],
    cons: [
      "Round-robin ignores heterogeneous instance speed and queues behind slow nodes",
      "Consistent hashing can create hot spots if request key distribution is skewed",
      "Load balancer tier itself must be replicated (active-active / anycast) to avoid a SPOF",
      "Aggressive health-check thresholds can cause cascading overload on remaining instances",
    ],
  },
  productionFailureModes: [
    {
      mode: "Gray failure (slow but returning 200 OK)",
      mitigation:
        "Use least-connections or EWMA latency routing instead of pure round-robin so slow instances shed load automatically.",
    },
    {
      mode: "Cascading overload after ejecting too many backends",
      mitigation:
        "Configure panic thresholds (e.g. route to all backends if < 50% healthy) and pair with load shedding.",
    },
    {
      mode: "Cold-start storm when recovered instance rejoins",
      mitigation:
        "Ramp traffic gradually with slow-start weights after a health probe passes.",
    },
  ],
  keyMetrics: [
    {
      name: "request_spread_stddev",
      meaning: "Standard deviation of request counts across the 4 backend instances",
      healthySignal: "Near 0 for balanced round-robin; intentionally higher when avoiding slow/failed nodes",
    },
    {
      name: "healthy_backends",
      meaning:
        "Number of backend instances currently in active rotation (updated on ejection and recovery transitions)",
      healthySignal: "4 when healthy; drops on failover and returns to 4 after recovery probe",
    },
    {
      name: "p99_latency_ms",
      meaning: "Tail request latency across the backend pool",
      healthySignal: "Stays low under least-connections even when one backend is degraded",
    },
  ],
};
