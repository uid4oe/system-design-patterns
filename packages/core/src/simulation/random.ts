/**
 * Deterministic PRNG using Mulberry32.
 * Same seed always produces the exact same sequence of numbers.
 */
export class SeededRandom {
  private state: number;

  constructor(seed: number) {
    this.state = seed | 0;
  }

  /** Returns a float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns a float in [min, max). */
  between(min: number, max: number): number {
    if (min > max) {
      throw new RangeError(`SeededRandom.between expects min <= max, received (${min}, ${max})`);
    }
    return min + this.next() * (max - min);
  }

  /** Returns true with the given probability (0 to 1). */
  chance(probability: number): boolean {
    if (probability <= 0) return false;
    if (probability >= 1) return true;
    return this.next() < probability;
  }

  /** Returns an integer in [min, max] (inclusive). */
  intBetween(min: number, max: number): number {
    if (min > max) {
      throw new RangeError(`SeededRandom.intBetween expects min <= max, received (${min}, ${max})`);
    }
    return Math.floor(this.between(min, max + 1));
  }
}
