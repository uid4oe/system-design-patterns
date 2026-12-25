# Circuit Breaker

Wraps downstream service calls in a `closed → open → half-open` state machine to fail fast during outages and recover safely via probes.

## Topology

```
client → breaker (0ms) → backend (30ms)
```

## Parameters

| Key | Type | Default | Range | Description |
| --- | --- | --- | --- | --- |
| `failureThreshold` | number | `3` | `1..10` failures | Consecutive failures required to open the circuit |
| `cooldownMs` | number | `3000` | `200..15000` ms | Open-state cooldown before half-open probes start |
| `halfOpenMaxProbes` | number | `1` | `1..5` probes | Consecutive successful probes required in half-open to close |

## Behavior & Events

- Runs in **batch** arrival mode with default concurrency `2`.
- Trips `closed → open` after `failureThreshold` consecutive backend failures or partitions.
- Transitions `open → half-open` once `cooldownMs` elapses, allowing up to `halfOpenMaxProbes` concurrent probes.
- Guards concurrent in-flight transitions with a state epoch so late completions never double-open or close a re-opened breaker.
- Records exact request paths: `["breaker", "backend"]` when forwarded (even on backend failure) and `["breaker"]` on fast-fail rejections or partitions.

## Metrics

- `fast_fail_count`: Live cumulative count of requests rejected while open or beyond the half-open probe limit.
- `consecutive_failures`: Emitted when tripping `closed → open` with the consecutive failure count.
- `recovery_detected`: Emitted (`value: 1`) when half-open probes succeed and transition `half-open → closed`.
- `fast_fail_ratio`: Final `rejectedCount / totalRequests` ratio; omitted when `totalRequests === 0`.

## Fault Injection

Both `breaker` and `backend` accept `nodeFailures`, `networkLatency`, and `partitions` overrides via `applyFaultInjection`.
The UI marks `backend` as the injectable target.
Partitions between `breaker` and `backend` count as backend failures and trip the breaker after `failureThreshold` attempts.

## Evaluation Scenarios

`src/eval/scenarios.json` benchmarks three deterministic scenarios:

- `healthy_traffic`: 50 healthy requests staying `closed` with `< 1%` error rate.
- `backend_failure_50pct`: 50% `backend` failure rate tripping the breaker with `fast_fail_ratio > 0.1`.
- `backend_down`: 100% `backend` failure verifying `error_rate > 0.5` and `fast_fail_ratio > 0.5`.
