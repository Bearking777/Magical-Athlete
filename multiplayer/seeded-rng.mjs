/**
 * Seeded random-number generator for deterministic Magical Athlete matches.
 *
 * Browser- and Node-compatible ES module. Keep one instance per match and
 * pass it into game logic; never use Math.random() for authoritative outcomes.
 */

export function normalizeSeed(seed) {
  if (typeof seed === "string") {
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i += 1) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0 || 0x6d2b79f5;
  }

  if (!Number.isFinite(seed)) {
    throw new TypeError("Seed must be a finite number or string.");
  }

  return (Math.trunc(seed) >>> 0) || 0x6d2b79f5;
}

export class SeededRng {
  constructor(seed) {
    this.seed = normalizeSeed(seed);
    this.state = this.seed;
  }

  /** Return a reproducible floating-point value in [0, 1). */
  next() {
    // Mulberry32: compact, fast, and deterministic across JS runtimes.
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let value = this.state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }

  /** Return an integer in [min, maxExclusive). */
  int(min, maxExclusive) {
    if (!Number.isInteger(min) || !Number.isInteger(maxExclusive) || maxExclusive <= min) {
      throw new RangeError("Expected integer bounds with maxExclusive greater than min.");
    }
    return min + Math.floor(this.next() * (maxExclusive - min));
  }

  /** Return one item from a non-empty array. */
  pick(items) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new RangeError("Cannot pick from an empty or non-array collection.");
    }
    return items[this.int(0, items.length)];
  }

  /** Return a shuffled copy; the input array is not modified. */
  shuffle(items) {
    if (!Array.isArray(items)) {
      throw new TypeError("Expected an array to shuffle.");
    }
    const result = [...items];
    for (let i = result.length - 1; i > 0; i -= 1) {
      const j = this.int(0, i + 1);
      [result[i], result[j]] = [result[j], result[i]];
    }
    return result;
  }

  /** Save this point in the random sequence for replay or reconnect. */
  snapshot() {
    return { algorithm: "mulberry32-v1", seed: this.seed, state: this.state >>> 0 };
  }

  /** Restore a compatible snapshot without advancing the sequence. */
  restore(snapshot) {
    if (
      !snapshot ||
      snapshot.algorithm !== "mulberry32-v1" ||
      !Number.isInteger(snapshot.seed) ||
      !Number.isInteger(snapshot.state)
    ) {
      throw new TypeError("Invalid or unsupported RNG snapshot.");
    }
    this.seed = normalizeSeed(snapshot.seed);
    this.state = snapshot.state >>> 0;
    return this;
  }
}
