# Bulkhead

Isolates downstream services behind dedicated fixed-capacity thread pools so overload on one service never exhausts capacity for healthy peers.

## Topology

```
client → gateway (5ms) → pool-a (5ms) → service-a (150ms)
                       → pool-b (5ms) → service-b (100ms)
                       → pool-c (5ms) → service-c (80ms)
```

## Parameters

| Key | Type | Default | Range / Options | Description |
| --- | --- | --- | --- | --- |
| `maxConcurrency` | number | `3` | `1..10` slots | Maximum concurrent in-flight requests per isolated pool |
| `poolRouting` | select | `"round-robin"` | `"round-robin"`, `"weighted-a"` | Traffic split: even 33/33/33% or weighted 60/20/20% toward `service-a` |

## Behavior & Events

- Runs in **open-loop** arrival mode (default concurrency `3`) so slow downstream calls overlap with new arrivals.
- Rejects excess requests immediately (`rejected-by-<pool>`) when a pool reaches `maxConcurrency`.
- Transitions saturated pools `active → degraded`, then restores `degraded → active` when a slot frees.
- Records exact traversed request paths:
  - `["gateway"]` on gateway-level partitions (`gateway` partitioned from target pool or service).
  - `["gateway", "<pool>"]` on pool capacity rejections or pool-to-service partitions.
  - `["gateway", "<pool>", "<service>"]` when forwarded to the backend service.

## Metrics

- `pool-a_utilization` / `pool-b_utilization` / `pool-c_utilization`: Live slot utilization ratio emitted on slot acquire and release.
- `pool-a_rejected` / `pool-b_rejected` / `pool-c_rejected`: Cumulative rejection count emitted live on saturation and in final summary metrics.
- `pool-a_accepted` / `pool-b_accepted` / `pool-c_accepted`: Final count of accepted requests per pool.

## Fault Injection

All nodes accept `nodeFailures`, `networkLatency`, and `partitions` overrides via `applyFaultInjection`.
The UI marks `service-a`, `service-b`, and `service-c` as injectable targets.
Partitions on `gateway ↔ pool`, `gateway ↔ service`, or `pool ↔ service` return recoverable partition errors.

## Evaluation Scenarios

`src/eval/scenarios.json` benchmarks four deterministic scenarios:

- `normal_traffic`: Balanced load verifying `< 1%` error rate and zero `pool-a` rejections.
- `service_a_slowdown_isolation`: High latency (`450ms`) on `service-a` saturating `pool-a` while `pool-b` and `pool-c` stay rejection-free.
- `weighted_burst_isolation`: `weighted-a` burst load saturating `pool-a` while isolating `pool-b` and `pool-c`.
- `service_a_failure`: 100% `service-a` failure keeping `pool-b` and `pool-c` rejection-free with `error_rate < 0.5`.
