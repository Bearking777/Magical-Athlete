import test from "node:test";
import assert from "node:assert/strict";
import { SeededRng } from "./seeded-rng.mjs";
import { createInputBroker } from "./input-broker.mjs";
import { createMultiplayerEngineHooks } from "./multiplayer-engine-hooks.mjs";
import { createPlayerAction, PLAYER_ACTION_TYPES } from "./protocol.mjs";

function setup() {
  const prompts = [];
  const broker = createInputBroker({ onPrompt: prompt => prompts.push(prompt) });
  const rng = new SeededRng("multiplayer-hooks-test");
  const hooks = createMultiplayerEngineHooks({
    broker,
    rng,
    playerIdsBySeat: ["user-a", "user-b", null, null],
  });
  return { prompts, broker, rng, hooks };
}

function submitPrompt(broker, prompt, value, actionId = "test-action") {
  return broker.submit(createPlayerAction({
    actionId,
    type: prompt.type,
    playerId: prompt.playerId,
    turnId: prompt.turnId,
    value,
  }));
}

test("maps configured human seats and bot seats into the engine", () => {
  const { hooks } = setup();
  assert.equal(hooks.isHumanPlayer(0), true);
  assert.equal(hooks.isHumanPlayer(1), true);
  assert.equal(hooks.isHumanPlayer(2), false);
  assert.equal(hooks.isHumanPlayer(3), false);
});

test("routes draft and race picks through the remote input broker", async () => {
  const { prompts, broker, hooks } = setup();
  const draft = hooks.askPick(1, ["hare", "rocket"], { kind: "draft", round: 0 });
  const draftPrompt = prompts.at(-1);
  assert.equal(draftPrompt.type, PLAYER_ACTION_TYPES.DRAFT_PICK);
  submitPrompt(broker, draftPrompt, "rocket", "draft-pick");
  assert.equal(await draft, "rocket");

  const racePick = hooks.askPick(0, ["coach", "legs"], { kind: "racePick", raceIndex: 2 });
  const racePrompt = prompts.at(-1);
  assert.equal(racePrompt.type, PLAYER_ACTION_TYPES.RACE_PICK);
  submitPrompt(broker, racePrompt, "legs", "race-pick");
  assert.equal(await racePick, "legs");
});

test("routes yes/no power prompts and target selections", async () => {
  const { prompts, broker, hooks } = setup();
  const confirm = hooks.askYesNo(1, "Duel?", "Challenge the other racer?");
  const confirmPrompt = prompts.at(-1);
  assert.equal(confirmPrompt.type, PLAYER_ACTION_TYPES.POWER_CONFIRM);
  submitPrompt(broker, confirmPrompt, true, "confirm");
  assert.equal(await confirm, true);

  const target = hooks.askTarget(0, "Choose target", ["hare", "coach"]);
  const targetPrompt = prompts.at(-1);
  assert.equal(targetPrompt.type, PLAYER_ACTION_TYPES.POWER_TARGET);
  submitPrompt(broker, targetPrompt, "coach", "target");
  assert.equal(await target, "coach");
});

test("requires an explicit roll request from humans but rolls bots server-side", async () => {
  const { prompts, broker, hooks, rng } = setup();
  const expected = new SeededRng("multiplayer-hooks-test").int(1, 7);
  const humanRoll = hooks.roll(0, "hare");
  const prompt = prompts.at(-1);
  assert.equal(prompt.type, PLAYER_ACTION_TYPES.ROLL_REQUEST);
  assert.deepEqual(prompt.allowedChoices, [true]);
  submitPrompt(broker, prompt, true, "roll");
  assert.equal(await humanRoll, expected);

  const promptCount = prompts.length;
  const botRoll = await hooks.roll(2, "rocket");
  assert.equal(prompts.length, promptCount);
  assert.ok(botRoll >= 1 && botRoll <= 6);
  assert.equal(typeof rng.snapshot().state, "number");
});

test("rejects invalid seat maps and missing snapshot-capable RNGs", () => {
  const { broker, rng } = setup();
  assert.throws(() => createMultiplayerEngineHooks({
    broker, rng, playerIdsBySeat: ["user-a"],
  }), /four verified IDs/);
  assert.throws(() => createMultiplayerEngineHooks({
    broker, rng: { next() {}, int() {} }, playerIdsBySeat: [null, null, null, null],
  }), /snapshot-capable/);
});
