import test from "node:test";
import assert from "node:assert/strict";
import { createRoomCoordinator } from "./room-coordinator.mjs";
import { createAuthoritativeMatch } from "./authoritative-match.mjs";
import { createPlayerAction } from "./protocol.mjs";

function makeCoordinator(overrides = {}) {
  let codeIndex = 0;
  let idIndex = 0;
  let now = 100;
  return createRoomCoordinator({
    clock: () => now++,
    generateRoomCode: () => ["K7M4Q9", "R8T2V6", "B3C5D7"][codeIndex++],
    generateRoomId: () => `room-${++idIndex}`,
    generateSeed: () => "coordinator-seed",
    ...overrides,
  });
}

async function readyTwo(coordinator) {
  const room = await coordinator.createRoom({
    authenticatedPlayerId: "user-a", displayName: "A",
  });
  await coordinator.joinRoom({
    code: room.code, authenticatedPlayerId: "user-b", displayName: "B",
  });
  await coordinator.setReady({ roomId: room.roomId, authenticatedPlayerId: "user-a", ready: true });
  await coordinator.setReady({ roomId: room.roomId, authenticatedPlayerId: "user-b", ready: true });
  return room.roomId;
}

test("creates and joins rooms with server-generated codes and authenticated seats", async () => {
  const coordinator = makeCoordinator();
  const room = await coordinator.createRoom({ authenticatedPlayerId: "user-a", displayName: "A" });
  const joined = await coordinator.joinRoom({
    code: room.code.toLowerCase(), authenticatedPlayerId: "user-b", displayName: "B",
  });
  assert.equal(joined.players.length, 2);
  assert.equal(joined.players[1].playerId, "user-b");
  assert.equal(coordinator.getRoomByCode(room.code).roomId, room.roomId);
});

test("requires host start after every seated player is ready", async () => {
  const coordinator = makeCoordinator();
  const room = await coordinator.createRoom({ authenticatedPlayerId: "user-a", displayName: "A" });
  await coordinator.joinRoom({ code: room.code, authenticatedPlayerId: "user-b", displayName: "B" });
  await assert.rejects(coordinator.startRoom({
    roomId: room.roomId, authenticatedPlayerId: "user-a",
  }), /ready/);
  await coordinator.setReady({ roomId: room.roomId, authenticatedPlayerId: "user-a", ready: true });
  await coordinator.setReady({ roomId: room.roomId, authenticatedPlayerId: "user-b", ready: true });
  assert.equal((await coordinator.startRoom({
    roomId: room.roomId, authenticatedPlayerId: "user-a",
  })).room.status, "playing");
  await assert.rejects(coordinator.startRoom({
    roomId: room.roomId, authenticatedPlayerId: "user-a",
  }), /not accepting/);
  coordinator.closeMatch(room.roomId, "test cleanup");
});

test("overrides spoofed action player IDs with authenticated socket identity", async () => {
  let coordinator;
  let promptResolve;
  const promptReady = new Promise(resolve => { promptResolve = resolve; });
  coordinator = makeCoordinator({
    onPrompt: (_roomId, prompt) => promptResolve(prompt),
  });
  const roomId = await readyTwo(coordinator);
  await coordinator.startRoom({ roomId, authenticatedPlayerId: "user-a" });
  const prompt = await promptReady;

  const otherPlayerId = prompt.playerId === "user-a" ? "user-b" : "user-a";
  const forgedForWrongSocket = createPlayerAction({
    actionId: "spoofed", type: prompt.type, playerId: prompt.playerId,
    turnId: prompt.turnId, value: prompt.allowedChoices[0],
  });
  const rejected = await coordinator.submitAction({
    roomId, authenticatedPlayerId: otherPlayerId, action: forgedForWrongSocket,
  });
  assert.equal(rejected.code, "NOT_ACTIVE_PLAYER");

  const action = { ...forgedForWrongSocket, actionId: "trusted", playerId: "attacker" };
  const accepted = await coordinator.submitAction({
    roomId, authenticatedPlayerId: prompt.playerId, action,
  });
  assert.equal(accepted.ok, true);
  coordinator.closeMatch(roomId, "test cleanup");
  await assert.rejects(coordinator.getMatchCompletion(roomId));
});

test("disconnect and authenticated reconnect preserve a reserved seat and private prompt", async () => {
  let coordinator;
  let promptResolve;
  const promptReady = new Promise(resolve => { promptResolve = resolve; });
  coordinator = makeCoordinator({
    onPrompt: (_roomId, prompt) => promptResolve(prompt),
  });
  const roomId = await readyTwo(coordinator);
  await coordinator.startRoom({ roomId, authenticatedPlayerId: "user-a" });
  const prompt = await promptReady;
  const playerId = prompt.playerId;

  await coordinator.disconnect({ roomId, authenticatedPlayerId: playerId, reconnectWindowMs: 5000 });
  const view = await coordinator.reconnect({ roomId, authenticatedPlayerId: playerId });
  assert.equal(view.room.players.find(player => player.playerId === playerId).connected, true);
  assert.equal(view.pendingPrompt.turnId, prompt.turnId);
  assert.equal("rng" in view.snapshot, false);
  const otherPlayerId = playerId === "user-a" ? "user-b" : "user-a";
  assert.equal(coordinator.getMatchView({
    roomId, authenticatedPlayerId: otherPlayerId,
  }).pendingPrompt, null);
  coordinator.closeMatch(roomId, "test cleanup");
  await assert.rejects(coordinator.getMatchCompletion(roomId));
});

test("only seated players can request match resync or submit actions", async () => {
  const coordinator = makeCoordinator();
  const room = await coordinator.createRoom({ authenticatedPlayerId: "user-a", displayName: "A" });
  assert.throws(() => coordinator.getMatchView({
    roomId: room.roomId, authenticatedPlayerId: "intruder",
  }), /not seated/);
});

test("rejects duplicate room codes rather than silently overwriting a room", async () => {
  let index = 0;
  const coordinator = createRoomCoordinator({
    clock: () => 100,
    generateRoomCode: () => "K7M4Q9",
    generateRoomId: () => `id-${++index}`,
    generateSeed: () => "seed",
  });
  await coordinator.createRoom({ authenticatedPlayerId: "a", displayName: "A" });
  await assert.rejects(coordinator.createRoom({
    authenticatedPlayerId: "b", displayName: "B",
  }), /unique room code/);
});

test("coordinator marks the room finished when the authoritative cup completes", async () => {
  let coordinator;
  let actionNumber = 0;
  let resolveFinished;
  const finished = new Promise(resolve => { resolveFinished = resolve; });
  coordinator = makeCoordinator({
    onPrompt: (roomId, prompt) => {
      const value = prompt.type === "roll.request"
        ? true
        : prompt.type === "power.confirm"
          ? false
          : prompt.allowedChoices[0];
      queueMicrotask(() => coordinator.submitAction({
        roomId,
        authenticatedPlayerId: prompt.playerId,
        action: createPlayerAction({
          actionId: `room-auto-${++actionNumber}`,
          type: prompt.type,
          playerId: "untrusted-client-value",
          turnId: prompt.turnId,
          value,
        }),
      }));
    },
    onMatchFinished: (roomId, standings) => resolveFinished({ roomId, standings }),
  });
  const roomId = await readyTwo(coordinator);
  await coordinator.startRoom({ roomId, authenticatedPlayerId: "user-a" });
  const result = await finished;
  assert.equal(result.roomId, roomId);
  assert.equal(result.standings.length, 4);
  assert.equal(coordinator.getRoom(roomId).status, "finished");
});

test("auto-resolves an offline player's pending prompt when the reconnect window expires", async () => {
  let now = 100;
  let coordinator;
  let promptResolve;
  const promptReady = new Promise(resolve => { promptResolve = resolve; });
  const scheduled = [];
  const sentPrompts = [];
  coordinator = createRoomCoordinator({
    clock: () => now,
    generateRoomCode: () => "K7M4Q9",
    generateRoomId: () => "room-timeout",
    generateSeed: () => "timeout-seed",
    generateActionId: () => "server-fallback",
    schedule: (callback, delay) => {
      const task = { callback, delay, cancelled: false };
      scheduled.push(task);
      return task;
    },
    cancelSchedule: task => { task.cancelled = true; },
    onPrompt: (_roomId, prompt) => {
      sentPrompts.push(prompt);
      if (sentPrompts.length === 1) promptResolve(prompt);
    },
  });
  const roomId = await readyTwo(coordinator);
  await coordinator.startRoom({ roomId, authenticatedPlayerId: "user-a" });
  const prompt = await promptReady;
  now = 200;
  await coordinator.disconnect({
    roomId, authenticatedPlayerId: prompt.playerId, reconnectWindowMs: 1000,
  });
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].delay, 1000);

  now = 1200;
  scheduled[0].callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(sentPrompts.length >= 2, "the engine should continue to the next human prompt");
  assert.notEqual(sentPrompts[1].turnId, prompt.turnId);
  coordinator.closeMatch(roomId, "test cleanup");
  await assert.rejects(coordinator.getMatchCompletion(roomId));
});

test("reconnecting before timeout cancels fallback and preserves the pending prompt", async () => {
  let now = 100;
  let promptResolve;
  const promptReady = new Promise(resolve => { promptResolve = resolve; });
  const scheduled = [];
  const coordinator = createRoomCoordinator({
    clock: () => now,
    generateRoomCode: () => "K7M4Q9",
    generateRoomId: () => "room-reconnect",
    generateSeed: () => "reconnect-seed",
    schedule: (callback, delay) => {
      const task = { callback, delay, cancelled: false };
      scheduled.push(task);
      return task;
    },
    cancelSchedule: task => { task.cancelled = true; },
    onPrompt: (_roomId, prompt) => promptResolve(prompt),
  });
  const roomId = await readyTwo(coordinator);
  await coordinator.startRoom({ roomId, authenticatedPlayerId: "user-a" });
  const prompt = await promptReady;
  now = 200;
  await coordinator.disconnect({
    roomId, authenticatedPlayerId: prompt.playerId, reconnectWindowMs: 5000,
  });
  const task = scheduled[0];
  now = 300;
  const view = await coordinator.reconnect({ roomId, authenticatedPlayerId: prompt.playerId });
  assert.equal(task.cancelled, true);
  task.callback();
  assert.equal(view.pendingPrompt.turnId, prompt.turnId);
  assert.equal(coordinator.getMatchView({
    roomId, authenticatedPlayerId: prompt.playerId,
  }).pendingPrompt.turnId, prompt.turnId);
  coordinator.closeMatch(roomId, "test cleanup");
  await assert.rejects(coordinator.getMatchCompletion(roomId));
});


test("rehydrates a safe persisted match and resumes into the next player prompt", async () => {
  let observedPrompt = null;
  const playerIdsBySeat = ["user-a", "user-b", null, null];
  const source = createAuthoritativeMatch({
    roomId: "room-recovery",
    playerIdsBySeat,
    seed: "recovery-test-seed",
  });
  const room = {
    roomId: "room-recovery",
    code: "K7M4Q9",
    status: "playing",
    stateVersion: 2,
    hostPlayerId: "user-a",
    createdAt: 1,
    updatedAt: 2,
    startedAt: 2,
    players: [
      { playerId: "user-a", displayName: "A", seat: 0, ready: true, connected: true, disconnectedAt: null, reconnectExpiresAt: null },
      { playerId: "user-b", displayName: "B", seat: 1, ready: true, connected: true, disconnectedAt: null, reconnectExpiresAt: null },
    ],
  };
  const persistence = {
    persistRoomState: async () => ({ ok: true }),
    startMatchRecord: async () => "new-match",
    setMatchPendingPrompt: async () => true,
    commitMatchCheckpoint: async ({ expectedSequence }) => ({ ok: true, sequence: expectedSequence + 1 }),
    finishMatchRecord: async () => ({ ok: true }),
    loadRecoverableMatches: async () => [{
      room,
      matchId: "persisted-match",
      engineSnapshot: source.getSnapshot(),
      pendingPrompt: null,
      sequence: 1,
      status: "running",
      historyComplete: true,
      actionHistory: source.getActionHistory(),
    }, {
      room: { ...room, roomId: "room-recovery-duplicate" },
      matchId: "duplicate-room-match",
      engineSnapshot: source.getSnapshot(),
      pendingPrompt: null,
      sequence: 1,
      status: "running",
      historyComplete: true,
      actionHistory: source.getActionHistory(),
    }],
    abortMatchRecovery: async () => ({ ok: true }),
  };
  const coordinator = makeCoordinator({
    persistence,
    onPrompt: (_roomId, prompt) => { observedPrompt = prompt; },
  });
  const result = await coordinator.recoverMatches();
  assert.deepEqual(result, { loaded: 1, aborted: 1, skipped: 0 });
  assert.equal(coordinator.getRoom("room-recovery").status, "playing");
  assert.equal(coordinator.getRoomByCode("K7M4Q9").roomId, "room-recovery");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(observedPrompt, "the restored engine should continue and request its next player choice");
  assert.equal(coordinator.getMatchView({
    roomId: "room-recovery", authenticatedPlayerId: observedPrompt.playerId,
  }).pendingPrompt.turnId, observedPrompt.turnId);
  coordinator.closeMatch("room-recovery", "test cleanup");
});

test("safely aborts a persisted match whose prompt cannot be reconstructed", async () => {
  let abortReason = null;
  const persistence = {
    persistRoomState: async () => ({ ok: true }),
    startMatchRecord: async () => "new-match",
    setMatchPendingPrompt: async () => true,
    commitMatchCheckpoint: async () => ({ ok: true, sequence: 2 }),
    finishMatchRecord: async () => ({ ok: true }),
    loadRecoverableMatches: async () => [{
      matchId: "unsafe-match",
      status: "running",
      pendingPrompt: { turnId: "prompt-9" },
      historyComplete: true,
      actionHistory: { version: 1, actions: [], nextPromptNumber: 1 },
      engineSnapshot: {},
      sequence: 8,
    }],
    abortMatchRecovery: async (_matchId, reason) => {
      abortReason = reason;
      return { ok: true };
    },
  };
  const coordinator = makeCoordinator({ persistence });
  const result = await coordinator.recoverMatches();
  assert.deepEqual(result, { loaded: 0, aborted: 1, skipped: 0 });
  assert.equal(abortReason, "unresolved-player-prompt");
});


test("aborts recovery records with no engine snapshot instead of creating a fresh game", async () => {
  let reason = null;
  const persistence = {
    persistRoomState: async () => ({ ok: true }),
    startMatchRecord: async () => "new-match",
    setMatchPendingPrompt: async () => true,
    commitMatchCheckpoint: async () => ({ ok: true, sequence: 2 }),
    finishMatchRecord: async () => ({ ok: true }),
    loadRecoverableMatches: async () => [{
      matchId: "snapshotless-match",
      status: "running",
      historyComplete: true,
      actionHistory: { version: 1, actions: [], nextPromptNumber: 1 },
      engineSnapshot: null,
      pendingPrompt: null,
      sequence: 1,
    }],
    abortMatchRecovery: async (_matchId, why) => {
      reason = why;
      return { ok: true };
    },
  };
  const coordinator = makeCoordinator({ persistence });
  const result = await coordinator.recoverMatches();
  assert.deepEqual(result, { loaded: 0, aborted: 1, skipped: 0 });
  assert.equal(reason, "missing-engine-snapshot");
});


test("skips a match owned by another live host instead of creating a duplicate runner", async () => {
  let aborted = 0;
  const persistence = {
    persistRoomState: async () => ({ ok: true }),
    startMatchRecord: async () => "new-match",
    setMatchPendingPrompt: async () => true,
    commitMatchCheckpoint: async () => ({ ok: true, sequence: 2 }),
    finishMatchRecord: async () => ({ ok: true }),
    acquireMatchLease: async () => ({ ok: false, code: "LEASE_HELD" }),
    renewMatchLease: async () => true,
    releaseMatchLease: async () => true,
    loadRecoverableMatches: async () => [{
      matchId: "owned-match", status: "running", pendingPrompt: null,
      historyComplete: true, actionHistory: { version: 1, actions: [], nextPromptNumber: 1 },
      engineSnapshot: {}, sequence: 1,
    }],
    abortMatchRecovery: async () => { aborted++; return { ok: true }; },
  };
  const coordinator = makeCoordinator({ persistence });
  const result = await coordinator.recoverMatches();
  assert.deepEqual(result, { loaded: 0, aborted: 0, skipped: 1 });
  assert.equal(aborted, 0);
});

test("acquires a fencing generation, renews it, and releases it on shutdown", async () => {
  const source = createAuthoritativeMatch({
    roomId: "lease-room",
    playerIdsBySeat: ["user-a", "user-b", null, null],
    seed: "lease-seed",
  });
  const room = {
    roomId: "lease-room", code: "K7M4Q9", status: "playing", stateVersion: 2,
    hostPlayerId: "user-a", createdAt: 1, updatedAt: 2, startedAt: 2,
    players: [
      { playerId: "user-a", displayName: "A", seat: 0, ready: true, connected: true, disconnectedAt: null, reconnectExpiresAt: null },
      { playerId: "user-b", displayName: "B", seat: 1, ready: true, connected: true, disconnectedAt: null, reconnectExpiresAt: null },
    ],
  };
  const calls = [];
  const scheduled = [];
  const persistence = {
    persistRoomState: async () => ({ ok: true }),
    startMatchRecord: async () => "new-match",
    setMatchPendingPrompt: async (...args) => { calls.push(["prompt", ...args]); return true; },
    commitMatchCheckpoint: async args => {
      calls.push(["checkpoint", args.leaseOwner, args.leaseGeneration]);
      return { ok: true, sequence: args.expectedSequence + 1 };
    },
    finishMatchRecord: async args => { calls.push(["finish", args.leaseOwner, args.leaseGeneration]); return { ok: true }; },
    acquireMatchLease: async (...args) => { calls.push(["acquire", ...args]); return { ok: true, leaseGeneration: 9 }; },
    renewMatchLease: async (...args) => { calls.push(["renew", ...args]); return true; },
    releaseMatchLease: async (...args) => { calls.push(["release", ...args]); return true; },
    loadRecoverableMatches: async () => [{
      room, matchId: "lease-match", status: "running", pendingPrompt: null,
      historyComplete: true, actionHistory: source.getActionHistory(),
      engineSnapshot: source.getSnapshot(), sequence: 1,
    }],
    abortMatchRecovery: async (...args) => { calls.push(["abort", ...args]); return { ok: true }; },
  };
  const coordinator = makeCoordinator({
    persistence,
    generateLeaseOwner: () => "host-process-1",
    schedule: (callback, delay) => {
      const timer = { callback, delay, cancelled: false };
      scheduled.push(timer);
      return timer;
    },
    cancelSchedule: timer => { timer.cancelled = true; },
    onPrompt: () => {},
  });
  const recovered = await coordinator.recoverMatches();
  assert.deepEqual(recovered, { loaded: 1, aborted: 0, skipped: 0 });
  assert.deepEqual(calls.find(call => call[0] === "acquire"), ["acquire", "lease-match", "host-process-1", 30]);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(calls.some(call => call[0] === "prompt" && call[2] === "host-process-1" && call[3] === 9));
  assert.ok(scheduled.some(timer => timer.delay === 10000 && !timer.cancelled));
  const renewal = scheduled.find(timer => timer.delay === 10000 && !timer.cancelled);
  await renewal.callback();
  assert.ok(calls.some(call => call[0] === "renew" && call[1] === "lease-match" && call[2] === "host-process-1" && call[3] === 9));
  await coordinator.stopLeaseRenewals();
  assert.ok(calls.some(call => call[0] === "release" && call[1] === "lease-match" && call[2] === "host-process-1" && call[3] === 9));
  assert.equal(calls.some(call => call[0] === "abort"), false);
});
