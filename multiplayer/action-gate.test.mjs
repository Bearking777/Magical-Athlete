import test from "node:test";
import assert from "node:assert/strict";
import { createActionGate } from "./action-gate.mjs";
import { createPlayerAction, PLAYER_ACTION_TYPES } from "./protocol.mjs";

let phase = "draft";
let turnId = "turn-1";
const getContext = () => ({
  phase,
  activePlayerId: "player-1",
  turnId,
  allowedChoices: ["hare", "rocket"],
});
const makeAction = (overrides = {}) => createPlayerAction({
  actionId: "action-1",
  type: PLAYER_ACTION_TYPES.DRAFT_PICK,
  playerId: "player-1",
  turnId,
  value: "hare",
  ...overrides,
});

test("accepts a valid action once and marks an exact retry as duplicate", () => {
  const gate = createActionGate({ getContext });
  const action = makeAction();
  assert.equal(gate.accept(action).duplicate, false);
  assert.equal(gate.accept(action).duplicate, true);
  assert.equal(gate.rememberedActionCount, 1);
});

test("rejects reuse of an action ID for a different payload", () => {
  const gate = createActionGate({ getContext });
  gate.accept(makeAction());
  const reused = makeAction({ value: "rocket" });
  assert.equal(gate.accept(reused).code, "ACTION_ID_REUSE");
});

test("does not remember invalid actions", () => {
  const gate = createActionGate({ getContext });
  const invalid = makeAction({ value: "not-available" });
  assert.equal(gate.accept(invalid).ok, false);
  assert.equal(gate.rememberedActionCount, 0);
});

test("evaluates each new action against the latest authoritative context", () => {
  const gate = createActionGate({ getContext });
  const action = makeAction();
  turnId = "turn-2";
  assert.equal(gate.accept(action).code, "STALE_TURN");
  turnId = "turn-1";
});

test("evicts oldest IDs when the configured cache limit is reached", () => {
  const gate = createActionGate({ getContext, maxRememberedActions: 2 });
  gate.accept(makeAction({ actionId: "one" }));
  gate.accept(makeAction({ actionId: "two" }));
  gate.accept(makeAction({ actionId: "three" }));
  assert.equal(gate.rememberedActionCount, 2);
  assert.equal(gate.accept(makeAction({ actionId: "one" })).duplicate, false);
});

test("requires a context provider and a positive cache limit", () => {
  assert.throws(() => createActionGate({}), TypeError);
  assert.throws(() => createActionGate({ getContext, maxRememberedActions: 0 }), RangeError);
});

test("returns the sanitized stored action for a retry with extra fields", () => {
  const gate = createActionGate({ getContext });
  gate.accept(makeAction());
  const retry = { ...makeAction(), score: 999 };
  const result = gate.accept(retry);
  assert.equal(result.duplicate, true);
  assert.equal("score" in result.action, false);
});

test("does not throw when a reused action ID carries a circular payload", () => {
  const gate = createActionGate({ getContext });
  gate.accept(makeAction());
  const circular = {};
  circular.self = circular;
  const retry = { ...makeAction(), value: circular };
  assert.equal(gate.accept(retry).code, "ACTION_ID_REUSE");
});


test("exports and restores accepted action history for deterministic retry handling", () => {
  const original = createActionGate({ getContext, maxRememberedActions: 3 });
  const first = makeAction({ actionId: "persisted-one" });
  const second = makeAction({ actionId: "persisted-two", value: "rocket" });
  assert.equal(original.accept(first).ok, true);
  assert.equal(original.accept(second).ok, true);

  const saved = JSON.parse(JSON.stringify(original.snapshot()));
  const restored = createActionGate({ getContext, maxRememberedActions: 3 });
  assert.equal(restored.restore(saved), 2);
  assert.equal(restored.accept(first).duplicate, true);
  assert.equal(restored.accept({ ...first, value: "rocket" }).code, "ACTION_ID_REUSE");
  assert.equal(restored.rememberedActionCount, 2);
});

test("rejects malformed action history atomically and refuses overwrite", () => {
  const gate = createActionGate({ getContext, maxRememberedActions: 3 });
  const malformed = {
    version: 1,
    actions: [
      makeAction({ actionId: "valid" }),
      makeAction({ actionId: "duplicate" }),
      makeAction({ actionId: "duplicate" }),
    ],
  };
  assert.throws(() => gate.restore(malformed), /malformed or duplicate/);
  assert.equal(gate.rememberedActionCount, 0);
  assert.equal(gate.restore({ version: 1, actions: [makeAction()] }), 1);
  assert.throws(() => gate.restore({ version: 1, actions: [] }), /empty gate/);
});
