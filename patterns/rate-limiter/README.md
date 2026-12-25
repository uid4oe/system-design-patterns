# Rate Limiter

Enforces request throughput limits with a token bucket that absorbs short bursts up to capacity and throttles sustained overload.

## Topology

```
client → limiter (5ms) → backend (50ms)
```

## Parameters

| Key | Type | Default | Range | Description |
| --- | --- | --- | --- | --- |
| `maxTokens` | number | `5` | `1..50` tokens | Maximum tokens held in the bucket (burst capacity) |
| `refillRate` | number | `3` | `1..50` tokens/s | Steady-state token refill rate per second |

## Behavior & Events

- Runs in **open-loop** arrival mode (default concurrency `3`) so arrival pacing matches `requestsPerSecond` independently of backend latency.
- Initializes `lastRefillTime` from the injected `SimulationClock` and refills tokens proportionally to elapsed virtual time.
- Transitions `active → degraded` when throttling an empty bucket and restores `degraded → active` once refilled tokens accept traffic.
- Records exact paths: `["limiter", "backend"]` when accepted and forwarded (even on backend failure), and `["limiter"]` when throttled or partitioned.

## Metrics

- `bucket_level`: Live ratio of remaining tokens to `maxTokens`, emitted on every accepted or rejected request.
- `accept_ratio`: Live cumulative acceptance ratio emitted per request and repeated in final summary metrics.
- `total_accepted` / `total_rejected`: Final counts of accepted and throttled requests.

## Fault Injection

Both `limiter` and `backend` accept `nodeFailures`, `networkLatency`, and `partitions` overrides via `applyFaultInjection`.
The UI marks `backend` as the injectable target.
Partitions between `limiter` and `backend` consume a token and return a recoverable partition error without reaching `backend`.

## Evaluation Scenarios

`src/eval/scenarios.json` benchmarks three deterministic scenarios:

- `under_limit`: Low arrival rate (`2 rps`) verifying `< 1%` error rate and `accept_ratio > 0.99`.
- `burst_overload`: High burst rate (`50 rps`) verifying throttling with `error_rate > 0.2` and `total_rejected > 10`.
- `high_capacity_override`: Higher `maxTokens` (`10`) and `refillRate` (`15`) sustaining `10 rps` with `< 1%` error rate.
