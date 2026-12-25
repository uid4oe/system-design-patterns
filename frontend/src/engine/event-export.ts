import type { SimulationEvent } from "../types.ts";
import { sanitizeInlineText } from "./export-sanitize.ts";
import { formatMetricNumber } from "./playback.ts";

export interface EventLogExportOptions {
  patternName?: string;
  filter?: string;
  query?: string;
  steps?: readonly number[];
}

export function formatSimulationEventLine(event: SimulationEvent): string {
  switch (event.type) {
    case "node_start":
      return sanitizeInlineText(
        `${event.node} started (${event.role}${event.state ? `, ${event.state}` : ""})`,
      );
    case "processing":
      return sanitizeInlineText(`${event.node}: ${event.detail} [${event.requestId}]`);
    case "request_flow":
      return sanitizeInlineText(
        `${event.from} → ${event.to} [${event.requestId}]${event.label ? ` · ${event.label}` : ""}`,
      );
    case "node_state_change":
      return sanitizeInlineText(
        `${event.node}: ${event.from} → ${event.to} — ${event.reason}`,
      );
    case "node_end":
      return sanitizeInlineText(
        `${event.node} ended (${event.metrics.requestsHandled} req, ${Math.round(event.metrics.avgLatencyMs)}ms, ${event.metrics.errorsCount} err)`,
      );
    case "metric":
      return sanitizeInlineText(
        `${event.name}${event.node ? ` (${event.node})` : ""}: ${formatMetricNumber(event.value)} ${event.unit}`,
      );
    case "error":
      return sanitizeInlineText(
        `${event.node}: ${event.message}${event.recoverable ? "" : " (fatal)"}`,
      );
    case "done":
      return sanitizeInlineText(
        `Done — ${event.aggregateMetrics.totalRequests} requests in ${event.totalDurationMs}ms`,
      );
    default:
      return sanitizeInlineText(JSON.stringify(event));
  }
}

/** Format simulation events as readable `#index` plain-text lines for clipboard copy. */
export function formatEventLogText(
  events: readonly SimulationEvent[],
  options?: EventLogExportOptions,
): string {
  const lines: string[] = [];
  const headerParts: string[] = [];
  if (options?.patternName) {
    headerParts.push(sanitizeInlineText(options.patternName));
  }
  if (options?.filter && options.filter !== "all") {
    headerParts.push(`filter: ${sanitizeInlineText(options.filter)}`);
  }
  const trimmedQuery = options?.query?.trim();
  if (trimmedQuery) {
    headerParts.push(`query: "${sanitizeInlineText(trimmedQuery)}"`);
  }
  if (headerParts.length > 0) {
    headerParts.push(`${events.length} ${events.length === 1 ? "event" : "events"}`);
    lines.push(`# Event Log — ${headerParts.join(" · ")}`);
  }

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (!ev) continue;
    const rawStep = options?.steps?.[i];
    const step =
      typeof rawStep === "number" && Number.isFinite(rawStep) ? rawStep : i + 1;
    lines.push(
      `#${step} [${sanitizeInlineText(ev.type)}] ${formatSimulationEventLine(ev)}`,
    );
  }

  return lines.join("\n");
}

/** Format simulation events as pretty-printed JSON with export metadata. */
export function formatEventLogJson(
  events: readonly SimulationEvent[],
  options?: EventLogExportOptions,
): string {
  const hasMatchingSteps =
    options?.steps !== undefined && options.steps.length === events.length;
  return JSON.stringify(
    {
      pattern: options?.patternName ?? null,
      filter: options?.filter ?? "all",
      query: options?.query?.trim() ?? "",
      count: events.length,
      ...(hasMatchingSteps ? { steps: [...options.steps!] } : {}),
      events: [...events],
    },
    null,
    2,
  );
}
