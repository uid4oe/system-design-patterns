import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  ReactFlow,
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  type Node,
  type Edge,
  type NodeProps,
  type NodeChange,
  Position,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import "./TopologyView.css";
import type {
  ScenarioConfig,
  SimulationEvent,
  TopologyNode,
  TopologyEdge,
} from "../types.ts";
import { formatMetricNumber } from "../engine/playback.ts";
import { isEditableElement, resolveRovingIndex } from "../engine/shortcuts.ts";
import { usePrefersReducedMotion } from "../hooks/usePrefersReducedMotion.ts";
import {
  EDGE_MARKERS,
  PacketEdge,
  resolveEdgeMarkerKey,
  type PacketEdgeData,
} from "./PacketEdge.tsx";
import { CloseIcon } from "./UiIcons.tsx";

interface TopologyViewProps {
  patternName: string | null;
  activeScenarioLabel?: string | null;
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  events: SimulationEvent[];
  activeEdgeKeys?: string[];
  activeNodeIds?: string[];
  failureInjection?: ScenarioConfig["failureInjection"];
  injectableNodeIds?: readonly string[];
  onQuickNodeFailure?: (nodeId: string, failureRate: number) => void;
  isComputing?: boolean;
}

const QUICK_FAULT_RATES = [0, 0.5, 1] as const;

export function isEdgePartitioned(
  from: string,
  to: string,
  partitions?: readonly (readonly string[])[],
): boolean {
  if (!partitions || partitions.length === 0) return false;
  for (const pair of partitions) {
    if (pair.length !== 2) continue;
    const [a, b] = pair;
    if ((a === from && b === to) || (a === to && b === from)) {
      return true;
    }
  }
  return false;
}

interface StateStyle {
  border: string;
  bg: string;
  dot: string;
  badgeBg: string;
  badgeText: string;
  ring: string;
  glyph: string;
}

const STATE_STYLES: Record<string, StateStyle> = {
  idle: {
    border: "var(--node-idle-border)",
    bg: "var(--node-idle-bg)",
    dot: "var(--node-idle-dot)",
    badgeBg: "var(--node-idle-badge-bg)",
    badgeText: "var(--node-idle-badge-text)",
    ring: "var(--node-idle-ring)",
    glyph: "○",
  },
  active: {
    border: "var(--node-active-border)",
    bg: "var(--node-active-bg)",
    dot: "var(--node-active-dot)",
    badgeBg: "var(--node-active-badge-bg)",
    badgeText: "var(--node-active-badge-text)",
    ring: "var(--node-active-ring)",
    glyph: "●",
  },
  healthy: {
    border: "var(--node-healthy-border)",
    bg: "var(--node-healthy-bg)",
    dot: "var(--node-healthy-dot)",
    badgeBg: "var(--node-healthy-badge-bg)",
    badgeText: "var(--node-healthy-badge-text)",
    ring: "var(--node-healthy-ring)",
    glyph: "✓",
  },
  degraded: {
    border: "var(--node-degraded-border)",
    bg: "var(--node-degraded-bg)",
    dot: "var(--node-degraded-dot)",
    badgeBg: "var(--node-degraded-badge-bg)",
    badgeText: "var(--node-degraded-badge-text)",
    ring: "var(--node-degraded-ring)",
    glyph: "!",
  },
  failed: {
    border: "var(--node-failed-border)",
    bg: "var(--node-failed-bg)",
    dot: "var(--node-failed-dot)",
    badgeBg: "var(--node-failed-badge-bg)",
    badgeText: "var(--node-failed-badge-text)",
    ring: "var(--node-failed-ring)",
    glyph: "✕",
  },
};

export const SIMULATION_NODE_WIDTH = 192;

export interface SimulationNodeData extends TopologyNode {
  isActiveTarget: boolean;
  isSelected: boolean;
  isPartitionedTarget: boolean;
  reducedMotion: boolean;
  hasTargetHandle: boolean;
  hasTopTargetHandle: boolean;
  hasBottomTargetHandle: boolean;
  hasSourceHandle: boolean;
}

function getStateStyle(state: string): StateStyle {
  return Object.hasOwn(STATE_STYLES, state)
    ? STATE_STYLES[state]!
    : STATE_STYLES["idle"]!;
}

export const SimulationNodeComponent = memo(function SimulationNodeComponent({
  data,
}: NodeProps) {
  const nodeData = data as unknown as SimulationNodeData;
  const style = getStateStyle(nodeData.state);
  const isTarget = nodeData.isActiveTarget;
  const isSelected = nodeData.isSelected;
  const isClient = nodeData.id === "client";
  const shouldAnimate = !nodeData.reducedMotion && (nodeData.state === "active" || isTarget);
  const handleTop = isClient ? 18 : 28;
  const shouldScaleTarget = isTarget && !nodeData.reducedMotion;
  const isCompactBadge = Boolean(
    nodeData.statusLabel && nodeData.statusLabel.length > 9,
  );
  const faultRingTone: "failed" | "fault" | undefined = isClient
    ? undefined
    : nodeData.state === "failed"
      ? "failed"
      : nodeData.statusLabel === "FAULT" || nodeData.isPartitionedTarget
        ? "fault"
        : undefined;

  return (
    <>
      <div
        className="sdp-node-card"
        data-fault-ring={faultRingTone}
        data-reduced-motion={nodeData.reducedMotion ? "true" : undefined}
        style={{
          boxSizing: "border-box",
          background: isClient ? "var(--node-client-bg)" : style.bg,
          border: `1.75px solid ${isSelected ? "var(--node-selected-border)" : style.border}`,
          borderRadius: isClient ? "9999px" : "0.75rem",
          padding: isClient ? "0 14px" : isCompactBadge ? "7px 7px" : "7px 8px",
          height: isClient ? 36 : undefined,
          display: isClient ? "flex" : undefined,
          alignItems: isClient ? "center" : undefined,
          width: isClient ? undefined : SIMULATION_NODE_WIDTH,
          minWidth: isClient ? 88 : SIMULATION_NODE_WIDTH,
          fontFamily: "system-ui, -apple-system, sans-serif",
          ...(isSelected
            ? {
                boxShadow: "var(--node-selected-shadow)",
              }
            : isTarget
              ? {
                  boxShadow: `0 0 0 3px ${style.ring}, var(--node-card-shadow)`,
                }
              : {}),
          transition: nodeData.reducedMotion
            ? "none"
            : "border-color 0.2s ease, background 0.2s ease, box-shadow 0.2s ease, transform 0.18s ease",
          ...(shouldScaleTarget ? { transform: "scale(1.03)" } : {}),
          cursor: "pointer",
        }}
      >

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: isCompactBadge ? 3 : 4, width: "100%" }}>
        <div style={{ display: "flex", alignItems: "center", gap: isCompactBadge ? 3 : 4, minWidth: 0 }}>
          <span
            aria-hidden="true"
            className={shouldAnimate ? "animate-pulse" : undefined}
            style={{
              width: isCompactBadge ? 12 : 13,
              height: isCompactBadge ? 12 : 13,
              borderRadius: "50%",
              background: style.badgeBg,
              color: style.dot,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: isCompactBadge ? 8 : 8.5,
              fontWeight: 800,
              flexShrink: 0,
            }}
          >
            {style.glyph}
          </span>
          <span
            title={nodeData.id}
            style={{
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              fontSize: isCompactBadge ? 10.5 : 11,
              fontWeight: 600,
              color: "var(--color-text-primary)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {nodeData.id}
          </span>
        </div>

        {!isClient && nodeData.statusLabel && (
          <span
            style={{
              fontSize: isCompactBadge ? 8 : 9.5,
              fontWeight: 700,
              letterSpacing: isCompactBadge ? "0" : "0.02em",
              padding: isCompactBadge ? "1px 3.5px" : "1px 5px",
              borderRadius: 9999,
              background: style.badgeBg,
              color: style.badgeText,
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {nodeData.statusLabel}
          </span>
        )}
      </div>

      {!isClient && (
        <div
          title={nodeData.role}
          style={{
            fontSize: 10,
            color: "var(--color-text-tertiary)",
            fontWeight: 500,
            marginTop: 2,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {nodeData.role}
        </div>
      )}

      {!isClient && nodeData.metrics && (
        <div
          style={{
            marginTop: 5,
            paddingTop: 4,
            borderTop: "1px solid var(--color-border)",
            display: "flex",
            gap: 5,
            fontSize: 10,
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
            color: "var(--color-text-secondary)",
          }}
        >
          <span>{nodeData.metrics.requests} req</span>
          <span>{Math.round(nodeData.metrics.avgLatencyMs)}ms</span>
          {nodeData.metrics.errors > 0 && (
            <span style={{ color: "var(--color-danger-text)", fontWeight: 600 }}>
              {nodeData.metrics.errors} err
            </span>
          )}
        </div>
      )}
      </div>

      {nodeData.hasTargetHandle && (
        <Handle
          type="target"
          position={Position.Left}
          style={{ top: handleTop, background: style.border, border: "none", width: 7, height: 7 }}
        />
      )}
      {nodeData.hasTopTargetHandle && (
        <Handle
          id="target-top"
          type="target"
          position={Position.Top}
          style={{ background: style.border, border: "none", width: 7, height: 7 }}
        />
      )}
      {nodeData.hasBottomTargetHandle && (
        <Handle
          id="target-bottom"
          type="target"
          position={Position.Bottom}
          style={{ background: style.border, border: "none", width: 7, height: 7 }}
        />
      )}
      {nodeData.hasSourceHandle && (
        <Handle
          type="source"
          position={Position.Right}
          style={{ top: handleTop, background: style.border, border: "none", width: 7, height: 7 }}
        />
      )}
    </>
  );
});

const nodeTypes = { simulation: SimulationNodeComponent };
const edgeTypes = { packet: PacketEdge };

const REACT_FLOW_PRO_OPTIONS = { hideAttribution: true } as const;
const REACT_FLOW_STYLE = { background: "transparent" } as const;
const DEFS_SVG_STYLE = { position: "absolute" } as const;

const CLIENT_Y_OFFSET = 12;

function metricsEqual(
  a: TopologyNode["metrics"],
  b: TopologyNode["metrics"],
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.requests === b.requests &&
    a.avgLatencyMs === b.avgLatencyMs &&
    a.errors === b.errors
  );
}

function isSameFlowNode(
  prev: Node<SimulationNodeData>,
  tn: TopologyNode,
  pos: { x: number; y: number },
  isActiveTarget: boolean,
  isSelected: boolean,
  isPartitionedTarget: boolean,
  reducedMotion: boolean,
  hasTargetHandle: boolean,
  hasTopTargetHandle: boolean,
  hasBottomTargetHandle: boolean,
  hasSourceHandle: boolean,
  ariaLabel: string,
): boolean {
  const prevData = prev.data;
  return (
    prev.position.x === pos.x &&
    prev.position.y === pos.y &&
    prev.selected === isSelected &&
    prev.ariaLabel === ariaLabel &&
    prevData.id === tn.id &&
    prevData.role === tn.role &&
    prevData.state === tn.state &&
    prevData.rawState === tn.rawState &&
    prevData.statusLabel === tn.statusLabel &&
    prevData.isActiveTarget === isActiveTarget &&
    prevData.isSelected === isSelected &&
    prevData.isPartitionedTarget === isPartitionedTarget &&
    prevData.reducedMotion === reducedMotion &&
    prevData.hasTargetHandle === hasTargetHandle &&
    prevData.hasTopTargetHandle === hasTopTargetHandle &&
    prevData.hasBottomTargetHandle === hasBottomTargetHandle &&
    prevData.hasSourceHandle === hasSourceHandle &&
    metricsEqual(prevData.metrics, tn.metrics)
  );
}

function isSameFlowEdge(
  prev: Edge<PacketEdgeData>,
  source: string,
  target: string,
  targetHandle: string | undefined,
  markerId: string,
  nextData: PacketEdgeData,
): boolean {
  const prevData = prev.data;
  if (!prevData) return false;
  return (
    prev.source === source &&
    prev.target === target &&
    prev.targetHandle === targetHandle &&
    prev.markerEnd === markerId &&
    prevData.label === nextData.label &&
    prevData.requestCount === nextData.requestCount &&
    prevData.isActive === nextData.isActive &&
    prevData.isFailed === nextData.isFailed &&
    prevData.partitioned === nextData.partitioned &&
    prevData.kind === nextData.kind &&
    prevData.reducedMotion === nextData.reducedMotion &&
    prevData.markerId === nextData.markerId
  );
}

const TOPOLOGY_ARIA_LABELS = {
  "node.a11yDescription.default":
    "Press enter or space to inspect this node, or use arrow keys to arrange it. Press escape to close.",
  "node.a11yDescription.keyboardDisabled":
    "Press enter or space to inspect this node. Press escape to close.",
  "edge.a11yDescription.default": "Simulation topology connection.",
};

/**
 * Compute deterministic, non-overlapping default canvas positions for all 7 patterns
 * with generous corridors for edge pills (`compensate · N`, `probe · N`).
 */
export function computeDefaultPositions(
  topologyNodes: TopologyNode[],
): Record<string, { x: number; y: number }> {
  const positions = Object.create(null) as Record<
    string,
    { x: number; y: number }
  >;
  const hasClient = topologyNodes.some((n) => n.id === "client");

  const hasEventStore = topologyNodes.some((n) => n.role === "event-store");
  if (hasEventStore) {
    const cqrsCoords: Record<string, { x: number; y: number }> = {
      client: { x: 0, y: 96 + CLIENT_Y_OFFSET },
      "command-svc": { x: 225, y: 0 },
      "event-store": { x: 525, y: 0 },
      projector: { x: 825, y: 0 },
      "query-svc": { x: 425, y: 192 },
      "read-model": { x: 1165, y: 96 },
    };
    for (const node of topologyNodes) {
      positions[node.id] = Object.hasOwn(cqrsCoords, node.id)
        ? cqrsCoords[node.id]!
        : { x: 0, y: 0 };
    }
    return positions;
  }

  const broker = topologyNodes.find((n) => n.role === "message-broker");
  if (broker) {
    const publishers = topologyNodes.filter((n) => n.role === "publisher");
    const subscribers = topologyNodes.filter(
      (n) => n.id !== broker.id && n.role !== "publisher" && n.id !== "client",
    );
    const subGap = 116;
    const subCenter = ((subscribers.length - 1) * subGap) / 2;

    if (hasClient) {
      positions["client"] = { x: -195, y: subCenter + CLIENT_Y_OFFSET };
    }
    publishers.forEach((n, i) => {
      const pubOffset = ((publishers.length - 1) * subGap) / 2;
      positions[n.id] = { x: 0, y: subCenter - pubOffset + i * subGap };
    });
    positions[broker.id] = { x: 320, y: subCenter };
    subscribers.forEach((n, i) => {
      positions[n.id] = { x: 680, y: i * subGap };
    });
    return positions;
  }

  const gateway = topologyNodes.find((n) => n.role === "gateway");
  if (gateway) {
    const pools = topologyNodes.filter(
      (n) => n.role === "thread-pool" || n.role === "pool",
    );
    const services = topologyNodes.filter(
      (n) =>
        n.id !== "client" &&
        n.id !== gateway.id &&
        !pools.some((p) => p.id === n.id),
    );
    const rowGap = 116;
    const midY = ((Math.max(pools.length, services.length) - 1) * rowGap) / 2;

    if (hasClient) positions["client"] = { x: 0, y: midY + CLIENT_Y_OFFSET };
    positions[gateway.id] = { x: hasClient ? 225 : 0, y: midY };
    const poolX = hasClient ? 570 : 345;
    const svcX = hasClient ? 880 : 655;

    pools.forEach((n, i) => {
      positions[n.id] = { x: poolX, y: i * rowGap };
    });
    services.forEach((n, i) => {
      positions[n.id] = { x: svcX, y: i * rowGap };
    });
    return positions;
  }

  const hub = topologyNodes.find(
    (n) =>
      n.role === "saga-orchestrator" ||
      n.role === "load-balancer" ||
      n.role === "coordinator",
  );
  if (hub) {
    const spokes = topologyNodes.filter(
      (n) => n.id !== hub.id && n.id !== "client",
    );
    const spokeGap = 116;
    const centerY = ((spokes.length - 1) * spokeGap) / 2;

    const hubX = hasClient ? 210 : 0;
    if (hasClient) positions["client"] = { x: 0, y: centerY + CLIENT_Y_OFFSET };
    positions[hub.id] = { x: hubX, y: centerY };
    const spokeX = hubX + 375;

    spokes.forEach((n, i) => {
      positions[n.id] = { x: spokeX, y: i * spokeGap };
    });
    return positions;
  }

  const step = 315;
  let nonClientIndex = 0;
  for (const n of topologyNodes) {
    if (n.id === "client") {
      positions[n.id] = { x: 0, y: CLIENT_Y_OFFSET };
    } else {
      const baseX = hasClient ? 210 : 0;
      positions[n.id] = { x: baseX + nonClientIndex * step, y: 0 };
      nonClientIndex += 1;
    }
  }
  return positions;
}

/**
 * Route converging upper/lower incoming edges onto dedicated top/bottom target handles
 * so multi-branch topologies (such as CQRS write + read paths entering `read-model`)
 * never share or cross the same horizontal corridor.
 */
export function resolveConvergingTargetHandles(
  edges: readonly Pick<TopologyEdge, "from" | "to">[],
  positions: Readonly<Record<string, { x: number; y: number }>>,
): {
  handleByEdgeKey: Map<string, "target-top" | "target-bottom">;
  topHandleNodes: Set<string>;
  bottomHandleNodes: Set<string>;
} {
  const incomingByTarget = new Map<string, Pick<TopologyEdge, "from" | "to">[]>();
  for (const edge of edges) {
    const list = incomingByTarget.get(edge.to);
    if (list) {
      list.push(edge);
    } else {
      incomingByTarget.set(edge.to, [edge]);
    }
  }

  const handleByEdgeKey = new Map<string, "target-top" | "target-bottom">();
  const topHandleNodes = new Set<string>();
  const bottomHandleNodes = new Set<string>();

  for (const [targetId, incoming] of incomingByTarget.entries()) {
    if (incoming.length < 2) continue;
    const targetPos = Object.hasOwn(positions, targetId)
      ? positions[targetId]
      : undefined;
    if (!targetPos) continue;

    let hasUpper = false;
    let hasLower = false;
    for (const edge of incoming) {
      const fromPos = Object.hasOwn(positions, edge.from)
        ? positions[edge.from]
        : undefined;
      if (!fromPos) continue;
      if (fromPos.y < targetPos.y - 40) hasUpper = true;
      if (fromPos.y > targetPos.y + 40) hasLower = true;
    }

    if (hasUpper && hasLower) {
      for (const edge of incoming) {
        const fromPos = Object.hasOwn(positions, edge.from)
          ? positions[edge.from]
          : undefined;
        if (!fromPos) continue;
        const key = `${edge.from}->${edge.to}`;
        if (fromPos.y < targetPos.y - 40) {
          handleByEdgeKey.set(key, "target-top");
          topHandleNodes.add(targetId);
        } else if (fromPos.y > targetPos.y + 40) {
          handleByEdgeKey.set(key, "target-bottom");
          bottomHandleNodes.add(targetId);
        }
      }
    }
  }

  return { handleByEdgeKey, topHandleNodes, bottomHandleNodes };
}

export function formatNodeEvent(event: SimulationEvent): string {
  switch (event.type) {
    case "node_start":
      return `Started (${event.state ?? "active"})`;
    case "processing":
      return `[${event.requestId}] ${event.detail}`;
    case "request_flow":
      return `${event.from} → ${event.to} [${event.requestId}]${event.label ? ` (${event.label})` : ""}`;
    case "node_state_change":
      return `${event.from} → ${event.to}: ${event.reason}`;
    case "node_end":
      return `Ended: ${event.metrics.requestsHandled} req, ${event.metrics.errorsCount} err`;
    case "metric": {
      if (event.unit === "ratio") {
        return `${event.name} = ${formatMetricNumber(event.value * 100, 1)}%`;
      }
      if (event.unit === "count") {
        return `${event.name} = ${formatMetricNumber(event.value)}`;
      }
      if (event.unit === "ms") {
        return `${event.name} = ${formatMetricNumber(event.value, 1)} ms`;
      }
      return event.unit
        ? `${event.name} = ${formatMetricNumber(event.value)} ${event.unit}`
        : `${event.name} = ${formatMetricNumber(event.value)}`;
    }
    case "error":
      return `Error: ${event.message}`;
    default:
      return event.type;
  }
}

function eventTouchesNode(event: SimulationEvent, nodeId: string): boolean {
  switch (event.type) {
    case "node_start":
    case "processing":
    case "node_state_change":
    case "node_end":
    case "error":
      return event.node === nodeId;
    case "metric":
      return event.node === nodeId;
    case "request_flow":
      return event.from === nodeId || event.to === nodeId;
    default:
      return false;
  }
}

function TopologyInner({
  patternName,
  activeScenarioLabel,
  nodes,
  edges,
  events,
  activeEdgeKeys,
  activeNodeIds,
  failureInjection,
  injectableNodeIds,
  onQuickNodeFailure,
  isComputing = false,
}: TopologyViewProps) {
  const { fitView, getNodes, getInternalNode } = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const reducedMotion = usePrefersReducedMotion();
  const markerPrefix = `sdp-${useId().replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  const canvasRef = useRef<HTMLDivElement>(null);
  const inspectorRef = useRef<HTMLDivElement>(null);
  const quickFaultRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const focusReturnRafRef = useRef<number | null>(null);
  const prevSelectedNodeRef = useRef<string | null>(null);
  const userPositionedRef = useRef(false);
  const lastInputWasPointerRef = useRef(false);
  const justSelectedByPointerRef = useRef<string | null>(null);
  const resetLayoutTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevFlowNodesRef = useRef<{
    byId: Map<string, Node<SimulationNodeData>>;
    list: Node<SimulationNodeData>[];
  }>({ byId: new Map(), list: [] });
  const prevFlowEdgesRef = useRef<{
    byId: Map<string, Edge<PacketEdgeData>>;
    list: Edge<PacketEdgeData>[];
  }>({ byId: new Map(), list: [] });
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [inspectorAnnouncement, setInspectorAnnouncement] = useState("");
  const [isCompactCanvas, setIsCompactCanvas] = useState(
    () => typeof window !== "undefined" && window.innerWidth < 500,
  );
  const [canvasHeight, setCanvasHeight] = useState(0);
  const [draggedPositions, setDraggedPositions] = useState<
    Record<string, { x: number; y: number }>
  >({});

  const clearResetLayoutTimer = useCallback(() => {
    if (resetLayoutTimerRef.current !== null) {
      clearTimeout(resetLayoutTimerRef.current);
      resetLayoutTimerRef.current = null;
    }
  }, []);

  const clearFocusReturnRaf = useCallback(() => {
    if (
      focusReturnRafRef.current !== null &&
      typeof cancelAnimationFrame === "function"
    ) {
      cancelAnimationFrame(focusReturnRafRef.current);
      focusReturnRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearResetLayoutTimer();
      clearFocusReturnRaf();
    };
  }, [clearResetLayoutTimer, clearFocusReturnRaf]);

  const focusNodeById = useCallback(
    (nodeId: string) => {
      const doFocus = () => {
        focusReturnRafRef.current = null;
        const escaped =
          typeof CSS !== "undefined" && typeof CSS.escape === "function"
            ? CSS.escape(nodeId)
            : nodeId.replace(/["\\]/g, "\\$&");
        const nodeEl = canvasRef.current?.querySelector<HTMLElement>(
          `.react-flow__node[data-id="${escaped}"]`,
        );
        nodeEl?.focus();
      };
      clearFocusReturnRaf();
      if (typeof requestAnimationFrame === "function") {
        focusReturnRafRef.current = requestAnimationFrame(() => {
          focusReturnRafRef.current = requestAnimationFrame(doFocus);
        });
      } else {
        doFocus();
      }
    },
    [clearFocusReturnRaf],
  );

  const closeInspectorWithFocusReturn = useCallback(
    (nodeId: string | null) => {
      setSelectedNodeId(null);
      if (nodeId) {
        focusNodeById(nodeId);
      }
    },
    [focusNodeById],
  );

  useEffect(() => {
    const prev = prevSelectedNodeRef.current;
    prevSelectedNodeRef.current = selectedNodeId;
    if (selectedNodeId && selectedNodeId !== prev) {
      setInspectorAnnouncement(`Node inspector opened for ${selectedNodeId}.`);
    } else if (!selectedNodeId && prev) {
      setInspectorAnnouncement(`Node inspector closed for ${prev}.`);
    }
  }, [selectedNodeId]);

  const safeFitView = useCallback(
    (duration: number, knownSize?: { width: number; height: number }) => {
      const width = knownSize ? knownSize.width : (canvasRef.current?.clientWidth ?? 0);
      const height = knownSize ? knownSize.height : (canvasRef.current?.clientHeight ?? 0);
      if (width <= 0 || height <= 0) return;
      const hasMeasuredNodes = getNodes().some((n) => {
        const internal = getInternalNode(n.id);
        return Boolean(internal?.measured.width && internal?.measured.height);
      });
      if (!hasMeasuredNodes) return;
      const padding = width < 500 ? 0.14 : 0.15;
      void fitView({
        padding,
        maxZoom: 1.05,
        duration: reducedMotion ? 0 : duration,
      });
    },
    [fitView, getNodes, getInternalNode, reducedMotion],
  );

  useEffect(() => {
    clearResetLayoutTimer();
    clearFocusReturnRaf();
    setDraggedPositions({});
    prevSelectedNodeRef.current = null;
    setSelectedNodeId(null);
    setInspectorAnnouncement("");
    userPositionedRef.current = false;
    justSelectedByPointerRef.current = null;
  }, [patternName, clearResetLayoutTimer, clearFocusReturnRaf]);

  useEffect(() => {
    if (!selectedNodeId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      const activeEl =
        event.target instanceof Node ? event.target : document.activeElement;
      const focusInInspector = Boolean(inspectorRef.current?.contains(activeEl));
      if (!focusInInspector) {
        if (isEditableElement(activeEl)) return;
        const focusInOtherOverlay =
          activeEl instanceof Element &&
          Boolean(activeEl.closest('[data-dismissible-overlay="true"]'));
        if (focusInOtherOverlay) return;
        const otherGlobalOverlayOpen = Array.from(
          document.querySelectorAll(
            '[data-overlay-layer="tooltip"], [data-overlay-layer="popover"]',
          ),
        ).some((el) => !inspectorRef.current?.contains(el));
        if (otherGlobalOverlayOpen) return;
      }
      const focusOnSelectedNode =
        activeEl instanceof HTMLElement &&
        activeEl.closest<HTMLElement>(".react-flow__node[data-id]")?.dataset["id"] ===
          selectedNodeId;
      const shouldReturnFocus = focusInInspector || focusOnSelectedNode;
      const targetId = selectedNodeId;
      event.preventDefault();
      event.stopPropagation();
      setSelectedNodeId(null);
      if (shouldReturnFocus) {
        focusNodeById(targetId);
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [selectedNodeId, focusNodeById]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let rafId = 0;
    let wasHidden = false;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      const { width, height } = rect;
      const isHidden = width <= 0 || height <= 0;
      if (isHidden) {
        wasHidden = true;
        cancelAnimationFrame(rafId);
        return;
      }
      const revealed = wasHidden;
      wasHidden = false;
      setIsCompactCanvas(width < 500);
      setCanvasHeight((prev) => (Math.abs(prev - height) >= 4 ? height : prev));
      if (userPositionedRef.current) return;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        safeFitView(revealed ? 0 : 140, { width, height });
      });
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [safeFitView]);

  const metricsNodeCount = nodes.reduce(
    (count, n) => count + (n.metrics ? 1 : 0),
    0,
  );

  useEffect(() => {
    if (!nodesInitialized || userPositionedRef.current) return;
    let innerRaf = 0;
    const outerRaf = requestAnimationFrame(() => {
      innerRaf = requestAnimationFrame(() => {
        if (!userPositionedRef.current) {
          safeFitView(180);
        }
      });
    });
    return () => {
      cancelAnimationFrame(outerRaf);
      cancelAnimationFrame(innerRaf);
    };
  }, [nodesInitialized, patternName, nodes.length, metricsNodeCount, safeFitView]);

  const fitViewOptions = useMemo(
    () => ({
      padding: isCompactCanvas ? 0.14 : 0.15,
      maxZoom: 1.05,
      duration: reducedMotion ? 0 : 180,
    }),
    [isCompactCanvas, reducedMotion],
  );

  const nodeStructureKey = nodes.map((n) => `${n.id}\0${n.role}`).join("\n");
  const defaultPositions = useMemo(() => {
    if (!nodeStructureKey) return {};
    const structuralNodes: TopologyNode[] = nodeStructureKey
      .split("\n")
      .map((entry) => {
        const sep = entry.indexOf("\0");
        return {
          id: entry.slice(0, sep),
          role: entry.slice(sep + 1),
          state: "idle",
        };
      });
    return computeDefaultPositions(structuralNodes);
  }, [nodeStructureKey]);

  const edgeTargetHandles = useMemo(
    () => resolveConvergingTargetHandles(edges, defaultPositions),
    [edges, defaultPositions],
  );

  const flowNodes = useMemo<Node<SimulationNodeData>[]>(() => {
    const activeSet = new Set(activeNodeIds ?? []);
    const hasLeftIncoming = new Set<string>();
    const hasOutgoing = new Set<string>();
    const partitionedTargets = new Set<string>();
    const partitions = failureInjection?.partitions;
    for (const edge of edges) {
      const edgeKey = `${edge.from}->${edge.to}`;
      if (!edgeTargetHandles.handleByEdgeKey.has(edgeKey)) {
        hasLeftIncoming.add(edge.to);
      }
      hasOutgoing.add(edge.from);
      if (isEdgePartitioned(edge.from, edge.to, partitions)) {
        partitionedTargets.add(edge.to);
      }
    }

    const prevById = prevFlowNodesRef.current.byId;
    const prevList = prevFlowNodesRef.current.list;
    const nextById = new Map<string, Node<SimulationNodeData>>();
    let allReused = prevList.length === nodes.length;

    const nextList = nodes.map((tn, idx) => {
      const pos =
        (Object.hasOwn(draggedPositions, tn.id) ? draggedPositions[tn.id] : undefined) ??
        (Object.hasOwn(defaultPositions, tn.id) ? defaultPositions[tn.id] : undefined) ??
        { x: 0, y: 0 };
      const isActiveTarget = activeSet.has(tn.id);
      const isSelected = selectedNodeId === tn.id;
      const isPartitionedTarget = partitionedTargets.has(tn.id);
      const hasTargetHandle = hasLeftIncoming.has(tn.id);
      const hasTopTargetHandle = edgeTargetHandles.topHandleNodes.has(tn.id);
      const hasBottomTargetHandle = edgeTargetHandles.bottomHandleNodes.has(tn.id);
      const hasSourceHandle = hasOutgoing.has(tn.id);
      const ariaLabel = `${tn.id}, ${tn.role}, ${tn.statusLabel ?? tn.state}`;

      const prev = prevById.get(tn.id);
      if (
        prev &&
        isSameFlowNode(
          prev,
          tn,
          pos,
          isActiveTarget,
          isSelected,
          isPartitionedTarget,
          reducedMotion,
          hasTargetHandle,
          hasTopTargetHandle,
          hasBottomTargetHandle,
          hasSourceHandle,
          ariaLabel,
        )
      ) {
        nextById.set(tn.id, prev);
        if (allReused && prevList[idx] !== prev) {
          allReused = false;
        }
        return prev;
      }

      allReused = false;
      const created: Node<SimulationNodeData> = {
        id: tn.id,
        type: "simulation",
        position: pos,
        selected: isSelected,
        ariaLabel,
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
        data: {
          ...tn,
          isActiveTarget,
          isSelected,
          isPartitionedTarget,
          reducedMotion,
          hasTargetHandle,
          hasTopTargetHandle,
          hasBottomTargetHandle,
          hasSourceHandle,
        },
      };
      nextById.set(tn.id, created);
      return created;
    });

    if (allReused) {
      return prevList;
    }

    prevFlowNodesRef.current = { byId: nextById, list: nextList };
    return nextList;
  }, [
    nodes,
    edges,
    activeNodeIds,
    failureInjection?.partitions,
    draggedPositions,
    defaultPositions,
    edgeTargetHandles,
    selectedNodeId,
    reducedMotion,
  ]);

  const flowEdges = useMemo<Edge<PacketEdgeData>[]>(() => {
    const activeSet = new Set(activeEdgeKeys ?? []);
    const nodeStateMap = new Map(nodes.map((n) => [n.id, n.state]));
    const partitions = failureInjection?.partitions;

    const prevById = prevFlowEdgesRef.current.byId;
    const prevList = prevFlowEdgesRef.current.list;
    const nextById = new Map<string, Edge<PacketEdgeData>>();
    let allReused = prevList.length === edges.length;

    const nextList = edges.map((te, idx) => {
      const key = `${te.from}->${te.to}`;
      const isActive = activeSet.has(key);
      const targetState = nodeStateMap.get(te.to);
      const kind = te.kind ?? "normal";
      const isFailed = targetState === "failed" && kind !== "compensation";
      const partitioned = isEdgePartitioned(te.from, te.to, partitions);
      const markerKey = resolveEdgeMarkerKey({
        partitioned,
        kind,
        isFailed,
        isActive,
      });
      const markerId = `${markerPrefix}-arrow-${markerKey}`;
      const targetHandle = edgeTargetHandles.handleByEdgeKey.get(key);

      const edgeData: PacketEdgeData = {
        label: te.label,
        requestCount: te.requestCount,
        isActive,
        isFailed,
        partitioned,
        kind,
        reducedMotion,
        markerId,
      };

      const prev = prevById.get(key);
      if (
        prev &&
        isSameFlowEdge(prev, te.from, te.to, targetHandle, markerId, edgeData)
      ) {
        nextById.set(key, prev);
        if (allReused && prevList[idx] !== prev) {
          allReused = false;
        }
        return prev;
      }

      allReused = false;
      const created: Edge<PacketEdgeData> = {
        id: key,
        source: te.from,
        target: te.to,
        ...(targetHandle ? { targetHandle } : {}),
        type: "packet",
        markerEnd: markerId,
        data: edgeData,
      };
      nextById.set(key, created);
      return created;
    });

    if (allReused) {
      return prevList;
    }

    prevFlowEdgesRef.current = { byId: nextById, list: nextList };
    return nextList;
  }, [
    edges,
    activeEdgeKeys,
    nodes,
    failureInjection?.partitions,
    edgeTargetHandles,
    reducedMotion,
    markerPrefix,
  ]);

  const handleNodesChange = useCallback((changes: NodeChange[]) => {
    let positionBatch: Record<string, { x: number; y: number }> | null = null;
    let selectionChange: { id: string; selected: boolean } | null = null;

    for (const change of changes) {
      if (change.type === "position" && change.position) {
        if (!positionBatch) positionBatch = {};
        positionBatch[change.id] = change.position;
      } else if (change.type === "select") {
        if (change.selected) {
          selectionChange = { id: change.id, selected: true };
        } else if (!selectionChange) {
          selectionChange = { id: change.id, selected: false };
        }
      }
    }

    if (positionBatch) {
      const batch = positionBatch;
      setDraggedPositions((prev) => ({ ...prev, ...batch }));
    }

    if (selectionChange) {
      const sel = selectionChange;
      if (sel.selected && lastInputWasPointerRef.current) {
        justSelectedByPointerRef.current = sel.id;
      } else if (!sel.selected && justSelectedByPointerRef.current === sel.id) {
        justSelectedByPointerRef.current = null;
      }
      setSelectedNodeId((prev) => {
        if (sel.selected) return sel.id;
        return prev === sel.id ? null : prev;
      });
    }
  }, []);

  const handleResetLayout = useCallback(() => {
    clearResetLayoutTimer();
    setDraggedPositions({});
    userPositionedRef.current = false;
    resetLayoutTimerRef.current = setTimeout(() => {
      resetLayoutTimerRef.current = null;
      safeFitView(220);
    }, 20);
  }, [clearResetLayoutTimer, safeFitView]);

  const handleMoveStart = useCallback((event: MouseEvent | TouchEvent | null) => {
    // Only lock camera when a real user pointer/wheel interaction occurs
    if (event) {
      userPositionedRef.current = true;
    }
  }, []);

  const handleNodeClick = useCallback((_event: ReactMouseEvent, node: Node) => {
    if (justSelectedByPointerRef.current === node.id) {
      justSelectedByPointerRef.current = null;
      return;
    }
    setSelectedNodeId((prev) => (prev === node.id ? null : node.id));
  }, []);

  const handleNodeDragStop = useCallback(() => {
    justSelectedByPointerRef.current = null;
  }, []);

  const handlePaneClick = useCallback(() => {
    justSelectedByPointerRef.current = null;
    setSelectedNodeId(null);
  }, []);

  const handleZoomControl = useCallback(() => {
    userPositionedRef.current = true;
  }, []);

  const handleControlsFitView = useCallback(() => {
    userPositionedRef.current = false;
  }, []);

  const handlePointerDownCapture = useCallback(() => {
    lastInputWasPointerRef.current = true;
  }, []);

  const handleKeyDownCapture = useCallback(() => {
    lastInputWasPointerRef.current = false;
  }, []);

  const handleCanvasKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const nodeEl =
        event.target instanceof HTMLElement
          ? event.target.closest<HTMLElement>(".react-flow__node[data-id]")
          : null;
      const nodeId = nodeEl?.dataset["id"];
      if (!nodeId) return;
      if (event.key === " ") {
        event.preventDefault();
      }
      if (selectedNodeId === nodeId) {
        event.preventDefault();
        setSelectedNodeId(null);
      }
    },
    [selectedNodeId],
  );

  const hasCustomLayout = useMemo(() => {
    return Object.entries(draggedPositions).some(([id, pos]) => {
      const def = Object.hasOwn(defaultPositions, id)
        ? defaultPositions[id]
        : undefined;
      if (!def) return false;
      return Math.hypot(pos.x - def.x, pos.y - def.y) > 2;
    });
  }, [draggedPositions, defaultPositions]);

  const selectedNode = useMemo(
    () => (selectedNodeId ? nodes.find((n) => n.id === selectedNodeId) ?? null : null),
    [nodes, selectedNodeId],
  );

  const selectedNodeEvents = useMemo(() => {
    if (!selectedNodeId) return [];
    const matching: SimulationEvent[] = [];
    for (let i = events.length - 1; i >= 0 && matching.length < 4; i--) {
      const ev = events[i];
      if (ev && eventTouchesNode(ev, selectedNodeId)) {
        matching.push(ev);
      }
    }
    return matching;
  }, [events, selectedNodeId]);

  const selectedNodeFaults = useMemo(() => {
    if (!selectedNodeId || !failureInjection) {
      return { failRate: 0, latOverride: 0, partitionPeers: [] as string[] };
    }
    const rawFail =
      failureInjection.nodeFailures &&
      Object.hasOwn(failureInjection.nodeFailures, selectedNodeId)
        ? failureInjection.nodeFailures[selectedNodeId] ?? 0
        : 0;
    const failRate = Number.isFinite(rawFail) && rawFail > 0 ? rawFail : 0;
    const rawLat =
      failureInjection.networkLatency &&
      Object.hasOwn(failureInjection.networkLatency, selectedNodeId)
        ? failureInjection.networkLatency[selectedNodeId] ?? 0
        : 0;
    const latOverride =
      Number.isFinite(rawLat) && rawLat > 0 ? Math.round(rawLat) : 0;
    const peers = new Set<string>();
    for (const pair of failureInjection.partitions ?? []) {
      if (pair.length !== 2) continue;
      if (pair[0] === selectedNodeId && pair[1]) {
        peers.add(pair[1]);
      } else if (pair[1] === selectedNodeId && pair[0]) {
        peers.add(pair[0]);
      }
    }
    return {
      failRate,
      latOverride,
      partitionPeers: Array.from(peers).sort(),
    };
  }, [selectedNodeId, failureInjection]);

  const hasArmedFaults =
    selectedNodeFaults.failRate > 0 ||
    selectedNodeFaults.latOverride > 0 ||
    selectedNodeFaults.partitionPeers.length > 0;

  const canQuickFault = Boolean(
    selectedNode &&
      onQuickNodeFailure &&
      injectableNodeIds?.includes(selectedNode.id),
  );

  const currentFailPct = Math.round(selectedNodeFaults.failRate * 100);
  const matchesQuickFaultPreset = QUICK_FAULT_RATES.some(
    (rate) => Math.round(rate * 100) === currentFailPct,
  );

  const handleApplyQuickFault = useCallback(
    (nodeId: string, rate: number) => {
      if (!onQuickNodeFailure || isComputing) return;
      onQuickNodeFailure(nodeId, rate);
      setInspectorAnnouncement(
        `Set ${nodeId} failure rate to ${Math.round(rate * 100)}%.`,
      );
    },
    [onQuickNodeFailure, isComputing],
  );

  const handleQuickFaultKeyDown = useCallback(
    (
      event: ReactKeyboardEvent<HTMLButtonElement>,
      nodeId: string,
      index: number,
    ) => {
      const nextIndex = resolveRovingIndex(
        event.key,
        index,
        QUICK_FAULT_RATES.length,
        true,
      );
      if (nextIndex === null) return;
      event.preventDefault();
      event.stopPropagation();
      const nextRate = QUICK_FAULT_RATES[nextIndex];
      if (nextRate === undefined) return;
      handleApplyQuickFault(nodeId, nextRate);
      quickFaultRefs.current[nextIndex]?.focus();
    },
    [handleApplyQuickFault],
  );

  const selectedStyle = selectedNode ? getStateStyle(selectedNode.state) : null;
  const shouldFloatInspector =
    !isCompactCanvas && (canvasHeight === 0 || canvasHeight >= 275);
  const isDockedInspectorOpen = Boolean(selectedNode && !shouldFloatInspector);
  const showCanvasCaption = !selectedNode && (canvasHeight === 0 || canvasHeight >= 215);

  useEffect(() => {
    if (!selectedNodeId || shouldFloatInspector) return;
    const el = inspectorRef.current;
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({
        block: "nearest",
        behavior: reducedMotion ? "auto" : "smooth",
      });
    }
  }, [selectedNodeId, shouldFloatInspector, reducedMotion]);

  return (
    <div
      className={`relative flex flex-col ${
        isDockedInspectorOpen
          ? "flex-auto shrink-0"
          : "flex-1 min-h-0 sm:overflow-hidden"
      }`}
    >
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {inspectorAnnouncement}
      </div>

      <div
        ref={canvasRef}
        role="region"
        aria-label={`${patternName ?? "Pattern"} topology canvas`}
        className={`sdp-topology-canvas relative flex-1 min-h-[296px] ${
          isDockedInspectorOpen ? "sm:min-h-[168px]" : "sm:min-h-0"
        } overflow-hidden`}
        onPointerDownCapture={handlePointerDownCapture}
        onKeyDownCapture={handleKeyDownCapture}
        onKeyDown={handleCanvasKeyDown}
      >
        <div className="absolute inset-0">
          <ReactFlow
            nodes={flowNodes}
            edges={flowEdges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={handleNodesChange}
            onMoveStart={handleMoveStart}
            onNodeClick={handleNodeClick}
            onNodeDragStop={handleNodeDragStop}
            onPaneClick={handlePaneClick}
            deleteKeyCode={null}
            nodesConnectable={false}
            edgesFocusable={false}
            ariaLabelConfig={TOPOLOGY_ARIA_LABELS}
            minZoom={0.2}
            fitView
            fitViewOptions={fitViewOptions}
            panOnDrag
            zoomOnScroll
            proOptions={REACT_FLOW_PRO_OPTIONS}
            style={REACT_FLOW_STYLE}
          >
            <svg width={0} height={0} style={DEFS_SVG_STYLE} aria-hidden="true">
              <defs>
                {EDGE_MARKERS.map(({ key, fill }) => (
                  <marker
                    key={key}
                    id={`${markerPrefix}-arrow-${key}`}
                    markerUnits="userSpaceOnUse"
                    viewBox="0 0 9 9"
                    refX="7.5"
                    refY="4.5"
                    markerWidth="9"
                    markerHeight="9"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 8 4.5 L 0 8 z" fill={fill} />
                  </marker>
                ))}
              </defs>
            </svg>

            <Background
              id={`${markerPrefix}-grid-minor`}
              variant={BackgroundVariant.Dots}
              color="var(--topology-grid-dot)"
              gap={22}
              size={1.25}
            />
            <Background
              id={`${markerPrefix}-grid-major`}
              variant={BackgroundVariant.Cross}
              color="var(--topology-grid-major)"
              gap={88}
              size={4}
              lineWidth={0.9}
            />
            <Controls
              showInteractive={false}
              position="bottom-right"
              fitViewOptions={fitViewOptions}
              onZoomIn={handleZoomControl}
              onZoomOut={handleZoomControl}
              onFitView={handleControlsFitView}
            />
          </ReactFlow>
        </div>

        {hasCustomLayout && (
          <button
            type="button"
            onClick={handleResetLayout}
            className="min-h-11 lg:min-h-6 inline-flex items-center absolute top-2 right-2 z-10 rounded-lg bg-[var(--color-surface-elevated)] backdrop-blur-sm border border-[var(--color-border-control)] px-3 lg:px-2 py-2 lg:py-1 text-[12px] lg:text-[10.5px] font-medium text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-strong)] transition motion-safe:active:scale-[0.98]"
          >
            Reset layout
          </button>
        )}

        {showCanvasCaption && (
          <div className="hidden sm:flex items-center gap-1.5 pointer-events-none absolute top-2 left-2.5 z-10 max-w-[calc(100%-9rem)] rounded-md bg-[var(--color-surface-elevated)] backdrop-blur-xs border border-[var(--color-border)] px-2 py-0.5 text-[10px] text-[var(--color-text-tertiary)]">
            {activeScenarioLabel ? (
              <>
                <span className="font-semibold text-[var(--color-text-secondary)] truncate">
                  {activeScenarioLabel}
                </span>
                <span aria-hidden="true">·</span>
                <span className="shrink-0">Click any node to inspect</span>
              </>
            ) : (
              <span>Select a node to inspect · Drag to arrange</span>
            )}
          </div>
        )}
      </div>

      {selectedNode && selectedStyle && (
        <div
          ref={inspectorRef}
          role="region"
          aria-label={`Node inspector for ${selectedNode.id}`}
          data-dismissible-overlay="true"
          className={`relative shrink-0 w-full border-t border-[var(--color-border)] sdp-popover-surface backdrop-blur-md px-3 py-2.5 animate-fade-in ${
            shouldFloatInspector
              ? "sm:absolute sm:bottom-2 sm:left-2 sm:z-20 sm:w-[min(312px,calc(100%-3.5rem))] sm:max-h-[calc(100%-1rem)] sm:overflow-y-auto custom-scrollbar sm:rounded-xl sm:border sm:py-2"
              : "sm:py-2"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0 flex-wrap sm:flex-nowrap">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 rounded-full shrink-0"
                style={{ backgroundColor: selectedStyle.dot }}
              />
              <span className="font-mono text-[12px] sm:text-[11px] font-semibold text-[var(--color-text-primary)] break-all sm:truncate">
                {selectedNode.id}
              </span>
              {selectedNode.role !== selectedNode.id && (
                <span className="text-[11px] sm:text-[10px] text-[var(--color-text-tertiary)] break-words sm:truncate">
                  {selectedNode.role}
                </span>
              )}
              {selectedNode.statusLabel && (
                <span
                  className="rounded-full px-1.5 py-0.5 text-[9.5px] font-bold tracking-wide shrink-0"
                  style={{
                    backgroundColor: selectedStyle.badgeBg,
                    color: selectedStyle.badgeText,
                  }}
                >
                  {selectedNode.statusLabel}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => closeInspectorWithFocusReturn(selectedNode.id)}
              aria-label="Close node inspector"
              className="min-h-11 min-w-11 lg:min-h-7 lg:min-w-7 inline-flex items-center justify-center shrink-0 rounded-md p-1.5 text-[var(--color-text-tertiary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)] transition-colors"
            >
              <CloseIcon />
            </button>
          </div>

          {hasArmedFaults && (
            <div className="mt-1.5 flex items-center gap-1 flex-wrap">
              {selectedNodeFaults.failRate > 0 && (
                <span className="rounded-md border border-red-200/90 dark:border-red-500/35 bg-red-50 dark:bg-red-950/65 px-1.5 py-0.5 font-mono text-[10px] sm:text-[9.5px] font-semibold tabular-nums text-red-800 dark:text-red-200">
                  {currentFailPct}% fail
                </span>
              )}
              {selectedNodeFaults.latOverride > 0 && (
                <span className="rounded-md border border-amber-200/90 dark:border-amber-500/35 bg-amber-50 dark:bg-amber-950/65 px-1.5 py-0.5 font-mono text-[10px] sm:text-[9.5px] font-semibold tabular-nums text-amber-900 dark:text-amber-200">
                  {selectedNodeFaults.latOverride}ms override
                </span>
              )}
              {selectedNodeFaults.partitionPeers.map((peer) => (
                <span
                  key={peer}
                  className="rounded-md border border-red-200/90 dark:border-red-500/35 bg-red-50 dark:bg-red-950/65 px-1.5 py-0.5 font-mono text-[10px] sm:text-[9.5px] font-semibold text-red-800 dark:text-red-200"
                >
                  partitioned ↔ {peer}
                </span>
              ))}
            </div>
          )}

          {canQuickFault && onQuickNodeFailure && (
            <div className="mt-1.5 flex items-center justify-between gap-2 pt-1.5 border-t border-[var(--color-border-light)] flex-wrap">
              <span className="text-[11px] lg:text-[10px] font-medium text-[var(--color-text-tertiary)]">
                Quick fault
              </span>
              <div
                role="radiogroup"
                aria-label={`Quick failure rate for ${selectedNode.id}`}
                className="flex items-center gap-1.5 lg:gap-1"
              >
                {QUICK_FAULT_RATES.map((rate, index) => {
                  const pct = Math.round(rate * 100);
                  const isActiveRate = currentFailPct === pct;
                  const isTabStop =
                    isActiveRate || (!matchesQuickFaultPreset && index === 0);
                  return (
                    <button
                      key={pct}
                      ref={(el) => {
                        quickFaultRefs.current[index] = el;
                      }}
                      type="button"
                      role="radio"
                      tabIndex={isTabStop ? 0 : -1}
                      disabled={Boolean(isComputing)}
                      aria-checked={isActiveRate}
                      aria-label={`Set ${selectedNode.id} failure rate to ${pct}%`}
                      onClick={() => handleApplyQuickFault(selectedNode.id, rate)}
                      onKeyDown={(event) =>
                        handleQuickFaultKeyDown(event, selectedNode.id, index)
                      }
                      className={`min-h-11 min-w-11 lg:min-h-6 lg:min-w-0 inline-flex items-center justify-center rounded-md border px-3 lg:px-2 py-2 lg:py-0.5 font-mono text-[12px] lg:text-[10px] font-semibold tabular-nums transition motion-safe:active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed ${
                        isActiveRate
                          ? pct === 0
                            ? "border-zinc-800 bg-zinc-900 text-white dark:border-zinc-200 dark:bg-zinc-100 dark:text-zinc-950"
                            : "border-red-500 bg-red-600 text-white"
                          : "border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] text-[var(--color-text-secondary)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]"
                      }`}
                    >
                      {pct}%
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {selectedNode.metrics && (
            <div className="mt-1.5 flex items-center gap-3 flex-wrap rounded-md bg-[var(--color-surface-tertiary)] border border-[var(--color-border-light)] px-2 py-1 font-mono text-[10.5px] sm:text-[10px] tabular-nums text-[var(--color-text-secondary)]">
              <span>
                <strong className="font-semibold text-[var(--color-text-primary)]">
                  {selectedNode.metrics.requests}
                </strong>{" "}
                req
              </span>
              <span>
                <strong className="font-semibold text-[var(--color-text-primary)]">
                  {Math.round(selectedNode.metrics.avgLatencyMs)}ms
                </strong>{" "}
                avg
              </span>
              <span
                className={
                  selectedNode.metrics.errors > 0
                    ? "text-red-700 dark:text-red-400 font-semibold"
                    : "text-emerald-700 dark:text-emerald-400 font-semibold"
                }
              >
                {selectedNode.metrics.errors} err
              </span>
            </div>
          )}

          {selectedNodeEvents.length > 0 ? (
            <ul className="mt-1.5 space-y-1 sm:space-y-0.5 max-h-24 sm:max-h-20 overflow-y-auto custom-scrollbar list-none p-0 m-0">
              {selectedNodeEvents.map((ev, idx) => {
                const formatted = formatNodeEvent(ev);
                return (
                  <li
                    key={`${ev.type}-${idx}`}
                    title={formatted}
                    className="font-mono text-[11px] sm:text-[10px] leading-snug text-[var(--color-text-secondary)] break-words sm:truncate"
                  >
                    <span
                      aria-hidden="true"
                      className="text-[var(--color-text-tertiary)] mr-1.5"
                    >
                      •
                    </span>
                    {formatted}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="mt-1.5 text-[11px] sm:text-[10px] text-[var(--color-text-tertiary)]">
              No events recorded for this node yet.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export const TopologyView = memo(function TopologyView(props: TopologyViewProps) {
  if (props.nodes.length === 0) {
    return null;
  }

  return (
    <div className="sdp-topology-shell flex-auto shrink-0 min-h-[260px] sm:min-h-[300px] lg:min-h-[210px] flex flex-col animate-fade-in">
      <ReactFlowProvider>
        <TopologyInner {...props} />
      </ReactFlowProvider>
    </div>
  );
});
