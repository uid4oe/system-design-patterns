# CQRS

Separates write commands from read queries with event sourcing and asynchronous read-model projection to model eventual consistency.

## Topology

```
Write path: client → command-svc (150ms) → event-store (100ms) → projector (120ms) → read-model (20ms)
Read path:  client → query-svc (30ms) → read-model (20ms)
```

## Parameters

| Key | Type | Default | Range | Description |
| --- | --- | --- | --- | --- |
| `writeRatio` | number | `0.5` | `0.1..0.9` | Fraction of incoming requests routed to the write path |
| `projectionLagMs` | number | `120` | `0..1000` ms | Projector delay before persisted events reach `read-model` |
| `asyncProjection` | boolean | `true` | `true \| false` | Project events asynchronously after persistence |

## Behavior & Events

- Commands validate in `command-svc` and append immutable sequenced events to `event-store`.
- Async open-loop projection activates when `asyncProjection` is `true` and effective projector latency exceeds `0` ms.
- Effective projector latency uses `failureInjection.networkLatency["projector"]` when supplied, otherwise `projectionLagMs`.
- Synchronous mode (`asyncProjection: false` or `0` ms effective latency) runs in batch mode and updates `read-model` inline.
- Queries read directly from `read-model` and record stale reads whenever projected sequence trails `event-store`.
- Records exact paths: async writes end at `["command-svc", "event-store"]`; sync writes span `["command-svc", "event-store", "projector", "read-model"]`; reads span `["query-svc", "read-model"]`.

## Metrics

- `write_count` / `read_count` / `write_ratio`: Final breakdown of write commands and read queries.
- `stale_reads` / `stale_read_ratio`: Reads served behind the latest event sequence (`stale_reads` emits live and in summary metrics).
- `projection_lag_ms`: Measured delay between event persistence and projection (emitted live on projection and in summary metrics).
- `event_store_size`: Total events appended to `event-store` (emitted live on write and in summary metrics).

## Fault Injection

All five nodes (`command-svc`, `event-store`, `projector`, `read-model`, `query-svc`) accept `nodeFailures`, `networkLatency`, and `partitions` overrides.
Partitions along any write or read hop fail cleanly at the blocked link and omit unreached nodes from the request path.

## Evaluation Scenarios

`src/eval/scenarios.json` benchmarks three deterministic scenarios:

- `balanced_load`: Mixed healthy writes and reads verifying `error_rate < 0.05`.
- `event_store_failure`: 50% `event-store` failure verifying elevated `error_rate > 0.1`.
- `async_projection_staleness`: High `projectionLagMs` (`300ms`) verifying `< 1%` error rate, `stale_read_ratio > 0.05`, and `projection_lag_ms > 100`.
