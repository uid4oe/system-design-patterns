# System Design Patterns

Interactive distributed systems lab with live topology visualization, real-time metrics, fault injection, and deterministic scenario evaluations.

Try the **live demo**: [https://system-design-patterns.uid4oe.dev](https://system-design-patterns.uid4oe.dev)

The live demo runs 100% client-side in your browser using the deterministic TypeScript simulation engine. Zero backend is required.

## Key Capabilities

- **Deterministic discrete-event simulation engine**: Virtual `SimulationClock` and Mulberry32 `SeededRandom` reproduce identical runs for any seed, including omitted-seed defaults returned in `result.seed`.
- **7 production patterns**: Saga, CQRS, Load Balancer, Pub/Sub, Circuit Breaker, Bulkhead, and Rate Limiter.
- **Pattern Comparison Matrix & Overview**: Filter and search all 7 patterns by failure-isolation role, consistency/latency trade-offs, production use cases, key failure modes, and complexity. Launch any lab directly from the matrix.
- **Guided Experiments**: Run curated deterministic experiments across all 7 patterns with hypotheses, what-to-watch signals, and post-run takeaways. Flagship experiments include *Cascade Failure vs Circuit Breaker*, *Traffic Burst Throttling*, *Saga Rollback Under Partition*, and *Bulkhead Noisy Neighbor*.
- **Shareable URL State**: Copy bookmarkable links preserving `view`, `pattern`, `tab`, `preset`, load settings (`req`, `rps`, `c`, `seed`), and `speed`. Links also encode `p.<param>` overrides, `fail.*` / `lat.*` / `part` fault injections, and optional `autorun=1`.
- **Interactive topology & network partition UI**: Inspect live node states, concurrent request flows, active paths, and injected bidirectional partitions with React Flow.
- **Real-time SVG metrics & chart tooltips**: Track p50/p99 latency, throughput, error rate, and pattern-specific metrics with hover and keyboard-focus tooltips.
- **Timeline playback & keyboard shortcuts**: Scrub recorded timelines step by step from the keyboard. Shortcuts cover playback (`Space`, `←`/`→`, `R`, `Shift+R`), focused SVG charts (`←`/`→`, `Home`/`End`), navigation (`1`–`7`, `O`), and overlays (`?`, `Esc`).
- **A/B scenario comparison**: Pin a baseline run and compare modified configurations side by side across latency and reliability metrics.
- **Built-in evaluation suites**: Run each pattern's JSON benchmark dataset with weighted pass/fail criteria from the UI or API.
- **Dual execution modes**: Start in **Browser Engine** mode by default under `npm run dev` and `docker compose up`, with a header `Browser | Server` toggle to stream from the Express SSE backend. Static builds (`npm run build:static` / `VITE_STANDALONE=true`) lock Browser Engine mode with zero `/api/` requests.

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Space` | Play or pause timeline (or run current scenario when idle) |
| `←` / `→` | Step backward or forward across simulation events (also inspect data points on focused SVG charts alongside `Home` / `End`) |
| `R` / `Shift+R` | Replay timeline from step 0 / Reset simulation state |
| `1`–`7` | Quick-switch between the 7 patterns |
| `O` | Toggle Overview Comparison Matrix and Lab |
| `?` | Toggle keyboard shortcuts dialog |
| `Esc` | Close shortcuts dialog, share popover, fault panel, focused tooltip, or node inspector |

Open the shortcuts dialog (`?`) to toggle single-key shortcuts on or off; the preference persists across reloads.

## Patterns

| Pattern | Description | When to Use |
|---------|-------------|-------------|
| **[Saga](patterns/saga/README.md)** | Orchestrated distributed transactions with reverse-order compensation and retries | Multi-service workflows, order processing, eventual consistency |
| **[CQRS](patterns/cqrs/README.md)** | Command/Query separation with event sourcing, async projection, and stale-read tracking | Asymmetric read/write loads, audit trails, event-driven systems |
| **[Load Balancer](patterns/load-balancer/README.md)** | Traffic distribution with round-robin, least-connections, and consistent hashing | Horizontal scaling, high availability, automatic health ejection |
| **[Pub/Sub](patterns/pub-sub/README.md)** | Event-driven message broker with concurrent fan-out, topic routing, and consumer groups | Notification pipelines, microservice decoupling, real-time events |
| **[Circuit Breaker](patterns/circuit-breaker/README.md)** | Failure isolation via `closed → open → half-open` state machine and probe recovery | Unreliable downstream services, cascade failure prevention |
| **[Bulkhead](patterns/bulkhead/README.md)** | Isolated fixed-capacity thread pools with round-robin and weighted traffic routing | Multi-tenant systems, noisy-neighbor isolation, resource protection |
| **[Rate Limiter](patterns/rate-limiter/README.md)** | Open-loop token bucket enforcing burst capacity and steady-state refill throughput | API protection, traffic spike absorption, fair resource sharing |

## Quick Start

Requires **Node.js 22+** (with npm workspaces).

```bash
git clone https://github.com/uid4oe/system-design-patterns.git
cd system-design-patterns

npm install
npm run dev
```

Open `http://localhost:3000`, pick a pattern, and run a scenario. The app starts in **Browser Engine** mode by default; use the header `Browser | Server` toggle to stream simulations from the Express SSE backend.

## Commands

```bash
npm run dev             # Start Express server (:3001) and Vite frontend (:3000)
npm run dev:server      # Start Express SSE server only (:3001)
npm run dev:frontend    # Start Vite frontend only (:3000)
npm run build           # Compile all TypeScript workspaces and build frontend
npm run build:packages  # Compile browser-safe core and pattern workspaces
npm run build:server    # Compile TypeScript packages and Express server
npm run build:frontend  # Build Vite frontend bundle
npm run build:static    # Build standalone static frontend (VITE_STANDALONE=true)
npm run lint            # Run ESLint across all workspaces
npm run typecheck       # Type-check packages, server, tests, and frontend
npm run test            # Run all Vitest unit and evaluation suites
npm run test:watch      # Run Vitest in interactive watch mode
```

## Docker Compose

Pre-built multi-architecture images publish to [GitHub Packages](https://github.com/uid4oe?tab=packages&repo_name=system-design-patterns):

```bash
# Pull and start pre-built images
docker compose up

# Or build images locally
docker compose up --build
```

The UI starts in **Browser Engine** mode by default. Switch the header `Browser | Server` toggle to stream events from the Express container through Nginx.

| Service | URL |
|---------|-----|
| Frontend (Nginx) | `http://localhost:3000` |
| Server API (Express) | `http://localhost:3001` |

## Static Hosting

Build a zero-backend static bundle where all seven simulators run inside the browser:

```bash
npm run build:static
```

This command bundles `frontend/dist` with `VITE_STANDALONE=true` directly from browser-safe workspace sources. The static build locks Browser Engine mode and makes zero `/api/` requests.

The repository includes [`firebase.json`](firebase.json) for Firebase Hosting. It serves `frontend/dist` with SPA rewrites (`**` to `/index.html`), security headers, and immutable caching for `/assets/**`.

## Documentation

- [Architecture](docs/architecture.md) — Monorepo layout, browser-safe core split, discrete-event clock, runner modes, and dual-mode frontend.
- [Simulation Protocol](docs/simulation-protocol.md) — `SimulationEvent` schema, metrics types, `ScenarioConfig`, HTTP/SSE endpoints, validation bounds, and shareable URL state.
- [Adding a Pattern](docs/adding-a-pattern.md) — Step-by-step guide to creating, testing, and wiring a new pattern workspace.
- [Contributing](CONTRIBUTING.md) — Prerequisites, verification workflow, workspace boundaries, and coding standards.

## Tech Stack

- **TypeScript 5.9** with strict mode, ESM, and npm workspaces
- **Simulation engine** (`@system-design-patterns/core`) with discrete-event `SimulationClock`, `SeededRandom`, `BaseNode`, and `SimulationRunner`
- **Express 4** with Server-Sent Events (SSE) and bounded token-bucket rate limiting
- **React 19** + Vite 6 + Tailwind CSS v4
- **React Flow** (`@xyflow/react`) for live interactive topology visualization and **zero-dependency pure-SVG architecture diagrams**
- **Vitest 3** and **ESLint 9** for deterministic testing and static analysis
- **Docker Compose** and **Firebase Hosting** for full-stack or static deployment

## Project Structure

```text
system-design-patterns/
├── packages/
│   └── core/            # Browser-safe engine, node classes, eval runner, and /node file loader
├── patterns/
│   ├── saga/            # Orchestrated transactions with compensating rollbacks
│   ├── cqrs/            # Command/query separation with event store and async projector
│   ├── load-balancer/   # Round-robin, least-connections, and consistent hash ring
│   ├── pub-sub/         # Topic-routed fan-out and consumer-group broker
│   ├── circuit-breaker/ # Closed → Open → Half-Open state machine
│   ├── bulkhead/        # Gateway with isolated fixed-capacity thread pools
│   └── rate-limiter/    # Open-loop token bucket with burst and refill controls
├── server/              # Express API, SSE streaming, rate limiter, and eval routes
├── frontend/            # React 19 lab supporting browser engine and SSE server modes
├── docs/                # Architecture, simulation protocol, and pattern authoring guides
├── docker-compose.yml   # Local and GHCR container deployment
└── firebase.json        # Static hosting configuration for frontend/dist
```

## License

MIT — see [LICENSE](./LICENSE).
