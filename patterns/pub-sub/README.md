# Pub/Sub

Event-driven message broker simulator supporting concurrent fan-out, multi-topic routing, and round-robin consumer groups.

## Topology

```
publisher (30ms) → broker (20ms) → sub-1 (80ms)
                                 → sub-2 (100ms)
                                 → sub-3 (60ms)
```

## Parameters

| Key | Type | Default | Range / Options | Description |
| --- | --- | --- | --- | --- |
| `deliveryMode` | select | `"fan-out"` | `"fan-out"`, `"consumer-group"` | Deliver to every topic subscriber or one group member |
| `topicCount` | number | `1` | `1..3` | Active topics (`orders`, `payments`, `notifications`) |

## Behavior & Events

- Runs in **batch** arrival mode with default concurrency `2` and cycles published messages across active topics.
- Gates broker delivery on publisher success; publisher failures or `publisher ↔ broker` partitions stop at `["publisher"]`.
- Fans out concurrently to every matching subscriber in `fan-out` mode, or round-robins one member per topic group in `consumer-group` mode.
- Uses a fixed multi-topic subscription matrix:
  - `topicCount=1`: `orders` → `sub-1`, `sub-2`, `sub-3`.
  - `topicCount=2`: `orders` → `sub-1`, `sub-2`; `payments` → `sub-2`, `sub-3`.
  - `topicCount=3`: `orders` → `sub-1`, `sub-2`; `payments` → `sub-2`, `sub-3`; `notifications` → `sub-1`, `sub-3`.
- Records exact paths: `["publisher"]` on publisher failure or broker partition, and `["publisher", "broker", ...deliveredSubscribers]` otherwise.

## Metrics

- `fan_out_count`: Live count of successful subscriber deliveries emitted by `broker` per message (`unit: "deliveries"`).
- `total_deliveries`: Final count of successful subscriber deliveries across the run.
- `failed_deliveries`: Final count of failed or partitioned subscriber deliveries.
- `sub-1_messages` / `sub-2_messages` / `sub-3_messages`: Final count of messages processed by each subscriber.

## Fault Injection

All five nodes (`publisher`, `broker`, `sub-1`, `sub-2`, `sub-3`) accept `nodeFailures`, `networkLatency`, and `partitions` overrides.
A broker delivery succeeds as long as at least one target subscriber succeeds; it fails only when every target fails or is partitioned.

## Evaluation Scenarios

`src/eval/scenarios.json` benchmarks four deterministic scenarios:

- `simple_fanout`: Healthy single-topic fan-out across all three subscribers.
- `subscriber_failure`: Fault-injected `sub-2` failure verifying partial-delivery isolation.
- `consumer_group_balancing`: Single-topic `consumer-group` mode verifying balanced delivery across `sub-1`, `sub-2`, and `sub-3`.
- `multi_topic_fanout`: Three-topic (`orders`, `payments`, `notifications`) fan-out verifying topic-scoped routing and balanced delivery counts.
