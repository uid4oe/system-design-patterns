import { memo } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  Position,
  getSmoothStepPath,
  type EdgeProps,
} from "@xyflow/react";
import type { EdgeKind } from "../types.ts";

export const EDGE_MARKERS = [
  { key: "idle", fill: "#64748b" },
  { key: "active", fill: "#2563eb" },
  { key: "comp", fill: "#d97706" },
  { key: "probe", fill: "#7c3aed" },
  { key: "error", fill: "#b91c1c" },
] as const;

export type EdgeMarkerKey = (typeof EDGE_MARKERS)[number]["key"];

export interface PacketEdgeData {
  label?: string;
  requestCount: number;
  isActive: boolean;
  isFailed: boolean;
  partitioned?: boolean;
  kind: EdgeKind;
  reducedMotion?: boolean;
  markerId?: string;
  [key: string]: unknown;
}

export function resolveEdgeMarkerKey(
  data: Pick<PacketEdgeData, "partitioned" | "kind" | "isFailed" | "isActive">,
): EdgeMarkerKey {
  if (data.partitioned) return "error";
  if (data.kind === "compensation") return "comp";
  if (data.kind === "probe") return "probe";
  if (data.isFailed) return "error";
  if (data.isActive) return "active";
  return "idle";
}

interface Palette {
  stroke: string;
  packet: string;
  markerKey: EdgeMarkerKey;
  pillBg: string;
  pillBorder: string;
  pillText: string;
  dashArray?: string;
}

function resolvePalette(data: PacketEdgeData): Palette {
  if (data.partitioned) {
    return {
      stroke: "#dc2626",
      packet: "#ef4444",
      markerKey: "error",
      pillBg: "rgba(254, 242, 242, 0.98)",
      pillBorder: "rgba(220, 38, 38, 0.45)",
      pillText: "#991b1b",
      dashArray: "6 4",
    };
  }
  if (data.kind === "compensation") {
    return {
      stroke: "#d97706",
      packet: "#f59e0b",
      markerKey: "comp",
      pillBg: "rgba(254, 243, 199, 0.98)",
      pillBorder: "rgba(180, 83, 9, 0.45)",
      pillText: "#92400e",
      dashArray: "5 3",
    };
  }
  if (data.kind === "probe") {
    return {
      stroke: "#7c3aed",
      packet: "#8b5cf6",
      markerKey: "probe",
      pillBg: "rgba(237, 233, 254, 0.98)",
      pillBorder: "rgba(109, 40, 217, 0.4)",
      pillText: "#5b21b6",
      dashArray: "4 3",
    };
  }
  if (data.isFailed) {
    return {
      stroke: "#b91c1c",
      packet: "#ef4444",
      markerKey: "error",
      pillBg: "rgba(254, 226, 226, 0.97)",
      pillBorder: "rgba(185, 28, 28, 0.45)",
      pillText: "#991b1b",
      dashArray: "6 4",
    };
  }
  if (data.isActive) {
    return {
      stroke: "#2563eb",
      packet: "#3b82f6",
      markerKey: "active",
      pillBg: "rgba(219, 234, 254, 0.98)",
      pillBorder: "rgba(37, 99, 235, 0.4)",
      pillText: "#1e3a8a",
    };
  }
  return {
    stroke: data.requestCount > 0 ? "#475569" : "#64748b",
    packet: "#475569",
    markerKey: "idle",
    pillBg: "rgba(255, 255, 255, 0.94)",
    pillBorder: "rgba(71, 85, 105, 0.45)",
    pillText: "#334155",
    dashArray: data.requestCount > 0 ? undefined : "4 3",
  };
}

const COMPACT_EDGE_LABELS: Record<string, string> = {
  "least-connections": "least-conn",
  "consistent-hash": "hash-ring",
  "compensate-retry": "comp-retry",
  "health-probe": "probe",
  notifications: "notify",
};

export function formatEdgeDisplayLabel(label?: string): string | undefined {
  if (!label) return undefined;
  return Object.hasOwn(COMPACT_EDGE_LABELS, label)
    ? COMPACT_EDGE_LABELS[label]
    : label;
}

export const PacketEdge = memo(function PacketEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  data,
}: EdgeProps) {
  const edgeData: PacketEdgeData = (data as PacketEdgeData | undefined) ?? {
    requestCount: 0,
    isActive: false,
    isFailed: false,
    kind: "normal",
  };

  const dx = targetX - sourceX;
  const dy = Math.abs(targetY - sourceY);
  const isVerticalTarget =
    targetPosition === Position.Top || targetPosition === Position.Bottom;
  const isSteppedFanOut = !isVerticalTarget && dy > 20 && dx > 105;
  const bendX = isSteppedFanOut ? sourceX + dx * 0.24 : undefined;

  const [edgePath, rawLabelX, rawLabelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 16,
    ...(bendX !== undefined ? { centerX: bendX } : {}),
  });

  let labelX: number;
  let labelY: number;

  if (isVerticalTarget && sourcePosition === Position.Right && dx > 72) {
    const cornerInset = 24;
    labelX = sourceX + Math.max(36, (dx - cornerInset) * 0.5);
    labelY = sourceY;
  } else if (bendX !== undefined) {
    const approachX = bendX + (targetX - bendX) * 0.48;
    const minApproachX = bendX + 26;
    const maxApproachX = targetX - 36;
    labelX =
      minApproachX <= maxApproachX
        ? Math.min(maxApproachX, Math.max(minApproachX, approachX))
        : (bendX + targetX) / 2;
    labelY = targetY;
  } else if (dy <= 20) {
    const arrowInset = targetX > sourceX ? 8 : targetX < sourceX ? -8 : 0;
    labelX = (sourceX + targetX - arrowInset) / 2;
    labelY = rawLabelY;
  } else {
    const minX = Math.min(sourceX, targetX);
    const maxX = Math.max(sourceX, targetX);
    const span = maxX - minX;
    labelX =
      span > 110
        ? Math.min(maxX - 48, Math.max(minX + 54, rawLabelX))
        : rawLabelX;
    labelY = rawLabelY;
  }

  const palette = resolvePalette(edgeData);
  const strokeWidth = edgeData.isActive
    ? 2.75
    : edgeData.partitioned
      ? 2
      : edgeData.requestCount > 0
        ? Math.min(1.5 + edgeData.requestCount / 25, 2.4)
        : 1.5;

  const displayLabel = formatEdgeDisplayLabel(edgeData.label);
  const showPill =
    Boolean(edgeData.partitioned) ||
    Boolean(displayLabel) ||
    edgeData.requestCount > 0;
  const pillZIndex =
    edgeData.isActive ||
    edgeData.partitioned ||
    edgeData.kind === "compensation" ||
    edgeData.kind === "probe"
      ? 10
      : 2;
  const pillTitle = edgeData.partitioned
    ? edgeData.label
      ? `${edgeData.label} (partitioned)`
      : "Network partition armed"
    : edgeData.label;

  const resolvedMarkerEnd =
    markerEnd ??
    (edgeData.markerId
      ? `url(#${edgeData.markerId})`
      : `url(#sdp-arrow-${palette.markerKey})`);

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={resolvedMarkerEnd}
        style={{
          stroke: palette.stroke,
          strokeWidth,
          strokeDasharray: palette.dashArray,
          opacity:
            edgeData.isFailed && !edgeData.isActive && !edgeData.partitioned
              ? 0.8
              : 1,
          transition: edgeData.reducedMotion
            ? "none"
            : "stroke 0.2s ease, stroke-width 0.2s ease, opacity 0.25s ease",
        }}
      />

      {edgeData.isActive && !edgeData.reducedMotion && (
        <g pointerEvents="none">
          <animateMotion
            dur="0.62s"
            repeatCount="indefinite"
            calcMode="spline"
            keyPoints="0;1"
            keyTimes="0;1"
            keySplines="0.25 0.1 0.25 1"
            path={edgePath}
          />
          <circle r={7.5} fill={palette.packet} opacity={0.24} />
          <circle r={4.2} fill={palette.packet} stroke="#ffffff" strokeWidth={1.6} />
        </g>
      )}

      {showPill && (
        <EdgeLabelRenderer>
          <div
            title={pillTitle}
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              zIndex: pillZIndex,
              pointerEvents: "none",
              background: palette.pillBg,
              border: `1px solid ${palette.pillBorder}`,
              color: palette.pillText,
              borderRadius: 9999,
              padding: edgeData.partitioned ? "1.5px 5.5px" : "2px 6px",
              maxWidth: edgeData.partitioned ? 124 : 118,
              overflow: "hidden",
              textOverflow: "ellipsis",
              fontSize: edgeData.partitioned ? 9.5 : 10,
              lineHeight: "13px",
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              fontVariantNumeric: "tabular-nums",
              fontWeight: edgeData.isActive || edgeData.partitioned ? 700 : 600,
              whiteSpace: "nowrap",
              boxShadow: edgeData.isActive
                ? "0 1px 4px rgba(37, 99, 235, 0.18)"
                : edgeData.partitioned
                  ? "0 1px 3px rgba(220, 38, 38, 0.14)"
                  : "0 1px 2px rgba(15, 23, 42, 0.06)",
            }}
            className="nodrag nopan"
          >
            {edgeData.partitioned ? (
              edgeData.requestCount > 0 ? (
                <>
                  <span>✕ {edgeData.requestCount}</span>
                  <span className="opacity-55 mx-0.5">·</span>
                  <span>partitioned</span>
                </>
              ) : (
                <span>partitioned</span>
              )
            ) : (
              <>
                {displayLabel && <span>{displayLabel}</span>}
                {displayLabel && edgeData.requestCount > 0 && (
                  <span className="opacity-55 mx-0.5">·</span>
                )}
                {edgeData.requestCount > 0 && (
                  <span>
                    {edgeData.isFailed ? `✕ ${edgeData.requestCount}` : edgeData.requestCount}
                  </span>
                )}
              </>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});
