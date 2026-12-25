import { describe, it, expect } from "vitest";
import { SimulationClock, SimulationAbortedError } from "../simulation/clock.js";

describe("SimulationClock", () => {
  it("starts at zero", () => {
    const clock = new SimulationClock();
    expect(clock.now()).toBe(0);
  });

  it("advances time by the specified amount", () => {
    const clock = new SimulationClock();
    clock.advance(100);
    expect(clock.now()).toBe(100);
    clock.advance(50);
    expect(clock.now()).toBe(150);
  });

  it("rejects negative or non-finite advances", () => {
    const clock = new SimulationClock();
    expect(() => clock.advance(-1)).toThrow(RangeError);
    expect(() => clock.advance(Number.NaN)).toThrow(RangeError);
    expect(() => clock.advance(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it("resets to zero", () => {
    const clock = new SimulationClock();
    clock.advance(500);
    clock.reset();
    expect(clock.now()).toBe(0);
  });

  it("delay() advances virtual time without real-time pause by default", async () => {
    const clock = new SimulationClock();
    const before = Date.now();
    await clock.delay(10000);
    const elapsed = Date.now() - before;

    expect(clock.now()).toBe(10000);
    expect(elapsed).toBeLessThan(100);
  });

  it("delay() with realTime=true pauses capped at 50ms", async () => {
    const clock = new SimulationClock();
    const before = Date.now();
    await clock.delay(200, true);
    const elapsed = Date.now() - before;

    expect(clock.now()).toBe(200);
    expect(elapsed).toBeGreaterThanOrEqual(40);
    expect(elapsed).toBeLessThan(200);
  });

  it("runScheduled() resolves concurrent delays in exact virtual-time order without summing latencies", async () => {
    const clock = new SimulationClock();
    const completionOrder: string[] = [];
    const measured: Record<string, number> = {};

    await clock.runScheduled(async () => {
      await Promise.all([
        (async () => {
          const t0 = clock.now();
          await clock.delay(80);
          measured["slow"] = clock.now() - t0;
          completionOrder.push("slow");
        })(),
        (async () => {
          const t0 = clock.now();
          await clock.delay(30);
          measured["fast"] = clock.now() - t0;
          completionOrder.push("fast");
        })(),
        (async () => {
          const t0 = clock.now();
          await clock.delay(50);
          measured["mid"] = clock.now() - t0;
          completionOrder.push("mid");
        })(),
      ]);
    });

    expect(completionOrder).toEqual(["fast", "mid", "slow"]);
    expect(measured).toEqual({ fast: 30, mid: 50, slow: 80 });
    expect(clock.now()).toBe(80);
  });

  it("runScheduled() produces identical ordering under realTime=false and realTime=true", async () => {
    const run = async (realTime: boolean) => {
      const clock = new SimulationClock();
      const order: string[] = [];
      await clock.runScheduled(async () => {
        await Promise.all([
          clock.delay(60, realTime).then(() => order.push(`a@${clock.now()}`)),
          clock.delay(20, realTime).then(() => order.push(`b@${clock.now()}`)),
          clock.delay(20, realTime).then(() => order.push(`c@${clock.now()}`)),
        ]);
      });
      return { order, now: clock.now() };
    };

    const virtual = await run(false);
    const live = await run(true);
    expect(live).toEqual(virtual);
    expect(virtual).toEqual({ order: ["b@20", "c@20", "a@60"], now: 60 });
  });

  it("runScheduled() awaits spawned background tasks before completing", async () => {
    const clock = new SimulationClock();
    const events: string[] = [];

    await clock.runScheduled(async () => {
      events.push(`write@${clock.now()}`);
      clock.spawn(async () => {
        await clock.delay(40);
        events.push(`projected@${clock.now()}`);
      });
      await clock.delay(10);
      events.push(`read@${clock.now()}`);
    });

    expect(events).toEqual(["write@0", "read@10", "projected@40"]);
    expect(clock.now()).toBe(40);
  });

  it("aborts cleanly when AbortSignal fires", async () => {
    const clock = new SimulationClock();
    const controller = new AbortController();

    const promise = clock.runScheduled(async () => {
      await clock.delay(500, true, controller.signal);
    }, controller.signal);

    controller.abort();
    await expect(promise).rejects.toBeInstanceOf(SimulationAbortedError);
  });

  it("unwinds finally blocks when aborted mid-realTime wait without hanging", async () => {
    const clock = new SimulationClock();
    const controller = new AbortController();
    let cleanedUp = false;

    const promise = clock.runScheduled(async () => {
      try {
        await clock.delay(500, true, controller.signal);
      } finally {
        cleanedUp = true;
      }
    }, controller.signal);

    setTimeout(() => controller.abort(), 10);
    await expect(promise).rejects.toBeInstanceOf(SimulationAbortedError);
    expect(cleanedUp).toBe(true);
    expect(clock.isScheduled()).toBe(false);
  });

  it("does not wedge schedulerDepth or pendingSpawns on synchronous throws", async () => {
    const clock = new SimulationClock();

    await expect(
      clock.runScheduled(() => {
        throw new Error("sync boom");
      }),
    ).rejects.toThrow("sync boom");
    expect(clock.isScheduled()).toBe(false);

    await expect(
      clock.runScheduled(async () => {
        clock.spawn(() => {
          throw new Error("spawn sync boom");
        });
      }),
    ).rejects.toThrow("spawn sync boom");
    expect(clock.isScheduled()).toBe(false);
  });

  it("cancels a per-call delay signal early without advancing virtual time", async () => {
    const clock = new SimulationClock();
    const perCall = new AbortController();

    await clock.runScheduled(async () => {
      const delayed = clock.delay(500, true, perCall.signal);
      setTimeout(() => perCall.abort(), 10);
      await expect(delayed).rejects.toBeInstanceOf(SimulationAbortedError);
    });

    expect(clock.now()).toBe(0);
  });
});
