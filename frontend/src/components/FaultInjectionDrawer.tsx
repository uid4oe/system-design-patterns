import { memo, useMemo, useRef } from "react";
import type { PatternMetadata } from "../types.ts";
import { FRONTEND_SCENARIO_BOUNDS } from "../engine/scenario-utils.ts";
import { CloseIcon, ScissorsIcon } from "./UiIcons.tsx";

export interface FaultInjectionDrawerProps {
  baseId: string;
  injectableNodes: PatternMetadata["nodes"];
  partitionableLinks: [string, string][];
  nodeFailures: Record<string, string>;
  networkLatency: Record<string, string>;
  partitions: [string, string][];
  activeFaultCount: number;
  isComputing: boolean;
  onClearFaults: () => void;
  onClose: () => void;
  onNodeFailureChange: (nodeId: string, value: string) => void;
  onNodeFailureBlur: (nodeId: string) => void;
  onNetworkLatencyChange: (nodeId: string, value: string) => void;
  onNetworkLatencyBlur: (nodeId: string) => void;
  onTogglePartition: (pair: [string, string]) => void;
}

export const FaultInjectionDrawer = memo(function FaultInjectionDrawer({
  baseId,
  injectableNodes,
  partitionableLinks,
  nodeFailures,
  networkLatency,
  partitions,
  activeFaultCount,
  isComputing,
  onClearFaults,
  onClose,
  onNodeFailureChange,
  onNodeFailureBlur,
  onNetworkLatencyChange,
  onNetworkLatencyBlur,
  onTogglePartition,
}: FaultInjectionDrawerProps) {
  const doneButtonRef = useRef<HTMLButtonElement>(null);
  const activePartitionKeys = useMemo(
    () => new Set(partitions.map(([a, b]) => `${a}:${b}`)),
    [partitions],
  );

  const handleClearFromHeader = () => {
    onClearFaults();
    doneButtonRef.current?.focus();
  };

  return (
    <div
      id={`${baseId}-fault-drawer`}
      role="region"
      aria-label="Fault, latency, and partition controls"
      className="mt-2 lg:mt-0 lg:absolute lg:bottom-full lg:left-0 lg:right-0 lg:z-30 lg:mb-2 lg:rounded-2xl lg:border lg:border-[var(--color-border-strong)] lg:sdp-popover-surface lg:backdrop-blur-xl lg:p-3 lg:max-h-72 flex flex-col animate-fade-in"
    >
      {/* Desktop anchored popover header */}
      <div className="hidden lg:flex shrink-0 items-center justify-between gap-2 pb-2 mb-2 border-b border-[var(--color-border-light)]">
        <div className="flex items-center gap-1.5">
          <span className="text-[11.5px] font-semibold text-[var(--color-text-primary)]">
            Fault, Latency &amp; Partitions
          </span>
          {activeFaultCount > 0 && (
            <span className="rounded-full bg-amber-100 dark:bg-amber-950/75 border border-amber-300/70 dark:border-amber-500/40 text-amber-900 dark:text-amber-200 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums">
              {activeFaultCount} active
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {activeFaultCount > 0 && (
            <button
              type="button"
              onClick={handleClearFromHeader}
              disabled={isComputing}
              className="min-h-6 inline-flex items-center rounded-md px-1.5 text-[10.5px] font-medium text-[var(--color-text-tertiary)] hover:text-red-700 dark:hover:text-red-400 hover:bg-red-50/70 dark:hover:bg-red-500/15 disabled:opacity-40 transition-colors"
            >
              Clear faults
            </button>
          )}
          <button
            ref={doneButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Done — close fault injection panel"
            className="min-h-6 inline-flex items-center gap-1 rounded-lg border border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-hover)] transition motion-safe:active:scale-[0.97]"
          >
            <span>Done</span>
            <CloseIcon className="h-3 w-3 shrink-0" strokeWidth={2.2} />
          </button>
        </div>
      </div>

      <div className="space-y-2 max-h-64 lg:max-h-none lg:flex-1 lg:min-h-0 overflow-y-auto custom-scrollbar pr-0.5">
        {injectableNodes.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-1.5">
            {injectableNodes.map((node) => {
              const failId = `${baseId}-fail-${node.id}`;
              const latId = `${baseId}-lat-${node.id}`;
              const baseLatency = node.defaultLatencyMs ?? 0;
              const failPct = nodeFailures[node.id] ?? "0";
              const latMs = networkLatency[node.id] ?? "";

              return (
                <div
                  key={node.id}
                  className="flex flex-col gap-2 lg:grid lg:grid-cols-[minmax(68px,1fr)_auto_auto] lg:items-center lg:gap-1.5 rounded-lg bg-[var(--color-surface-tertiary)] border border-[var(--color-border-light)] px-2.5 py-2 lg:px-2 lg:py-1"
                >
                  <div className="min-w-0 flex items-baseline justify-between gap-2 lg:block">
                    <span
                      title={node.id}
                      className="font-mono text-[12px] lg:text-[10.5px] font-semibold text-[var(--color-text-primary)] block truncate"
                    >
                      {node.id}
                    </span>
                    <span className="text-[11px] lg:text-[10px] text-[var(--color-text-tertiary)] block truncate tabular-nums">
                      base {baseLatency}ms
                    </span>
                  </div>

                  <div className="flex items-center gap-3 flex-wrap lg:contents">
                    <div className="flex items-center gap-1">
                      <label
                        htmlFor={failId}
                        className="text-[11px] lg:text-[10px] text-[var(--color-text-tertiary)]"
                      >
                        Fail
                      </label>
                      <input
                        id={failId}
                        type="number"
                        min={0}
                        max={100}
                        step={5}
                        value={failPct}
                        aria-label={`${node.id} failure rate percent`}
                        onChange={(e) => onNodeFailureChange(node.id, e.target.value)}
                        onBlur={() => onNodeFailureBlur(node.id)}
                        disabled={isComputing}
                        className="min-h-11 lg:min-h-0 w-20 lg:w-11 rounded-md bg-[var(--color-surface-input)] border border-[var(--color-border-control)] px-2 lg:px-1.5 py-1.5 lg:py-0.5 text-base lg:text-[10.5px] font-mono tabular-nums text-right text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:border-[var(--color-accent)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] transition-colors disabled:opacity-40"
                      />
                      <span className="text-[11px] lg:text-[10px] text-[var(--color-text-tertiary)]">%</span>
                    </div>

                    <div className="flex items-center gap-1">
                      <label
                        htmlFor={latId}
                        title={`Latency override for ${node.id} in ms (base ${baseLatency}ms)`}
                        className="text-[11px] lg:text-[10px] text-[var(--color-text-tertiary)]"
                      >
                        Lat
                      </label>
                      <input
                        id={latId}
                        type="number"
                        min={FRONTEND_SCENARIO_BOUNDS.latencyMs.min}
                        max={FRONTEND_SCENARIO_BOUNDS.latencyMs.max}
                        step={25}
                        value={latMs}
                        placeholder={String(baseLatency)}
                        title={`Latency override for ${node.id} in ms (base ${baseLatency}ms; leave blank for base)`}
                        aria-label={`Latency override for ${node.id} in ms (base ${baseLatency}ms)`}
                        onChange={(e) => onNetworkLatencyChange(node.id, e.target.value)}
                        onBlur={() => onNetworkLatencyBlur(node.id)}
                        disabled={isComputing}
                        className="min-h-11 lg:min-h-0 w-22 lg:w-13 rounded-md bg-[var(--color-surface-input)] border border-[var(--color-border-control)] px-2 lg:px-1.5 py-1.5 lg:py-0.5 text-base lg:text-[10.5px] font-mono tabular-nums text-right text-[var(--color-text-primary)] placeholder:text-[var(--color-text-tertiary)] focus-visible:outline-none focus-visible:border-[var(--color-accent)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] transition-colors disabled:opacity-40"
                      />
                      <span className="text-[11px] lg:text-[10px] text-[var(--color-text-tertiary)]">ms</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {partitionableLinks.length > 0 && (
          <div className="rounded-lg bg-[var(--color-surface-tertiary)] border border-[var(--color-border-light)] px-2.5 py-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-text-tertiary)]">
                Network Partitions (toggle link cut)
              </span>
              <span className="text-[10px] text-[var(--color-text-tertiary)] tabular-nums">
                {partitions.length}/{partitionableLinks.length} cut
              </span>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {partitionableLinks.map(([a, b]) => {
                const key = `${a}:${b}`;
                const isCut = activePartitionKeys.has(key);
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={isCut}
                    aria-label={`Partition link between ${a} and ${b}`}
                    disabled={isComputing}
                    onClick={() => onTogglePartition([a, b])}
                    className={`min-h-11 lg:min-h-6 inline-flex items-center gap-1.5 rounded-lg border px-3 lg:px-2 py-2 lg:py-0.5 font-mono text-[12px] lg:text-[10.5px] font-medium transition motion-safe:active:scale-[0.98] disabled:opacity-40 ${
                      isCut
                        ? "border-red-300 dark:border-red-500/45 bg-red-50 dark:bg-red-950/70 text-red-800 dark:text-red-200"
                        : "border-[var(--color-border-control)] bg-[var(--color-surface-elevated)] text-[var(--color-text-secondary)] hover:border-amber-500 hover:text-amber-900 dark:hover:text-amber-200"
                    }`}
                  >
                    <span>{a}</span>
                    {isCut ? (
                      <ScissorsIcon className="h-3 w-3 shrink-0" />
                    ) : (
                      <svg
                        className="h-3 w-3 shrink-0"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2}
                        aria-hidden="true"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M6.75 15.75 3 12m0 0 3.75-3.75M3 12h18m0 0-3.75-3.75M21 12l-3.75 3.75"
                        />
                      </svg>
                    )}
                    <span>{b}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
