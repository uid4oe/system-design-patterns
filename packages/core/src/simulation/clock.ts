export class SimulationAbortedError extends Error {
  constructor(message = "Simulation aborted") {
    super(message);
    this.name = "SimulationAbortedError";
  }
}

interface ScheduledTimer {
  wakeTime: number;
  seq: number;
  realTime: boolean;
  signal?: AbortSignal;
  aborted: boolean;
  resolve: () => void;
  reject: (err: Error) => void;
  cleanup: () => void;
}

async function drainMicrotasks(): Promise<void> {
  for (let i = 0; i < 16; i++) {
    await Promise.resolve();
  }
}

function waitRealTime(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new SimulationAbortedError());
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new SimulationAbortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Deterministic virtual clock with an optional discrete-event scheduler.
 *
 * Outside `runScheduled()`, `delay()` advances virtual time immediately for
 * simple sequential/unit usage. Inside `runScheduled()`, concurrent tasks
 * enqueue virtual wake timers resolved strictly in `(wakeTime, seq)` order,
 * preserving exact overlapping latencies and identical determinism across both
 * `realTime: false` and `realTime: true`.
 */
export class SimulationClock {
  private currentMs = 0;
  private schedulerDepth = 0;
  private seq = 0;
  private timers: ScheduledTimer[] = [];
  private pendingSpawns = 0;
  private spawnErrors: unknown[] = [];
  private activeSignal?: AbortSignal;

  /** Returns the current virtual time in milliseconds. */
  now(): number {
    return this.currentMs;
  }

  /** Advances virtual time by a non-negative finite number of milliseconds. */
  advance(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError(`SimulationClock.advance expects a non-negative finite number, received ${ms}`);
    }
    this.currentMs += ms;
  }

  /** Resets the clock and clears any queued scheduler state. */
  reset(): void {
    this.currentMs = 0;
    this.seq = 0;
    const oldTimers = this.timers.splice(0);
    for (const timer of oldTimers) {
      timer.cleanup();
    }
    this.pendingSpawns = 0;
    this.spawnErrors = [];
  }

  /** Returns true while the discrete-event scheduler loop is active. */
  isScheduled(): boolean {
    return this.schedulerDepth > 0;
  }

  /**
   * Register a background simulation task (for example, an async projection)
   * that must settle before `runScheduled()` completes.
   */
  spawn(task: () => Promise<void>): void {
    this.pendingSpawns++;
    void Promise.resolve()
      .then(task)
      .catch((err) => {
        if (!(err instanceof SimulationAbortedError)) {
          this.spawnErrors.push(err);
        }
      })
      .finally(() => {
        this.pendingSpawns--;
      });
  }

  /**
   * Simulated delay: advances virtual time and optionally pauses real time
   * for visualization (capped at 50ms per wake step).
   */
  async delay(ms: number, realTime = false, signal?: AbortSignal): Promise<void> {
    if (!Number.isFinite(ms) || ms < 0) {
      throw new RangeError(`SimulationClock.delay expects a non-negative finite number, received ${ms}`);
    }
    const effectiveSignal = signal ?? this.activeSignal;
    if (effectiveSignal?.aborted) {
      throw new SimulationAbortedError();
    }

    if (this.schedulerDepth > 0) {
      if (ms === 0) {
        return;
      }
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const onAbort = () => {
          if (settled) return;
          settled = true;
          entry.aborted = true;
          const idx = this.timers.indexOf(entry);
          if (idx >= 0) {
            this.timers.splice(idx, 1);
          }
          reject(new SimulationAbortedError());
        };
        const cleanup = () => {
          effectiveSignal?.removeEventListener("abort", onAbort);
        };
        const entry: ScheduledTimer = {
          wakeTime: this.currentMs + ms,
          seq: ++this.seq,
          realTime,
          signal: effectiveSignal,
          aborted: false,
          resolve: () => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve();
          },
          reject: (err: Error) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
          },
          cleanup,
        };
        effectiveSignal?.addEventListener("abort", onAbort, { once: true });
        this.timers.push(entry);
      });
      if (effectiveSignal?.aborted) {
        throw new SimulationAbortedError();
      }
      return;
    }

    this.advance(ms);
    if (realTime && ms > 0) {
      await waitRealTime(Math.min(ms, 50), effectiveSignal);
    }
  }

  /**
   * Execute an async workload under the discrete-event virtual clock scheduler.
   * All concurrent `clock.delay()` calls inside `fn` and spawned tasks resolve
   * strictly by `(wakeTime, seq)`.
   */
  async runScheduled<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      throw new SimulationAbortedError();
    }

    // Re-entrant calls share the outer scheduler loop.
    if (this.schedulerDepth > 0) {
      return fn();
    }

    this.schedulerDepth++;
    const prevSignal = this.activeSignal;
    this.activeSignal = signal;
    this.spawnErrors = [];

    let done = false;
    let resolvedValue!: T;
    let rejectedError: unknown;
    let hasError = false;
    let activeNext: ScheduledTimer | null = null;

    const abortPendingTimers = () => {
      const abortErr = new SimulationAbortedError();
      if (activeNext) {
        const current = activeNext;
        activeNext = null;
        current.reject(abortErr);
      }
      const pending = this.timers.splice(0);
      for (const timer of pending) {
        timer.reject(abortErr);
      }
    };

    try {
      const mainPromise = Promise.resolve()
        .then(fn)
        .then(
          (value) => {
            resolvedValue = value;
            done = true;
          },
          (err: unknown) => {
            rejectedError = err;
            hasError = true;
            done = true;
          },
        );

      while (!done || this.pendingSpawns > 0) {
        await drainMicrotasks();

        if (signal?.aborted) {
          abortPendingTimers();
          break;
        }

        if (done && this.pendingSpawns === 0) {
          break;
        }

        if (this.timers.length === 0) {
          await new Promise<void>((r) => setTimeout(r, 0));
          if (signal?.aborted) {
            abortPendingTimers();
            break;
          }
          if (this.timers.length === 0 && done && this.pendingSpawns === 0) {
            break;
          }
          continue;
        }

        this.timers.sort((a, b) => a.wakeTime - b.wakeTime || a.seq - b.seq);
        const next = this.timers.shift();
        if (!next || next.aborted) continue;
        activeNext = next;

        const delta = Math.max(0, next.wakeTime - this.currentMs);
        if (next.realTime && delta > 0) {
          const waitSignal =
            signal && next.signal && signal !== next.signal
              ? AbortSignal.any([signal, next.signal])
              : (next.signal ?? signal);
          try {
            await waitRealTime(Math.min(delta, 50), waitSignal);
          } catch (err) {
            if (err instanceof SimulationAbortedError) {
              if (signal?.aborted) {
                abortPendingTimers();
                break;
              }
              activeNext = null;
              continue;
            }
            throw err;
          }
        }

        if (signal?.aborted) {
          abortPendingTimers();
          break;
        }
        if (next.aborted) {
          activeNext = null;
          continue;
        }

        this.currentMs = Math.max(this.currentMs, next.wakeTime);
        activeNext = null;
        next.resolve();

        // Wake all timers targeting the same virtual timestamp in deterministic seq order.
        while (this.timers.length > 0 && (this.timers[0]?.wakeTime ?? Infinity) <= this.currentMs) {
          const sameTick = this.timers.shift();
          sameTick?.resolve();
        }
      }

      await mainPromise;
      await drainMicrotasks();

      if (signal?.aborted) {
        throw new SimulationAbortedError();
      }
      if (hasError) {
        throw rejectedError;
      }
      if (this.spawnErrors.length > 0) {
        throw this.spawnErrors[0];
      }
      return resolvedValue;
    } finally {
      abortPendingTimers();
      this.activeSignal = prevSignal;
      this.schedulerDepth--;
    }
  }
}
