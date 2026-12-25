import type { PatternParamValue, ScenarioConfig } from "./types.js";

/** Minimum allowed arrival rate so `1000 / requestsPerSecond` stays finite and bounded. */
export const MIN_REQUESTS_PER_SECOND = 0.1;

const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_RECORD_ENTRIES = 64;
const MAX_PARTITIONS = 64;
const MAX_PARTITION_NODE_ID_LENGTH = 64;
const MAX_STRING_KEY_LENGTH = 128;
const MAX_PARAM_STRING_LENGTH = 128;

export interface ScenarioBounds {
  maxRequestCount?: number;
  minRequestsPerSecond?: number;
  maxRequestsPerSecond?: number;
  maxConcurrency?: number;
  maxNetworkLatencyMs?: number;
}

export type ScenarioValidationResult =
  | { ok: true; value: ScenarioConfig }
  | { ok: false; error: string };

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateRecordKey(key: string, fieldName: string): string | null {
  if (FORBIDDEN_OBJECT_KEYS.has(key)) {
    return `Invalid ${fieldName}: forbidden key "${key}"`;
  }
  if (key.trim().length === 0 || key.length > MAX_STRING_KEY_LENGTH) {
    return `Invalid ${fieldName}: keys must be non-empty strings <= ${MAX_STRING_KEY_LENGTH} characters`;
  }
  return null;
}

function validateFailureInjection(
  raw: unknown,
  maxNetworkLatencyMs?: number,
):
  | { ok: true; value: NonNullable<ScenarioConfig["failureInjection"]> }
  | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "Invalid failureInjection: must be an object" };
  }

  const out: NonNullable<ScenarioConfig["failureInjection"]> = {};

  if (raw["nodeFailures"] !== undefined) {
    if (!isPlainObject(raw["nodeFailures"])) {
      return {
        ok: false,
        error: "Invalid failureInjection.nodeFailures: must be an object",
      };
    }
    const entries = Object.entries(raw["nodeFailures"]);
    if (entries.length > MAX_RECORD_ENTRIES) {
      return {
        ok: false,
        error: `Invalid failureInjection.nodeFailures: too many entries (max ${MAX_RECORD_ENTRIES})`,
      };
    }
    const nodeFailures: Record<string, number> = {};
    for (const [node, rate] of entries) {
      const keyErr = validateRecordKey(node, "failureInjection.nodeFailures");
      if (keyErr) {
        return { ok: false, error: keyErr };
      }
      if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 || rate > 1) {
        return {
          ok: false,
          error: `Invalid failureInjection.nodeFailures["${node}"]: must be a finite number between 0 and 1`,
        };
      }
      nodeFailures[node] = rate;
    }
    out.nodeFailures = nodeFailures;
  }

  if (raw["networkLatency"] !== undefined) {
    if (!isPlainObject(raw["networkLatency"])) {
      return {
        ok: false,
        error: "Invalid failureInjection.networkLatency: must be an object",
      };
    }
    const entries = Object.entries(raw["networkLatency"]);
    if (entries.length > MAX_RECORD_ENTRIES) {
      return {
        ok: false,
        error: `Invalid failureInjection.networkLatency: too many entries (max ${MAX_RECORD_ENTRIES})`,
      };
    }
    const networkLatency: Record<string, number> = {};
    for (const [node, ms] of entries) {
      const keyErr = validateRecordKey(node, "failureInjection.networkLatency");
      if (keyErr) {
        return { ok: false, error: keyErr };
      }
      if (
        typeof ms !== "number" ||
        !Number.isFinite(ms) ||
        ms < 0 ||
        (maxNetworkLatencyMs !== undefined && ms > maxNetworkLatencyMs)
      ) {
        const range =
          maxNetworkLatencyMs !== undefined
            ? `between 0 and ${maxNetworkLatencyMs}`
            : ">= 0";
        return {
          ok: false,
          error: `Invalid failureInjection.networkLatency["${node}"]: must be a finite number ${range}`,
        };
      }
      networkLatency[node] = ms;
    }
    out.networkLatency = networkLatency;
  }

  if (raw["partitions"] !== undefined) {
    if (!Array.isArray(raw["partitions"])) {
      return {
        ok: false,
        error: "Invalid failureInjection.partitions: must be an array of node ID pairs",
      };
    }
    const rawPartitions = raw["partitions"];
    if (rawPartitions.length > MAX_PARTITIONS) {
      return {
        ok: false,
        error: `Invalid failureInjection.partitions: too many partition pairs (max ${MAX_PARTITIONS})`,
      };
    }
    const partitions: string[][] = [];
    for (let i = 0; i < rawPartitions.length; i++) {
      if (!(i in rawPartitions)) {
        return {
          ok: false,
          error:
            "Invalid failureInjection.partitions: every partition group must be a 2-tuple of distinct node IDs",
        };
      }
      const group: unknown = rawPartitions[i];
      if (!Array.isArray(group) || group.length !== 2 || !(0 in group) || !(1 in group)) {
        return {
          ok: false,
          error:
            "Invalid failureInjection.partitions: every partition group must be a 2-tuple of distinct node IDs",
        };
      }
      const rawA: unknown = group[0];
      const rawB: unknown = group[1];
      if (typeof rawA !== "string" || typeof rawB !== "string") {
        return {
          ok: false,
          error:
            "Invalid failureInjection.partitions: every partition group must contain two strings",
        };
      }
      const a = rawA.trim();
      const b = rawB.trim();
      if (
        a.length === 0 ||
        b.length === 0 ||
        rawA.length > MAX_PARTITION_NODE_ID_LENGTH ||
        rawB.length > MAX_PARTITION_NODE_ID_LENGTH
      ) {
        return {
          ok: false,
          error: `Invalid failureInjection.partitions: node IDs must be non-empty strings <= ${MAX_PARTITION_NODE_ID_LENGTH} characters`,
        };
      }
      if (a === b) {
        return {
          ok: false,
          error:
            "Invalid failureInjection.partitions: partition endpoints must be distinct node IDs",
        };
      }
      partitions.push([a, b]);
    }
    out.partitions = partitions;
  }

  return { ok: true, value: out };
}

function validatePatternParams(
  raw: unknown,
):
  | { ok: true; value: Record<string, PatternParamValue> }
  | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "Invalid patternParams: must be an object" };
  }

  const entries = Object.entries(raw);
  if (entries.length > MAX_RECORD_ENTRIES) {
    return {
      ok: false,
      error: `Invalid patternParams: too many entries (max ${MAX_RECORD_ENTRIES})`,
    };
  }

  const params: Record<string, PatternParamValue> = {};
  for (const [key, value] of entries) {
    const keyErr = validateRecordKey(key, "patternParams");
    if (keyErr) {
      return { ok: false, error: keyErr };
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      params[key] = value;
    } else if (typeof value === "boolean") {
      params[key] = value;
    } else if (typeof value === "string") {
      if (value.length > MAX_PARAM_STRING_LENGTH) {
        return {
          ok: false,
          error: `Invalid patternParams["${key}"]: string value exceeds ${MAX_PARAM_STRING_LENGTH} characters`,
        };
      }
      params[key] = value;
    } else {
      return {
        ok: false,
        error: `Invalid patternParams["${key}"]: must be a finite number, string, or boolean`,
      };
    }
  }

  return { ok: true, value: params };
}

/** Validate and normalize an unknown scenario configuration payload. */
export function validateScenarioConfig(
  input: unknown,
  bounds?: ScenarioBounds,
): ScenarioValidationResult {
  if (!isPlainObject(input)) {
    return {
      ok: false,
      error: "Invalid scenario: expected a scenario object",
    };
  }

  const maxRequestCount = bounds?.maxRequestCount;
  const rawMinRps = bounds?.minRequestsPerSecond;
  const minRequestsPerSecond =
    rawMinRps !== undefined &&
    Number.isFinite(rawMinRps) &&
    rawMinRps > 0 &&
    Number.isFinite(1000 / rawMinRps)
      ? rawMinRps
      : MIN_REQUESTS_PER_SECOND;
  const maxRequestsPerSecond = bounds?.maxRequestsPerSecond;
  const maxConcurrency = bounds?.maxConcurrency;
  const maxNetworkLatencyMs = bounds?.maxNetworkLatencyMs;

  const requestCount = input["requestCount"];
  if (
    typeof requestCount !== "number" ||
    !Number.isInteger(requestCount) ||
    requestCount < 1 ||
    (maxRequestCount !== undefined && requestCount > maxRequestCount)
  ) {
    const range =
      maxRequestCount !== undefined ? `between 1 and ${maxRequestCount}` : ">= 1";
    return {
      ok: false,
      error: `Invalid scenario.requestCount: must be an integer ${range}`,
    };
  }

  const requestsPerSecond = input["requestsPerSecond"];
  if (
    typeof requestsPerSecond !== "number" ||
    !Number.isFinite(requestsPerSecond) ||
    requestsPerSecond < minRequestsPerSecond ||
    (maxRequestsPerSecond !== undefined && requestsPerSecond > maxRequestsPerSecond)
  ) {
    const range =
      maxRequestsPerSecond !== undefined
        ? `between ${minRequestsPerSecond} and ${maxRequestsPerSecond}`
        : `>= ${minRequestsPerSecond}`;
    return {
      ok: false,
      error: `Invalid scenario.requestsPerSecond: must be a finite number ${range}`,
    };
  }

  const value: ScenarioConfig = {
    requestCount,
    requestsPerSecond,
  };

  if (input["concurrency"] !== undefined) {
    const concurrency = input["concurrency"];
    if (
      typeof concurrency !== "number" ||
      !Number.isInteger(concurrency) ||
      concurrency < 1 ||
      (maxConcurrency !== undefined && concurrency > maxConcurrency)
    ) {
      const range =
        maxConcurrency !== undefined ? `between 1 and ${maxConcurrency}` : ">= 1";
      return {
        ok: false,
        error: `Invalid scenario.concurrency: must be an integer ${range}`,
      };
    }
    value.concurrency = concurrency;
  }

  if (input["seed"] !== undefined) {
    const seed = input["seed"];
    if (typeof seed !== "number" || !Number.isFinite(seed)) {
      return { ok: false, error: "Invalid scenario.seed: must be a finite number" };
    }
    value.seed = seed;
  }

  if (input["realTime"] !== undefined) {
    const realTime = input["realTime"];
    if (typeof realTime !== "boolean") {
      return { ok: false, error: "Invalid scenario.realTime: must be a boolean" };
    }
    value.realTime = realTime;
  }

  if (input["failureInjection"] !== undefined) {
    const fi = validateFailureInjection(input["failureInjection"], maxNetworkLatencyMs);
    if (!fi.ok) return fi;
    value.failureInjection = fi.value;
  }

  if (input["patternParams"] !== undefined) {
    const pp = validatePatternParams(input["patternParams"]);
    if (!pp.ok) return pp;
    value.patternParams = pp.value;
  }

  return { ok: true, value };
}
