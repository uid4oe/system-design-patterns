import type { Request, Response, NextFunction, RequestHandler } from "express";

interface TokenBucket {
  tokens: number;
  lastRefill: number;
  lastSeen: number;
}

export interface RateLimiterOptions {
  maxTokens?: number;
  refillIntervalMs?: number;
  maxBuckets?: number;
  idleTtlMs?: number;
  trustProxy?: boolean;
  now?: () => number;
}

const DEFAULT_MAX_TOKENS = 20;
const DEFAULT_REFILL_INTERVAL_MS = 60_000;
const DEFAULT_MAX_BUCKETS = 5_000;
const MAX_CLIENT_KEY_LENGTH = 64;

function capClientKey(key: string): string {
  return key.length > MAX_CLIENT_KEY_LENGTH
    ? key.slice(0, MAX_CLIENT_KEY_LENGTH)
    : key;
}

function readFirstHeaderValue(value: string | string[] | undefined): string | undefined {
  if (typeof value === "string") {
    const first = value.split(",")[0]?.trim();
    return first && first.length > 0 ? first : undefined;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry !== "string") continue;
      const first = entry.split(",")[0]?.trim();
      if (first && first.length > 0) {
        return first;
      }
    }
  }
  return undefined;
}

/**
 * Safely extract a client identifier from the socket address, or from
 * trusted proxy headers (`X-Real-IP`, then `X-Forwarded-For`) when enabled.
 */
export function extractClientKey(req: Request, trustProxy = false): string {
  if (trustProxy) {
    const forwarded =
      readFirstHeaderValue(req.headers["x-real-ip"]) ??
      readFirstHeaderValue(req.headers["x-forwarded-for"]);
    if (forwarded) {
      return capClientKey(forwarded);
    }
  }
  return capClientKey(req.socket?.remoteAddress ?? "unknown");
}

/**
 * Create a bounded token-bucket rate limiter middleware with idle eviction
 * and sub-token fractional refill preservation.
 */
export function createRateLimiter(options: RateLimiterOptions = {}): RequestHandler {
  const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
  const refillIntervalMs = options.refillIntervalMs ?? DEFAULT_REFILL_INTERVAL_MS;
  const maxBuckets = options.maxBuckets ?? DEFAULT_MAX_BUCKETS;
  const idleTtlMs = options.idleTtlMs ?? refillIntervalMs * 2;
  const configuredTrustProxy = options.trustProxy;
  const getNow = options.now ?? (() => Date.now());

  const buckets = new Map<string, TokenBucket>();
  let lastSweepAt = getNow();

  const evictStale = (currentTime: number): void => {
    for (const [key, bucket] of buckets.entries()) {
      if (currentTime - bucket.lastSeen > idleTtlMs) {
        buckets.delete(key);
      }
    }
    lastSweepAt = currentTime;
  };

  return function rateLimitMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    const trustProxy =
      configuredTrustProxy ?? process.env["TRUST_PROXY"] === "true";
    const key = extractClientKey(req, trustProxy);
    const now = getNow();

    if (now - lastSweepAt >= refillIntervalMs || buckets.size >= maxBuckets) {
      evictStale(now);
    }

    let bucket = buckets.get(key);
    if (bucket) {
      // Refresh LRU ordering so active clients stay at the back of the map.
      buckets.delete(key);
      buckets.set(key, bucket);
    } else {
      while (buckets.size >= maxBuckets) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey === undefined) break;
        buckets.delete(oldestKey);
      }
      bucket = { tokens: maxTokens, lastRefill: now, lastSeen: now };
      buckets.set(key, bucket);
    }

    bucket.lastSeen = now;

    const elapsed = Math.max(0, now - bucket.lastRefill);
    const refill = Math.floor((elapsed * maxTokens) / refillIntervalMs);
    if (refill > 0) {
      const nextTokens = bucket.tokens + refill;
      if (nextTokens >= maxTokens) {
        bucket.tokens = maxTokens;
        bucket.lastRefill = now;
      } else {
        bucket.tokens = nextTokens;
        bucket.lastRefill += (refill * refillIntervalMs) / maxTokens;
      }
    }

    if (bucket.tokens <= 0) {
      res.status(429).json({ error: "Rate limit exceeded" });
      return;
    }

    bucket.tokens--;
    next();
  };
}
