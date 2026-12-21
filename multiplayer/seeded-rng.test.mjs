import test from "node:test";
import assert from "node:assert/strict";
import { SeededRng, normalizeSeed } from "./seeded-rng.mjs";

test("same seed produces the same sequence", () => {
  const a = new SeededRng("cup-123");
  const b = new SeededRng("cup-123");
  assert.deepEqual(
    Array.from({ length: 20 }, () => a.next()),
    Array.from({ length: 20 }, () => b.next())
  );
});

test("snapshot and restore resume the exact sequence", () => {
  const rng = new SeededRng(42);
  rng.next();
  rng.next();
  const saved = rng.snapshot();
  const expected = Array.from({ length: 10 }, () => rng.next());

  const resumed = new SeededRng(999).restore(saved);
  assert.deepEqual(Array.from({ length: 10 }, () => resumed.next()), expected);
});

test("integer results stay inside the requested half-open range", () => {
  const rng = new SeededRng(7);
  for (let i = 0; i < 500; i += 1) {
    const value = rng.int(2, 8);
    assert.ok(value >= 2 && value < 8);
    assert.ok(Number.isInteger(value));
  }
});

test("shuffle is deterministic and does not mutate the source", () => {
  const source = ["a", "b", "c", "d", "e"];
  const first = new SeededRng(123).shuffle(source);
  const second = new SeededRng(123).shuffle(source);
  assert.deepEqual(first, second);
  assert.deepEqual(source, ["a", "b", "c", "d", "e"]);
  assert.deepEqual([...first].sort(), [...source].sort());
});

test("pick returns an item from the supplied collection", () => {
  const items = ["hare", "rocket", "coach"];
  assert.ok(items.includes(new SeededRng(5).pick(items)));
});

test("invalid inputs fail loudly", () => {
  assert.throws(() => normalizeSeed(Number.NaN), TypeError);
  assert.throws(() => new SeededRng(1).int(3, 3), RangeError);
  assert.throws(() => new SeededRng(1).pick([]), RangeError);
  assert.throws(() => new SeededRng(1).restore({ algorithm: "unknown" }), TypeError);
});
