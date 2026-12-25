import { memo } from "react";
import type { PatternMetadata, ScenarioConfig } from "../types.ts";
import { formatMetricNumber } from "../engine/playback.ts";
import {
  SCENARIO_BADGE_TONE_CLASSES,
  formatScenarioParamBadge,
  paramValuesEqual,
  type ScenarioBadgeTone,
} from "../engine/scenario-utils.ts";
import { ScissorsIcon } from "./UiIcons.tsx";

export interface ScenarioBadgeItem {
  key: string;
  label: string;
  partition?: [string, string];
  tone: ScenarioBadgeTone;
}

export interface BuildScenarioBadgesOptions {
  includeLoad?: boolean;
  includeSeed?: boolean;
  skipDefaultParams?: boolean;
}

export function buildScenarioBadges(
  config: ScenarioConfig,
  metadata?: PatternMetadata,
  options: BuildScenarioBadgesOptions = {},
): ScenarioBadgeItem[] {
  const {
    includeLoad = false,
    includeSeed = false,
    skipDefaultParams = false,
  } = options;
  const badges: ScenarioBadgeItem[] = [];

  if (includeLoad) {
    badges.push({
      key: `load-${config.requestCount}-${config.requestsPerSecond}`,
      label: `${config.requestCount} req · ${formatMetricNumber(config.requestsPerSecond)} rps`,
      tone: "neutral",
    });
  }

  if (includeSeed && config.seed !== undefined && Number.isFinite(config.seed)) {
    badges.push({
      key: `seed-${config.seed}`,
      label: `seed ${config.seed}`,
      tone: "neutral",
    });
  }

  if (
    config.concurrency !== undefined &&
    Number.isFinite(config.concurrency) &&
    config.concurrency > 1
  ) {
    badges.push({
      key: `conc-${config.concurrency}`,
      label: `c=${config.concurrency}`,
      tone: "neutral",
    });
  }

  if (config.failureInjection?.nodeFailures) {
    for (const [node, rate] of Object.entries(config.failureInjection.nodeFailures)) {
      if (Number.isFinite(rate) && rate > 0) {
        badges.push({
          key: `fail-${node}`,
          label: `${node} ${Math.round(rate * 100)}% fail`,
          tone: "danger",
        });
      }
    }
  }

  if (config.failureInjection?.networkLatency) {
    for (const [node, ms] of Object.entries(config.failureInjection.networkLatency)) {
      if (Number.isFinite(ms) && ms > 0) {
        badges.push({
          key: `lat-${node}`,
          label: `${node} ${Math.round(ms)}ms`,
          tone: "amber",
        });
      }
    }
  }

  if (config.failureInjection?.partitions) {
    for (const pair of config.failureInjection.partitions) {
      if (pair.length === 2 && pair[0] && pair[1]) {
        badges.push({
          key: `part-${pair[0]}-${pair[1]}`,
          label: `${pair[0]} partitioned from ${pair[1]}`,
          partition: [pair[0], pair[1]],
          tone: "danger",
        });
      }
    }
  }

  if (config.patternParams) {
    for (const [key, value] of Object.entries(config.patternParams)) {
      if (skipDefaultParams) {
        const def = metadata?.params.find((p) => p.key === key);
        if (def !== undefined && paramValuesEqual(value, def.defaultValue)) continue;
      }
      badges.push({
        key: `param-${key}`,
        label: formatScenarioParamBadge(key, value, metadata),
        tone: "accent",
      });
    }
  }

  return badges;
}

export interface ScenarioBadgesProps extends BuildScenarioBadgesOptions {
  config: ScenarioConfig;
  metadata?: PatternMetadata;
  className?: string;
  badgeClassName?: string;
}

export const ScenarioBadges = memo(function ScenarioBadges({
  config,
  metadata,
  includeLoad = false,
  includeSeed = false,
  skipDefaultParams = false,
  className = "flex items-center gap-1 flex-wrap",
  badgeClassName = "text-[10px]",
}: ScenarioBadgesProps) {
  const badges = buildScenarioBadges(config, metadata, {
    includeLoad,
    includeSeed,
    skipDefaultParams,
  });
  if (badges.length === 0) return null;

  return (
    <div className={className}>
      {badges.map((badge) => (
        <span
          key={badge.key}
          className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono font-medium tabular-nums ${badgeClassName} ${SCENARIO_BADGE_TONE_CLASSES[badge.tone]}`}
        >
          {badge.partition ? (
            <>
              <span>{badge.partition[0]}</span>
              <ScissorsIcon className="h-3 w-3 shrink-0" />
              <span className="sr-only">partitioned from</span>
              <span>{badge.partition[1]}</span>
            </>
          ) : (
            badge.label
          )}
        </span>
      ))}
    </div>
  );
});
