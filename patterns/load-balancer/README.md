# Load Balancer

Distributes incoming traffic across four backend instances with selectable routing algorithms, health ejection, and cooldown recovery probing.

## Topology

```
client → lb (10ms) → backend-1 (100ms)
                   → backend-2 (100ms)
                   → backend-3 (100ms)
                   → backend-4 (100ms)
```

## Parameters

| Key | Type | Default | Range / Options | Description |
| --- | --- | --- | --- | --- |
| `algorithm` | select | `"round-robin"` | `"round-robin"`, `"least-connections"`, `"consistent-hash"` | Backend selection strategy |
| `failureThreshold` | number | `3` | `1..10` failures | Consecutive failures before ejecting a backend |
| `recoveryCooldownMs` | number | `4000` | `500..20000` ms | Cooldown before probing an ejected backend for recovery |

## Behavior & Events

- Runs in **open-loop** arrival mode with default concurrency `3`.
- **Round-robin**: Cycles evenly across healthy backends.
- **Least-connections**: Picks the healthy backend with the fewest live active requests, using round-robin tie-breaking.
- **Consistent hash**: Places 100 virtual nodes per backend on a 32-bit FNV-1a ring with Murmur3 `fmix32` avalanche.
- Ejects a backend to `failed` after `failureThreshold` consecutive errors and probes it after `recoveryCooldownMs` to restore `healthy`.
- Emits a recoverable `error` (`"no healthy backends available"`) when every backend is ejected while awaiting probes.
- Records exact paths: `["lb"]` when `lb` is partitioned from the chosen backend or when no healthy backends remain, and `["lb", selectedBackend]` otherwise.

## Metrics

- `healthy_backends`: Live count of healthy backends emitted on ejection or recovery.
- `request_spread_stddev`: Final standard deviation of request counts across all four backends.
- `backend-1_requests` .. `backend-4_requests`: Final count of requests routed to each backend.

## Fault Injection

All nodes accept `nodeFailures`, `networkLatency`, and `partitions` overrides via `applyFaultInjection`.
The UI marks `backend-1`, `backend-2`, `backend-3`, and `backend-4` as injectable targets.
Partitions between `lb` and a backend count as consecutive failures toward ejection.

## Evaluation Scenarios

`src/eval/scenarios.json` benchmarks three deterministic scenarios:

- `even_distribution`: Healthy round-robin traffic verifying `< 1%` error rate and `request_spread_stddev < 1`.
- `backend_failure`: 100% `backend-3` failure verifying health ejection keeps `error_rate < 0.35`.
- `least_connections_uneven_latency`: Slow `backend-1` (`500ms`) under `least-connections` verifying `< 1%` error rate and fewer than 8 requests on `backend-1`.
