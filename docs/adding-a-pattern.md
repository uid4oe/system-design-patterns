# Adding a Pattern

This guide walks through creating and testing a new deterministic pattern workspace under `patterns/<name>/`. It also covers wiring the pattern into TypeScript, Vitest, Express, and the frontend.

Use kebab-case for `<name>` (for example, `retry-backoff`).

## 1. Scaffold the Pattern Workspace

Create the directory layout under `patterns/<name>/`:

```text
patterns/<name>/
├── package.json
├── tsconfig.json
├── README.md
└── src/
    ├── index.ts
    ├── metadata.ts
    ├── nodes/
    │   └── *.ts
    ├── eval/
    │   └── scenarios.json
    └── __tests__/
        └── <name>.test.ts
```

Create `patterns/<name>/package.json` with both `"."` and pure-data `"./metadata"` exports:

```json
{
  "name": "@system-design-patterns/<name>",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": {
      "types": "./src/index.ts",
      "development": "./src/index.ts",
      "import": "./dist/index.js",
      "default": "./src/index.ts"
    },
    "./metadata": {
      "types": "./src/metadata.ts",
      "development": "./src/metadata.ts",
      "import": "./dist/metadata.js",
      "default": "./src/metadata.ts"
    }
  },
  "scripts": {
    "build": "tsc --build"
  },
  "dependencies": {
    "@system-design-patterns/core": "*"
  }
}
```

Create `patterns/<name>/tsconfig.json` (excluding `src/__tests__` keeps compiled `dist/` clean while [`tsconfig.test.json`](../tsconfig.test.json) type-checks tests):

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "composite": true,
    "outDir": "./dist",
    "rootDir": "./src"
  },
  "include": ["src", "src/**/*.json"],
  "exclude": ["src/__tests__"],
  "references": [
    { "path": "../../packages/core" }
  ]
}
```

## 2. Implement Simulation Nodes

Place node classes in `patterns/<name>/src/nodes/`:

- Extend `SimpleNode` for stateless request-response services. Implement `handleRequest(request)` and optionally override `getProcessingDetail(request)`.
- Extend `BaseNode` for stateful coordinators (such as routers, pools, brokers, or state machines). Implement `process(request, emitter)`.
- Accept `(config, seed, clock, realTime)` in every constructor and forward them to `super(config, seed, clock, realTime)`.
- Emit `request_flow` before forwarding a call to a peer node.
- Check `this.isPartitionedFrom(peer.name)` before calling peers so injected network partitions trigger realistic errors.
- Emit state transitions via `this.setState(...)` (or `peer.transitionState(...)` for health managers).
- Keep all files browser-safe. Never import `node:*` modules or `@system-design-patterns/core/node`.
- Use `.js` extensions on all relative imports (for example, `import { WorkerNode } from "./worker.js"`).

## 3. Export the Pattern Module Contract

Split pure-data metadata into `patterns/<name>/src/metadata.ts` so the frontend catalog can import `@system-design-patterns/<name>/metadata` eagerly without pulling simulator code into the initial bundle. Re-export `name`, `description`, and `metadata` from `patterns/<name>/src/index.ts` alongside `evalDataset` and `createSimulator`:

| Export | Source File | Type | Purpose |
|--------|-------------|------|---------|
| `name` | `src/metadata.ts` (re-exported by `src/index.ts`) | `string` | Kebab-case pattern identifier matching the directory name |
| `description` | `src/metadata.ts` (re-exported by `src/index.ts`) | `string` | Short one-line summary shown in API responses and UI tabs |
| `metadata` | `src/metadata.ts` (re-exported by `src/index.ts`) | `PatternMetadata` | Display name, default concurrency, tunable `params`, preview `nodes`, and preview `edges` |
| `evalDataset` | `src/index.ts` | `EvalDataset` | Validated benchmark suite loaded via JSON module import and `parseDataset()` |
| `createSimulator` | `src/index.ts` | `() => PatternSimulator` | Factory returning a stateless simulator instantiated per run with `run(scenario, emitter, options)` |

Reference template for `patterns/<name>/src/metadata.ts`:

```ts
import type { PatternMetadata } from "@system-design-patterns/core";

export const name = "<name>";
export const description = "Short summary of what the pattern demonstrates";

export const metadata: PatternMetadata = {
  name,
  displayName: "Display Name",
  description,
  defaultConcurrency: 2,
  params: [
    {
      key: "maxRetries",
      label: "Max Retries",
      description: "Maximum retry attempts per failed request",
      type: "number",
      defaultValue: 2,
      min: 0,
      max: 5,
      step: 1,
    },
  ],
  nodes: [
    { id: "coordinator", role: "coordinator", initialState: "active", injectable: false, defaultLatencyMs: 5 },
    { id: "worker", role: "service", initialState: "idle", injectable: true, defaultLatencyMs: 50 },
  ],
  edges: [
    { from: "coordinator", to: "worker" },
  ],
};
```

Reference template for `patterns/<name>/src/index.ts` (using `createPathTrackingEmitter` from `@system-design-patterns/core` to capture request hops):

```ts
import type {
  AggregateMetrics,
  EvalDataset,
  PatternSimulator,
  SimulationEmitter,
} from "@system-design-patterns/core";
import {
  SimulationClock,
  SimulationRunner,
  applyFaultInjection,
  createPathTrackingEmitter,
  parseDataset,
  readNumberParam,
} from "@system-design-patterns/core";
import rawDataset from "./eval/scenarios.json" with { type: "json" };
import { metadata } from "./metadata.js";
import { CoordinatorNode } from "./nodes/coordinator.js";
import { WorkerNode } from "./nodes/worker.js";

export { name, description, metadata } from "./metadata.js";

export const evalDataset: EvalDataset = parseDataset(rawDataset, "<name>");

export function createSimulator(): PatternSimulator {
  return {
    async run(scenario, emitter, options) {
      const seed = scenario.seed ?? Date.now();
      const realTime = scenario.realTime ?? false;
      const clock = new SimulationClock();

      const maxRetries = Math.round(
        readNumberParam(scenario.patternParams, "maxRetries", 2, 0, 5),
      );

      const worker = new WorkerNode(
        { name: "worker", role: "service", latencyMs: 50 },
        seed + 1,
        clock,
        realTime,
      );
      const coordinator = new CoordinatorNode(
        { name: "coordinator", maxRetries, worker },
        seed + 2,
        clock,
        realTime,
      );

      const nodes = [coordinator, worker];
      applyFaultInjection(nodes, scenario);

      return SimulationRunner.run({
        scenario: { ...scenario, seed },
        emitter,
        clock,
        concurrency: metadata.defaultConcurrency,
        arrivalMode: "batch", // Use "open-loop" when arrival overlap matters
        signal: options?.signal,
        nodes,
        async processRequest(request, ctx) {
          ctx.emitter.emit({
            type: "request_flow",
            from: "client",
            to: "coordinator",
            requestId: request.id,
          });

          const path = ["coordinator"];
          const reqEmitter = createPathTrackingEmitter(ctx.emitter, path, request.id);

          const result = await coordinator.run(request, reqEmitter);
          return { result, path };
        },
        emitPatternMetrics(_metrics: AggregateMetrics, em: SimulationEmitter) {
          em.emit({
            type: "metric",
            name: "retries_executed",
            value: coordinator.getRetriesExecuted(),
            unit: "count",
            node: "coordinator",
          });
        },
      });
    },
  };
}
```

Use `"open-loop"` arrival mode when concurrency saturation, refill timing, or async overlap matters. Bulkhead, Load Balancer, Rate Limiter, and async CQRS use this mode.

## 4. Author the Evaluation Dataset

Create `patterns/<name>/src/eval/scenarios.json` with deterministic seeds (`seed`) and explicit criteria:

```json
{
  "name": "<name>-eval",
  "scenarios": [
    {
      "name": "healthy_traffic",
      "config": { "requestCount": 40, "requestsPerSecond": 10, "seed": 1 },
      "criteria": [
        { "name": "error_rate", "threshold": 0.01, "comparator": "lt", "weight": 1 }
      ]
    },
    {
      "name": "injected_faults",
      "config": {
        "requestCount": 60,
        "requestsPerSecond": 15,
        "seed": 2,
        "failureInjection": { "nodeFailures": { "worker": 0.5 } }
      },
      "criteria": [
        { "name": "retries_executed", "threshold": 5, "comparator": "gt", "weight": 1 }
      ]
    }
  ]
}
```

Every `criteria[].name` must match either an emitted `metric` event or a derived aggregate metric (`error_rate`, `success_rate`, `p50_latency_ms`, `p99_latency_ms`, `throughput_rps`, `total_requests`).

## 5. Write Deterministic Unit and Eval Tests

Create `patterns/<name>/src/__tests__/<name>.test.ts` covering five required areas:

1. **Node unit behavior**: Test happy paths, edge transitions, latency overrides, failure injection, and network partitions with `SimulationClock` and `CollectingEmitter`.
2. **Determinism**: Run `createSimulator().run(scenario, e1)` and `createSimulator().run(scenario, e2)` with the same `seed`, then assert `r1.metrics` equals `r2.metrics` and `e1.events` equals `e2.events`. Also verify that an omitted-seed run reproduces identically when re-run with its returned `result.seed`.
3. **Abort handling**: Pass an aborted `AbortController.signal` in `options` and assert `result.aborted === true`.
4. **Event envelope**: Assert the stream begins with `node_start` for every node. Assert it ends with `node_end` events and a terminal `done` event.
5. **Evaluation suite**: Run `runEval({ simulator: createSimulator(), dataset: evalDataset })` and assert `overallPassed === true` and `overallScore === 1`.

## 6. Document the Pattern

Create `patterns/<name>/README.md` with:

- A concise summary and ASCII topology diagram.
- A parameter table matching `metadata.params` (key, type, default, range/options, description).
- A list of pattern-specific metrics emitted during and at the end of runs.
- Fault injection and partition behavior notes.

Add a row linking to `patterns/<name>/README.md` in the root [`README.md`](../README.md) patterns table.

## 7. Wire the Pattern into the Monorepo

Complete every step below so `npm run test`, `npm run typecheck`, `npm run lint`, `npm run build`, and `npm run build:static` pass on the first try:

### Root TypeScript and Vitest Configs

- [`tsconfig.json`](../tsconfig.json): Add `{ "path": "patterns/<name>" }` to `references`.
- [`tsconfig.packages.json`](../tsconfig.packages.json): Add `{ "path": "patterns/<name>" }` to `references`.
- [`vitest.config.ts`](../vitest.config.ts): No edit needed. Regex aliases automatically resolve `"@system-design-patterns/<name>/metadata"` and `"@system-design-patterns/<name>"` to `patterns/<name>/src/`.

### Express Server (`server/`)

- [`server/package.json`](../server/package.json): Add `"@system-design-patterns/<name>": "*"` to `dependencies`.
- [`server/tsconfig.json`](../server/tsconfig.json): Add `{ "path": "../patterns/<name>" }` to `references`.
- [`server/src/index.ts`](../server/src/index.ts): Import `* as <camelName>Pattern from "@system-design-patterns/<name>"` and append it to `PATTERN_MODULES`.
- [`server/Dockerfile`](../server/Dockerfile): Add `COPY patterns/<name>/package.json patterns/<name>/` to both the `build` and `prod-deps` stages so Docker builds include the workspace manifest.
- Update hardcoded pattern lists and counts in server tests:
  - [`server/src/__tests__/patterns.test.ts`](../server/src/__tests__/patterns.test.ts): Update the registered pattern count (`toHaveLength(...)`) and add `<name>` to `expectedDisplayNames`.
  - [`server/src/__tests__/evals.test.ts`](../server/src/__tests__/evals.test.ts): Add `<name>` to `ALL_PATTERN_NAMES`.
  - [`server/src/__tests__/rate-limiter.test.ts`](../server/src/__tests__/rate-limiter.test.ts): Update the `/api/health` expected `patterns` count assertion.

### React Frontend (`frontend/`)

- [`frontend/package.json`](../frontend/package.json): Add `"@system-design-patterns/<name>": "*"` to `dependencies`.
- [`frontend/tsconfig.json`](../frontend/tsconfig.json): Add `{ "path": "../patterns/<name>" }` to `references`.
- [`frontend/Dockerfile`](../frontend/Dockerfile): Add `COPY patterns/<name>/package.json patterns/<name>/` to the `build` stage so Docker builds include the workspace manifest.
- [`frontend/vite.config.ts`](../frontend/vite.config.ts): No edit needed. Regex aliases automatically resolve `"@system-design-patterns/<name>/metadata"` and `"@system-design-patterns/<name>"` to `patterns/<name>/src/`.
- [`frontend/src/engine/local-registry.ts`](../frontend/src/engine/local-registry.ts): Import `metadata` from `"@system-design-patterns/<name>/metadata"` and add `{ metadata, load: () => import("@system-design-patterns/<name>") }` to `PATTERN_DEFINITIONS`. Standalone static builds (`VITE_STANDALONE=true`) code-split each simulator and execute it on demand without a backend.
- [`frontend/src/engine/playback.ts`](../frontend/src/engine/playback.ts): Add the entry target node ID(s) in `CLIENT_ENTRY_TARGETS` if the pattern emits `request_flow` events from `"client"`.
- [`PatternIcons.tsx`](../frontend/src/components/PatternIcons.tsx): Add a unified SVG icon case for `<name>`. The pattern selector, overview matrix, and learn view all reuse this icon registry.
- [`frontend/src/data/pattern-presets.ts`](../frontend/src/data/pattern-presets.ts): Add the pattern's `PATTERN_PRESETS` entry with `category`, `signatureScenarioId`, and synchronous deterministic `suggestedScenarios` presets (load, fault injection, and `patternParams` values).
- [`frontend/src/data/pattern-matrix-data.ts`](../frontend/src/data/pattern-matrix-data.ts): Add the pattern's `PATTERN_MATRIX_DATA` entry for `PatternMatrix.tsx` (`tagline`, `description`, `failureIsolationRole`, `consistencyLatencyTradeoff`, `productionUseCases`, `keyFailureModesSummary`, `complexity`, and `pairsWellWith`).
- `frontend/src/data/guides/<name>.ts`: Author the lazy-loaded `PatternGuideContent` module containing:
  - Core learning fields: `tagline`, `description`, `whenToUse`, `howItWorks`, `nodes` (matching `metadata.nodes` IDs in exact order), `tradeoffs`, `productionFailureModes`, and `keyMetrics`.
  - Structured pure-SVG `architectureDiagram` data rendered by [`ArchitectureDiagram.tsx`](../frontend/src/components/ArchitectureDiagram.tsx) (zero external diagram libraries).
  - Per-scenario `scenarioNotes` (`hypothesis`, `watchFor`, and `takeaway`) keyed by each `suggestedScenarios` preset `id`.
- [`frontend/src/data/guide-loader.ts`](../frontend/src/data/guide-loader.ts): Register the dynamic `import("./guides/<name>.ts")` loader in `GUIDE_LOADERS`.
- [`frontend/src/data/pattern-content.ts`](../frontend/src/data/pattern-content.ts): Import `<camelName>Guide` and register `assemblePatternContent("<name>", <camelName>Guide)` in `PATTERN_CONTENT` so the parity test suite validates the full combined content.
- [`frontend/src/engine/metrics-format.ts`](../frontend/src/engine/metrics-format.ts): Register display labels for every custom emitted metric in `METRIC_LABELS`, and optionally add key metrics to `FEATURED_CUSTOM_METRICS` to control KPI pill priority.
- [`MetricsCharts.tsx`](../frontend/src/components/MetricsCharts.tsx): Add primary sparkline series definitions in `PRIMARY_SERIES_BY_PATTERN`.
- [`ComparisonPanel.tsx`](../frontend/src/components/ComparisonPanel.tsx): Add new custom metric keys to `LOWER_BETTER_METRICS` or `HIGHER_BETTER_METRICS` so A/B deltas highlight improvements accurately.
- [`TopologyView.tsx`](../frontend/src/components/TopologyView.tsx): Add custom layout hints in `computeDefaultPositions()` if the pattern needs a non-default topology layout.
- [`App.tsx`](../frontend/src/App.tsx) and [`ShortcutsDialog.tsx`](../frontend/src/components/ShortcutsDialog.tsx): Update the numeric quick-switch shortcut handler (`^[1-7]$`) and help dialog label (`1–7`) if adding a numeric shortcut beyond `1–7`.
- Update all frontend verification suites with hardcoded pattern lists or counts:
  - [`frontend/src/__tests__/local-registry.test.ts`](../frontend/src/__tests__/local-registry.test.ts): Add `<name>` to the expected `names` array and add both `@system-design-patterns/<name>` and `@system-design-patterns/<name>/metadata` to the dynamic `Promise.all` parity imports.
  - [`frontend/src/__tests__/frontend-helpers.test.ts`](../frontend/src/__tests__/frontend-helpers.test.ts): Update the `filterPatternMatrix` total pattern count (`toHaveLength(7)`) and category filter expectations.
  - [`frontend/src/__tests__/url-state.test.ts`](../frontend/src/__tests__/url-state.test.ts): Add a round-trip configuration entry to `PER_PATTERN_CASES`.
  - [`frontend/src/__tests__/metric-parity.test.ts`](../frontend/src/__tests__/metric-parity.test.ts): Checks that every emitted custom metric appears in `METRIC_LABELS` and every `PRIMARY_SERIES_BY_PATTERN` key is actually emitted using `COVERAGE_SCENARIOS`. Add a `COVERAGE_SCENARIOS` entry for `<name>`, including a fault-injected scenario if any custom metrics emit only under faults.
  - [`frontend/src/__tests__/pattern-content.test.ts`](../frontend/src/__tests__/pattern-content.test.ts): Automatically validates every pattern in `LOCAL_PATTERNS` for educational content, pure-SVG `architectureDiagram` bounds and overlaps, comparison matrix fields, guided experiments, and deterministic preset replays.

### Repository Documentation

- Update the pattern lists and counts in [`README.md`](../README.md), [`docs/architecture.md`](architecture.md), and [`docs/simulation-protocol.md`](simulation-protocol.md).

## 8. Install Links and Verify Everything

Refresh workspace symlinks and run the full verification suite:

```bash
npm install
npm run lint
npm run typecheck
npm run test
npm run build
npm run build:static
```

Every check must pass cleanly before opening a pull request.
