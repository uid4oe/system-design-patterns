import { BaseNode } from "@system-design-patterns/core";
import type {
  NodeResult,
  SimulationClock,
  SimulationEmitter,
  SimulationRequest,
} from "@system-design-patterns/core";
import type { LBBackendNode } from "./backend.js";

export type LBAlgorithm = "round-robin" | "least-connections" | "consistent-hash";

interface LoadBalancerConfig {
  name: string;
  algorithm: LBAlgorithm;
  backends: LBBackendNode[];
  /** Consecutive failures before marking a backend unhealthy. Default 3. */
  failureThreshold?: number;
  /** Virtual time before probing an unhealthy backend for recovery. Default 4000ms. */
  recoveryCooldownMs?: number;
}

interface HashRingEntry {
  hash: number;
  backend: LBBackendNode;
}

const VIRTUAL_NODES_PER_BACKEND = 100;

function hash32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  // Murmur3 fmix32 avalanche ensures sequential keys spread uniformly on the 32-bit ring.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/**
 * Load balancer distributing requests across backends via round-robin,
 * least-connections, or a virtual-node consistent hash ring. Tracks
 * per-backend failures, excludes unhealthy instances, and probes them
 * for recovery after the configured cooldown.
 */
export class LoadBalancerNode extends BaseNode {
  private readonly backends: LBBackendNode[];
  private readonly algorithm: LBAlgorithm;
  private readonly failureThreshold: number;
  private readonly recoveryCooldownMs: number;
  private readonly hashRing: HashRingEntry[];
  private rrIndex = 0;
  private readonly requestCounts = new Map<string, number>();
  private readonly consecutiveFailures = new Map<string, number>();
  private readonly unhealthySince = new Map<string, number>();
  private readonly probingBackends = new Set<string>();

  constructor(config: LoadBalancerConfig, seed = 0, clock?: SimulationClock, realTime = false) {
    super(
      { name: config.name, role: "load-balancer", initialState: "active", latencyMs: 10 },
      seed,
      clock,
      realTime,
    );
    this.backends = config.backends;
    this.algorithm = config.algorithm;
    this.failureThreshold = config.failureThreshold ?? 3;
    this.recoveryCooldownMs = config.recoveryCooldownMs ?? 4000;
    this.hashRing = buildHashRing(config.backends);
  }

  protected async process(
    request: SimulationRequest,
    emitter: SimulationEmitter,
  ): Promise<NodeResult> {
    const selection = this.selectTarget(request);

    if (!selection) {
      emitter.emit({
        type: "error",
        node: this.name,
        message: "no healthy backends available",
        recoverable: this.backends.length > 0,
      });
      return {
        output: "no-backend",
        durationMs: 0,
        success: false,
        metrics: this.getMetrics(),
      };
    }

    const { backend: target, isProbe } = selection;

    emitter.emit({
      type: "processing",
      node: this.name,
      requestId: request.id,
      detail: isProbe
        ? `probing unhealthy ${target.name} for recovery`
        : `routing to ${target.name} via ${this.algorithm}`,
    });

    const count = (this.requestCounts.get(target.name) ?? 0) + 1;
    this.requestCounts.set(target.name, count);

    let result: NodeResult;
    try {
      if (this.isPartitionedFrom(target.name)) {
        emitter.emit({
          type: "error",
          node: this.name,
          message: `network partition between ${this.name} and ${target.name}`,
          recoverable: true,
        });
        result = {
          output: "partitioned",
          durationMs: 0,
          success: false,
          metrics: this.getMetrics(),
        };
      } else {
        emitter.emit({
          type: "request_flow",
          from: this.name,
          to: target.name,
          requestId: request.id,
          label: isProbe ? "health-probe" : this.algorithm,
        });
        result = await target.run(request, emitter);
      }
    } finally {
      if (isProbe) {
        this.probingBackends.delete(target.name);
      }
    }

    if (result.success) {
      if (isProbe && this.unhealthySince.has(target.name)) {
        this.consecutiveFailures.set(target.name, 0);
        this.unhealthySince.delete(target.name);
        target.transitionState(
          "healthy",
          "health probe succeeded — restored to rotation",
          emitter,
        );
        const healthyCount = this.backends.length - this.unhealthySince.size;
        emitter.emit({
          type: "metric",
          name: "healthy_backends",
          value: healthyCount,
          unit: "count",
          node: this.name,
        });
        emitter.emit({
          type: "processing",
          node: this.name,
          requestId: request.id,
          detail: `${target.name} recovered — ${healthyCount} backends healthy`,
        });
      } else if (!this.unhealthySince.has(target.name)) {
        this.consecutiveFailures.set(target.name, 0);
      }
    } else if (isProbe) {
      if (this.unhealthySince.has(target.name)) {
        this.unhealthySince.set(target.name, this.clock.now());
      }
    } else if (!this.unhealthySince.has(target.name)) {
      const fails = (this.consecutiveFailures.get(target.name) ?? 0) + 1;
      this.consecutiveFailures.set(target.name, fails);

      if (fails >= this.failureThreshold) {
        this.unhealthySince.set(target.name, this.clock.now());
        target.transitionState(
          "failed",
          `${fails} consecutive failures — removed from rotation`,
          emitter,
        );
        const healthyCount = this.backends.length - this.unhealthySince.size;
        emitter.emit({
          type: "metric",
          name: "healthy_backends",
          value: healthyCount,
          unit: "count",
          node: this.name,
        });
        emitter.emit({
          type: "processing",
          node: this.name,
          requestId: request.id,
          detail: `${target.name} removed — ${healthyCount} backends remaining`,
        });
      }
    }

    return result;
  }

  private selectTarget(
    request: SimulationRequest,
  ): { backend: LBBackendNode; isProbe: boolean } | undefined {
    const now = this.clock.now();
    for (const backend of this.backends) {
      const failedAt = this.unhealthySince.get(backend.name);
      if (
        failedAt !== undefined &&
        !this.probingBackends.has(backend.name) &&
        now - failedAt >= this.recoveryCooldownMs
      ) {
        this.probingBackends.add(backend.name);
        return { backend, isProbe: true };
      }
    }

    const healthy = this.backends.filter((b) => !this.unhealthySince.has(b.name));
    if (healthy.length === 0) return undefined;

    switch (this.algorithm) {
      case "round-robin": {
        const idx = this.rrIndex % healthy.length;
        this.rrIndex++;
        const selected = healthy[idx];
        return selected ? { backend: selected, isProbe: false } : undefined;
      }
      case "least-connections": {
        const start = this.rrIndex % healthy.length;
        this.rrIndex++;
        let best = healthy[start];
        let bestActive = best ? best.getActiveRequests() : Infinity;
        for (let offset = 1; offset < healthy.length; offset++) {
          const candidate = healthy[(start + offset) % healthy.length];
          if (!candidate) continue;
          const active = candidate.getActiveRequests();
          if (active < bestActive) {
            best = candidate;
            bestActive = active;
          }
        }
        return best ? { backend: best, isProbe: false } : undefined;
      }
      case "consistent-hash": {
        const rawHashKey = request.metadata?.["hashKey"];
        const key = typeof rawHashKey === "string" ? rawHashKey : request.id;
        const selected = this.selectFromHashRing(key);
        return selected ? { backend: selected, isProbe: false } : undefined;
      }
    }
  }

  private selectFromHashRing(key: string): LBBackendNode | undefined {
    if (this.hashRing.length === 0) return undefined;
    const targetHash = hash32(key);

    let lo = 0;
    let hi = this.hashRing.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const entry = this.hashRing[mid];
      if (entry && entry.hash < targetHash) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }

    const start = lo === this.hashRing.length ? 0 : lo;
    for (let offset = 0; offset < this.hashRing.length; offset++) {
      const entry = this.hashRing[(start + offset) % this.hashRing.length];
      if (entry && !this.unhealthySince.has(entry.backend.name)) {
        return entry.backend;
      }
    }
    return undefined;
  }

  getRequestCounts(): Map<string, number> {
    return new Map(this.requestCounts);
  }

  getUnhealthyBackends(): Set<string> {
    return new Set(this.unhealthySince.keys());
  }
}

function buildHashRing(backends: LBBackendNode[]): HashRingEntry[] {
  const ring: HashRingEntry[] = [];
  for (const backend of backends) {
    for (let v = 0; v < VIRTUAL_NODES_PER_BACKEND; v++) {
      ring.push({
        hash: hash32(`${backend.name}#vn-${v}`),
        backend,
      });
    }
  }
  ring.sort((a, b) => a.hash - b.hash || a.backend.name.localeCompare(b.backend.name));
  return ring;
}
