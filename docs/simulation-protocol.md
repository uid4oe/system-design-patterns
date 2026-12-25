# Simulation Protocol

This document specifies the event schema, metric structures, scenario payloads, HTTP/SSE endpoints, abort behavior, validation bounds, and frontend URL state contract. `@system-design-patterns/core`, `server/`, and `frontend/` share this contract.

## `SimulationEvent` Discriminated Union

Every simulation streams an ordered sequence of [`SimulationEvent`](../packages/core/src/stream/types.ts) objects discriminated by `type`:

```ts
export type SimulationEvent =
  | { type: "node_start"; node: string; role: string; state?: string }
  | { type: "processing"; node: string; requestId: string; detail: string }
  | {
      type: "request_flow";
      from: string;
      to: string;
      requestId: string;
      label?: string;
    }
  | {
      type: "node_state_change";
      node: string;
      from: string;
      to: string;
      reason: string;
    }
  | {
      type: "node_end";
      node: string;
      durationMs: number;
      metrics: NodeMetrics;
    }
  | {
      type: "metric";
      name: string;
      value: number;
      unit: string;
      node?: string;
    }
  | { type: "error"; node: string; message: string; recoverable: boolean }
  | {
      type: "done";
      totalDurationMs: number;
      aggregateMetrics: AggregateMetrics;
    };
```

### Event Reference

| `type` | Fields | Meaning |
|--------|--------|---------|
| `node_start` | `node`, `role`, `state?` | Announces a topology node and its initial state at simulation start. |
| `processing` | `node`, `requestId`, `detail` | Marks active request handling inside a node. |
| `request_flow` | `from`, `to`, `requestId`, `label?` | Records a request traversing an edge between two nodes (or from `"client"` / `"publisher"`). |
| `node_state_change` | `node`, `from`, `to`, `reason` | Reports a lifecycle state transition (for example, `closed` → `open`, `active` → `degraded`, `healthy` → `failed`). |
| `node_end` | `node`, `durationMs`, `metrics` | Emits final per-node counters after request execution finishes. |
| `metric` | `name`, `value`, `unit`, `node?` | Reports live snapshots (`p50_latency_ms`, `p99_latency_ms`, `throughput_rps`), `error_rate`, or pattern-specific counters. |
| `error` | `node`, `message`, `recoverable` | Reports simulated failures, capacity rejections, network partitions, or fatal system errors (`recoverable: false`). |
| `done` | `totalDurationMs`, `aggregateMetrics` | Terminal event closing a non-aborted simulation stream with final aggregate metrics. |

### Stream Envelope Order

A completed simulation follows this envelope:

1. `node_start` for every registered node.
2. Interleaved `request_flow`, `processing`, `node_state_change`, `error`, and live `metric` snapshots (`p50_latency_ms`, `p99_latency_ms`, `throughput_rps`).
3. Final `error_rate` metric followed by any pattern-specific metrics from `emitPatternMetrics()`.
4. `node_end` for every registered node.
5. Terminal `done` event.

Aborted runs stop immediately and omit steps 3 through 5.

## Metric Types

[`NodeMetrics`](../packages/core/src/stream/types.ts) reports per-node totals inside `node_end` and `NodeResult`:

```ts
export interface NodeMetrics {
  requestsHandled: number;
  errorsCount: number;
  avgLatencyMs: number;
}
```

[`AggregateMetrics`](../packages/core/src/stream/types.ts) reports run-level statistics inside `done` and `PatternSimulator.run()` return values:

```ts
export interface AggregateMetrics {
  totalRequests: number;
  successCount: number;
  errorCount: number;
  p50LatencyMs: number;
  p99LatencyMs: number;
  throughputRps: number;
}
```

## `ScenarioConfig`

[`ScenarioConfig`](../packages/core/src/simulation/types.ts) configures request volume, pacing, concurrency, fault injection, pattern parameters, determinism, and visualization timing:

```ts
export type PatternParamValue = number | string | boolean;

export interface ScenarioConfig {
  requestCount: number;
  requestsPerSecond: number;
  concurrency?: number;
  failureInjection?: {
    nodeFailures?: Record<string, number>;
    networkLatency?: Record<string, number>;
    partitions?: string[][];
  };
  patternParams?: Record<string, PatternParamValue>;
  seed?: number;
  realTime?: boolean;
}
```

- `requestCount`: Total requests to execute (integer `>= 1` in core validation; `1..1000` on the Express API).
- `requestsPerSecond`: Target arrival rate (`>= 0.1` via `MIN_REQUESTS_PER_SECOND` in core validation; `0.1..500` on the Express API).
- `concurrency`: Optional parallel worker count (integer `>= 1` in core validation; `1..50` on the Express API).
- `failureInjection.nodeFailures`: Per-node failure probability in `[0, 1]` (max `64` entries).
- `failureInjection.networkLatency`: Per-node base latency override in milliseconds (`>= 0`; the server caps values at `0..10000` ms; max `64` entries).
- `failureInjection.partitions`: Pairs of distinct node IDs partitioned bidirectionally from each other (for example, `[["orchestrator", "payment"]]`; each pair is a 2-tuple of distinct strings `<= 64` chars, max `64` pairs).
- `patternParams`: Pattern-specific numeric, enum string (`<= 128` chars), or boolean tuning parameters described by `PatternMetadata.params` (max `64` entries).
- `seed`: Optional deterministic PRNG seed. When omitted, the simulator resolves a default seed (`Date.now()`) and forwards it to `SimulationRunner`. Re-running with the returned `result.seed` reproduces that run identically.
- `realTime`: Enables capped real-time pacing (`<= 50` ms per virtual wake step) for UI visualization. Defaults to `false`.

## HTTP and SSE Endpoints

The Express server ([`server/src/index.ts`](../server/src/index.ts)) listens on `SERVER_PORT` (default `3001`, validated integer `1..65535`) with a `64kb` JSON body limit and `x-powered-by` disabled.

### CORS and API Security Headers

- **CORS (`FRONTEND_URL`)**: Accepts a single origin or a comma-separated list of bare `http://` or `https://` origins (default `http://localhost:3000`). Wildcards (`*`), non-HTTP(S) schemes, credentials, paths, queries, and fragments throw a `RangeError` at startup. Allowed methods are `GET`, `POST`, and `OPTIONS`; allowed headers are `Content-Type`; `credentials` is `false`.
- **Security headers**: Every API response (including JSON `404` and error responses) sets:
  - `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`
  - `X-Frame-Options: DENY`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`
  - `Cache-Control: no-store` (overridden to `no-cache, no-transform` on SSE streams)
- **Unknown routes**: Unmatched paths return `404 Not Found` with `{ "error": "Not found" }` as JSON.

### Rate Limiting

`GET /api/patterns`, `POST /api/patterns/:name/run`, and `POST /api/evals/:name/run` share a per-client token-bucket rate limiter ([`server/src/middleware/rate-limiter.ts`](../server/src/middleware/rate-limiter.ts)):

- **Capacity**: `20` requests per `60,000` ms window per client IP.
- **Client IP extraction**: Uses `req.socket.remoteAddress` by default (`TRUST_PROXY=false`) so untrusted clients cannot bypass limits by spoofing headers. Set `TRUST_PROXY=true` only behind a trusted reverse proxy such as Nginx to read `X-Real-IP`, then `X-Forwarded-For`, then socket address.
- **Bucket bound**: Up to `5,000` active client buckets with idle TTL eviction (`120,000` ms) and LRU eviction when full.
- **Throttled response**: `429 Too Many Requests` with `{ "error": "Rate limit exceeded" }`.
- **Health exemption**: `GET /api/health` bypasses rate limiting.

### `GET /api/health`

Checks server readiness and loaded pattern count.

- **200 OK**: `{ "status": "ok", "patterns": 7 }`
- **503 Service Unavailable**: `{ "status": "degraded", "patterns": 0 }` when the registry is empty.

### `GET /api/patterns`

Lists all registered patterns with their metadata for UI controls and topology previews.

- **200 OK**: JSON array of `{ name, description, metadata? }`:

```json
[
  {
    "name": "circuit-breaker",
    "description": "Failure isolation via Closed → Open → Half-Open state machine",
    "metadata": {
      "name": "circuit-breaker",
      "displayName": "Circuit Breaker",
      "description": "Failure isolation via Closed → Open → Half-Open state machine",
      "defaultConcurrency": 2,
      "params": [],
      "nodes": [],
      "edges": []
    }
  }
]
```

### `POST /api/patterns/:name/run`

Validates a scenario and streams simulation events over Server-Sent Events (SSE).

**Request body**:

```json
{
  "scenario": {
    "requestCount": 20,
    "requestsPerSecond": 10,
    "concurrency": 2,
    "seed": 42,
    "realTime": true,
    "failureInjection": {
      "nodeFailures": { "backend": 0.5 },
      "networkLatency": { "backend": 120 },
      "partitions": []
    },
    "patternParams": {
      "failureThreshold": 3,
      "cooldownMs": 3000
    }
  }
}
```

**Pre-stream error responses** (JSON):

- **400 Bad Request**: Malformed JSON (`{ "error": "Invalid JSON body" }`), scenario validation failure (`{ "error": "<reason>" }`), or an unknown node ID in `failureInjection.nodeFailures`, `failureInjection.networkLatency`, or `failureInjection.partitions` (`{ "error": "Unknown node \"<id>\" in failureInjection.<field>" }`).
- **404 Not Found**: Unknown pattern (`{ "error": "Pattern \"<name>\" not found" }`).
- **413 Payload Too Large**: JSON request body exceeding `64kb` (`{ "error": "Request payload too large" }`).
- **503 Service Unavailable**: Concurrency cap reached (`32` active runs shared across `/api/patterns/:name/run` and `/api/evals/:name/run`; `{ "error": "Server busy: too many active simulations" }`).

**Streaming response** (`200 OK`, `text/event-stream`):

The route instantiates a fresh simulator via `pattern.createSimulator()` and streams `SimulationEvent` frames until `done`. Active runs time out after `60s` (`DEFAULT_MAX_RUN_DURATION_MS = 60_000`), aborting the simulation and closing the stream. On an unexpected runtime error before abort, the route logs details server-side and emits a sanitized error event `{ "type": "error", "node": "system", "message": "Simulation failed due to an internal error", "recoverable": false }` followed by a zeroed `done` event.

### `POST /api/evals/:name/run`

Runs a pattern's evaluation suite on a fresh `pattern.createSimulator()` instance and returns the full `EvalResult` JSON object.

**Request body** (optional):

```json
{
  "datasetPath": "patterns/circuit-breaker/src/eval/scenarios.json"
}
```

When `datasetPath` is omitted, the route uses the pattern's bundled `evalDataset` (or falls back to `patterns/<name>/src/eval/scenarios.json`). Custom or fallback files load through `loadDataset()` from `@system-design-patterns/core/node` with `SERVER_SCENARIO_BOUNDS` enforced. Files must resolve strictly inside `patterns/` after symlink expansion, end in `.json`, be regular files, and stay at or below `256 KiB`.

**Concurrency, timeout, disconnect, and shutdown handling**:

The route shares the `32`-run concurrency cap (`DEFAULT_MAX_CONCURRENT_RUNS`) and `60s` run timeout (`DEFAULT_MAX_RUN_DURATION_MS`) with `/api/patterns/:name/run`. It skips execution if the HTTP response is already closed or destroyed. While running, it tracks an `AbortController` for timeouts, client disconnects, and graceful `SIGTERM`/`SIGINT` shutdown, passing `signal` to `runEval()`. A client disconnect aborts the active scenario immediately and skips remaining scenarios without writing a response. On timeout, the route returns `504 Gateway Timeout` with `{ "error": "Evaluation timed out" }`. On graceful shutdown, it aborts the run and returns `503 Service Unavailable` with `{ "error": "Server shutting down" }` if the response remains open.

**Responses**:

- **200 OK**: `EvalResult` (`{ datasetName, scenarioScores, overallPassed, overallScore }`).
- **400 Bad Request**: Malformed JSON (`{ "error": "Invalid JSON body" }`), invalid `datasetPath`, non-`.json` or non-regular file, file exceeding `256 KiB`, path escaping `patterns/`, or dataset failing `SERVER_SCENARIO_BOUNDS` or schema validation.
- **404 Not Found**: Unknown pattern or dataset file not found.
- **413 Payload Too Large**: JSON request body exceeding `64kb` (`{ "error": "Request payload too large" }`).
- **500 Internal Server Error**: Unexpected eval execution error (`{ "error": "Internal server error" }`) or unexpected simulator abort while the client remains connected (`{ "error": "Eval aborted" }`).
- **503 Service Unavailable**: Concurrency cap reached (`{ "error": "Server busy: too many active evaluations" }`) or eval aborted during graceful `SIGTERM`/`SIGINT` shutdown (`{ "error": "Server shutting down" }`).
- **504 Gateway Timeout**: Eval exceeded the `60s` run duration cap (`{ "error": "Evaluation timed out" }`).

## SSE Event and Heartbeat Framing

[`SSESimulationEmitter`](../server/src/stream.ts) sets these response headers:

```http
Content-Type: text/event-stream
Cache-Control: no-cache, no-transform
Connection: keep-alive
X-Accel-Buffering: no
X-Content-Type-Options: nosniff
```

- **Event frame**: Each event writes `data: <JSON>\n\n` with a single-line JSON-serialized `SimulationEvent`.
- **Heartbeat frame**: Every `15,000` ms (`DEFAULT_HEARTBEAT_INTERVAL_MS`), the emitter writes `:heartbeat\n\n` (an SSE comment line) to keep reverse proxies alive. The interval timer is `.unref()`'d so it never blocks graceful server shutdown.
- **Backpressure abort**: Before writing an event or heartbeat, the emitter checks whether `res.writableLength` exceeds `1 MiB` (`1,048,576` bytes, `DEFAULT_MAX_BUFFER_BYTES`). If exceeded, it closes the stream and triggers `onBackpressure`, aborting the run's `AbortController`.
- **Stream close**: Emitting a `done` event calls `emitter.close()`, clearing the heartbeat timer, detaching listeners, and ending the HTTP response.

## Client Abort Handling

[`server/src/routes/patterns.ts`](../server/src/routes/patterns.ts) creates an `AbortController` per request, instantiates a fresh simulator via `pattern.createSimulator()`, and forwards `{ signal: controller.signal }` to `simulator.run()`:

1. Listeners on `req.on("aborted", ...)` and `res.on("close", ...)` abort the controller whenever the client closes the connection before `res.writableEnded`. Graceful `SIGTERM`/`SIGINT` shutdown aborts tracked controllers via `abortActiveStreams()` and closes the SSE stream.
2. `SimulationClock` immediately cancels queued virtual timers and active real-time sleeps with `SimulationAbortedError`.
3. `SimulationRunner` exits cleanly without writing post-abort events.
4. The `finally` block untracks the controller, detaches listeners, and calls `emitter.close()` to clear heartbeats and end the stream.

[`server/src/routes/evals.ts`](../server/src/routes/evals.ts) applies the same disconnect and graceful-shutdown abort tracking to `runEval({ simulator: pattern.createSimulator(), dataset, signal: controller.signal })`:

1. Before starting, the route exits early if `res.destroyed || res.writableEnded`.
2. `runEval()` checks pre-aborted signals before iterating and passes `signal` to each scenario run.
3. On client disconnect or graceful `SIGTERM`/`SIGINT` shutdown, `SimulationAbortedError` stops the active scenario and skips all remaining scenarios. If the response stays open during shutdown, the route returns `503 Service Unavailable` (`{ "error": "Server shutting down" }`).
4. The `finally` block untracks the controller and detaches disconnect listeners so closed requests leave no lingering handlers.

In standalone browser mode, calling `AbortController.abort()` on the local `PatternSimulator.run()` or `runEval()` call follows the exact same clock cancellation path.

## Input Validation Bounds

Core scenario validation lives in [`validateScenarioConfig()`](../packages/core/src/simulation/validation.ts) (used by `parseDataset()` and `loadDataset()`). The Express API wraps it via [`validateScenario()`](../server/src/routes/patterns.ts) with additional server upper bounds (`SERVER_SCENARIO_BOUNDS`). Unknown fields are stripped during normalization, and prototype-polluting keys (`__proto__`, `constructor`, `prototype`) are rejected in every map field.

| Field | Required | Core Lower / Type Bounds | Server Upper Bounds |
|-------|----------|--------------------------|---------------------|
| `scenario` | Yes | Plain JSON object | Plain JSON object |
| `scenario.requestCount` | Yes | Integer `>= 1` | `1..1000` (`maxRequestCount: 1000`) |
| `scenario.requestsPerSecond` | Yes | Finite number `>= 0.1` (`MIN_REQUESTS_PER_SECOND = 0.1`) | `0.1..500` (`maxRequestsPerSecond: 500`) |
| `scenario.concurrency` | No | Integer `>= 1` | `1..50` (`maxConcurrency: 50`) |
| `scenario.seed` | No | Finite number | Finite number |
| `scenario.realTime` | No | Boolean | Boolean |
| `scenario.failureInjection` | No | Plain object | Plain object |
| `failureInjection.nodeFailures` | No | Plain object (max `64` entries; non-empty keys `<= 128` chars; no prototype keys) mapping node names to finite numbers in `[0, 1]` | `[0, 1]`; keys must match `metadata.nodes` |
| `failureInjection.networkLatency` | No | Plain object (max `64` entries; non-empty keys `<= 128` chars; no prototype keys) mapping node names to finite numbers `>= 0` | `0..10000` ms (`maxNetworkLatencyMs: 10000`); keys must match `metadata.nodes` |
| `failureInjection.partitions` | No | Non-sparse array of up to `64` 2-tuples of distinct non-empty node ID strings (`<= 64` chars each) | Node IDs must match `metadata.nodes` |
| `scenario.patternParams` | No | Plain object (max `64` entries; non-empty keys `<= 128` chars; no prototype keys) mapping keys to finite `number`, `string <= 128` chars, or `boolean` values | Same core bounds |
| Eval dataset (`parseDataset` / `loadDataset`) | Yes (evals) | Max `100` scenarios per dataset (`DEFAULT_MAX_SCENARIOS`), max `50` criteria per scenario (`DEFAULT_MAX_CRITERIA_PER_SCENARIO`) | Same caps plus `SERVER_SCENARIO_BOUNDS` |
| `datasetPath` (evals) | No | N/A (Node/server only) | Non-empty string without null bytes resolving (after `realpathSync`) strictly inside `patterns/`, ending in `.json`, regular file, `<= 256 KiB` |

## Frontend Shareable URL State Contract

The frontend lab serializes and hydrates workspace state via URL query parameters in [`frontend/src/engine/url-state.ts`](../frontend/src/engine/url-state.ts). Opening a shared link restores the workspace configuration without a backend store.

- **Length and token caps**: Query strings exceeding `8192` characters (`MAX_URL_SEARCH_LENGTH`) fall back to default state. The `part` parameter parses at most `64` comma-separated tokens (`MAX_PARTITION_TOKENS`), and prototype-polluting keys (`__proto__`, `constructor`, `prototype`) are ignored across `p.*`, `fail.*`, `lat.*`, and `part`.
- **Clamping vs fallback**: Out-of-range finite numeric values are **clamped** to the frontend bounds below (not fallen back to defaults). Non-finite, non-numeric, or blank strings, unknown enum values, unknown `p.*` keys, non-injectable node targets, non-edge partitions, and invalid IDs fall back to defaults or are ignored safely.
- **Compact encoding**: Default values are omitted when encoding. When `view=overview`, lab-specific parameters are omitted and only a non-default `pattern` is preserved. When lab overrides exist on the default pattern (`saga`), `pattern` stays explicit and first.

| Query Parameter | Maps To | Bounds, Encoding, and Validation |
|-----------------|---------|----------------------------------|
| `view` | Workspace view | `lab` (default) or `overview`. `view=overview` omits lab-specific parameters (`tab`, `preset`, load settings, faults, `speed`, `autorun`). |
| `pattern` | Pattern ID | Allowlisted pattern slug (`saga`, `cqrs`, `load-balancer`, `pub-sub`, `circuit-breaker`, `bulkhead`, `rate-limiter`; default `saga`). |
| `tab` | Active workbench tab | `simulate` (default), `compare`, or `evals`. |
| `preset` | Experiment ID | Valid `SuggestedScenario.id` for the selected pattern; unknown IDs are ignored. |
| `req` | `scenario.requestCount` | Finite integer clamped to `1..500`. |
| `rps` | `scenario.requestsPerSecond` | Finite integer clamped to `1..200`. |
| `c` | `scenario.concurrency` | Finite integer clamped to `1..20`. |
| `seed` | `scenario.seed` | Finite integer clamped to `0..999999`. |
| `speed` | Playback speed | Allowlisted values: `0.5`, `1` (default), `2`, `4`, or `instant`. |
| `p.<param>` | `scenario.patternParams.<param>` | Numeric params clamp to `[min, max]` and snap to `step` relative to `min`. Booleans encode as `1`/`0` and decode from `1`/`0`/`true`/`false`. Select params validate against `def.options`. |
| `fail.<node>` | `failureInjection.nodeFailures.<node>` | Injectable nodes only; finite float clamped to `0..1` (rounded to 2 decimal places). Setting `0` clears a preset failure override. |
| `lat.<node>` | `failureInjection.networkLatency.<node>` | Injectable nodes only; finite integer clamped to `0..2000` ms. Setting `0` clears a preset latency override. |
| `part` | `failureInjection.partitions` | Comma-separated pairs `nodeA:nodeB,nodeC:nodeD` (max `64` tokens), canonicalized with `a < b`, deduplicated, sorted, and restricted to valid node-to-node links in `metadata.edges`. Use `part=none` to clear preset partitions. |
| `autorun` | Auto-start flag | Accepts `1` or `true` (encodes as `1`). Triggers automatic simulation start on initial load only when `view=lab` and `tab=simulate`. |
