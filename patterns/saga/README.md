# Saga

Orchestrated distributed transaction simulator coordinating sequential service steps with reverse-order compensation and bounded retries.

## Topology

```
client → orchestrator (0ms) → order (80ms)
                            → payment (80ms)
                            → inventory (80ms)
                            → shipping (80ms)
```

## Parameters

| Key | Type | Default | Range | Description |
| --- | --- | --- | --- | --- |
| `compensationRetries` | number | `1` | `0..3` | Retry attempts per failed compensating action |
| `stepLatencyMs` | number | `80` | `10..500` ms | Base processing latency for each saga service step |

## Behavior & Events

- Runs in **batch** arrival mode with default concurrency `1`.
- Invokes `order`, `payment`, `inventory`, and `shipping` directly from `orchestrator` in forward order.
- Compensates previously completed steps in reverse order whenever a step fails or is partitioned from `orchestrator`.
- Retries each failed compensating action up to `compensationRetries` times before marking the saga `compensation-failed`.
- Records exact traversed paths including both forward step calls and reverse compensation calls.

## Metrics

- `completion_count`: Live cumulative count of sagas that complete all four steps.
- `rollback_count`: Live cumulative count of sagas that roll back cleanly after a step failure.
- `completion_rate` / `rollback_rate`: Final ratios emitted when at least one saga completes, rolls back, or fails compensation.
- `compensation_failures`: Count of compensating actions that fail after all retries (emitted live on failure and in summary metrics).
- `avg_compensation_time_ms`: Average compensation duration emitted when at least one rollback executes compensations.

## Fault Injection

All five nodes accept `nodeFailures`, `networkLatency`, and `partitions` overrides via `applyFaultInjection`.
The UI marks `order`, `payment`, `inventory`, and `shipping` as injectable targets.
Network partitions between `orchestrator` and any step trigger the same rollback and compensation paths as step failures.

## Evaluation Scenarios

`src/eval/scenarios.json` benchmarks three deterministic scenarios:

- `happy_path`: 20 healthy sagas verifying `< 1%` error rate.
- `inventory_failure_50pct`: 50% `inventory` failure rate verifying `rollback_rate > 0.1`.
- `payment_failure_100pct`: 100% `payment` failure rate verifying `error_rate > 0.9`.
