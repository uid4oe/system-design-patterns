import { memo, useId, useMemo } from "react";
import type {
  ArchitectureDiagramNode,
  ArchitectureDiagramSpec,
  DiagramEdgeStyle,
  DiagramNodeTone,
} from "../data/pattern-types.ts";

interface TonePalette {
  fill: string;
  stroke: string;
  accent: string;
  label: string;
  sublabel: string;
}

const NODE_PALETTES: Record<DiagramNodeTone, TonePalette> = {
  client: {
    fill: "#f1f5f9",
    stroke: "#64748b",
    accent: "#475569",
    label: "#0f172a",
    sublabel: "#334155",
  },
  coordinator: {
    fill: "#eff6ff",
    stroke: "#2563eb",
    accent: "#2563eb",
    label: "#0f172a",
    sublabel: "#1e40af",
  },
  service: {
    fill: "#f0fdf4",
    stroke: "#16a34a",
    accent: "#15803d",
    label: "#0f172a",
    sublabel: "#166534",
  },
  storage: {
    fill: "#f5f3ff",
    stroke: "#7c3aed",
    accent: "#6d28d9",
    label: "#0f172a",
    sublabel: "#4c1d95",
  },
  pool: {
    fill: "#ecfeff",
    stroke: "#0891b2",
    accent: "#0e7490",
    label: "#0f172a",
    sublabel: "#155e75",
  },
  probe: {
    fill: "#fffbeb",
    stroke: "#b45309",
    accent: "#b45309",
    label: "#0f172a",
    sublabel: "#92400e",
  },
  reject: {
    fill: "#fef2f2",
    stroke: "#dc2626",
    accent: "#b91c1c",
    label: "#0f172a",
    sublabel: "#991b1b",
  },
};

interface EdgePalette {
  stroke: string;
  dashArray?: string;
  pillBg: string;
  pillBorder: string;
  pillText: string;
  legendLabel: string;
}

const EDGE_PALETTES: Record<DiagramEdgeStyle, EdgePalette> = {
  normal: {
    stroke: "#2563eb",
    pillBg: "#ffffff",
    pillBorder: "#93c5fd",
    pillText: "#1e3a8a",
    legendLabel: "Request",
  },
  compensation: {
    stroke: "#b45309",
    dashArray: "5 3",
    pillBg: "#fef3c7",
    pillBorder: "#f59e0b",
    pillText: "#78350f",
    legendLabel: "Compensate",
  },
  probe: {
    stroke: "#6d28d9",
    dashArray: "4 3",
    pillBg: "#ede9fe",
    pillBorder: "#c4b5fd",
    pillText: "#4c1d95",
    legendLabel: "Probe",
  },
  async: {
    stroke: "#0e7490",
    dashArray: "6 3",
    pillBg: "#cffafe",
    pillBorder: "#67e8f9",
    pillText: "#155e75",
    legendLabel: "Async",
  },
  error: {
    stroke: "#b91c1c",
    dashArray: "5 3",
    pillBg: "#fee2e2",
    pillBorder: "#fca5a5",
    pillText: "#7f1d1d",
    legendLabel: "Fault / Shed",
  },
};

export function anchorPoint(
  node: ArchitectureDiagramNode,
  side: "right" | "left" | "top" | "bottom",
  offsetY = 0,
): { x: number; y: number } {
  switch (side) {
    case "left":
      return { x: node.x, y: node.y + node.height / 2 + offsetY };
    case "right":
      return { x: node.x + node.width, y: node.y + node.height / 2 + offsetY };
    case "top":
      return { x: node.x + node.width / 2, y: node.y };
    case "bottom":
      return { x: node.x + node.width / 2, y: node.y + node.height };
  }
}

export function computePillWidth(label: string): number {
  return Math.max(44, label.length * 6.2 + 16);
}

export interface EdgePathGeometry {
  d: string;
  labelX: number;
  labelY: number;
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  c1x: number;
  c2x: number;
  isStraight: boolean;
  isHorizontalStraight: boolean;
}

export function buildEdgePath(
  start: { x: number; y: number },
  end: { x: number; y: number },
  fromSide: "right" | "left" | "top" | "bottom",
  toSide: "left" | "right" | "top" | "bottom",
  labelT = 0.5,
): EdgePathGeometry {
  const gap = 3;
  const sx = fromSide === "right" ? start.x + gap : fromSide === "left" ? start.x - gap : start.x;
  const sy = fromSide === "bottom" ? start.y + gap : fromSide === "top" ? start.y - gap : start.y;
  const ex = toSide === "left" ? end.x - gap : toSide === "right" ? end.x + gap : end.x;
  const ey = toSide === "top" ? end.y - gap : toSide === "bottom" ? end.y + gap : end.y;

  const isVertical =
    (fromSide === "bottom" && toSide === "top") ||
    (fromSide === "top" && toSide === "bottom");
  const isHorizontalStraight = !isVertical && Math.abs(sy - ey) < 2;

  if (isVertical || isHorizontalStraight) {
    let labelX: number;
    let labelY: number;
    if (isHorizontalStraight && labelT === 0.5) {
      const shaftEnd = ex > sx ? ex - 7 : ex < sx ? ex + 7 : ex;
      labelX = (sx + shaftEnd) / 2;
      labelY = (sy + ey) / 2;
    } else {
      labelX = sx + (ex - sx) * labelT;
      labelY = sy + (ey - sy) * labelT;
    }
    return {
      d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} L ${ex.toFixed(1)} ${ey.toFixed(1)}`,
      labelX,
      labelY,
      sx,
      sy,
      ex,
      ey,
      c1x: sx,
      c2x: ex,
      isStraight: true,
      isHorizontalStraight,
    };
  }

  const dx = ex - sx;
  const c1x = sx + dx * 0.48;
  const c2x = sx + dx * 0.52;
  const d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${sy.toFixed(1)}, ${c2x.toFixed(1)} ${ey.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`;

  const t = labelT;
  const mt = 1 - t;
  const labelX =
    mt * mt * mt * sx +
    3 * mt * mt * t * c1x +
    3 * mt * t * t * c2x +
    t * t * t * ex;
  const labelY =
    mt * mt * mt * sy +
    3 * mt * mt * t * sy +
    3 * mt * t * t * ey +
    t * t * t * ey;

  return {
    d,
    labelX,
    labelY,
    sx,
    sy,
    ex,
    ey,
    c1x,
    c2x,
    isStraight: false,
    isHorizontalStraight: false,
  };
}

const EDGE_STYLE_KEYS = Object.keys(EDGE_PALETTES) as DiagramEdgeStyle[];

interface ArchitectureDiagramProps {
  spec: ArchitectureDiagramSpec;
}

export const ArchitectureDiagram = memo(function ArchitectureDiagram({
  spec,
}: ArchitectureDiagramProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "-");
  const titleId = `${uid}-title`;
  const descId = `${uid}-desc`;

  const nodeMap = useMemo(
    () => new Map(spec.nodes.map((n) => [n.id, n])),
    [spec.nodes],
  );
  const usedStyles = useMemo(
    () => Array.from(new Set(spec.edges.map((e) => e.style))),
    [spec.edges],
  );

  const resolvedEdges = useMemo(
    () =>
      spec.edges.flatMap((edge, idx) => {
        const fromNode = nodeMap.get(edge.from);
        const toNode = nodeMap.get(edge.to);
        if (!fromNode || !toNode) return [];

        const fromSide = edge.fromSide ?? "right";
        const toSide = edge.toSide ?? "left";
        const start = anchorPoint(fromNode, fromSide, edge.fromOffsetY ?? 0);
        const end = anchorPoint(toNode, toSide, edge.toOffsetY ?? 0);
        const palette = EDGE_PALETTES[edge.style];
        const geometry = buildEdgePath(
          start,
          end,
          fromSide,
          toSide,
          edge.labelT ?? 0.5,
        );
        const lx = geometry.labelX + (edge.labelOffsetX ?? 0);
        const ly = geometry.labelY + (edge.labelOffsetY ?? 0);
        const pillW = edge.label ? computePillWidth(edge.label) : 0;

        return [
          {
            key: `${edge.from}-${edge.to}-${idx}`,
            edge,
            palette,
            d: geometry.d,
            lx,
            ly,
            pillW,
          },
        ];
      }),
    [spec.edges, nodeMap],
  );

  return (
    <div className="rounded-lg bg-[var(--color-surface-tertiary)] border border-[var(--color-border-light)] p-2.5 animate-fade-in">
      <div className="relative">
        <div
          tabIndex={0}
          role="region"
          aria-label={`${spec.title} architecture diagram`}
          className="overflow-x-auto custom-scrollbar rounded focus-visible:outline-2 focus-visible:outline-[var(--color-accent)] focus-visible:outline-offset-1"
        >
          <svg
            viewBox={`0 0 ${spec.width} ${spec.height}`}
            className="w-full min-w-[520px] sm:min-w-0 lg:min-w-[520px] xl:min-w-0 h-auto block"
            role="img"
            aria-labelledby={titleId}
            aria-describedby={descId}
          >
          <title id={titleId}>{spec.title}</title>
          <desc id={descId}>{spec.description}</desc>

          <defs>
            {EDGE_STYLE_KEYS.map((style) => (
              <marker
                key={style}
                id={`${uid}-arrow-${style}`}
                markerUnits="userSpaceOnUse"
                viewBox="0 0 9 9"
                refX="7.5"
                refY="4.5"
                markerWidth="9"
                markerHeight="9"
                orient="auto-start-reverse"
              >
                <path
                  d="M 0 1 L 8 4.5 L 0 8 z"
                  fill={EDGE_PALETTES[style].stroke}
                  className={`arch-marker-${style}`}
                />
              </marker>
            ))}
          </defs>

          <g data-layer="edge-paths">
            {resolvedEdges.map(({ key, edge, palette, d }) => (
              <path
                key={key}
                d={d}
                fill="none"
                stroke={palette.stroke}
                className={`arch-edge-${edge.style}`}
                strokeWidth={1.85}
                strokeDasharray={palette.dashArray}
                strokeLinecap="round"
                markerEnd={`url(#${uid}-arrow-${edge.style})`}
              />
            ))}
          </g>

          <g data-layer="edge-labels">
            {resolvedEdges.map(({ key, edge, palette, lx, ly, pillW }) =>
              edge.label ? (
                <g key={`${key}-label`}>
                  <rect
                    x={lx - pillW / 2}
                    y={ly - 9.5}
                    width={pillW}
                    height={19}
                    rx={9.5}
                    fill={palette.pillBg}
                    stroke={palette.pillBorder}
                    className={`arch-pill-${edge.style}-box`}
                    strokeWidth={1.1}
                  />
                  <text
                    x={lx}
                    y={ly + 3.5}
                    textAnchor="middle"
                    fill={palette.pillText}
                    className={`arch-pill-${edge.style}-text`}
                    fontSize="10"
                    fontWeight="600"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {edge.label}
                  </text>
                </g>
              ) : null,
            )}
          </g>

          <g data-layer="nodes">
            {spec.nodes.map((node) => {
              const palette = NODE_PALETTES[node.tone];
              const isPill = node.tone === "client";
              const radius = isPill ? node.height / 2 : 10;
              const cx = node.x + node.width / 2;
              const textX = isPill ? cx : cx + 1.5;
              const hasSub = Boolean(node.sublabel);

              return (
                <g key={node.id}>
                  <rect
                    x={node.x}
                    y={node.y}
                    width={node.width}
                    height={node.height}
                    rx={radius}
                    fill={palette.fill}
                    stroke={palette.stroke}
                    className={`arch-node-${node.tone}-box`}
                    strokeWidth={1.75}
                  />
                  {!isPill && (
                    <rect
                      x={node.x + 4}
                      y={node.y + 8}
                      width={3}
                      height={Math.max(12, node.height - 16)}
                      rx={1.5}
                      fill={palette.accent}
                      className={`arch-node-${node.tone}-accent`}
                    />
                  )}
                  <text
                    x={textX}
                    y={hasSub ? node.y + node.height / 2 - 4 : node.y + node.height / 2 + 4}
                    textAnchor="middle"
                    fill={palette.label}
                    className={`arch-node-${node.tone}-label`}
                    fontSize="12"
                    fontWeight="700"
                    fontFamily="system-ui, -apple-system, Segoe UI, sans-serif"
                  >
                    {node.label}
                  </text>
                  {node.sublabel && (
                    <text
                      x={textX}
                      y={node.y + node.height / 2 + 12}
                      textAnchor="middle"
                      fill={palette.sublabel}
                      className={`arch-node-${node.tone}-sublabel`}
                      fontSize="10"
                      fontWeight="500"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {node.sublabel}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
          </svg>
        </div>
        <div
          aria-hidden="true"
          className="sm:hidden lg:block xl:hidden pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-[var(--color-surface-tertiary)] to-transparent rounded-r"
        />
      </div>

      {usedStyles.length > 1 && (
        <div className="mt-2 pt-1.5 border-t border-[var(--color-border-light)] flex items-center gap-3 flex-wrap text-[10px] text-[var(--color-text-secondary)]">
          {usedStyles.map((style) => {
            const p = EDGE_PALETTES[style];
            return (
              <span key={style} className="inline-flex items-center gap-1.5">
                <svg width="18" height="8" viewBox="0 0 18 8" aria-hidden="true">
                  <line
                    x1="1"
                    y1="4"
                    x2="17"
                    y2="4"
                    stroke={p.stroke}
                    className={`arch-edge-${style}`}
                    strokeWidth="2"
                    strokeDasharray={p.dashArray}
                    strokeLinecap="round"
                  />
                </svg>
                <span>{p.legendLabel}</span>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
});
