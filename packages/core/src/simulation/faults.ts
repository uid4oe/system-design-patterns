import type { BaseNode } from "../node/base-node.js";
import type { PatternParamValue, ScenarioConfig } from "./types.js";

/**
 * Apply scenario failure injection (node failure rates, network latency
 * overrides, and bidirectional network partitions) uniformly to all nodes.
 */
export function applyFaultInjection(
  nodes: readonly BaseNode[],
  scenario: ScenarioConfig,
): void {
  const injection = scenario.failureInjection;
  if (!injection) return;

  const nodeMap = new Map(nodes.map((node) => [node.name, node]));

  if (injection.nodeFailures) {
    for (const [nodeName, rate] of Object.entries(injection.nodeFailures)) {
      const node = nodeMap.get(nodeName);
      if (node && typeof rate === "number" && Number.isFinite(rate)) {
        node.setFailureRate(rate);
      }
    }
  }

  if (injection.networkLatency) {
    for (const [nodeName, ms] of Object.entries(injection.networkLatency)) {
      const node = nodeMap.get(nodeName);
      if (node && typeof ms === "number" && Number.isFinite(ms)) {
        node.setLatencyMs(ms);
      }
    }
  }

  if (injection.partitions && injection.partitions.length > 0) {
    const peerSets = new Map<string, Set<string>>();
    for (const pair of injection.partitions) {
      if (pair.length < 2) continue;
      const known = Array.from(
        new Set(pair.filter((id): id is string => Boolean(id) && nodeMap.has(id))),
      );
      if (known.length < 2) continue;
      for (let i = 0; i < known.length; i++) {
        const a = known[i]!;
        let setA = peerSets.get(a);
        if (!setA) {
          setA = new Set();
          peerSets.set(a, setA);
        }
        for (let j = i + 1; j < known.length; j++) {
          const b = known[j]!;
          let setB = peerSets.get(b);
          if (!setB) {
            setB = new Set();
            peerSets.set(b, setB);
          }
          setA.add(b);
          setB.add(a);
        }
      }
    }
    for (const [nodeName, peers] of peerSets.entries()) {
      nodeMap.get(nodeName)?.setPartitionedPeers(peers);
    }
  }
}

/** Read and clamp a numeric pattern parameter with a safe fallback. */
export function readNumberParam(
  params: Record<string, PatternParamValue> | undefined,
  key: string,
  fallback: number,
  min?: number,
  max?: number,
): number {
  const raw = params && Object.hasOwn(params, key) ? params[key] : undefined;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  let value = raw;
  if (min !== undefined && value < min) value = min;
  if (max !== undefined && value > max) value = max;
  return value;
}

/** Read an enum-like string pattern parameter from an explicit allowlist. */
export function readStringParam<T extends string>(
  params: Record<string, PatternParamValue> | undefined,
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const raw = params && Object.hasOwn(params, key) ? params[key] : undefined;
  if (typeof raw === "string" && (allowed as readonly string[]).includes(raw)) {
    return raw as T;
  }
  return fallback;
}

/** Read a boolean pattern parameter with a safe fallback. */
export function readBooleanParam(
  params: Record<string, PatternParamValue> | undefined,
  key: string,
  fallback: boolean,
): boolean {
  const raw = params && Object.hasOwn(params, key) ? params[key] : undefined;
  return typeof raw === "boolean" ? raw : fallback;
}
