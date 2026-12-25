# Contributing

Thank you for contributing to System Design Patterns. This guide covers local setup, workspace boundaries, coding rules, and verification checks.

## Prerequisites

- **Node.js 22+** (matches CI and Docker images)
- **npm** with workspace support (bundled with Node.js 22)

## Local Setup

Clone the repository and install all workspace dependencies from the root:

```bash
git clone https://github.com/uid4oe/system-design-patterns.git
cd system-design-patterns
npm install
```

Optionally copy `.env.example` to `.env` if you need custom ports, CORS origins, or proxy header trust:

```bash
cp .env.example .env
```

`server/src/index.ts` loads the root `.env` automatically under both `npm run dev` and `npm run dev:server` without overriding process environment variables. `TRUST_PROXY` defaults to `false`; set it to `true` only behind a trusted reverse proxy such as Nginx so rate limiting honors `X-Real-IP` and `X-Forwarded-For`.

Start the Express server (`:3001`) and Vite frontend (`:3000`) together:

```bash
npm run dev
```

`npm install && npm run dev` works directly on a fresh clone without prebuilding `dist/`. The Express server runs `tsx watch --conditions=development` to resolve workspace TypeScript sources via the `development` export condition, and Vite aliases workspace sources directly.

`frontend/vite.config.ts` proxies `/api/*` requests to `http://localhost:${SERVER_PORT || 3001}` during local development. The UI opens in Browser Engine mode by default; use the header `Browser | Server` toggle to exercise the Express SSE backend.

## Verification Workflow

Run the full CI check suite before opening a pull request:

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run build:static
```

Use `npm run test:watch` while iterating on unit, evaluation, server, or frontend tests.

CI runs these exact five verification commands (`npm run test` is equivalent to `npm test`) on Node.js 22 for every push and pull request targeting `main`:

- `npm run typecheck` compiles NodeNext project references (`tsc --build`) and checks `tsconfig.test.json` and `frontend/tsconfig.json` without emitting test artifacts.
- `npm test` verifies core engine invariants, all seven pattern evaluation suites, Express API routes, and frontend content, URL state, and metric-parity checks.
- `npm run build:static` bundles `frontend/dist` with `VITE_STANDALONE=true` directly from browser-safe workspace sources. Run it locally to confirm zero Node.js-only imports leak into browser bundles.

## Workspace Boundaries

This monorepo enforces a strict boundary between browser-safe and Node.js-only code. That split lets the standalone static build run every simulator in the browser.

| Import Path | Environment | Purpose |
|-------------|-------------|---------|
| `@system-design-patterns/core` | Browser and Node.js | Simulation clock, PRNG, `BaseNode`, `SimpleNode`, `SimulationRunner`, `createPathTrackingEmitter`, `validateScenarioConfig`, fault/param helpers, `MetricCollector`, `parseDataset`, `runEval` |
| `@system-design-patterns/core/node` | Node.js only | `loadDataset(filePath, options?)` using `node:fs` |

Follow these boundary rules in every workspace:

- Never import `node:*` built-ins or `@system-design-patterns/core/node` inside `packages/core/src/index.ts` (or its transitive modules), `patterns/*`, or `frontend/`.
- Import JSON evaluation datasets directly in pattern packages using `import rawDataset from "./eval/scenarios.json" with { type: "json" }` and validate them with `parseDataset()`.
- Keep Node.js filesystem operations confined to `packages/core/src/node-eval.ts` and `server/`.

## Coding Standards

### TypeScript and Linting

- **Strict TypeScript**: All workspaces compile with `"strict": true`.
- **No `any`**: ESLint enforces `@typescript-eslint/no-explicit-any: "error"` across every workspace. Use `unknown` with explicit type guards instead.
- **Unused identifiers**: Prefix intentionally unused arguments or variables with `_`.
- **React Hooks rules**: Frontend components must satisfy `eslint-plugin-react-hooks` recommended rules.

### ESM Module Imports

- **NodeNext workspaces** (`packages/core`, `patterns/*`, `server`): Use explicit `.js` extensions on all relative imports (for example, `import { BaseNode } from "./base-node.js"`).
- **Frontend workspace** (`frontend/`): Uses `"moduleResolution": "bundler"`, `"verbatimModuleSyntax": true`, and `.ts`/`.tsx` relative extensions.

### Deterministic Simulation Rules

- Always draw randomness from `SeededRandom` using seeds derived from `scenario.seed` (such as `seed + 1`, `seed + 2`). Never call `Math.random()`.
- Forward the resolved seed (`scenario: { ...scenario, seed }`) into `SimulationRunner.run()` so omitted-seed runs reproduce identically via `result.seed`.
- Always track time through the shared `SimulationClock` instance. Never call `Date.now()` or `setTimeout()` inside simulation node logic.
- Always wire `options?.signal` into `SimulationRunner.run()` so client aborts cancel active simulations immediately.

### Documentation and Commit Hygiene

- Write technical prose in direct, concise active voice. Keep documentation, code, and commit messages strictly scoped to repository concepts without machine-local paths or personal environment details.
- Use [Conventional Commits](https://www.conventionalcommits.org/) with a concise imperative subject:

```text
feat(patterns): add bulkhead weighted pool routing
fix(core): clean up abort listeners on scheduled timers
docs: update simulation protocol validation bounds
test(server): verify confined eval dataset paths
```

Common types include `feat`, `fix`, `docs`, `refactor`, `test`, and `chore`.

## Adding a New Pattern

Follow [Adding a Pattern](docs/adding-a-pattern.md) for the complete workspace, simulation, test, and monorepo wiring checklist. It covers pure-SVG diagrams, comparison matrix metadata, guided experiments, and metric parity.

For deeper technical context, read [Architecture](docs/architecture.md) and [Simulation Protocol](docs/simulation-protocol.md).
