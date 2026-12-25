# Architecture

System Design Patterns is a TypeScript monorepo for discrete-event distributed systems simulations. It runs identical simulations in a browser-only static bundle and an Express SSE server.

## Monorepo Package Graph

npm workspaces organize the repository into four layers:

```text
                ┌──────────────────────────────┐
                │  @system-design-patterns/core │
                │  ├── "." (browser-safe)       │
                │  └── "./node" (Node.js only)  │
                └──────────────┬───────────────┘
                               │
      ┌────────────────────────┼────────────────────────┐
      ▼                        ▼                        ▼
 patterns/* (7)            server/                 frontend/
 ├── saga                  (imports core,          (imports core "."
 ├── cqrs                   core/node, and          and all 7 patterns
 ├── load-balancer          all 7 patterns)         for standalone mode,
 ├── pub-sub                                        or calls /api/* SSE)
 ├── circuit-breaker
 ├── bulkhead
 └── rate-limiter
```

TypeScript project references mirror this dependency graph:

| Config File | Referenced Workspaces | Purpose |
|-------------|-----------------------|---------|
| [`tsconfig.packages.json`](../tsconfig.packages.json) | `packages/core` and all 7 `patterns/*` | Builds browser-safe libraries (`npm run build:packages`) |
| [`tsconfig.json`](../tsconfig.json) | `packages/core`, all 7 `patterns/*`, and `server` | Builds all NodeNext packages and the Express API with `src/__tests__` excluded so `dist/` stays clean without `dist/__tests__` |
| [`tsconfig.test.json`](../tsconfig.test.json) | `packages/*/src`, `patterns/*/src`, and `server/src` test files | Type-checks all NodeNext unit and route test suites (`tsc -p tsconfig.test.json --noEmit`) during `npm run typecheck` |
| [`frontend/tsconfig.json`](../frontend/tsconfig.json) | `packages/core` and all 7 `patterns/*` | Type-checks the Vite React application against workspace sources |

## Browser-Safe Core Split

`@system-design-patterns/core` defines two explicit package exports in [`packages/core/package.json`](../packages/core/package.json):

- **`@system-design-patterns/core`** ([`packages/core/src/index.ts`](../packages/core/src/index.ts)): Browser-safe runtime with zero Node.js built-ins. It exports stream types, [`createPathTrackingEmitter`](../packages/core/src/stream/emitter.ts), `BaseNode`, `SimpleNode`, `SimulationClock`, `SimulationAbortedError`, `SeededRandom`, `SimulationRunner`, `PatternModule`, [`validateScenarioConfig`](../packages/core/src/simulation/validation.ts), `isPlainObject`, `MIN_REQUESTS_PER_SECOND`, fault and parameter helpers, `MetricCollector`, `CollectingEmitter`, `parseDataset`, `scoreCriteria`, and `runEval`.
- **`@system-design-patterns/core/node`** ([`packages/core/src/node-eval.ts`](../packages/core/src/node-eval.ts)): Node.js-only entry point exporting `loadDataset(filePath, options?)` backed by `node:fs`.

Pattern workspaces also export a lightweight pure-data `./metadata` subpath (`patterns/*/src/metadata.ts`) alongside their main entry point (`patterns/*/src/index.ts`). Each pattern bundles its evaluation JSON via ES JSON module imports (`import rawDataset from "./eval/scenarios.json" with { type: "json" }`) and validates it with `parseDataset()`. This keeps every pattern package 100% browser-safe while letting `server/` load custom JSON datasets from disk via `loadDataset()` from `@system-design-patterns/core/node` with `SERVER_SCENARIO_BOUNDS`. All workspace `package.json` manifests expose a `"development"` export condition pointing to `./src/*.ts` so `tsx watch --conditions=development` runs directly on a cold clone without prebuilding `dist/`.

## Discrete-Event `SimulationClock`

[`SimulationClock`](../packages/core/src/simulation/clock.ts) replaces wall-clock timers with deterministic virtual milliseconds.

### Scheduling Modes

- **Direct mode** (outside `runScheduled()`): `clock.delay(ms, realTime, signal)` advances `currentMs` immediately and optionally pauses real time for `Math.min(ms, 50)` ms. Unit tests use direct mode for fast sequential node checks.
- **Discrete-event mode** (inside `clock.runScheduled(fn, signal)`): Concurrent `clock.delay()` calls enqueue `ScheduledTimer` entries keyed by `(wakeTime, seq)`. The scheduler drains microtasks, pops the earliest timer, and advances `currentMs` to `wakeTime`. It then wakes every timer at that virtual timestamp in ascending `seq` order.

Real-time visualization (`realTime: true`) pauses up to 50 ms per virtual time jump without changing `wakeTime` or event ordering. Running the same seed with `realTime: false` and `realTime: true` produces identical event sequences and metrics.

### Background Tasks (`spawn`)

Patterns with asynchronous post-response work call `clock.spawn(task)` to register background tasks. For example, CQRS spawns asynchronous read-model projections after `event-store` persistence. `runScheduled()` tracks active spawns and waits until both the main workload and all spawned tasks settle. Non-abort errors thrown inside spawned tasks propagate out of `runScheduled()`.

### Cancellation (`AbortSignal`)

Passing an `AbortSignal` into `runScheduled()` or `delay()` enables immediate cancellation:

- Aborting the signal rejects all queued timers and active real-time waits with `SimulationAbortedError`.
- Timer listeners detach on both normal resolution and abort to prevent memory leaks.
- `BaseNode.run()` re-throws `SimulationAbortedError` instead of counting aborts as node failures.
- `SimulationRunner.run()` catches `SimulationAbortedError`, stops metric collection, omits the final `done` event, and returns `{ result: { ..., aborted: true }, metrics }`.

## `BaseNode` and `SimpleNode` Lifecycle

[`BaseNode`](../packages/core/src/node/base-node.ts) is the abstract foundation for every simulated service, broker, gateway, pool, or state machine.

### Request Execution Pipeline

`BaseNode` validates optional `capacity` as a finite non-negative number (default `Infinity`). Calling `node.run(request, emitter)` runs six steps:

1. **Capacity check**: If `activeRequests >= capacity`, the node increments `totalHandled` and `totalErrors`, emits a recoverable `error` event, and returns `{ output: "rejected-capacity", durationMs: 0, success: false }`.
2. **In-flight tracking**: Increments `activeRequests` (always decremented in `finally`). Coordinators such as Load Balancer (`least-connections`) read `getActiveRequests()` directly.
3. **Simulated latency**: If `latencyMs > 0`, applies deterministic jitter (`random.between(0.8, 1.2)`) and awaits `clock.delay(Math.round(latencyMs * jitter), realTime)`.
4. **Failure injection**: If `failureRate > 0 && random.chance(failureRate)`, increments `totalHandled` and `totalErrors` and emits a recoverable `error` (`"simulated failure"`). It adds elapsed virtual time to `totalLatencyMs` and returns `success: false`.
5. **Subclass processing**: Invokes abstract `process(request, emitter)`, measures `durationMs = clock.now() - startTime`, and updates `totalLatencyMs`, `totalHandled`, and `totalErrors`.
6. **Exception handling**: Re-throws `SimulationAbortedError`. Catches any other error, records it as an error metric, emits a recoverable `error` event, and returns `success: false`.

### Lifecycle and Runtime Controls

- `emitStart(emitter)` and `emitEnd(emitter, durationMs)` emit `node_start` and `node_end` with final `NodeMetrics`.
- Protected `setState(newState, reason, emitter)` and public `transitionState(newState, reason, emitter)` update state and emit `node_state_change`.
- `isHealthy()` returns `this.state !== "failed"`.
- `setFailureRate(rate)`, `setLatencyMs(ms)`, and `setPartitionedPeers(peers)` apply runtime overrides safely.

### `SimpleNode`

[`SimpleNode`](../packages/core/src/node/simple-node.ts) extends `BaseNode` for stateless request-response nodes. It emits a `processing` event (customizable via `getProcessingDetail()`) and delegates work to `handleRequest(request)`.

## `SimulationRunner` and Arrival Modes

[`SimulationRunner.run()`](../packages/core/src/simulation/runner.ts) standardizes simulation setup, request scheduling, live metric snapshots, and teardown across all seven patterns.

It validates `requestCount >= 0` and finite `requestsPerSecond > 0` (flooring `requestCount` and `concurrency` to integers), emits `node_start` for every node, and starts `MetricCollector` at `clock.now()`. Patterns that forward requests through coordinators wrap `ctx.emitter` with [`createPathTrackingEmitter`](../packages/core/src/stream/emitter.ts) to capture non-client `request_flow` hops into each request's `path` while forwarding events unchanged. When `scenario.seed` is omitted, each pattern resolves `Date.now()` and forwards it into `SimulationRunner.run()`. Re-running with `result.seed` reproduces that run identically. The runner then executes the request loop inside `clock.runScheduled(..., signal)`.

### `batch` vs `open-loop` Arrival Modes

| Arrival Mode | Scheduling Behavior | Snapshot Cadence | Used By |
|--------------|---------------------|------------------|---------|
| `batch` (default) | Fires sequential requests (`concurrency <= 1`) or `Promise.all` batches of `concurrency` requests, waiting `intervalMs * batchSize * jitter(0.8..1.2)` between batches | After every request (sequential) or every batch | Saga, Circuit Breaker, Pub/Sub, synchronous CQRS |
| `open-loop` | Launches each request on inter-arrival intervals (`intervalMs * jitter(0.8..1.2)`) without waiting for earlier requests to finish, allowing slow calls to overlap naturally | Every `max(1, min(concurrency, 4))` completions and on final completion | Load Balancer, Bulkhead, Rate Limiter, asynchronous CQRS |

### Finalization and `MetricCollector`

[`MetricCollector`](../packages/core/src/eval/metrics.ts) tracks per-request latencies and success/error counts using virtual timestamps:

- Computes nearest-rank `p50LatencyMs` and `p99LatencyMs` with a cached sorted copy.
- Computes `throughputRps` rounded to `0.1` rps over `Math.max(endTimeMs - startTimeMs, 1)` ms.
- Emits live `p50_latency_ms`, `p99_latency_ms`, and `throughput_rps` snapshots via `emitSnapshot()`.

When a run completes without aborting, `SimulationRunner` emits `error_rate` and calls optional `emitPatternMetrics()`. It then emits `node_end` for every node and finishes with `done` containing `AggregateMetrics`.

## Fault Injection and Pattern Parameters

[`packages/core/src/simulation/faults.ts`](../packages/core/src/simulation/faults.ts) provides shared scenario configuration utilities used by every pattern:

- **`applyFaultInjection(nodes, scenario)`**:
  - Maps `failureInjection.nodeFailures` to `node.setFailureRate(rate)`.
  - Maps `failureInjection.networkLatency` to `node.setLatencyMs(ms)`.
  - Expands `failureInjection.partitions` (`string[][]`) into symmetric bidirectional peer sets via `node.setPartitionedPeers(peers)`. Nodes check `isPartitionedFrom(peerName)` before forwarding traffic.
- **Parameter readers**:
  - `readNumberParam(params, key, fallback, min?, max?)` validates finite numbers and clamps values within `[min, max]`.
  - `readStringParam(params, key, allowed, fallback)` validates strings against an explicit allowlist.
  - `readBooleanParam(params, key, fallback)` validates strict boolean values with a safe fallback.

## Evaluation Framework and Scenario Validation

[`packages/core/src/simulation/validation.ts`](../packages/core/src/simulation/validation.ts) centralizes scenario validation in `validateScenarioConfig(input, bounds?)`, reused across core dataset parsing (`parseDataset()` / `loadDataset()`) and Express route validation (`validateScenario()`):

- Requires integer `requestCount >= 1`, finite `requestsPerSecond >= 0.1` (`MIN_REQUESTS_PER_SECOND`), and optional integer `concurrency >= 1`.
- Validates optional `seed` (finite number), `realTime` (boolean), `failureInjection` (`nodeFailures` in `[0, 1]`, `networkLatency >= 0`, and `partitions` as up to `64` 2-tuples of distinct node IDs `<= 64` chars), and `patternParams` (finite `number`, `string <= 128` chars, or `boolean`).
- Rejects prototype-polluting keys (`__proto__`, `constructor`, `prototype`), caps maps at `64` entries and keys at `128` chars, enforces optional `ScenarioBounds`, and strips unknown properties.

[`packages/core/src/eval/datasets.ts`](../packages/core/src/eval/datasets.ts) implements deterministic benchmark scoring:

1. **`parseDataset(data, sourceLabel, options?)`** validates non-empty dataset, scenario, and criterion names, caps datasets at `100` scenarios and `50` criteria per scenario by default, validates every scenario config via `validateScenarioConfig()`, checks comparators (`"lt"`, `"gt"`, `"eq"`), and requires positive criterion weights (`weight > 0`).
2. **`loadDataset(filePath, options?)`** in [`packages/core/src/node-eval.ts`](../packages/core/src/node-eval.ts) reads JSON files from disk and forwards `DatasetParseOptions` (including `bounds`) and optional `sourceLabel` into `parseDataset()`. [`server/src/routes/evals.ts`](../server/src/routes/evals.ts) uses `loadDataset()` with `SERVER_SCENARIO_BOUNDS` for confined `datasetPath` and fallback file loads.
3. **`runEval({ simulator, dataset, signal })`** checks pre-aborted signals before iterating, runs every scenario into a `CollectingEmitter`, and aborts immediately with `SimulationAbortedError` when `signal` fires.
4. **Metric resolution** derives well-known final aggregate metrics (`error_rate`, `success_rate`, `p50_latency_ms`, `p99_latency_ms`, `throughput_rps`, `total_requests`) from the `done` event first, and otherwise reads the latest explicit `metric` event matching `criteria.name`.
5. **`scoreCriteria(actual, criteria)`** checks `"lt"`, `"gt"`, or `"eq"` (`Math.abs(actual - threshold) < 0.001`). Missing or non-finite values fail with `missing: true`.
6. **Scoring** sets `scenario.passed` when criteria exist and all pass, `overallPassed` when scenarios exist and all pass, and `overallScore` as `passedWeight / totalWeight`.

## Frontend UI Architecture and Code Splitting

The React 19 frontend pairs lightweight static educational views with interactive simulation playback:

- **Pattern Comparison Matrix (`PatternMatrix.tsx`)**: Renders a filterable, searchable overview comparing all seven patterns across failure-isolation role, consistency/latency trade-offs, production use cases, key failure modes, and complexity. Each row launches the pattern lab or its signature experiment directly.
- **Pure-SVG Architecture Diagrams (`ArchitectureDiagram.tsx`)**: Renders structured `architectureDiagram` data from per-pattern guide modules (`frontend/src/data/guides/*.ts`) loaded on demand through [`guide-loader.ts`](../frontend/src/data/guide-loader.ts) (with `saga` pre-warmed for first paint, and [`pattern-content.ts`](../frontend/src/data/pattern-content.ts) kept as the test-time parity index). Diagrams render as accessible inline SVGs with zero runtime diagram-library overhead, while live interactive topologies use React Flow (`@xyflow/react`).
- **Shareable URL State (`url-state.ts`)**: Serializes and hydrates workspace state via URL query parameters. Supported parameters cover `view`, `pattern`, `tab`, `preset`, load settings, `speed`, `p.*`, `fail.*`, `lat.*`, `part`, and `autorun`.
- **Single-Source Metadata and Lazy Simulator Code Splitting**: All seven patterns export pure-data `./metadata` subpaths (`patterns/*/src/metadata.ts`). [`local-registry.ts`](../frontend/src/engine/local-registry.ts) defines each pattern once. It imports `./metadata` synchronously for instant navigation and lazy-loads each simulator and evaluation dataset in separate chunks on demand. Vite merges core runtime modules into a lazy `core` chunk and splits secondary lab panels to keep initial loads fast.

## Dual-Mode Frontend Execution

The React frontend supports two runtime modes backed by the same simulation contract:

### Browser Engine Mode (Default and Standalone Static)

- **Default in all environments**: Both `npm run dev` and `docker compose up` initialize `engineMode` to `"browser"`, running simulations locally in the browser tab via [`local-registry.ts`](../frontend/src/engine/local-registry.ts).
- **Standalone / Static builds**: `npm run build:static` (`VITE_STANDALONE=true`) locks Browser Engine mode, hides the `Browser | Server` toggle, dead-code-eliminates the SSE fetch path, and makes zero `/api/` requests.
- Executes `PatternSimulator.run()` with `realTime: false` and `runEval()` locally using `CollectingEmitter` and `AbortController`, then plays back the recorded event timeline deterministically in the UI.
- Powers the static deployment at `https://system-design-patterns.uid4oe.dev` via [`firebase.json`](../firebase.json) with zero backend infrastructure.

### Express SSE Server Mode (Opt-In Header Toggle)

- Available during local development (`npm run dev`) and containerized deployment (`docker compose up`) by switching the header `Browser | Server` toggle to **Server**.
- Vite (dev proxy targeting `http://localhost:${SERVER_PORT || 3001}`) or Nginx ([`frontend/nginx.conf`](../frontend/nginx.conf)) forwards `/api/*` requests to the Express server.
- Sends `realTime: true` to `POST /api/patterns/:name/run` unless playback `speed === "instant"` (which requests `realTime: false`).
- The Express server ([`server/src/index.ts`](../server/src/index.ts)) loads root `.env` automatically and registers `createSimulator()` factories for all seven pattern workspaces. Each `POST /api/patterns/:name/run` and `POST /api/evals/:name/run` request instantiates a fresh simulator via `pattern.createSimulator()` so concurrent runs stay isolated.
- API rate limiting ([`server/src/middleware/rate-limiter.ts`](../server/src/middleware/rate-limiter.ts)) keys on `req.socket.remoteAddress` by default (`TRUST_PROXY=false`) to prevent proxy-header spoofing. Set `TRUST_PROXY=true` only behind a trusted reverse proxy such as Nginx to honor `X-Real-IP` and `X-Forwarded-For`.
- Simulation streams emit `SimulationEvent` objects over SSE via [`SSESimulationEmitter`](../server/src/stream.ts), and both run and eval routes abort active clocks immediately on client disconnect or graceful server shutdown (`SIGTERM`/`SIGINT`).

Both modes emit the exact `SimulationEvent` union and `EvalResult` format specified in [Simulation Protocol](simulation-protocol.md).
