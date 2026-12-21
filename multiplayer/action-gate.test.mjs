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
