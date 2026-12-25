import type { PatternGuideContent } from "./pattern-types.ts";
import { sagaGuide } from "./guides/saga.ts";

const GUIDE_CACHE = new Map<string, PatternGuideContent>([
  ["saga", sagaGuide],
]);

const IN_FLIGHT = new Map<string, Promise<PatternGuideContent | undefined>>();

const GUIDE_LOADERS: Record<string, () => Promise<PatternGuideContent>> = {
  saga: () => Promise.resolve(sagaGuide),
  cqrs: () => import("./guides/cqrs.ts").then((m) => m.cqrsGuide),
  "load-balancer": () =>
    import("./guides/load-balancer.ts").then((m) => m.loadBalancerGuide),
  "pub-sub": () => import("./guides/pub-sub.ts").then((m) => m.pubSubGuide),
  "circuit-breaker": () =>
    import("./guides/circuit-breaker.ts").then((m) => m.circuitBreakerGuide),
  bulkhead: () => import("./guides/bulkhead.ts").then((m) => m.bulkheadGuide),
  "rate-limiter": () =>
    import("./guides/rate-limiter.ts").then((m) => m.rateLimiterGuide),
};

/** Return the synchronously cached guide if already loaded (always warm for `"saga"`). */
export function getCachedPatternGuide(
  patternName: string,
): PatternGuideContent | undefined {
  return GUIDE_CACHE.get(patternName);
}

/** Lazily load and cache a pattern's architectural guide content. */
export async function loadPatternGuide(
  patternName: string,
): Promise<PatternGuideContent | undefined> {
  const cached = GUIDE_CACHE.get(patternName);
  if (cached) return cached;

  const existing = IN_FLIGHT.get(patternName);
  if (existing) return existing;

  const loader = Object.hasOwn(GUIDE_LOADERS, patternName)
    ? GUIDE_LOADERS[patternName]
    : undefined;
  if (!loader) return undefined;

  const pending = loader()
    .then((guide) => {
      GUIDE_CACHE.set(patternName, guide);
      IN_FLIGHT.delete(patternName);
      return guide;
    })
    .catch((err: unknown) => {
      IN_FLIGHT.delete(patternName);
      throw err;
    });

  IN_FLIGHT.set(patternName, pending);
  return pending;
}
