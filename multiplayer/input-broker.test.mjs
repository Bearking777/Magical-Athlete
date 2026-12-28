import test from "node:test";
import assert from "node:assert/strict";
import { createInputBroker } from "./input-broker.mjs";
import { createPlayerAction, PLAYER_ACTION_TYPES } from "./protocol.mjs";

test("publishes a prompt and resolves it with an authorized player's choice", async () => {
  let published;
  const broker = createInputBroker({ onPrompt: prompt => { published = prompt; } });
  const pending = broker.waitForAction({
    type: PLAYER_ACTION_TYPES.DRAFT_PICK,
    playerId: "p1",
    allowedChoices: ["hare", "rocket"],
    metadata: { round: 1 },
  });
  assert.equal(published.playerId, "p1");
  const result = broker.submit(createPlayerAction({
    actionId: "a1", type: PLAYER_ACTION_TYPES.DRAFT_PICK,
    playerId: "p1", turnId: published.turnId, value: "rocket",
  }));
  assert.equal(result.ok, true);
  assert.equal(await pending, "rocket");
  assert.equal(broker.getPendingPrompt(), null);
});

test("rejects wrong-player and illegal choices without clearing the prompt", async () => {
  const broker = createInputBroker();
  const pending = broker.waitForAction({
    type: PLAYER_ACTION_TYPES.RACE_PICK,
    playerId: "p2",
    allowedChoices: ["hare"],
  });
  const prompt = broker.getPendingPrompt();
  assert.equal(broker.submit(createPlayerAction({
    actionId: "wrong-player", type: PLAYER_ACTION_TYPES.RACE_PICK,
    playerId: "p3", turnId: prompt.turnId, value: "hare",
  })).code, "NOT_ACTIVE_PLAYER");
  assert.equal(broker.submit(createPlayerAction({
    actionId: "bad-choice", type: PLAYER_ACTION_TYPES.RACE_PICK,
    playerId: "p2", turnId: prompt.turnId, value: "rocket",
  })).code, "ILLEGAL_CHOICE");
  assert.equal(broker.getPendingPrompt().turnId, prompt.turnId);
  broker.submit(createPlayerAction({
    actionId: "good-choice", type: PLAYER_ACTION_TYPES.RACE_PICK,
    playerId: "p2", turnId: prompt.turnId, value: "hare",
  }));
  assert.equal(await pending, "hare");
});

test("prevents overlapping prompts", async () => {
  const broker = createInputBroker();
  const pending = broker.waitForAction({
    type: PLAYER_ACTION_TYPES.POWER_CONFIRM,
    playerId: "p1",
    allowedChoices: [true, false],
  });
  assert.throws(() => broker.waitForAction({
    type: PLAYER_ACTION_TYPES.POWER_CONFIRM,
    playerId: "p2",
    allowedChoices: [true, false],
  }), /already pending/);
  broker.cancelPending();
  await assert.rejects(pending, /cancelled/);
});

test("marks exact retries as duplicates and rejects action ID reuse", async () => {
  const broker = createInputBroker();
  const pending = broker.waitForAction({
    type: PLAYER_ACTION_TYPES.POWER_CONFIRM,
    playerId: "p1",
    allowedChoices: [true, false],
  });
  const prompt = broker.getPendingPrompt();
  const action = createPlayerAction({
    actionId: "same-id", type: PLAYER_ACTION_TYPES.POWER_CONFIRM,
    playerId: "p1", turnId: prompt.turnId, value: true,
  });
  assert.equal(broker.submit(action).duplicate, false);
  assert.equal(await pending, true);
  assert.equal(broker.submit(action).duplicate, true);
  assert.equal(broker.submit({ ...action, value: false }).code, "ACTION_ID_REUSE");
});

test("supports roll-request intents without allowing a client to choose the die result", async () => {
  const broker = createInputBroker();
  const pending = broker.waitForAction({
    type: PLAYER_ACTION_TYPES.ROLL_REQUEST,
    playerId: "p1",
    allowedChoices: [true],
  });
  const prompt = broker.getPendingPrompt();
  assert.equal(broker.submit(createPlayerAction({
    actionId: "roll-1", type: PLAYER_ACTION_TYPES.ROLL_REQUEST,
    playerId: "p1", turnId: prompt.turnId, value: 6,
  })).code, "ILLEGAL_CHOICE");
  broker.submit(createPlayerAction({
    actionId: "roll-2", type: PLAYER_ACTION_TYPES.ROLL_REQUEST,
    playerId: "p1", turnId: prompt.turnId, value: true,
  }));
  assert.equal(await pending, true);
});

test("cancels and closes safely", async () => {
  const broker = createInputBroker();
  const pending = broker.waitForAction({
    type: PLAYER_ACTION_TYPES.DRAFT_PICK, playerId: "p1", allowedChoices: ["hare"],
  });
  assert.equal(broker.cancelPending("timeout"), true);
  await assert.rejects(pending, /timeout/);
  broker.close();
  assert.equal(broker.isClosed, true);
  assert.throws(() => broker.waitForAction({
    type: PLAYER_ACTION_TYPES.DRAFT_PICK, playerId: "p1", allowedChoices: ["hare"],
  }), /closed/);
});

test("rejects submissions when no prompt is pending and malformed choice sets", () => {
  const broker = createInputBroker();
  const idleAction = createPlayerAction({
    actionId: "idle", type: PLAYER_ACTION_TYPES.DRAFT_PICK,
    playerId: "p1", turnId: "idle-turn", value: "hare",
  });
  assert.equal(broker.submit(idleAction).code, "NO_PENDING_ACTION");
  assert.throws(() => broker.waitForAction({
    type: PLAYER_ACTION_TYPES.DRAFT_PICK,
    playerId: "p1",
    allowedChoices: [{}],
  }), /primitive legal choice/);
});

test("rejects a pending engine input when asynchronous prompt persistence fails", async () => {
  const broker = createInputBroker({
    onPrompt: async () => { throw new Error("prompt storage unavailable"); },
  });
  const pending = broker.waitForAction({
    type: PLAYER_ACTION_TYPES.DRAFT_PICK,
    playerId: "p1",
    allowedChoices: ["hare"],
  });
  await assert.rejects(pending, /prompt storage unavailable/);
  assert.equal(broker.getPendingPrompt(), null);
});


test("exports and restores accepted action history through the input broker", async () => {
  const original = createInputBroker();
  const pending = original.waitForAction({
    type: PLAYER_ACTION_TYPES.DRAFT_PICK,
    playerId: "p1",
    allowedChoices: ["hare", "rocket"],
  });
  const prompt = original.getPendingPrompt();
  const accepted = createPlayerAction({
    actionId: "durable-action", type: PLAYER_ACTION_TYPES.DRAFT_PICK,
    playerId: "p1", turnId: prompt.turnId, value: "hare",
  });
  assert.equal(original.submit(accepted).ok, true);
  assert.equal(await pending, "hare");

  const restored = createInputBroker();
  assert.equal(restored.restoreActionHistory(JSON.parse(JSON.stringify(original.getActionHistory()))), 1);
  assert.equal(restored.submit(accepted).duplicate, true);
  assert.equal(restored.submit({ ...accepted, value: "rocket" }).code, "ACTION_ID_REUSE");
});


test("restores the prompt sequence alongside action history", () => {
  const broker = createInputBroker();
  assert.throws(() => broker.restoreActionHistory({ version: 1, actions: [], nextPromptNumber: 0 }), /recovery state is malformed/);
  assert.equal(broker.restoreActionHistory({ version: 1, actions: [], nextPromptNumber: 9 }), 0);
  const promptPending = broker.waitForAction({
    type: PLAYER_ACTION_TYPES.DRAFT_PICK,
    playerId: "p1",
    allowedChoices: ["hare"],
  });
  assert.equal(broker.getPendingPrompt().turnId, "prompt-9");
  broker.cancelPending("test cleanup");
  return assert.rejects(promptPending, /test cleanup/);
});
