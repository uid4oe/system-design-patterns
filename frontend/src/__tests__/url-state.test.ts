import { describe, it, expect } from "vitest";
import {
  buildDefaultScenarioConfig,
  decodeUrlState,
  encodeUrlState,
  resolveUrlSyncAction,
  scenarioFromPreset,
  type UrlAppState,
} from "../engine/url-state.ts";
import { canonicalizePartitions } from "../engine/scenario-utils.ts";
import { configMatchesPreset } from "../engine/shortcuts.ts";
import { LOCAL_PATTERNS, getPatternMetadata } from "../engine/local-registry.ts";
import { PATTERN_CONTENT } from "../data/pattern-content.ts";

const VALID_PATTERNS = LOCAL_PATTERNS.map((p) => p.name);

const PER_PATTERN_CASES: {
  pattern: string;
  tab: UrlAppState["tab"];
  speed: UrlAppState["speed"];
  autorun: boolean;
  config: NonNullable<UrlAppState["config"]>;
}[] = [
  {
    pattern: "saga",
    tab: "simulate",
    speed: 2,
    autorun: true,
    config: {
      requestCount: 9,
      requestsPerSecond: 7,
      concurrency: 2,
      seed: 777,
      patternParams: { compensationRetries: 2, stepLatencyMs: 120 },
      failureInjection: {
        nodeFailures: { inventory: 0.45 },
        networkLatency: { payment: 250 },
        partitions: [["inventory", "orchestrator"]],
      },
    },
  },
  {
    pattern: "cqrs",
    tab: "compare",
    speed: 0.5,
    autorun: false,
    config: {
      requestCount: 22,
      requestsPerSecond: 18,
      concurrency: 3,
      seed: 99,
      patternParams: { writeRatio: 0.7, projectionLagMs: 360, asyncProjection: false },
      failureInjection: {
        nodeFailures: { "event-store": 0.3 },
        partitions: [["event-store", "projector"]],
      },
    },
  },
  {
    pattern: "load-balancer",
    tab: "evals",
    speed: 4,
    autorun: true,
    config: {
      requestCount: 24,
      requestsPerSecond: 16,
      concurrency: 5,
      seed: 512,
      patternParams: {
        algorithm: "least-connections",
        failureThreshold: 2,
        recoveryCooldownMs: 2500,
      },
      failureInjection: {
        networkLatency: { "backend-1": 450 },
        partitions: [["backend-3", "lb"]],
      },
    },
  },
  {
    pattern: "pub-sub",
    tab: "simulate",
    speed: "instant",
    autorun: true,
    config: {
      requestCount: 15,
      requestsPerSecond: 12,
      concurrency: 4,
      seed: 333,
      patternParams: { deliveryMode: "consumer-group", topicCount: 3 },
      failureInjection: {
        nodeFailures: { "sub-2": 0.8 },
        partitions: [["broker", "sub-1"]],
      },
    },
  },
  {
    pattern: "circuit-breaker",
    tab: "simulate",
    speed: 2,
    autorun: true,
    config: {
      requestCount: 20,
      requestsPerSecond: 14,
      concurrency: 3,
      seed: 101,
      patternParams: { failureThreshold: 4, cooldownMs: 1500, halfOpenMaxProbes: 2 },
      failureInjection: {
        nodeFailures: { backend: 0.75 },
        networkLatency: { backend: 180 },
        partitions: [["backend", "breaker"]],
      },
    },
  },
  {
    pattern: "bulkhead",
    tab: "simulate",
    speed: 1,
    autorun: false,
    config: {
      requestCount: 30,
      requestsPerSecond: 25,
      concurrency: 6,
      seed: 204,
      patternParams: { maxConcurrency: 2, poolRouting: "weighted-a" },
      failureInjection: {
        networkLatency: { "service-a": 500 },
        partitions: [["pool-a", "service-a"]],
      },
    },
  },
  {
    pattern: "rate-limiter",
    tab: "simulate",
    speed: 4,
    autorun: true,
    config: {
      requestCount: 25,
      requestsPerSecond: 50,
      concurrency: 4,
      seed: 808,
      patternParams: { maxTokens: 10, refillRate: 6 },
      failureInjection: {
        nodeFailures: { backend: 0.2 },
        partitions: [["backend", "limiter"]],
      },
    },
  },
];

describe("url-state", () => {
  it("omits defaults for a clean bare URL and decodes empty search to lab defaults", () => {
    const sagaMeta = getPatternMetadata("saga");
    const bare: UrlAppState = {
      view: "lab",
      pattern: "saga",
      tab: "simulate",
      presetId: null,
      config: null,
      speed: 1,
      autorun: false,
    };

    expect(encodeUrlState(bare, sagaMeta)).toBe("");
    expect(
      encodeUrlState(
        { ...bare, config: buildDefaultScenarioConfig(sagaMeta) },
        sagaMeta,
      ),
    ).toBe("");
    expect(
      encodeUrlState(
        {
          ...bare,
          config: { ...buildDefaultScenarioConfig(sagaMeta), requestCount: 20 },
        },
        sagaMeta,
      ),
    ).toBe("?pattern=saga&req=20");
    expect(decodeUrlState("", VALID_PATTERNS, getPatternMetadata)).toEqual(bare);
  });

  it("encodes and decodes view=overview cleanly and ignores invalid views", () => {
    const overview: UrlAppState = {
      view: "overview",
      pattern: "saga",
      tab: "simulate",
      presetId: null,
      config: null,
      speed: 1,
      autorun: false,
    };

    const qs = encodeUrlState(overview, getPatternMetadata("saga"));
    expect(qs).toBe("?view=overview");
    expect(decodeUrlState(qs, VALID_PATTERNS, getPatternMetadata).view).toBe("overview");
    expect(decodeUrlState("?view=unknown", VALID_PATTERNS, getPatternMetadata).view).toBe("lab");
  });

  it("accepts query strings without a leading '?' and supports autorun=true", () => {
    const decoded = decodeUrlState(
      "pattern=cqrs&tab=evals&speed=instant&autorun=true",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(decoded.pattern).toBe("cqrs");
    expect(decoded.tab).toBe("evals");
    expect(decoded.speed).toBe("instant");
    expect(decoded.autorun).toBe(true);
  });

  it("encodes, decodes, and clamps explicit ?step=N deep links while omitting step when unset", () => {
    const stepZero = decodeUrlState("?step=0", VALID_PATTERNS, getPatternMetadata);
    expect(stepZero.pattern).toBe("saga");
    expect(stepZero.step).toBe(0);
    expect(encodeUrlState(stepZero, getPatternMetadata("saga"))).toBe("?pattern=saga&step=0");

    const midStep = decodeUrlState(
      "?pattern=cqrs&preset=async-projection-stale-reads&step=24",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(midStep.pattern).toBe("cqrs");
    expect(midStep.presetId).toBe("async-projection-stale-reads");
    expect(midStep.step).toBe(24);
    const cqrsMeta = getPatternMetadata("cqrs");
    const cqrsPreset = PATTERN_CONTENT["cqrs"]!.suggestedScenarios.find(
      (s) => s.id === "async-projection-stale-reads",
    )!;
    const encodedMid = encodeUrlState(midStep, cqrsMeta, cqrsPreset);
    expect(encodedMid).toBe("?pattern=cqrs&preset=async-projection-stale-reads&step=24");
    expect(decodeUrlState(encodedMid, VALID_PATTERNS, getPatternMetadata)).toEqual(midStep);

    expect(decodeUrlState("?step=-12", VALID_PATTERNS, getPatternMetadata).step).toBe(0);
    expect(decodeUrlState("?step=999999", VALID_PATTERNS, getPatternMetadata).step).toBe(50000);
    expect(decodeUrlState("?step=abc", VALID_PATTERNS, getPatternMetadata).step).toBeUndefined();
    expect("step" in decodeUrlState("", VALID_PATTERNS, getPatternMetadata)).toBe(false);
  });

  it.each(PER_PATTERN_CASES)(
    "round-trips full custom config, faults, and partitions for $pattern",
    (tc) => {
      const meta = getPatternMetadata(tc.pattern);
      const state: UrlAppState = {
        view: "lab",
        pattern: tc.pattern,
        tab: tc.tab,
        presetId: null,
        config: tc.config,
        speed: tc.speed,
        autorun: tc.autorun,
      };

      const encoded = encodeUrlState(state, meta);
      const decoded = decodeUrlState(encoded, VALID_PATTERNS, getPatternMetadata);
      expect(decoded).toEqual(state);
    },
  );

  it("keeps preset URLs compact and supports lossless overrides on top of presets", () => {
    const sagaMeta = getPatternMetadata("saga");
    const preset = PATTERN_CONTENT["saga"]!.suggestedScenarios.find(
      (s) => s.id === "saga-rollback-partition",
    )!;
    const presetConfig = scenarioFromPreset(preset, sagaMeta);

    const exactPresetState: UrlAppState = {
      view: "lab",
      pattern: "saga",
      tab: "simulate",
      presetId: preset.id,
      config: presetConfig,
      speed: 1,
      autorun: true,
    };

    const compactQs = encodeUrlState(exactPresetState, sagaMeta, preset);
    expect(compactQs).toBe("?pattern=saga&preset=saga-rollback-partition&autorun=1");
    expect(decodeUrlState(compactQs, VALID_PATTERNS, getPatternMetadata)).toEqual(
      exactPresetState,
    );

    const modifiedState: UrlAppState = {
      ...exactPresetState,
      config: {
        ...presetConfig,
        requestCount: 9,
        failureInjection: undefined,
      },
    };
    const modifiedQs = encodeUrlState(modifiedState, sagaMeta, preset);
    expect(modifiedQs).toContain("req=9");
    expect(modifiedQs).toContain("part=none");

    const decodedMod = decodeUrlState(modifiedQs, VALID_PATTERNS, getPatternMetadata);
    expect(decodedMod.presetId).toBe(preset.id);
    expect(decodedMod.config?.requestCount).toBe(9);
    expect(decodedMod.config?.failureInjection).toBeUndefined();
  });

  it("overrides a preset's node failure back to 0 losslessly", () => {
    const cbMeta = getPatternMetadata("circuit-breaker");
    const preset = PATTERN_CONTENT["circuit-breaker"]!.suggestedScenarios.find(
      (s) => s.id === "cascade-vs-circuit-breaker",
    )!;
    const baseCfg = scenarioFromPreset(preset, cbMeta);
    const clearedCfg = { ...baseCfg, failureInjection: undefined };

    const qs = encodeUrlState(
      {
        view: "lab",
        pattern: "circuit-breaker",
        tab: "simulate",
        presetId: preset.id,
        config: clearedCfg,
        speed: 1,
        autorun: false,
      },
      cbMeta,
      preset,
    );
    expect(qs).toContain("fail.backend=0");

    const decoded = decodeUrlState(qs, VALID_PATTERNS, getPatternMetadata);
    expect(decoded.config?.failureInjection).toBeUndefined();
  });

  it("overrides a preset's network latency back to 0 losslessly", () => {
    const bulkheadMeta = getPatternMetadata("bulkhead");
    const preset = PATTERN_CONTENT["bulkhead"]!.suggestedScenarios.find(
      (s) => s.id === "bulkhead-noisy-neighbor",
    )!;
    const baseCfg = scenarioFromPreset(preset, bulkheadMeta);
    const clearedCfg = { ...baseCfg, failureInjection: undefined };

    const qs = encodeUrlState(
      {
        view: "lab",
        pattern: "bulkhead",
        tab: "simulate",
        presetId: preset.id,
        config: clearedCfg,
        speed: 1,
        autorun: false,
      },
      bulkheadMeta,
      preset,
    );
    expect(qs).toContain("lat.service-a=0");

    const decoded = decodeUrlState(qs, VALID_PATTERNS, getPatternMetadata);
    expect(decoded.config?.failureInjection).toBeUndefined();
  });

  it("clamps out-of-range numeric values strictly to safe schema bounds", () => {
    const decoded = decodeUrlState(
      "?pattern=circuit-breaker&req=9999&rps=-10&c=500&seed=99999999&p.failureThreshold=99&p.cooldownMs=10&fail.backend=4.5&lat.backend=90000",
      VALID_PATTERNS,
      getPatternMetadata,
    );

    expect(decoded.config?.requestCount).toBe(500);
    expect(decoded.config?.requestsPerSecond).toBe(1);
    expect(decoded.config?.concurrency).toBe(20);
    expect(decoded.config?.seed).toBe(999999);
    expect(decoded.config?.patternParams?.["failureThreshold"]).toBe(10);
    expect(decoded.config?.patternParams?.["cooldownMs"]).toBe(200);
    expect(decoded.config?.failureInjection?.nodeFailures?.["backend"]).toBe(1);
    expect(decoded.config?.failureInjection?.networkLatency?.["backend"]).toBe(2000);
  });

  it("rejects invalid patterns, tabs, speeds, presets, params, non-injectable nodes, and bad partitions", () => {
    const decoded = decodeUrlState(
      "?pattern=xss-injected&tab=admin&speed=99x&preset=nope&p.unknown=123&p.stepLatencyMs=NaN&fail.orchestrator=1&lat.orchestrator=500&fail.fake=0.5&part=fake:node,order:order,single",
      VALID_PATTERNS,
      getPatternMetadata,
    );

    expect(decoded.pattern).toBe("saga");
    expect(decoded.tab).toBe("simulate");
    expect(decoded.speed).toBe(1);
    expect(decoded.presetId).toBeNull();
    expect(decoded.config).toBeNull();
  });

  it("ignores blank numeric query values without zeroing defaults or preset faults", () => {
    const blankParams = decodeUrlState(
      "?pattern=rate-limiter&p.maxTokens=&fail.backend=&lat.backend=",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(blankParams.config).toBeNull();

    const presetWithBlankFault = decodeUrlState(
      "?pattern=circuit-breaker&preset=cascade-vs-circuit-breaker&fail.backend=&p.failureThreshold=%20",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(presetWithBlankFault.config?.failureInjection?.nodeFailures?.["backend"]).toBe(1);
    expect(presetWithBlankFault.config?.patternParams?.["failureThreshold"]).toBe(2);
  });

  it("rejects invalid select and boolean pattern parameter values", () => {
    const lb = decodeUrlState(
      "?pattern=load-balancer&p.algorithm=random-evil&req=15",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(lb.config?.patternParams?.["algorithm"]).toBe("round-robin");

    const cqrs = decodeUrlState(
      "?pattern=cqrs&p.asyncProjection=maybe&req=15",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(cqrs.config?.patternParams?.["asyncProjection"]).toBe(true);
  });

  it("canonicalizes, deduplicates, and sorts network partitions deterministically", () => {
    const nodes = new Set(["orchestrator", "order", "payment", "inventory", "shipping"]);
    const result = canonicalizePartitions(
      [
        ["shipping", "orchestrator"],
        ["inventory", "orchestrator"],
        ["orchestrator", "inventory"],
        ["order", "order"],
        ["ghost", "order"],
        ["single-only"],
      ],
      nodes,
    );

    expect(result).toEqual([
      ["inventory", "orchestrator"],
      ["orchestrator", "shipping"],
    ]);

    const decoded = decodeUrlState(
      "?pattern=saga&part=shipping:orchestrator,inventory:orchestrator,orchestrator:inventory",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(decoded.config?.failureInjection?.partitions).toEqual([
      ["inventory", "orchestrator"],
      ["orchestrator", "shipping"],
    ]);
  });

  it("builds default scenario config from pattern metadata", () => {
    const meta = getPatternMetadata("rate-limiter");
    const def = buildDefaultScenarioConfig(meta);
    expect(def.concurrency).toBe(3);
    expect(def.patternParams).toEqual({ maxTokens: 5, refillRate: 3 });
  });

  it("never emits NaN or Infinity when encoding non-finite config inputs", () => {
    const sagaMeta = getPatternMetadata("saga");
    const encoded = encodeUrlState(
      {
        view: "lab",
        pattern: "saga",
        tab: "simulate",
        presetId: null,
        config: {
          requestCount: Number.NaN,
          requestsPerSecond: Number.POSITIVE_INFINITY,
          concurrency: Number.NEGATIVE_INFINITY,
          seed: Number.NaN,
          patternParams: {
            compensationRetries: Number.NaN,
            stepLatencyMs: Number.POSITIVE_INFINITY,
          },
          failureInjection: {
            nodeFailures: { inventory: Number.NaN },
            networkLatency: { payment: Number.POSITIVE_INFINITY },
          },
        },
        speed: 1,
        autorun: false,
      },
      sagaMeta,
    );

    expect(encoded).not.toContain("NaN");
    expect(encoded).not.toContain("Infinity");
    expect(encoded).toBe("");
  });

  it("snaps decoded numeric pattern parameters to def.step relative to def.min", () => {
    const cqrs = decodeUrlState(
      "?pattern=cqrs&p.writeRatio=0.56&p.projectionLagMs=133",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(cqrs.config?.patternParams?.["writeRatio"]).toBe(0.6);
    expect(cqrs.config?.patternParams?.["projectionLagMs"]).toBe(140);

    const saga = decodeUrlState(
      "?pattern=saga&p.stepLatencyMs=87",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(saga.config?.patternParams?.["stepLatencyMs"]).toBe(90);

    const lb = decodeUrlState(
      "?pattern=load-balancer&p.recoveryCooldownMs=630",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(lb.config?.patternParams?.["recoveryCooldownMs"]).toBe(750);
  });

  it("rejects non-edge node partition pairs such as order:shipping on Saga", () => {
    const nonEdge = decodeUrlState(
      "?pattern=saga&part=order:shipping",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(nonEdge.config).toBeNull();

    const mixed = decodeUrlState(
      "?pattern=saga&part=order:shipping,orchestrator:inventory",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(mixed.config?.failureInjection?.partitions).toEqual([
      ["inventory", "orchestrator"],
    ]);

    const sagaMeta = getPatternMetadata("saga");
    const encodedNonEdge = encodeUrlState(
      {
        view: "lab",
        pattern: "saga",
        tab: "simulate",
        presetId: null,
        config: {
          ...buildDefaultScenarioConfig(sagaMeta),
          failureInjection: {
            partitions: [["order", "shipping"]],
          },
        },
        speed: 1,
        autorun: false,
      },
      sagaMeta,
    );
    expect(encodedNonEdge).toBe("");
  });

  it("decodes preset overrides with part=none & req=20 accurately and flags preset mismatch", () => {
    const sagaMeta = getPatternMetadata("saga");
    const preset = PATTERN_CONTENT["saga"]!.suggestedScenarios.find(
      (s) => s.id === "saga-rollback-partition",
    )!;

    const decoded = decodeUrlState(
      "?pattern=saga&preset=saga-rollback-partition&part=none&req=20&autorun=1",
      VALID_PATTERNS,
      getPatternMetadata,
    );

    expect(decoded.view).toBe("lab");
    expect(decoded.pattern).toBe("saga");
    expect(decoded.tab).toBe("simulate");
    expect(decoded.presetId).toBe("saga-rollback-partition");
    expect(decoded.autorun).toBe(true);
    expect(decoded.config?.requestCount).toBe(20);
    expect(decoded.config?.requestsPerSecond).toBe(preset.requestsPerSecond);
    expect(decoded.config?.failureInjection).toBeUndefined();
    expect(configMatchesPreset(decoded.config!, preset, sagaMeta)).toBe(false);

    // Round-trip re-encoding preserves both overrides losslessly
    const reencoded = encodeUrlState(decoded, sagaMeta, preset);
    expect(reencoded).toContain("req=20");
    expect(reencoded).toContain("part=none");
    expect(decodeUrlState(reencoded, VALID_PATTERNS, getPatternMetadata)).toEqual(
      decoded,
    );
  });

  it("decodes ?pattern=saga&tab=evals&autorun=1 with tab: 'evals' and autorun: true", () => {
    const decoded = decodeUrlState(
      "?pattern=saga&tab=evals&autorun=1",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(decoded).toEqual({
      view: "lab",
      pattern: "saga",
      tab: "evals",
      presetId: null,
      config: null,
      speed: 1,
      autorun: true,
    });
  });

  it("gracefully clamps or ignores malformed negative, NaN, and out-of-range parameters", () => {
    const nonFiniteOnly = decodeUrlState(
      "?pattern=saga&req=NaN&rps=Infinity&c=-Infinity&seed=nope&p.stepLatencyMs=abc&fail.inventory=NaN&lat.payment=Infinity",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(nonFiniteOnly.pattern).toBe("saga");
    expect(nonFiniteOnly.config).toBeNull();

    const negativeAndOverflow = decodeUrlState(
      "?pattern=saga&req=-25&rps=0&c=-3&seed=-99&p.compensationRetries=-4&p.stepLatencyMs=999999&fail.inventory=-0.5&lat.payment=-250",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(negativeAndOverflow.config).toEqual({
      requestCount: 1,
      requestsPerSecond: 1,
      concurrency: 1,
      seed: 0,
      patternParams: {
        compensationRetries: 0,
        stepLatencyMs: 500,
      },
    });
  });

  it("falls back to 'saga' when an unknown pattern is supplied in the deep link", () => {
    const unknownBare = decodeUrlState(
      "?pattern=does-not-exist",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(unknownBare.pattern).toBe("saga");
    expect(unknownBare.presetId).toBeNull();
    expect(unknownBare.config).toBeNull();

    const unknownWithOverrides = decodeUrlState(
      "?pattern=totally-unknown&req=18&preset=cascade-vs-circuit-breaker",
      VALID_PATTERNS,
      getPatternMetadata,
    );
    expect(unknownWithOverrides.pattern).toBe("saga");
    expect(unknownWithOverrides.presetId).toBeNull();
    expect(unknownWithOverrides.config?.requestCount).toBe(18);
  });
});

describe("resolveUrlSyncAction", () => {
  it("skips history mutation on real popstate and updates prevNav cleanly", () => {
    const decision = resolveUrlSyncAction({
      popstateSeq: 1,
      lastHandledPopstateSeq: 0,
      prevNav: { view: "lab", pattern: "cqrs" },
      currentNav: { view: "lab", pattern: "saga" },
      currentUrl: "/",
      nextUrl: "/",
    });

    expect(decision).toEqual({
      action: "skip-popstate",
      nextHandledPopstateSeq: 1,
      nextPrevNav: { view: "lab", pattern: "saga" },
    });
  });

  it("emits pushState on pattern or view navigation immediately following a no-op popstate", () => {
    // 1. No-op popstate (e.g. hash change or URL decoding to identical view/pattern/state)
    const noopPopstate = resolveUrlSyncAction({
      popstateSeq: 1,
      lastHandledPopstateSeq: 0,
      prevNav: { view: "lab", pattern: "saga" },
      currentNav: { view: "lab", pattern: "saga" },
      currentUrl: "/#anchor",
      nextUrl: "/#anchor",
    });

    expect(noopPopstate).toEqual({
      action: "skip-popstate",
      nextHandledPopstateSeq: 1,
      nextPrevNav: { view: "lab", pattern: "saga" },
    });

    // 2. Subsequent user pattern switch MUST pushState (never swallowed)
    const afterPatternNav = resolveUrlSyncAction({
      popstateSeq: 1,
      lastHandledPopstateSeq: noopPopstate.nextHandledPopstateSeq,
      prevNav: noopPopstate.nextPrevNav,
      currentNav: { view: "lab", pattern: "cqrs" },
      currentUrl: "/#anchor",
      nextUrl: "/?pattern=cqrs#anchor",
    });

    expect(afterPatternNav).toEqual({
      action: "pushState",
      nextHandledPopstateSeq: 1,
      nextPrevNav: { view: "lab", pattern: "cqrs" },
    });

    // 3. Another no-op popstate followed by switching to Overview MUST also pushState
    const secondNoopPopstate = resolveUrlSyncAction({
      popstateSeq: 2,
      lastHandledPopstateSeq: afterPatternNav.nextHandledPopstateSeq,
      prevNav: afterPatternNav.nextPrevNav,
      currentNav: { view: "lab", pattern: "cqrs" },
      currentUrl: "/?pattern=cqrs",
      nextUrl: "/?pattern=cqrs",
    });
    expect(secondNoopPopstate.action).toBe("skip-popstate");

    const afterViewNav = resolveUrlSyncAction({
      popstateSeq: 2,
      lastHandledPopstateSeq: secondNoopPopstate.nextHandledPopstateSeq,
      prevNav: secondNoopPopstate.nextPrevNav,
      currentNav: { view: "overview", pattern: "cqrs" },
      currentUrl: "/?pattern=cqrs",
      nextUrl: "/?view=overview&pattern=cqrs",
    });

    expect(afterViewNav).toEqual({
      action: "pushState",
      nextHandledPopstateSeq: 2,
      nextPrevNav: { view: "overview", pattern: "cqrs" },
    });
  });

  it("emits replaceState for in-place tuning/tab/speed changes within the same view and pattern", () => {
    const decision = resolveUrlSyncAction({
      popstateSeq: 2,
      lastHandledPopstateSeq: 2,
      prevNav: { view: "lab", pattern: "saga" },
      currentNav: { view: "lab", pattern: "saga" },
      currentUrl: "/",
      nextUrl: "/?pattern=saga&req=20",
    });

    expect(decision).toEqual({
      action: "replaceState",
      nextHandledPopstateSeq: 2,
      nextPrevNav: { view: "lab", pattern: "saga" },
    });
  });

  it("emits none when nextUrl matches currentUrl", () => {
    const decision = resolveUrlSyncAction({
      popstateSeq: 2,
      lastHandledPopstateSeq: 2,
      prevNav: { view: "lab", pattern: "saga" },
      currentNav: { view: "lab", pattern: "saga" },
      currentUrl: "/?pattern=saga&req=20",
      nextUrl: "/?pattern=saga&req=20",
    });

    expect(decision).toEqual({
      action: "none",
      nextHandledPopstateSeq: 2,
      nextPrevNav: { view: "lab", pattern: "saga" },
    });
  });
});

describe("url-state security & resilience hardening", () => {
  it("bails cleanly to defaults when search string exceeds 8192 characters", () => {
    const oversized = `?pattern=cqrs&req=50&extra=${"a".repeat(8200)}`;
    const decoded = decodeUrlState(oversized, VALID_PATTERNS, getPatternMetadata);

    expect(decoded).toEqual({
      view: "lab",
      pattern: "saga",
      tab: "simulate",
      presetId: null,
      config: null,
      speed: 1,
      autorun: false,
    });
  });

  it("ignores forbidden prototype keys in query parameters without polluting prototypes", () => {
    const decoded = decodeUrlState(
      "?pattern=saga&p.__proto__=1&p.constructor=2&p.prototype=3&fail.__proto__=1&fail.constructor=1&lat.prototype=500&part=__proto__:constructor,prototype:order",
      VALID_PATTERNS,
      getPatternMetadata,
    );

    expect(decoded.config).toBeNull();
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("caps partition tokens to 64 entries on rawPart.split", () => {
    const filler = Array.from({ length: 64 }, () => "fake:node").join(",");
    const search = `?pattern=saga&part=${filler},orchestrator:inventory`;
    const decoded = decodeUrlState(search, VALID_PATTERNS, getPatternMetadata);

    // The 65th token (orchestrator:inventory) is beyond the 64-token cap
    expect(decoded.config).toBeNull();

    const withinCap = `?pattern=saga&part=${Array.from({ length: 63 }, () => "fake:node").join(",")},orchestrator:inventory`;
    const decodedWithin = decodeUrlState(withinCap, VALID_PATTERNS, getPatternMetadata);
    expect(decodedWithin.config?.failureInjection?.partitions).toEqual([
      ["inventory", "orchestrator"],
    ]);
  });

  it("handles duplicate query keys consistently with first-wins semantics across scalar and prefixed keys", () => {
    const decoded = decodeUrlState(
      "?pattern=saga&req=15&req=40&p.stepLatencyMs=100&p.stepLatencyMs=300&fail.inventory=0.25&fail.inventory=0.9&lat.payment=120&lat.payment=400",
      VALID_PATTERNS,
      getPatternMetadata,
    );

    expect(decoded.config?.requestCount).toBe(15);
    expect(decoded.config?.patternParams?.["stepLatencyMs"]).toBe(100);
    expect(decoded.config?.failureInjection?.nodeFailures?.["inventory"]).toBe(0.25);
    expect(decoded.config?.failureInjection?.networkLatency?.["payment"]).toBe(120);
  });
});
