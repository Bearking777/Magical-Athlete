import test from "node:test";
import assert from "node:assert/strict";
import { createAuthoritativeMatch } from "./authoritative-match.mjs";
import { createPlayerAction } from "./protocol.mjs";

test("runs a complete four-race cup with human seats and server-controlled dice", async () => {
  let match;
  let actionNumber = 0;
  const prompts = [];
  const snapshots = [];
  const events = [];
  const rolls = [];
  match = createAuthoritativeMatch({
    roomId: "room-full-cup",
    playerIdsBySeat: ["human-a", "human-b", null, null],
    seed: "full-cup-seed",
    onPrompt(prompt) {
      prompts.push(prompt);
      const value = prompt.type === "roll.request"
        ? true
        : prompt.type === "power.confirm"
          ? false
          : prompt.allowedChoices[0];
      if (prompt.type === "roll.request") rolls.push(value);
      queueMicrotask(() => match.submitAction(createPlayerAction({
        actionId: `auto-${++actionNumber}`,
        type: prompt.type,
        playerId: prompt.playerId,
        turnId: prompt.turnId,
        value,
      })));
    },
    onSnapshot(snapshot) { snapshots.push(snapshot); },
    onEvent(event) { events.push(event); },
  });

  const standings = await match.start();
  assert.equal(match.getStatus(), "completed");
  assert.equal(match.getRecoveryStatus().phase, "cup-complete");
  assert.equal(match.getRecoveryStatus().safeCheckpoint, true);
  assert.equal(standings.length, 4);
  assert.equal(prompts.some(prompt => prompt.playerId === "human-a"), true);
  assert.equal(prompts.some(prompt => prompt.playerId === "human-b"), true);
  assert.ok(rolls.length > 0);
  assert.equal(rolls.every(value => value === true), true);
  assert.equal(match.getPendingPrompt(), null);
  assert.ok(snapshots.length > 0);
  assert.ok(events.some(event => event.type === "move" && event.data && typeof event.data.racer === "string"));
  assert.ok(events.some(event => event.type === "turnComplete"));
  assert.ok(events.some(event => event.type === "cupPhase" && event.data.phase === "cup-drafting"));
  assert.ok(events.some(event => event.type === "cupPhase" && event.data.phase === "race-selection"));
  assert.ok(events.some(event => event.type === "cupPhase" && event.data.phase === "race-advancing"));
  assert.ok(events.some(event => event.type === "cupPhase" && event.data.phase === "cup-complete"));
  assert.ok(snapshots.some(snapshot => snapshot.execution?.phase === "race-selection"));
  assert.ok(snapshots.some(snapshot => snapshot.execution?.phase === "race-advancing"));
  assert.ok(snapshots.some(snapshot => snapshot.execution?.phase === "between-turns"));
  assert.equal(snapshots.every(snapshot => snapshot.log.length === 0), true);
  assert.equal(snapshots.every(snapshot => !("rng" in snapshot)), true);
  assert.equal("rng" in match.getSnapshot(), true);
  assert.equal(match.getSnapshot().raceIndex, 3);
});

test("rejects unauthorized input without advancing the pending prompt", async () => {
  let match;
  let resolvePrompt;
  const promptReady = new Promise(resolve => { resolvePrompt = resolve; });
  match = createAuthoritativeMatch({
    roomId: "room-invalid-input",
    playerIdsBySeat: ["human-a", null, null, null],
    seed: "invalid-input-seed",
    onPrompt: resolvePrompt,
  });
  const completion = match.start();
  const prompt = await promptReady;
  const result = match.submitAction(createPlayerAction({
    actionId: "wrong-user",
    type: prompt.type,
    playerId: "attacker",
    turnId: prompt.turnId,
    value: prompt.allowedChoices[0],
  }));
  assert.equal(result.code, "NOT_ACTIVE_PLAYER");
  assert.equal(match.getPendingPrompt().turnId, prompt.turnId);
  match.close("test cleanup");
  await assert.rejects(completion, /test cleanup/);
  assert.equal(match.getStatus(), "closed");
});

test("allows one start and exposes snapshots while a prompt is pending", async () => {
  let resolvePrompt;
  const promptReady = new Promise(resolve => { resolvePrompt = resolve; });
  const match = createAuthoritativeMatch({
    roomId: "room-start-once",
    playerIdsBySeat: ["human-a", null, null, null],
    seed: "start-once-seed",
    onPrompt: resolvePrompt,
  });
  const completion = match.start();
  await promptReady;
  assert.throws(() => match.start(), /only be started once/);
  const snapshot = match.getSnapshot();
  assert.equal(snapshot.version, 1);
  assert.ok(snapshot.rng);
  match.close("test cleanup");
  await assert.rejects(completion, /test cleanup/);
});

test("does not accept actions before start or after completion", async () => {
  const match = createAuthoritativeMatch({
    roomId: "room-lifecycle",
    playerIdsBySeat: [null, null, null, null],
    seed: "lifecycle-seed",
  });
  assert.equal(match.submitAction({}).code, "MATCH_NOT_RUNNING");
  const standings = await match.start();
  assert.equal(standings.length, 4);
  assert.equal(match.submitAction({}).code, "MATCH_NOT_RUNNING");
});
test("fails the match instead of advancing when a durable snapshot checkpoint fails", async () => {
  let checkpointCalls = 0;
  const match = createAuthoritativeMatch({
    roomId: "room-checkpoint-failure",
    playerIdsBySeat: [null, null, null, null],
    seed: "checkpoint-failure-seed",
    onSnapshot: async () => {
      checkpointCalls++;
      throw new Error("database unavailable");
    },
  });

  await assert.rejects(match.start(), /database unavailable/);
  assert.equal(checkpointCalls, 1);
  assert.equal(match.getStatus(), "failed");
  assert.match(match.getFailure().message, /database unavailable/);
});


test("restores duplicate-action history before the authoritative match starts", async () => {
  const savedHistory = {
    version: 1,
    nextPromptNumber: 2,
    actions: [{
      version: 1,
      actionId: "already-accepted",
      type: "draft.pick",
      playerId: "human-a",
      turnId: "prompt-1",
      value: "hare",
    }],
  };
  let resolvePrompt;
  const promptReady = new Promise(resolve => { resolvePrompt = resolve; });
  const target = createAuthoritativeMatch({
    roomId: "room-action-history-target",
    playerIdsBySeat: ["human-a", null, null, null],
    seed: "action-history-target",
    onPrompt: resolvePrompt,
  });
  assert.equal(target.restoreActionHistory(savedHistory), 1);
  const completion = target.start();
  const prompt = await promptReady;
  assert.equal(prompt.turnId, "prompt-2");
  assert.equal(target.submitAction({
    version: 1, actionId: "already-accepted", type: "draft.pick",
    playerId: "human-a", turnId: "prompt-1", value: "hare",
  }).duplicate, true);
  assert.equal(target.submitAction({
    version: 1, actionId: "fresh-action", type: prompt.type,
    playerId: "human-a", turnId: prompt.turnId, value: prompt.allowedChoices[0],
  }).ok, true);
  target.close("test cleanup");
  await assert.rejects(completion, /test cleanup/);
  assert.throws(() => target.restoreActionHistory({ version: 1, actions: [] }), /before the match starts/);
});


test("resumes a restored authoritative cup from a committed between-turns checkpoint", async () => {
  let savedSnapshot;
  let savedHistory;
  const seed = "restart-cursor-determinism";
  const interrupted = createAuthoritativeMatch({
    roomId: "room-recovery-interrupted",
    playerIdsBySeat: [null, null, null, null],
    seed,
    onSnapshot(snapshot, event, serverSnapshot) {
      if (!savedSnapshot && serverSnapshot.execution.phase === "between-turns") {
        savedSnapshot = serverSnapshot;
        throw new Error("simulated process loss after durable checkpoint");
      }
    },
  });
  await assert.rejects(interrupted.start(), /simulated process loss/);
  savedHistory = interrupted.getActionHistory();
  assert.ok(savedSnapshot);
  assert.equal(savedSnapshot.execution.phase, "between-turns");

  const resumed = createAuthoritativeMatch({
    roomId: "room-recovery-resumed",
    playerIdsBySeat: [null, null, null, null],
    seed,
    recoverySnapshot: savedSnapshot,
    actionHistory: savedHistory,
  });
  const resumedStandings = await resumed.start();

  const uninterrupted = createAuthoritativeMatch({
    roomId: "room-recovery-baseline",
    playerIdsBySeat: [null, null, null, null],
    seed,
  });
  const baselineStandings = await uninterrupted.start();
  assert.deepEqual(resumedStandings, baselineStandings);
  assert.equal(resumed.getRecoveryStatus().phase, "cup-complete");
});

test("refuses to recover a match with an unresolved private player prompt", () => {
  const snapshot = createAuthoritativeMatch({
    roomId: "room-recovery-snapshot-source",
    playerIdsBySeat: [null, null, null, null],
    seed: "prompt-recovery-guard",
  }).getSnapshot();
  assert.throws(() => createAuthoritativeMatch({
    roomId: "room-recovery-prompt-target",
    playerIdsBySeat: [null, null, null, null],
    seed: "prompt-recovery-guard",
    recoverySnapshot: snapshot,
    pendingPrompt: { turnId: "prompt-1" },
  }), /unresolved player prompt/);
});
