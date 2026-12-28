import test from "node:test";
import assert from "node:assert/strict";
import {
  ACTION_PROTOCOL_VERSION,
  PLAYER_ACTION_TYPES,
  createPlayerAction,
  validatePlayerAction,
} from "./protocol.mjs";

const context = {
  phase: "draft",
  activePlayerId: "player-1",
  turnId: "draft-round-1-pick-2",
  allowedChoices: ["hare", "rocket", "coach"],
};

const validAction = () => createPlayerAction({
  actionId: "action-001",
  type: PLAYER_ACTION_TYPES.DRAFT_PICK,
  playerId: "player-1",
  turnId: context.turnId,
  value: "hare",
});

test("creates a versioned, serializable intent", () => {
  const action = validAction();
  assert.equal(action.version, ACTION_PROTOCOL_VERSION);
  assert.deepEqual(JSON.parse(JSON.stringify(action)), action);
});

test("accepts an allowed choice from the active player in the current phase", () => {
  assert.equal(validatePlayerAction(validAction(), context).ok, true);
});

test("rejects an action from a non-active player", () => {
  const action = { ...validAction(), playerId: "player-2" };
  assert.equal(validatePlayerAction(action, context).code, "NOT_ACTIVE_PLAYER");
});

test("rejects a stale turn identifier", () => {
  const action = { ...validAction(), turnId: "previous-turn" };
  assert.equal(validatePlayerAction(action, context).code, "STALE_TURN");
});

test("rejects actions submitted in the wrong phase", () => {
  const action = { ...validAction(), type: PLAYER_ACTION_TYPES.RACE_PICK };
  assert.equal(validatePlayerAction(action, context).code, "WRONG_PHASE");
});

test("rejects choices that are not in the server-provided legal set", () => {
  const action = { ...validAction(), value: "banana" };
  assert.equal(validatePlayerAction(action, context).code, "ILLEGAL_CHOICE");
});

test("accepts boolean confirmation choices without trusting client state", () => {
  const action = createPlayerAction({
    actionId: "action-002",
    type: PLAYER_ACTION_TYPES.POWER_CONFIRM,
    playerId: "player-1",
    turnId: "power-turn-9",
    value: true,
  });
  const result = validatePlayerAction(action, {
    phase: "power-confirm",
    activePlayerId: "player-1",
    turnId: "power-turn-9",
    allowedChoices: [true, false],
  });
  assert.equal(result.ok, true);
});

test("rejects malformed and unsupported protocol messages", () => {
  assert.equal(validatePlayerAction(null, context).code, "INVALID_ACTION");
  assert.equal(
    validatePlayerAction({ ...validAction(), version: 99 }, context).code,
    "UNSUPPORTED_VERSION"
  );
  assert.throws(() => createPlayerAction({
    actionId: "x", type: "state.replace", playerId: "p", turnId: "t", value: {}
  }), TypeError);
});

test("strips untrusted extra fields before returning a validated action", () => {
  const action = { ...validAction(), score: 999, state: { winner: "client" } };
  const result = validatePlayerAction(action, context);
  assert.equal(result.ok, true);
  assert.equal("score" in result.action, false);
  assert.equal("state" in result.action, false);
});

test("accepts an explicit roll request as a versioned player intent", () => {
  const action = createPlayerAction({
    actionId: "roll-action-1",
    type: PLAYER_ACTION_TYPES.ROLL_REQUEST,
    playerId: "player-1",
    turnId: "roll-turn-1",
    value: true,
  });
  assert.equal(validatePlayerAction(action, {
    phase: "roll-request",
    activePlayerId: "player-1",
    turnId: "roll-turn-1",
    allowedChoices: [true],
  }).ok, true);
});
