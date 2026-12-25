import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  LOCAL_PATTERNS,
  getPatternMetadata,
  runLocalSimulation,
} from "../engine/local-registry.ts";
import {
  FEATURED_EXPERIMENTS,
  PATTERN_CONTENT,
  getSignatureScenario,
} from "../data/pattern-content.ts";
import {
  ArchitectureDiagram,
  anchorPoint,
  buildEdgePath,
  computePillWidth,
  type EdgePathGeometry,
} from "../components/ArchitectureDiagram.tsx";
import { PatternIcon } from "../components/PatternIcons.tsx";
import { reduceEventsUpTo } from "../engine/playback.ts";
import { scenarioFromPreset } from "../engine/url-state.ts";

const ALL_PATTERN_NAMES = LOCAL_PATTERNS.map((p) => p.name);

function sampleEdgePoint(geom: EdgePathGeometry, t: number): { x: number; y: number } {
  if (geom.isStraight) {
    return {
      x: geom.sx + (geom.ex - geom.sx) * t,
      y: geom.sy + (geom.ey - geom.sy) * t,
    };
  }
  const mt = 1 - t;
  return {
    x:
      mt * mt * mt * geom.sx +
      3 * mt * mt * t * geom.c1x +
      3 * mt * t * t * geom.c2x +
      t * t * t * geom.ex,
    y:
      mt * mt * mt * geom.sy +
      3 * mt * mt * t * geom.sy +
      3 * mt * t * t * geom.ey +
      t * t * t * geom.ey,
  };
}

describe("pattern-content parity", () => {
  it.each(ALL_PATTERN_NAMES)(
    "provides complete educational, matrix, and guided-experiment metadata for %s",
    (patternName) => {
      const allNames = new Set(ALL_PATTERN_NAMES);
      const metadata = getPatternMetadata(patternName)!;
      const content = PATTERN_CONTENT[patternName];
      expect(content, `Missing PATTERN_CONTENT for "${patternName}"`).toBeDefined();
      if (!content) return;

      expect(content.displayName).toBe(metadata.displayName);
      expect(["resilience", "traffic-messaging", "data-transactions"]).toContain(
        content.category,
      );
      expect(content.failureIsolationRole.length).toBeGreaterThan(10);
      expect(content.consistencyLatencyTradeoff.length).toBeGreaterThan(10);
      expect(content.productionUseCases.length).toBeGreaterThanOrEqual(2);
      expect(content.keyFailureModesSummary.length).toBeGreaterThan(10);
      expect(["Low", "Medium", "High"]).toContain(content.complexity);
      expect(content.pairsWellWith.length).toBeGreaterThanOrEqual(2);

      for (const pairedSlug of content.pairsWellWith) {
        expect(allNames.has(pairedSlug)).toBe(true);
        expect(pairedSlug).not.toBe(patternName);
      }

      const signature = getSignatureScenario(patternName);
      expect(signature?.id).toBe(content.signatureScenarioId);

      expect(content.productionFailureModes.length).toBeGreaterThanOrEqual(2);
      expect(content.keyMetrics.length).toBeGreaterThanOrEqual(2);
      expect(content.suggestedScenarios.length).toBeGreaterThanOrEqual(2);

      const seenIds = new Set<string>();
      for (const scenario of content.suggestedScenarios) {
        expect(scenario.id).toMatch(/^[a-z0-9-]+$/);
        expect(seenIds.has(scenario.id)).toBe(false);
        seenIds.add(scenario.id);
        expect(scenario.hypothesis.length).toBeGreaterThan(10);
        expect(scenario.watchFor.length).toBeGreaterThanOrEqual(2);
        expect(scenario.takeaway.length).toBeGreaterThan(10);
      }

      // Documented node names must strictly match metadata nodes
      expect(content.nodes.map((n) => n.name)).toEqual(metadata.nodes.map((n) => n.id));
    },
  );

  it("exposes all 4 named flagship featured experiments", () => {
    expect(FEATURED_EXPERIMENTS).toHaveLength(4);
    expect(FEATURED_EXPERIMENTS.map((f) => f.scenario.id)).toEqual([
      "cascade-vs-circuit-breaker",
      "traffic-burst-throttling",
      "saga-rollback-partition",
      "bulkhead-noisy-neighbor",
    ]);
    for (const item of FEATURED_EXPERIMENTS) {
      expect(item.scenario.featured).toBe(true);
    }
  });

  it.each(ALL_PATTERN_NAMES)(
    "validates pure-SVG architectureDiagram bounds, edges, and zero node overlaps for %s",
    (patternName) => {
      const spec = PATTERN_CONTENT[patternName]!.architectureDiagram;
      expect(spec.width).toBeGreaterThan(0);
      expect(spec.height).toBeGreaterThan(0);
      expect(spec.nodes.length).toBeGreaterThanOrEqual(3);
      expect(spec.edges.length).toBeGreaterThanOrEqual(2);

      const nodeIds = new Set<string>();
      for (const node of spec.nodes) {
        expect(nodeIds.has(node.id)).toBe(false);
        nodeIds.add(node.id);
        expect(node.x).toBeGreaterThanOrEqual(0);
        expect(node.y).toBeGreaterThanOrEqual(0);
        expect(node.x + node.width).toBeLessThanOrEqual(spec.width);
        expect(node.y + node.height).toBeLessThanOrEqual(spec.height);
      }

      for (let i = 0; i < spec.nodes.length; i++) {
        const a = spec.nodes[i]!;
        for (let j = i + 1; j < spec.nodes.length; j++) {
          const b = spec.nodes[j]!;
          const overlapsX = a.x < b.x + b.width && a.x + a.width > b.x;
          const overlapsY = a.y < b.y + b.height && a.y + a.height > b.y;
          expect(
            overlapsX && overlapsY,
            `Diagram nodes "${a.id}" and "${b.id}" overlap in ${patternName}`,
          ).toBe(false);
        }
      }

      for (const edge of spec.edges) {
        expect(nodeIds.has(edge.from)).toBe(true);
        expect(nodeIds.has(edge.to)).toBe(true);
      }

      const leftMargin = Math.min(...spec.nodes.map((n) => n.x));
      const rightMargin = spec.width - Math.max(...spec.nodes.map((n) => n.x + n.width));
      const topMargin = Math.min(...spec.nodes.map((n) => n.y));
      const bottomMargin = spec.height - Math.max(...spec.nodes.map((n) => n.y + n.height));
      expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(1);
      expect(Math.abs(topMargin - bottomMargin)).toBeLessThanOrEqual(1);

      const nodeMap = new Map(spec.nodes.map((n) => [n.id, n]));
      const resolved = spec.edges.map((edge, idx) => {
        const fromNode = nodeMap.get(edge.from)!;
        const toNode = nodeMap.get(edge.to)!;
        const fromSide = edge.fromSide ?? "right";
        const toSide = edge.toSide ?? "left";
        const start = anchorPoint(fromNode, fromSide, edge.fromOffsetY ?? 0);
        const end = anchorPoint(toNode, toSide, edge.toOffsetY ?? 0);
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
        return {
          idx,
          edge,
          geometry,
          pill: edge.label
            ? {
                left: lx - pillW / 2,
                right: lx + pillW / 2,
                top: ly - 9.5,
                bottom: ly + 9.5,
              }
            : null,
        };
      });

      for (const item of resolved) {
        if (!item.pill) continue;

        expect(item.pill.left).toBeGreaterThanOrEqual(0);
        expect(item.pill.right).toBeLessThanOrEqual(spec.width);
        expect(item.pill.top).toBeGreaterThanOrEqual(0);
        expect(item.pill.bottom).toBeLessThanOrEqual(spec.height);

        if (item.geometry.isHorizontalStraight && item.geometry.ex > item.geometry.sx) {
          expect(
            item.pill.left,
            `Pill "${item.edge.label}" touches source anchor in ${patternName}`,
          ).toBeGreaterThanOrEqual(item.geometry.sx);
          expect(
            item.pill.right,
            `Pill "${item.edge.label}" crowds arrowhead in ${patternName}`,
          ).toBeLessThanOrEqual(item.geometry.ex - 7);
        }

        for (const node of spec.nodes) {
          const overlapsX = item.pill.left < node.x + node.width && item.pill.right > node.x;
          const overlapsY = item.pill.top < node.y + node.height && item.pill.bottom > node.y;
          expect(
            overlapsX && overlapsY,
            `Pill "${item.edge.label}" overlaps node "${node.id}" in ${patternName}`,
          ).toBe(false);
        }
      }

      for (let i = 0; i < resolved.length; i++) {
        const a = resolved[i]!;
        if (!a.pill) continue;
        for (let j = i + 1; j < resolved.length; j++) {
          const b = resolved[j]!;
          if (!b.pill) continue;
          const overlapsX = a.pill.left < b.pill.right && a.pill.right > b.pill.left;
          const overlapsY = a.pill.top < b.pill.bottom && a.pill.bottom > b.pill.top;
          expect(
            overlapsX && overlapsY,
            `Pills "${a.edge.label}" and "${b.edge.label}" overlap in ${patternName}`,
          ).toBe(false);
        }
      }

      for (const curveItem of resolved) {
        for (const pillItem of resolved) {
          if (curveItem.idx === pillItem.idx || !pillItem.pill) continue;
          const p = pillItem.pill;
          for (let s = 0; s <= 60; s++) {
            const pt = sampleEdgePoint(curveItem.geometry, s / 60);
            const inside =
              pt.x >= p.left && pt.x <= p.right && pt.y >= p.top && pt.y <= p.bottom;
            expect(
              inside,
              `Edge ${curveItem.edge.from}->${curveItem.edge.to} intersects pill "${pillItem.edge.label}" in ${patternName}`,
            ).toBe(false);
          }
        }
      }
    },
  );

  it.each(ALL_PATTERN_NAMES)(
    "renders two-layer edge z-order, accessible title/desc, and PatternIcon SVG for %s",
    (patternName) => {
      const spec = PATTERN_CONTENT[patternName]!.architectureDiagram;
      const diagramMarkup = renderToStaticMarkup(
        createElement(ArchitectureDiagram, { spec }),
      );

      const pathsLayerIdx = diagramMarkup.indexOf('data-layer="edge-paths"');
      const labelsLayerIdx = diagramMarkup.indexOf('data-layer="edge-labels"');
      expect(pathsLayerIdx).toBeGreaterThan(-1);
      expect(labelsLayerIdx).toBeGreaterThan(pathsLayerIdx);
      expect(diagramMarkup).toContain("<title");
      expect(diagramMarkup).toContain("<desc");
      expect(diagramMarkup).toContain('markerUnits="userSpaceOnUse"');
      expect(diagramMarkup).toContain("overflow-x-auto");

      const iconMarkup = renderToStaticMarkup(
        createElement(PatternIcon, { name: patternName }),
      );
      expect(iconMarkup).toContain("<svg");
      expect(iconMarkup).toContain('aria-hidden="true"');
      expect(iconMarkup).toContain('stroke-width="2"');
    },
  );

  it("aligns circuit-breaker client, breaker, and probe onto exact y=122 horizontal center", () => {
    const spec = PATTERN_CONTENT["circuit-breaker"]!.architectureDiagram;
    const byId = new Map(spec.nodes.map((n) => [n.id, n]));
    const centerY = (id: string) => {
      const n = byId.get(id)!;
      return n.y + n.height / 2;
    };
    expect(centerY("client")).toBe(122);
    expect(centerY("breaker")).toBe(122);
    expect(centerY("probe")).toBe(122);

    const probePath = buildEdgePath(
      anchorPoint(byId.get("breaker")!, "right"),
      anchorPoint(byId.get("probe")!, "left"),
      "right",
      "left",
    );
    expect(probePath.isHorizontalStraight).toBe(true);
  });

  it("returns empty markup from PatternIcon for an unknown pattern slug", () => {
    const unknownMarkup = renderToStaticMarkup(
      createElement(PatternIcon, { name: "nonexistent-pattern" }),
    );
    expect(unknownMarkup).toBe("");
  });

  it.each(ALL_PATTERN_NAMES)(
    "validates preset targets, partitions, params, and deterministic replay for %s",
    async (patternName) => {
      const metadata = getPatternMetadata(patternName)!;
      const content = PATTERN_CONTENT[patternName]!;
      const nodeIds = new Set(metadata.nodes.map((n) => n.id));
      const paramMap = new Map(metadata.params.map((p) => [p.key, p]));

      for (const scenario of content.suggestedScenarios) {
        if (scenario.failureInjection?.nodeFailures) {
          for (const nodeId of Object.keys(scenario.failureInjection.nodeFailures)) {
            expect(nodeIds.has(nodeId)).toBe(true);
          }
        }
        if (scenario.failureInjection?.networkLatency) {
          for (const nodeId of Object.keys(scenario.failureInjection.networkLatency)) {
            expect(nodeIds.has(nodeId)).toBe(true);
          }
        }
        if (scenario.failureInjection?.partitions) {
          for (const pair of scenario.failureInjection.partitions) {
            expect(pair).toHaveLength(2);
            expect(nodeIds.has(pair[0]!)).toBe(true);
            expect(nodeIds.has(pair[1]!)).toBe(true);
          }
        }
        if (scenario.patternParams) {
          for (const [paramKey, paramValue] of Object.entries(scenario.patternParams)) {
            const def = paramMap.get(paramKey);
            expect(def).toBeDefined();
            if (def?.type === "select") {
              expect((def.options ?? []).map((o) => o.value)).toContain(String(paramValue));
            }
            if (def?.type === "number" && typeof paramValue === "number") {
              if (def.min !== undefined) expect(paramValue).toBeGreaterThanOrEqual(def.min);
              if (def.max !== undefined) expect(paramValue).toBeLessThanOrEqual(def.max);
            }
          }
        }

        const cfg = scenarioFromPreset(scenario, metadata);
        const run1 = await runLocalSimulation(patternName, cfg);
        const run2 = await runLocalSimulation(patternName, cfg);
        expect(run1.metrics.totalRequests).toBe(scenario.requestCount);
        expect(run1.events[run1.events.length - 1]?.type).toBe("done");
        expect(run1.metrics).toEqual(run2.metrics);
        expect(run1.events).toEqual(run2.events);
      }
    },
  );
});

describe("signature guided experiment behavioral assertions", () => {
  it("Cascade Failure vs Circuit Breaker trips OPEN and fast-fails majority of calls", async () => {
    const meta = getPatternMetadata("circuit-breaker");
    const preset = getSignatureScenario("circuit-breaker")!;
    const out = await runLocalSimulation("circuit-breaker", scenarioFromPreset(preset, meta));
    const final = reduceEventsUpTo(out.events, out.events.length, meta);

    expect(final.customMetrics["fast_fail_count"]?.value).toBeGreaterThan(0);
    expect(final.customMetrics["fast_fail_ratio"]?.value).toBeGreaterThan(0.5);
    expect(final.nodes.find((n) => n.id === "breaker")?.statusLabel).toBe("OPEN");
  });

  it("Traffic Burst Throttling admits initial burst and rejects overflow cleanly", async () => {
    const meta = getPatternMetadata("rate-limiter");
    const preset = getSignatureScenario("rate-limiter")!;
    const out = await runLocalSimulation("rate-limiter", scenarioFromPreset(preset, meta));
    const final = reduceEventsUpTo(out.events, out.events.length, meta);

    expect(final.customMetrics["total_accepted"]?.value).toBeGreaterThan(0);
    expect(final.customMetrics["total_rejected"]?.value).toBeGreaterThan(0);
  });

  it("Saga Rollback Under Partition rolls back every partitioned transaction with zero compensation failures", async () => {
    const meta = getPatternMetadata("saga");
    const preset = getSignatureScenario("saga")!;
    const out = await runLocalSimulation("saga", scenarioFromPreset(preset, meta));
    const final = reduceEventsUpTo(out.events, out.events.length, meta);

    expect(final.customMetrics["rollback_count"]?.value).toBe(preset.requestCount);
    expect(final.customMetrics["rollback_rate"]?.value).toBe(1);
    expect(final.customMetrics["compensation_failures"]?.value).toBe(0);
  });

  it("Bulkhead Noisy Neighbor sheds excess in Pool A while Pools B & C stay 100% healthy", async () => {
    const meta = getPatternMetadata("bulkhead");
    const preset = getSignatureScenario("bulkhead")!;
    const out = await runLocalSimulation("bulkhead", scenarioFromPreset(preset, meta));
    const final = reduceEventsUpTo(out.events, out.events.length, meta);

    expect(final.customMetrics["pool-a_rejected"]?.value).toBeGreaterThan(0);
    expect(final.customMetrics["pool-b_rejected"]?.value).toBe(0);
    expect(final.customMetrics["pool-c_rejected"]?.value).toBe(0);
    expect(final.customMetrics["pool-b_accepted"]?.value).toBeGreaterThan(0);
    expect(final.customMetrics["pool-c_accepted"]?.value).toBeGreaterThan(0);
  });

  it("CQRS Async Projection Lag exposes measurable stale reads", async () => {
    const meta = getPatternMetadata("cqrs");
    const preset = getSignatureScenario("cqrs")!;
    const out = await runLocalSimulation("cqrs", scenarioFromPreset(preset, meta));
    const final = reduceEventsUpTo(out.events, out.events.length, meta);

    expect(final.customMetrics["stale_reads"]?.value).toBeGreaterThan(0);
    expect(final.customMetrics["stale_read_ratio"]?.value).toBeGreaterThan(0);
  });

  it("Load Balancer Backend-3 Outage ejects failed replica while healthy peers absorb workload", async () => {
    const meta = getPatternMetadata("load-balancer");
    const preset = getSignatureScenario("load-balancer")!;
    const out = await runLocalSimulation("load-balancer", scenarioFromPreset(preset, meta));
    const final = reduceEventsUpTo(out.events, out.events.length, meta);

    expect(final.customMetrics["healthy_backends"]?.value).toBeLessThan(4);
    expect(out.metrics.successCount).toBeGreaterThan(out.metrics.errorCount);
  });

  it("Pub/Sub Topic Fan-Out Broadcast delivers every event to all 3 subscribers with zero failures", async () => {
    const meta = getPatternMetadata("pub-sub");
    const preset = getSignatureScenario("pub-sub")!;
    const out = await runLocalSimulation("pub-sub", scenarioFromPreset(preset, meta));
    const final = reduceEventsUpTo(out.events, out.events.length, meta);

    expect(final.customMetrics["total_deliveries"]?.value).toBe(18);
    expect(final.customMetrics["failed_deliveries"]?.value).toBe(0);
  });
});
