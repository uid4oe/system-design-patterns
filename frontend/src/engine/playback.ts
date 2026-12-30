import type {
  AggregateMetrics,
  CustomMetricEntry,
  EdgeKind,
  LatencyPoint,
  NodeVisualState,
  PatternMetadata,
  PlaybackSpeed,
  RatePoint,
  ScenarioConfig,
  SimulationEvent,
  SimulationState,
  TopologyEdge,
  TopologyNode,
} from "../types.ts";
import { INITIAL_STATE } from "../types.ts";

const FORBIDDEN_METRIC_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const AGGREGATE_METRIC_NAMES = new Set([
  "p50_latency_ms",
  "p99_latency_ms",
  "throughput_rps",
  "error_rate",
]);

/** Patterns whose simulators emit `client -> <entry>` request flows. */
const CLIENT_ENTRY_TARGETS: Record<string, string[]> = {
  saga: ["orchestrator"],
  cqrs: ["command-svc", "query-svc"],
  "load-balancer": ["lb"],
  "circuit-breaker": ["breaker"],
  bulkhead: ["gateway"],
  "rate-limiter": ["limiter"],
};

const EMPTY_METRICS: AggregateMetrics = {
  totalRequests: 0,
  successCount: 0,
  errorCount: 0,
  p50LatencyMs: 0,
  p99LatencyMs: 0,
  throughputRps: 0,
};

/**
 * Format numeric metric readouts cleanly (max 3 decimal places, no trailing zeros)
 * so ratios and floats never render as `0.8888888888888888`.
 */
export function formatMetricNumber(value: number, decimals = 3): string {
  if (!Number.isFinite(value)) return "0";
  if (Number.isInteger(value)) return String(value);
  return Number(value.toFixed(decimals)).toString();
}

/**
 * Map any simulator raw state string onto a visual node category and
 * human-readable status pill label.
 */
export function mapNodeState(raw: string): {
  state: NodeVisualState;
  statusLabel: string;
} {
  const normalized = raw.trim().toLowerCase();

  if (normalized === "closed") {
    return { state: "healthy", statusLabel: "CLOSED" };
  }
  if (normalized === "open") {
    return { state: "failed", statusLabel: "OPEN" };
  }
  if (normalized === "half-open") {
    return { state: "degraded", statusLabel: "HALF-OPEN" };
  }
  if (normalized === "healthy") {
    return { state: "healthy", statusLabel: "HEALTHY" };
  }
  if (normalized === "degraded") {
    return { state: "degraded", statusLabel: "DEGRADED" };
  }
  if (normalized === "failed") {
    return { state: "failed", statusLabel: "FAILED" };
  }
  if (normalized === "idle") {
    return { state: "idle", statusLabel: "IDLE" };
  }
  if (normalized === "active") {
    return { state: "active", statusLabel: "ACTIVE" };
  }
  if (normalized === "completed") {
    return { state: "healthy", statusLabel: "COMPLETED" };
  }
  if (normalized === "rolled-back") {
    return { state: "degraded", statusLabel: "ROLLED BACK" };
  }
  if (normalized === "compensation-failed") {
    return { state: "failed", statusLabel: "COMP FAILED" };
  }
  if (normalized === "compensating") {
    return { state: "degraded", statusLabel: "COMPENSATING" };
  }
  if (normalized.startsWith("compensating-")) {
    const step = normalized.slice("compensating-".length).toUpperCase();
    return { state: "degraded", statusLabel: `COMP ${step}` };
  }
  if (normalized.startsWith("executing-")) {
    const step = normalized.slice("executing-".length).toUpperCase();
    return { state: "active", statusLabel: `EXEC ${step}` };
  }

  return {
    state: "active",
    statusLabel: normalized.length > 0 ? normalized.toUpperCase() : "ACTIVE",
  };
}

function classifyEdgeKind(label?: string): EdgeKind {
  if (!label) return "normal";
  const lower = label.toLowerCase();
  if (lower.startsWith("compensate")) return "compensation";
  if (lower === "probe" || lower === "health-probe") return "probe";
  return "normal";
}

function shouldPreserveStateOnEnd(node: TopologyNode): boolean {
  const raw = node.rawState?.toLowerCase();
  return (
    raw === "open" ||
    raw === "half-open" ||
    raw === "failed" ||
    raw === "degraded" ||
    raw === "compensation-failed" ||
    raw === "rolled-back"
  );
}

/**
 * Build pre-populated preview topology state from pattern metadata so the
 * full graph renders immediately before any simulation run starts.
 */
export function buildInitialState(
  previewMetadata?: PatternMetadata,
): SimulationState {
  if (!previewMetadata) {
    return { ...INITIAL_STATE };
  }

  const edges: TopologyEdge[] = previewMetadata.edges.map((e) => ({
    from: e.from,
    to: e.to,
    active: false,
    requestCount: 0,
    ...(e.label ? { label: e.label } : {}),
    kind: classifyEdgeKind(e.label),
  }));

  const existingEdgeKeys = new Set(edges.map((e) => `${e.from}->${e.to}`));
  const impliedClientTargets = Object.hasOwn(
    CLIENT_ENTRY_TARGETS,
    previewMetadata.name,
  )
    ? CLIENT_ENTRY_TARGETS[previewMetadata.name]!
    : [];
  for (const target of impliedClientTargets) {
    const key = `client->${target}`;
    if (!existingEdgeKeys.has(key)) {
      edges.unshift({
        from: "client",
        to: target,
        active: false,
        requestCount: 0,
        kind: "normal",
      });
      existingEdgeKeys.add(key);
    }
  }

  const hasClientEdge = edges.some((e) => e.from === "client" || e.to === "client");
  const nodes: TopologyNode[] = [];

  if (hasClientEdge && !previewMetadata.nodes.some((n) => n.id === "client")) {
    nodes.push({
      id: "client",
      role: "client",
      state: "idle",
      rawState: "idle",
      statusLabel: "CLIENT",
    });
  }

  for (const metaNode of previewMetadata.nodes) {
    const raw = metaNode.initialState ?? "idle";
    const mapped = mapNodeState(raw);
    nodes.push({
      id: metaNode.id,
      role: metaNode.role,
      state: mapped.state,
      rawState: raw,
      statusLabel: mapped.statusLabel,
    });
  }

  return {
    ...INITIAL_STATE,
    nodes,
    edges,
  };
}

/**
 * Copy-on-write mutable accumulator used to fold one or more SimulationEvents
 * without mutating `baseState` or cloning untouched nodes, edges, or series.
 */
class SimulationAccumulator {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  metrics: AggregateMetrics | null;
  customMetrics: Record<string, CustomMetricEntry>;
  latencySeries: LatencyPoint[];
  rateSeries: RatePoint[];
  patternSeries: Record<string, number[]>;
  isRunning: boolean;
  fatalError: string | null;
  recoverableFaults: number;
  lastFaultMessage: string | null;
  activeEdgeKeys: string[];
  activeNodeIds: string[];

  private nodesCloned = false;
  private ownedNodes: Set<TopologyNode> | null = null;
  private edgesCloned = false;
  private ownedEdges: Set<TopologyEdge> | null = null;
  private metricsOwned = false;
  private customMetricsCloned = false;
  private latencySeriesCloned = false;
  private rateSeriesCloned = false;
  private patternSeriesCloned = false;
  private ownedPatternSeriesKeys: Set<string> | null = null;
  private activeEdgeKeysCloned = false;
  private activeNodeIdsCloned = false;

  constructor(base: SimulationState) {
    this.nodes = base.nodes;
    this.edges = base.edges;
    this.metrics = base.metrics;
    this.customMetrics = base.customMetrics;
    this.latencySeries = base.latencySeries;
    this.rateSeries = base.rateSeries;
    this.patternSeries = base.patternSeries;
    this.isRunning = base.isRunning;
    this.fatalError = base.fatalError;
    this.recoverableFaults = base.recoverableFaults;
    this.lastFaultMessage = base.lastFaultMessage;
    this.activeEdgeKeys = base.activeEdgeKeys;
    this.activeNodeIds = base.activeNodeIds;
  }

  findNodeIndex(id: string): number {
    for (let i = 0; i < this.nodes.length; i++) {
      if (this.nodes[i]!.id === id) return i;
    }
    return -1;
  }

  findEdgeIndex(from: string, to: string): number {
    for (let i = 0; i < this.edges.length; i++) {
      const edge = this.edges[i]!;
      if (edge.from === from && edge.to === to) return i;
    }
    return -1;
  }

  private ensureNodesCloned(): TopologyNode[] {
    if (!this.nodesCloned) {
      this.nodes = this.nodes.slice();
      this.nodesCloned = true;
    }
    return this.nodes;
  }

  getMutableNode(idx: number): TopologyNode {
    const list = this.ensureNodesCloned();
    let node = list[idx]!;
    if (!this.ownedNodes?.has(node)) {
      node = { ...node };
      list[idx] = node;
      if (!this.ownedNodes) this.ownedNodes = new Set();
      this.ownedNodes.add(node);
    }
    return node;
  }

  addNewNode(node: TopologyNode, prepend = false): void {
    const list = this.ensureNodesCloned();
    if (prepend) {
      list.unshift(node);
    } else {
      list.push(node);
    }
    if (!this.ownedNodes) this.ownedNodes = new Set();
    this.ownedNodes.add(node);
  }

  private ensureEdgesCloned(): TopologyEdge[] {
    if (!this.edgesCloned) {
      this.edges = this.edges.slice();
      this.edgesCloned = true;
    }
    return this.edges;
  }

  getMutableEdge(idx: number): TopologyEdge {
    const list = this.ensureEdgesCloned();
    let edge = list[idx]!;
    if (!this.ownedEdges?.has(edge)) {
      edge = { ...edge };
      list[idx] = edge;
      if (!this.ownedEdges) this.ownedEdges = new Set();
      this.ownedEdges.add(edge);
    }
    return edge;
  }

  addNewEdge(edge: TopologyEdge): void {
    const list = this.ensureEdgesCloned();
    list.push(edge);
    if (!this.ownedEdges) this.ownedEdges = new Set();
    this.ownedEdges.add(edge);
  }

  ensureMetricsNonNull(): AggregateMetrics {
    if (this.metrics === null) {
      this.metrics = EMPTY_METRICS;
    }
    return this.metrics;
  }

  getMutableMetrics(): AggregateMetrics {
    if (!this.metricsOwned) {
      this.metrics = { ...(this.metrics ?? EMPTY_METRICS) };
      this.metricsOwned = true;
    }
    return this.metrics!;
  }

  setImmutableMetrics(agg: AggregateMetrics): void {
    this.metrics = agg;
    this.metricsOwned = false;
  }

  setCustomMetric(name: string, entry: CustomMetricEntry): void {
    if (FORBIDDEN_METRIC_KEYS.has(name)) return;
    if (!this.customMetricsCloned) {
      this.customMetrics = { ...this.customMetrics };
      this.customMetricsCloned = true;
    }
    this.customMetrics[name] = entry;
  }

  pushLatencyPoint(point: LatencyPoint): void {
    if (!this.latencySeriesCloned) {
      this.latencySeries = this.latencySeries.slice();
      this.latencySeriesCloned = true;
    }
    this.latencySeries.push(point);
  }

  pushRatePoint(point: RatePoint): void {
    if (!this.rateSeriesCloned) {
      this.rateSeries = this.rateSeries.slice();
      this.rateSeriesCloned = true;
    }
    this.rateSeries.push(point);
  }

  pushPatternSeriesValue(name: string, value: number): void {
    if (FORBIDDEN_METRIC_KEYS.has(name)) return;
    if (!this.patternSeriesCloned) {
      this.patternSeries = { ...this.patternSeries };
      this.patternSeriesCloned = true;
    }
    if (!this.ownedPatternSeriesKeys) {
      this.ownedPatternSeriesKeys = new Set();
    }
    const existing = Object.hasOwn(this.patternSeries, name)
      ? this.patternSeries[name]
      : undefined;
    if (!Array.isArray(existing)) {
      this.patternSeries[name] = [value];
      this.ownedPatternSeriesKeys.add(name);
    } else if (!this.ownedPatternSeriesKeys.has(name)) {
      this.patternSeries[name] = [...existing, value];
      this.ownedPatternSeriesKeys.add(name);
    } else {
      existing.push(value);
    }
  }

  addActiveEdgeKey(key: string): void {
    if (this.activeEdgeKeys.includes(key)) return;
    if (!this.activeEdgeKeysCloned) {
      this.activeEdgeKeys = this.activeEdgeKeys.slice();
      this.activeEdgeKeysCloned = true;
    }
    this.activeEdgeKeys.push(key);
  }

  addActiveNodeId(id: string): void {
    if (this.activeNodeIds.includes(id)) return;
    if (!this.activeNodeIdsCloned) {
      this.activeNodeIds = this.activeNodeIds.slice();
      this.activeNodeIdsCloned = true;
    }
    this.activeNodeIds.push(id);
  }

  removeActiveEdgesTo(nodeId: string): void {
    const suffix = `->${nodeId}`;
    let hasMatch = false;
    for (let i = 0; i < this.activeEdgeKeys.length; i++) {
      if (this.activeEdgeKeys[i]!.endsWith(suffix)) {
        hasMatch = true;
        break;
      }
    }
    if (hasMatch) {
      this.activeEdgeKeys = this.activeEdgeKeys.filter((k) => !k.endsWith(suffix));
      this.activeEdgeKeysCloned = true;
    }
  }

  removeActiveNodeId(nodeId: string): void {
    if (!this.activeNodeIds.includes(nodeId)) return;
    this.activeNodeIds = this.activeNodeIds.filter((id) => id !== nodeId);
    this.activeNodeIdsCloned = true;
  }

  deactivateAllEdges(): void {
    for (let i = 0; i < this.edges.length; i++) {
      if (this.edges[i]!.active) {
        this.getMutableEdge(i).active = false;
      }
    }
  }

  clearHighlights(): void {
    if (this.activeEdgeKeys.length > 0) {
      this.activeEdgeKeys = [];
      this.activeEdgeKeysCloned = true;
    }
    if (this.activeNodeIds.length > 0) {
      this.activeNodeIds = [];
      this.activeNodeIdsCloned = true;
    }
    this.deactivateAllEdges();
  }

  toState(events: SimulationEvent[]): SimulationState {
    return {
      nodes: this.nodes,
      edges: this.edges,
      metrics: this.metrics,
      customMetrics: this.customMetrics,
      latencySeries: this.latencySeries,
      rateSeries: this.rateSeries,
      patternSeries: this.patternSeries,
      isRunning: this.isRunning,
      fatalError: this.fatalError,
      recoverableFaults: this.recoverableFaults,
      lastFaultMessage: this.lastFaultMessage,
      events,
      activeEdgeKeys: this.activeEdgeKeys,
      activeNodeIds: this.activeNodeIds,
    };
  }
}

function applyEventToAccumulator(
  acc: SimulationAccumulator,
  event: SimulationEvent,
): boolean {
  switch (event.type) {
    case "node_start": {
      const raw = event.state ?? "active";
      const mapped = mapNodeState(raw);
      const existingIdx = acc.findNodeIndex(event.node);
      if (existingIdx !== -1) {
        const existing = acc.nodes[existingIdx]!;
        if (
          existing.role !== event.role ||
          existing.state !== mapped.state ||
          existing.rawState !== raw ||
          existing.statusLabel !== mapped.statusLabel
        ) {
          const node = acc.getMutableNode(existingIdx);
          node.role = event.role;
          node.state = mapped.state;
          node.rawState = raw;
          node.statusLabel = mapped.statusLabel;
        }
        return true;
      }
      acc.addNewNode({
        id: event.node,
        role: event.role,
        state: mapped.state,
        rawState: raw,
        statusLabel: mapped.statusLabel,
      });
      return true;
    }

    case "processing":
      acc.addActiveNodeId(event.node);
      return true;

    case "request_flow": {
      const edgeKey = `${event.from}->${event.to}`;
      const isNewRequest = event.from === "client" || event.from === "publisher";
      if (isNewRequest) {
        const m = acc.getMutableMetrics();
        m.totalRequests += 1;
        m.successCount = Math.max(0, m.totalRequests - m.errorCount);
      } else {
        acc.ensureMetricsNonNull();
      }

      // Ensure synthetic source/target nodes (like "client") exist so edges always render
      const fromIdx = acc.findNodeIndex(event.from);
      if (fromIdx === -1) {
        acc.addNewNode(
          {
            id: event.from,
            role: event.from === "client" ? "client" : "node",
            state: "active",
            rawState: "active",
            statusLabel: event.from === "client" ? "CLIENT" : "ACTIVE",
          },
          event.from === "client",
        );
      } else if (event.from === "client") {
        const existing = acc.nodes[fromIdx]!;
        if (
          existing.state !== "active" ||
          existing.rawState !== "active" ||
          existing.statusLabel !== "CLIENT"
        ) {
          const node = acc.getMutableNode(fromIdx);
          node.state = "active";
          node.rawState = "active";
          node.statusLabel = "CLIENT";
        }
      }

      if (acc.findNodeIndex(event.to) === -1) {
        acc.addNewNode({
          id: event.to,
          role: "node",
          state: "active",
          rawState: "active",
          statusLabel: "ACTIVE",
        });
      }

      acc.addActiveEdgeKey(edgeKey);
      acc.addActiveNodeId(event.to);

      const flowKind = classifyEdgeKind(event.label);
      const existingEdgeIdx = acc.findEdgeIndex(event.from, event.to);
      if (existingEdgeIdx !== -1) {
        const edge = acc.getMutableEdge(existingEdgeIdx);
        edge.active = true;
        edge.requestCount += 1;
        if (event.label !== undefined) {
          edge.label = event.label;
          edge.kind = flowKind;
        } else {
          edge.kind = edge.kind ?? "normal";
        }
        return true;
      }

      acc.addNewEdge({
        from: event.from,
        to: event.to,
        active: true,
        requestCount: 1,
        ...(event.label !== undefined ? { label: event.label } : {}),
        kind: flowKind,
      });
      return true;
    }

    case "node_state_change": {
      const idx = acc.findNodeIndex(event.node);
      if (idx !== -1) {
        const mapped = mapNodeState(event.to);
        const existing = acc.nodes[idx]!;
        if (
          existing.state !== mapped.state ||
          existing.rawState !== event.to ||
          existing.statusLabel !== mapped.statusLabel
        ) {
          const node = acc.getMutableNode(idx);
          node.state = mapped.state;
          node.rawState = event.to;
          node.statusLabel = mapped.statusLabel;
        }
      }
      return true;
    }

    case "node_end": {
      acc.removeActiveEdgesTo(event.node);
      acc.removeActiveNodeId(event.node);

      const idx = acc.findNodeIndex(event.node);
      if (idx !== -1) {
        const existing = acc.nodes[idx]!;
        const nodeMetrics = {
          requests: event.metrics.requestsHandled,
          avgLatencyMs: event.metrics.avgLatencyMs,
          errors: event.metrics.errorsCount,
        };
        const node = acc.getMutableNode(idx);
        node.metrics = nodeMetrics;

        if (shouldPreserveStateOnEnd(existing)) {
          return true;
        }

        if (
          event.metrics.requestsHandled > 0 &&
          event.metrics.errorsCount >= event.metrics.requestsHandled
        ) {
          node.state = "failed";
          node.rawState = "failed";
          node.statusLabel = "FAILED";
        } else if (event.metrics.errorsCount > 0 && existing.rawState !== "closed") {
          node.state = "degraded";
          node.rawState = "degraded";
          node.statusLabel = "DEGRADED";
        } else if (existing.rawState === "closed") {
          node.state = "healthy";
          node.statusLabel = "CLOSED";
        } else if (
          event.metrics.requestsHandled === 0 &&
          (existing.rawState === "idle" || existing.rawState === "transient-error")
        ) {
          return true;
        } else {
          node.state = "healthy";
          node.rawState = "healthy";
          node.statusLabel = "HEALTHY";
        }
      }
      return true;
    }

    case "metric": {
      const prev = acc.ensureMetricsNonNull();

      if (event.name === "error_rate" && prev.totalRequests > 0) {
        const errorCount = Math.max(
          0,
          Math.min(prev.totalRequests, Math.round(event.value * prev.totalRequests)),
        );
        const m = acc.getMutableMetrics();
        m.errorCount = errorCount;
        m.successCount = Math.max(0, prev.totalRequests - errorCount);
      } else if (event.name === "fast_fail_count") {
        // Fast-fail rejections short-circuit inside the breaker without emitting an error event;
        // fold each increment into live errorCount so mid-timeline telemetry stays accurate.
        const prevFastFail = acc.customMetrics["fast_fail_count"]?.value ?? 0;
        const delta = Math.max(0, event.value - prevFastFail);
        const total = Math.max(prev.totalRequests, prev.errorCount + delta);
        const errorCount = Math.min(total, prev.errorCount + delta);
        const m = acc.getMutableMetrics();
        m.totalRequests = total;
        m.errorCount = errorCount;
        m.successCount = Math.max(0, total - errorCount);
      } else if (event.name === "fast_fail_ratio" && prev.totalRequests > 0) {
        const minFastFailErrors = Math.round(event.value * prev.totalRequests);
        const errorCount = Math.min(
          prev.totalRequests,
          Math.max(prev.errorCount, minFastFailErrors),
        );
        const m = acc.getMutableMetrics();
        m.errorCount = errorCount;
        m.successCount = Math.max(0, prev.totalRequests - errorCount);
      } else if (event.name === "completion_count") {
        const total = Math.max(prev.totalRequests, event.value);
        const successCount = Math.min(total, event.value);
        const minFailed =
          (acc.customMetrics["rollback_count"]?.value ?? 0) +
          (acc.customMetrics["compensation_failures"]?.value ?? 0);
        const errorCount = Math.min(
          total - successCount,
          Math.max(prev.errorCount, minFailed),
        );
        const m = acc.getMutableMetrics();
        m.totalRequests = total;
        m.successCount = successCount;
        m.errorCount = errorCount;
      } else if (event.name === "rollback_count") {
        const completed = acc.customMetrics["completion_count"]?.value ?? 0;
        const compFailures = acc.customMetrics["compensation_failures"]?.value ?? 0;
        const total =
          prev.totalRequests > 0
            ? prev.totalRequests
            : Math.max(prev.totalRequests, completed + event.value + compFailures);
        const maxErrors = Math.max(0, total - Math.min(total, completed));
        const errorCount = Math.min(
          maxErrors,
          Math.max(prev.errorCount, event.value + compFailures),
        );
        const m = acc.getMutableMetrics();
        m.totalRequests = total;
        m.errorCount = errorCount;
        m.successCount = Math.max(0, total - errorCount);
      } else if (event.name === "compensation_failures") {
        if (prev.totalRequests > 0) {
          const completed = acc.customMetrics["completion_count"]?.value ?? 0;
          const rolledBack = acc.customMetrics["rollback_count"]?.value ?? 0;
          const maxErrors = Math.max(
            0,
            prev.totalRequests - Math.min(prev.totalRequests, completed),
          );
          const errorCount = Math.min(
            maxErrors,
            Math.max(prev.errorCount, rolledBack + event.value),
          );
          const m = acc.getMutableMetrics();
          m.errorCount = errorCount;
          m.successCount = Math.max(0, prev.totalRequests - errorCount);
        }
      } else if (event.name === "total_rejected") {
        if (prev.totalRequests > 0) {
          const errorCount = Math.min(
            prev.totalRequests,
            Math.max(prev.errorCount, event.value),
          );
          const m = acc.getMutableMetrics();
          m.errorCount = errorCount;
          m.successCount = Math.max(0, prev.totalRequests - errorCount);
        } else {
          const m = acc.getMutableMetrics();
          m.errorCount = Math.max(prev.errorCount, event.value);
        }
      } else if (event.name === "event_store_size") {
        const m = acc.getMutableMetrics();
        m.totalRequests = Math.max(prev.totalRequests, event.value);
      } else if (event.name === "p50_latency_ms") {
        const m = acc.getMutableMetrics();
        m.p50LatencyMs = event.value;
      } else if (event.name === "p99_latency_ms") {
        const m = acc.getMutableMetrics();
        m.p99LatencyMs = event.value;
      } else if (event.name === "throughput_rps") {
        const m = acc.getMutableMetrics();
        m.throughputRps = event.value;
        const step = acc.latencySeries.length + 1;
        const errPct =
          m.totalRequests > 0
            ? Math.min(100, Math.round((m.errorCount / m.totalRequests) * 1000) / 10)
            : 0;
        acc.pushLatencyPoint({ step, p50: m.p50LatencyMs, p99: m.p99LatencyMs });
        acc.pushRatePoint({ step, throughput: m.throughputRps, errorRate: errPct });
      }

      if (!AGGREGATE_METRIC_NAMES.has(event.name)) {
        acc.setCustomMetric(event.name, {
          value: event.value,
          unit: event.unit,
          ...(event.node ? { node: event.node } : {}),
        });
        acc.pushPatternSeriesValue(event.name, event.value);
      }

      return true;
    }

    case "error": {
      const errMetrics = acc.ensureMetricsNonNull();
      const isSubscriberFanoutFault =
        event.recoverable && event.node.startsWith("sub-");
      if (!event.recoverable) {
        acc.fatalError = event.message;
      } else {
        acc.recoverableFaults += 1;
        acc.lastFaultMessage = `${event.node}: ${event.message}`;
      }

      if (!isSubscriberFanoutFault) {
        const rawNextErrors = errMetrics.errorCount + 1;
        // Pub/Sub publisher failures and publisher-broker partitions happen before
        // `publisher -> broker` request_flow fires; advance totalRequests on each fault.
        const isPubSubPreFlowEntryFailure =
          event.node === "publisher" ||
          (event.node === "broker" &&
            event.message === "network partition between publisher and broker");
        const isPreFlowEntryFailure =
          isPubSubPreFlowEntryFailure || errMetrics.totalRequests === 0;
        const nextTotal = isPreFlowEntryFailure
          ? Math.max(
              errMetrics.totalRequests + (isPubSubPreFlowEntryFailure ? 1 : 0),
              rawNextErrors,
            )
          : errMetrics.totalRequests;
        const nextErrors = Math.min(rawNextErrors, nextTotal);
        const m = acc.getMutableMetrics();
        m.totalRequests = nextTotal;
        m.errorCount = nextErrors;
        m.successCount = Math.max(0, nextTotal - nextErrors);
      }

      const idx = acc.findNodeIndex(event.node);
      if (idx !== -1) {
        const existing = acc.nodes[idx]!;
        if (!event.recoverable) {
          if (
            existing.state !== "failed" ||
            existing.rawState !== "failed" ||
            existing.statusLabel !== "FAILED"
          ) {
            const node = acc.getMutableNode(idx);
            node.state = "failed";
            node.rawState = "failed";
            node.statusLabel = "FAILED";
          }
        } else if (!shouldPreserveStateOnEnd(existing)) {
          if (
            existing.state !== "degraded" ||
            existing.rawState !== "transient-error" ||
            existing.statusLabel !== "FAULT"
          ) {
            const node = acc.getMutableNode(idx);
            node.state = "degraded";
            node.rawState = "transient-error";
            node.statusLabel = "FAULT";
          }
        }
      }

      return true;
    }

    case "done": {
      const agg = event.aggregateMetrics;
      const finalErrPct =
        agg.totalRequests > 0
          ? Math.round((agg.errorCount / agg.totalRequests) * 1000) / 10
          : 0;

      const lastLat = acc.latencySeries[acc.latencySeries.length - 1];
      const needsFinalPoint =
        !lastLat ||
        lastLat.p50 !== agg.p50LatencyMs ||
        lastLat.p99 !== agg.p99LatencyMs;
      if (needsFinalPoint) {
        acc.pushLatencyPoint({
          step: acc.latencySeries.length + 1,
          p50: agg.p50LatencyMs,
          p99: agg.p99LatencyMs,
        });
      }

      const lastRate = acc.rateSeries[acc.rateSeries.length - 1];
      const needsFinalRate =
        !lastRate ||
        lastRate.throughput !== agg.throughputRps ||
        lastRate.errorRate !== finalErrPct;
      if (needsFinalRate) {
        acc.pushRatePoint({
          step: acc.rateSeries.length + 1,
          throughput: agg.throughputRps,
          errorRate: finalErrPct,
        });
      }

      acc.isRunning = false;
      acc.setImmutableMetrics(agg);
      acc.clearHighlights();

      const clientIdx = acc.findNodeIndex("client");
      if (clientIdx !== -1) {
        const client = acc.nodes[clientIdx]!;
        if (
          client.state !== "idle" ||
          client.rawState !== "idle" ||
          client.statusLabel !== "CLIENT"
        ) {
          const node = acc.getMutableNode(clientIdx);
          node.state = "idle";
          node.rawState = "idle";
          node.statusLabel = "CLIENT";
        }
      }

      return true;
    }

    default:
      return false;
  }
}

/** Pure reducer that folds a single SimulationEvent into SimulationState. */
export function reduceEvent(
  state: SimulationState,
  event: SimulationEvent,
): SimulationState {
  const acc = new SimulationAccumulator(state);
  if (!applyEventToAccumulator(acc, event)) {
    return state;
  }
  return acc.toState([...state.events, event]);
}

export interface ReduceTimelineOptions {
  isRunning?: boolean;
  fatalErrorOverride?: string | null;
}

function clampCursor(cursor: number, max: number): number {
  if (!Number.isFinite(cursor)) return 0;
  return Math.max(0, Math.min(Math.floor(cursor), Math.max(0, max)));
}

/** Apply playback running / transport-error overrides onto a pure timeline state. */
export function applyTimelineOptions(
  state: SimulationState,
  options?: ReduceTimelineOptions,
): SimulationState {
  const isRunning = options?.isRunning ?? false;
  const fatalError = options?.fatalErrorOverride ?? state.fatalError;
  const clearHighlights = Boolean(options?.fatalErrorOverride && !isRunning);

  if (
    !clearHighlights &&
    state.isRunning === isRunning &&
    state.fatalError === fatalError
  ) {
    return state;
  }

  return {
    ...state,
    isRunning,
    fatalError,
    ...(clearHighlights
      ? {
          activeEdgeKeys: [],
          activeNodeIds: [],
          edges: state.edges.some((e) => e.active)
            ? state.edges.map((e) => (e.active ? { ...e, active: false } : e))
            : state.edges,
        }
      : {}),
  };
}

/**
 * Incrementally advance an immutable `baseState` (at `fromIndex`) across
 * `events[fromIndex..toIndex)` in O(k) time while preserving object identity
 * for untouched nodes, edges, and series.
 */
export function advanceSimulationState(
  baseState: SimulationState,
  events: readonly SimulationEvent[],
  fromIndex: number,
  toIndex: number,
  options?: ReduceTimelineOptions,
): SimulationState {
  const start = clampCursor(fromIndex, events.length);
  const end = Math.max(start, clampCursor(toIndex, events.length));

  if (end === start) {
    return options !== undefined
      ? applyTimelineOptions(baseState, options)
      : baseState;
  }

  const acc = new SimulationAccumulator(baseState);
  let hasSkippedOrUnhandled = false;
  const handledEvents: SimulationEvent[] = [];

  const backfillHandled = (beforeIdx: number) => {
    for (let j = start; j < beforeIdx; j++) {
      const prev = events[j];
      if (prev) handledEvents.push(prev);
    }
  };

  for (let i = start; i < end; i++) {
    const event = events[i];
    if (!event) {
      if (!hasSkippedOrUnhandled) {
        backfillHandled(i);
        hasSkippedOrUnhandled = true;
      }
      continue;
    }

    // Clear transient packet highlights at metric snapshot boundaries so each
    // wave of requests animates cleanly rather than accumulating forever.
    if (event.type === "metric" && event.name === "p50_latency_ms") {
      acc.clearHighlights();
    }

    if (applyEventToAccumulator(acc, event)) {
      if (hasSkippedOrUnhandled) {
        handledEvents.push(event);
      }
    } else if (!hasSkippedOrUnhandled) {
      backfillHandled(i);
      hasSkippedOrUnhandled = true;
    }
  }

  let nextEvents: SimulationEvent[];
  if (!hasSkippedOrUnhandled && baseState.events.length === start) {
    nextEvents = events.slice(0, end);
  } else if (!hasSkippedOrUnhandled) {
    nextEvents = [...baseState.events, ...events.slice(start, end)];
  } else {
    nextEvents = [...baseState.events, ...handledEvents];
  }

  const nextState = acc.toState(nextEvents);
  return options !== undefined
    ? applyTimelineOptions(nextState, options)
    : nextState;
}

/**
 * Purely reconstruct SimulationState at any timeline cursor position `0..events.length`.
 * Supports deterministic playback, pause, step forward/back, scrubbing, and replay.
 */
export function reduceEventsUpTo(
  events: readonly SimulationEvent[],
  cursor: number,
  previewMetadata?: PatternMetadata,
  options?: ReduceTimelineOptions,
): SimulationState {
  const clamped = clampCursor(cursor, events.length);
  const initial = buildInitialState(previewMetadata);
  return advanceSimulationState(initial, events, 0, clamped, options ?? {});
}

/** Base playback delay per event type at 1x speed (ms). */
export function getEventDelayMs(
  event: SimulationEvent,
  speed: PlaybackSpeed,
): number {
  if (speed === "instant") return 0;

  let baseMs: number;
  switch (event.type) {
    case "metric":
    case "node_start":
    case "done":
      return 0;
    case "request_flow":
      baseMs = 340;
      break;
    case "processing":
      baseMs = 180;
      break;
    case "node_end":
      baseMs = 150;
      break;
    case "node_state_change":
      baseMs = 700;
      break;
    case "error":
      baseMs = 520;
      break;
    default:
      baseMs = 220;
  }

  return Math.max(20, Math.round(baseMs / speed));
}

/**
 * Compute the next playback cursor index after `currentCursor`, batching
 * consecutive zero-delay structural/metric events into a single UI frame.
 */
export function computeNextPlaybackStep(
  events: readonly SimulationEvent[],
  currentCursor: number,
  speed: PlaybackSpeed,
): { nextCursor: number; delayMs: number } {
  const start = clampCursor(currentCursor, events.length);
  if (start >= events.length) {
    return { nextCursor: events.length, delayMs: 0 };
  }

  if (speed === "instant") {
    return { nextCursor: events.length, delayMs: 0 };
  }

  let next = start;
  while (next < events.length) {
    const ev = events[next];
    next++;
    if (!ev) continue;
    const delay = getEventDelayMs(ev, speed);
    if (delay > 0) {
      return { nextCursor: next, delayMs: delay };
    }
  }

  return { nextCursor: events.length, delayMs: 0 };
}

/**
 * Compute the previous playback cursor index before `currentCursor`, rewinding
 * across zero-delay structural/metric batches so every step-back visibly rewinds.
 */
export function computePrevPlaybackStep(
  events: readonly SimulationEvent[],
  currentCursor: number,
  speed: PlaybackSpeed,
): number {
  const clamped = clampCursor(currentCursor, events.length);
  if (clamped <= 0) return 0;

  const effectiveSpeed: PlaybackSpeed = speed === "instant" ? 1 : speed;

  // Locate the last visible (non-zero-delay) event strictly before `clamped`
  let idx = clamped - 1;
  while (idx >= 0) {
    const ev = events[idx];
    if (ev && getEventDelayMs(ev, effectiveSpeed) > 0) break;
    idx--;
  }

  if (idx < 0) return 0;

  // If trailing zero-delay events (e.g., final metrics + done) sit after `idx`,
  // first rewind to right after `idx` so the last active visual frame appears.
  if (idx < clamped - 1) {
    return idx + 1;
  }

  // Otherwise step back behind `idx` and any zero-delay events preceding it,
  // stopping right after the previous visible event (or 0 if none).
  let prev = idx - 1;
  while (prev >= 0) {
    const ev = events[prev];
    if (ev && getEventDelayMs(ev, effectiveSpeed) > 0) {
      return prev + 1;
    }
    prev--;
  }

  return 0;
}

/**
 * Build a concise human-readable label summarizing a scenario run
 * (used for Comparison snapshots and Run history).
 */
export function describeScenarioRun(
  scenario: ScenarioConfig,
  customLabel?: string,
): string {
  if (customLabel) return customLabel;
  const parts = [`${scenario.requestCount} req @ ${scenario.requestsPerSecond} rps`];
  const failures = scenario.failureInjection?.nodeFailures;
  if (failures) {
    const active = Object.entries(failures).filter(([, r]) => r > 0);
    if (active.length > 0) {
      parts.push(
        active.map(([n, r]) => `${n} ${Math.round(r * 100)}% fail`).join(", "),
      );
    }
  }
  const latencies = scenario.failureInjection?.networkLatency;
  if (latencies) {
    const active = Object.entries(latencies).filter(([, ms]) => ms > 0);
    if (active.length > 0) {
      parts.push(active.map(([n, ms]) => `${n} ${ms}ms`).join(", "));
    }
  }
  const partitions = scenario.failureInjection?.partitions;
  if (partitions && partitions.length > 0) {
    const formatted = partitions
      .filter((pair) => pair.length === 2)
      .map(([a, b]) => `${a} ✂ ${b}`);
    if (formatted.length > 0) {
      parts.push(formatted.join(", "));
    }
  }
  if (scenario.patternParams) {
    const paramSummary = Object.entries(scenario.patternParams)
      .slice(0, 2)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(", ");
    if (paramSummary) parts.push(paramSummary);
  }
  return parts.join(" · ");
}
