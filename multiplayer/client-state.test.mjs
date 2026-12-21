import test from "node:test";
import assert from "node:assert/strict";
import { createMultiplayerClientState } from "./client-state.mjs";
import { SERVER_MESSAGE_TYPES } from "./wire-protocol.mjs";

test("tracks authenticated identity and room state", () => {
  const state = createMultiplayerClientState();
  state.setConnection("connecting");
  state.setConnection("authenticated");
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.AUTH_OK, payload: { playerId: "p1", displayName: "Alice" } });
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.ROOM_STATE, payload: { room: { code: "K7M4Q9", status: "waiting" } } });
  assert.equal(state.getState().identity.playerId, "p1");
  assert.equal(state.getState().room.code, "K7M4Q9");
});

test("keeps prompts private to the message recipient and applies resync snapshots", () => {
  const state = createMultiplayerClientState();
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.MATCH_PROMPT, payload: {
    prompt: { type: "draft.pick", playerId: "p1", turnId: "t1" },
  }});
  assert.equal(state.getState().pendingPrompt.playerId, "p1");
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT, payload: {
    snapshot: { version: 1, scores: [0, 0, 0, 0] },
    pendingPrompt: null,
    matchStatus: "running",
  }});
  assert.equal(state.getState().snapshot.version, 1);
  assert.equal(state.getState().pendingPrompt, null);
  assert.equal(state.getState().matchStatus, "running");
});

test("bounds the event history while preserving event order", () => {
  const state = createMultiplayerClientState({ maxEvents: 2 });
  for (let i = 1; i <= 4; i++) {
    state.applyMessage({ type: SERVER_MESSAGE_TYPES.MATCH_EVENT, payload: { event: { index: i } } });
  }
  assert.deepEqual(state.getState().events.map(event => event.index), [3, 4]);
  assert.equal(state.getState().eventSequence, 4);
});

test("records errors and match standings", () => {
  const state = createMultiplayerClientState();
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.ERROR, payload: { code: "NO_ROOM", message: "Room missing" } });
  assert.equal(state.getState().error.code, "NO_ROOM");
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.MATCH_FINISHED, payload: { standings: [{ player: 0, score: 8 }] } });
  assert.equal(state.getState().matchStatus, "finished");
  assert.equal(state.getState().standings[0].score, 8);
  assert.equal(state.getState().pendingPrompt, null);
});

test("ignores unknown message types and can reset room state", () => {
  const state = createMultiplayerClientState();
  assert.equal(state.applyMessage({ type: "future.message", payload: {} }), false);
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.ROOM_STATE, payload: { room: { code: "K7M4Q9" } } });
  state.clearRoom();
  assert.equal(state.getState().room, null);
});

test("rejects invalid event limits and connection states", () => {
  assert.throws(() => createMultiplayerClientState({ maxEvents: 0 }), RangeError);
  const state = createMultiplayerClientState();
  assert.throws(() => state.setConnection("online"), TypeError);
});

test("clears stale match state when switching to a different room", () => {
  const state = createMultiplayerClientState();
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.ROOM_STATE, payload: {
    room: { roomId: "room-a", code: "K7M4Q9" },
  }});
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.MATCH_EVENT, payload: { event: { move: 1 } } });
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT, payload: {
    snapshot: { version: 1 }, pendingPrompt: { turnId: "old" }, matchStatus: "running",
  }});
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.ROOM_STATE, payload: {
    room: { roomId: "room-b", code: "R8T2V6" },
  }});
  assert.equal(state.getState().snapshot, null);
  assert.equal(state.getState().pendingPrompt, null);
  assert.equal(state.getState().events.length, 0);
  assert.equal(state.getState().eventSequence, 0);
  assert.equal(state.getState().matchStatus, null);
});

test("does not clear a private prompt when receiving an event-only snapshot", () => {
  const state = createMultiplayerClientState();
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.MATCH_PROMPT, payload: {
    prompt: { type: "race.pick", playerId: "p1", turnId: "t1", allowedChoices: ["hare"] },
  }});
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT, payload: {
    snapshot: { version: 1 }, matchStatus: "running",
  }});
  assert.equal(state.getState().pendingPrompt.turnId, "t1");
});

test("stores bounded server narration and clears it when switching rooms", () => {
  const state = createMultiplayerClientState({ maxEvents: 2 });
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.ROOM_STATE, payload: {
    room: { roomId: "room-a", code: "K7M4Q9" },
  }});
  for (const line of ["Draft begins", "Huge Baby is drafted", "Race begins"]) {
    state.applyMessage({ type: SERVER_MESSAGE_TYPES.MATCH_NARRATION, payload: { line } });
  }
  assert.deepEqual(state.getState().narration, ["Huge Baby is drafted", "Race begins"]);
  assert.equal(state.getState().narrationSequence, 3);
  state.applyMessage({ type: SERVER_MESSAGE_TYPES.ROOM_STATE, payload: {
    room: { roomId: "room-b", code: "R8T2V6" },
  }});
  assert.deepEqual(state.getState().narration, []);
  assert.equal(state.getState().narrationSequence, 0);
  assert.equal(state.applyMessage({ type: SERVER_MESSAGE_TYPES.MATCH_NARRATION, payload: { line: 42 } }), false);
});
