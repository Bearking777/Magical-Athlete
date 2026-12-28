import test from "node:test";
import assert from "node:assert/strict";
import { SeededRng } from "./seeded-rng.mjs";
import { serializeEngineState, restoreEngineState, toPublicEngineSnapshot, ENGINE_STATE_VERSION } from "./engine-state.mjs";

function makeEngine(seed = "state-test") {
  return {
    rng: new SeededRng(seed),
    scores: [3, 4, 1, 0],
    teams: [["hare", "coach"], ["rocket", "legs"], ["banana", "gunk"], ["duelist", "baby"]],
    used: [["hare"], ["rocket"], [], []],
    log: ["Draft complete", "Race 1 underway"],
    raceIndex: 1,
    racers: [
      { id: "hare", owner: 0, pos: 30, tripped: false, finished: true, eliminated: false, place: 1 },
      { id: "rocket", owner: 1, pos: 12, tripped: true, finished: false, eliminated: false, place: 0 },
    ],
    finished: [],
    raceOver: false,
    chain: 2,
    scoochQueue: 1,
    duelsThisTurn: 0,
    leftover: "alchemist",
  };
}

test("serializes engine state as detached JSON-safe data", () => {
  const engine = makeEngine();
  engine.finished = [engine.racers[0]];
  const snapshot = serializeEngineState(engine);
  assert.equal(snapshot.version, ENGINE_STATE_VERSION);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(snapshot)));
  snapshot.teams[0].push("mouth");
  assert.equal(engine.teams[0].includes("mouth"), false);
});

test("restores state and relinks finish-order entries to racer objects", () => {
  const source = makeEngine();
  source.finished = [source.racers[0]];
  const snapshot = JSON.parse(JSON.stringify(serializeEngineState(source)));
  const target = makeEngine("different-seed");
  restoreEngineState(target, snapshot);
  assert.deepEqual(target.scores, source.scores);
  assert.deepEqual(target.teams, source.teams);
  assert.equal(target.finished[0], target.racers[0]);
  assert.equal(target.rng.next(), source.rng.next());
});

test("restores a state with no current race and no leftover racer", () => {
  const source = makeEngine();
  source.racers = [];
  source.finished = [];
  delete source.leftover;
  const target = makeEngine();
  restoreEngineState(target, serializeEngineState(source));
  assert.deepEqual(target.racers, []);
  assert.equal("leftover" in target, false);
});

test("rejects unsupported versions and malformed racer records", () => {
  const snapshot = serializeEngineState(makeEngine());
  assert.throws(() => restoreEngineState(makeEngine(), { ...snapshot, version: 99 }), RangeError);
  assert.throws(() => serializeEngineState({ ...makeEngine(), racers: [{ id: "unknown" }] }), TypeError);
});

test("rejects inconsistent finish-order references", () => {
  const snapshot = serializeEngineState(makeEngine());
  snapshot.finishedIds = ["rocket"];
  assert.throws(() => restoreEngineState(makeEngine(), snapshot), TypeError);
});

test("rejects snapshots whose RNG configuration cannot be restored", () => {
  const snapshot = serializeEngineState(makeEngine());
  assert.throws(() => restoreEngineState({ ...makeEngine(), rng: null }, snapshot), TypeError);
  const noRng = { ...makeEngine(), rng: null };
  const noRngSnapshot = { ...snapshot, rng: null };
  assert.doesNotThrow(() => restoreEngineState(noRng, noRngSnapshot));
});

test("supports compact snapshots that omit presentation log history", () => {
  const snapshot = serializeEngineState(makeEngine(), { includeLog: false });
  assert.deepEqual(snapshot.log, []);
});

test("public snapshots omit the seeded RNG state", () => {
  const serverSnapshot = serializeEngineState(makeEngine());
  const publicSnapshot = toPublicEngineSnapshot(serverSnapshot);
  assert.equal("rng" in publicSnapshot, false);
  assert.equal("rng" in serverSnapshot, true);
});

test("rejects snapshots from an unknown RNG algorithm before mutating an engine", () => {
  const source = makeEngine();
  const snapshot = serializeEngineState(source);
  snapshot.rng.algorithm = "unknown-rng-v9";
  const target = makeEngine("target-seed");
  const before = target.rng.snapshot();
  assert.throws(() => restoreEngineState(target, snapshot), /rng snapshot is malformed/);
  assert.deepEqual(target.rng.snapshot(), before);
});
