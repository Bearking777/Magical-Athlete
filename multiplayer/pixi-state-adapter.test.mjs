import test from "node:test";
import assert from "node:assert/strict";
import { toPixiBoardModel } from "./pixi-state-adapter.mjs";

const base = {
  version: 1, scores: [3, 2, 1, 0],
  teams: [["baby"], ["banana"], [], []], raceIndex: 1,
  racers: [{ id: "baby", owner: 0, pos: 12, tripped: false,
    finished: false, eliminated: false, place: 0 }],
  raceOver: false,
};
test("maps authoritative state to a frozen Wild Wilds board model", () => {
  const model = toPixiBoardModel(base);
  assert.equal(model.track, "wild");
  assert.deepEqual(model.scores, [3, 2, 1, 0]);
  assert.equal(model.racers[0].pos, 12);
  assert.equal(Object.isFrozen(model.racers[0]), true);
  assert.equal(Object.isFrozen(model.teams[0]), true);
});
test("alternates to Mild Mile for even race indexes", () => {
  assert.equal(toPixiBoardModel({ ...base, raceIndex: 2 }).track, "mild");
});
test("rejects malformed scores, teams, and duplicate racers", () => {
  assert.throws(() => toPixiBoardModel({ ...base, scores: [1] }), /scores/);
  assert.throws(() => toPixiBoardModel({ ...base, teams: [] }), /teams/);
  assert.throws(() => toPixiBoardModel({ ...base, racers: [base.racers[0], base.racers[0]] }), /racer/);
});
