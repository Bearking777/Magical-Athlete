import test from "node:test";
import assert from "node:assert/strict";
import {
  createRoomState, joinRoom, setPlayerReady, canStartRoom, startRoom,
  disconnectPlayer, reconnectPlayer, leaveWaitingRoom, finishRoom,
} from "./room-state.mjs";

const create = () => createRoomState({
  roomId: "room-001", code: "K7M4Q9", hostPlayerId: "p1",
  hostDisplayName: "Host", now: 100,
});
const join = (room, id, now = 110) => joinRoom(room, {
  playerId: id, displayName: id.toUpperCase(), now,
});

test("creates a private waiting room with the host in seat zero", () => {
  const room = create();
  assert.equal(room.status, "waiting");
  assert.equal(room.stateVersion, 1);
  assert.equal(room.players[0].seat, 0);
  assert.equal(room.players[0].ready, false);
});

test("joins up to four players and assigns the lowest free seat", () => {
  let room = create();
  room = join(room, "p2");
  room = join(room, "p3");
  room = join(room, "p4");
  assert.deepEqual(room.players.map(player => player.seat), [0, 1, 2, 3]);
  assert.throws(() => join(room, "p5"), /full/);
});

test("makes an identical join retry idempotent", () => {
  const room = join(create(), "p2");
  const retry = joinRoom(room, { playerId: "p2", displayName: "P2", now: 200 });
  assert.equal(retry.players.length, 2);
  assert.equal(retry.updatedAt, room.updatedAt);
  assert.equal(retry.stateVersion, room.stateVersion, "an idempotent retry must not advance the version");
});

test("requires at least two connected ready players before starting", () => {
  let room = join(create(), "p2");
  assert.equal(canStartRoom(room), false);
  room = setPlayerReady(room, { playerId: "p1", ready: true, now: 120 });
  assert.equal(canStartRoom(room), false);
  room = setPlayerReady(room, { playerId: "p2", ready: true, now: 130 });
  assert.equal(canStartRoom(room), true);
  const started = startRoom(room, { playerId: "p1", now: 140 });
  assert.equal(started.status, "playing");
  assert.equal(started.startedAt, 140);
  assert.equal(started.stateVersion, room.stateVersion + 1);
});

test("only the host can start a ready room", () => {
  let room = join(create(), "p2");
  room = setPlayerReady(room, { playerId: "p1", ready: true, now: 120 });
  room = setPlayerReady(room, { playerId: "p2", ready: true, now: 130 });
  assert.throws(() => startRoom(room, { playerId: "p2", now: 140 }), /host/);
});

test("disconnect clears readiness and prevents starting", () => {
  let room = join(create(), "p2");
  room = setPlayerReady(room, { playerId: "p1", ready: true, now: 120 });
  room = setPlayerReady(room, { playerId: "p2", ready: true, now: 130 });
  room = disconnectPlayer(room, { playerId: "p2", now: 135 });
  assert.equal(room.players[1].connected, false);
  assert.equal(room.players[1].ready, false);
  assert.equal(canStartRoom(room), false);
});

test("reconnect restores the reserved seat only for the verified identity", () => {
  let room = join(create(), "p2");
  room = disconnectPlayer(room, { playerId: "p2", now: 120 });
  assert.throws(() => reconnectPlayer(room, {
    playerId: "p2", authorizedPlayerId: "attacker", now: 130
  }), /verified/);
  const restored = reconnectPlayer(room, {
    playerId: "p2", authorizedPlayerId: "p2", now: 140
  });
  assert.equal(restored.players[1].seat, 1);
  assert.equal(restored.players[1].connected, true);
  assert.equal(restored.players[1].ready, false);
});

test("host leaving a waiting room transfers host to the next seated player", () => {
  let room = join(create(), "p2");
  room = join(room, "p3");
  room = leaveWaitingRoom(room, { playerId: "p1", now: 150 });
  assert.equal(room.hostPlayerId, "p2");
  assert.equal(room.players[0].seat, 1);
});

test("last player leaving closes the room", () => {
  const room = leaveWaitingRoom(create(), { playerId: "p1", now: 150 });
  assert.equal(room.status, "closed");
  assert.equal(room.players.length, 0);
});

test("rejects lobby changes after the match starts", () => {
  let room = join(create(), "p2");
  room = setPlayerReady(room, { playerId: "p1", ready: true, now: 120 });
  room = setPlayerReady(room, { playerId: "p2", ready: true, now: 130 });
  room = startRoom(room, { playerId: "p1", now: 140 });
  assert.throws(() => join(room, "p3"), /not accepting/);
  assert.throws(() => setPlayerReady(room, { playerId: "p1", ready: false, now: 150 }), /not accepting/);
});

test("increments room state version exactly once for each real transition", () => {
  let room = create();
  const initial = room.stateVersion;
  room = join(room, "p2");
  assert.equal(room.stateVersion, initial + 1);
  const joinedVersion = room.stateVersion;
  room = setPlayerReady(room, { playerId: "p1", ready: true, now: 120 });
  assert.equal(room.stateVersion, joinedVersion + 1);
});

test("rejects malformed room codes and timestamps", () => {
  assert.throws(() => createRoomState({
    roomId: "r", code: "ABC123", hostPlayerId: "p1", hostDisplayName: "Host", now: 1
  }), /Room code/);
  assert.throws(() => createRoomState({
    roomId: "r", code: "K7M4Q9", hostPlayerId: "p1", hostDisplayName: "Host", now: -1
  }), /timestamp/);
});

test("expires disconnected seat reservations after the reconnect window", () => {
  let room = join(create(), "p2");
  room = disconnectPlayer(room, { playerId: "p2", now: 120, reconnectWindowMs: 1000 });
  assert.throws(() => reconnectPlayer(room, {
    playerId: "p2", authorizedPlayerId: "p2", now: 1121
  }), /expired/);
});

test("rejects unreasonable reconnect windows", () => {
  assert.throws(() => disconnectPlayer(join(create(), "p2"), {
    playerId: "p2", now: 120, reconnectWindowMs: 10
  }), /between one second/);
});

test("marks a playing room finished after the cup completes", () => {
  let room = join(create(), "p2");
  room = setPlayerReady(room, { playerId: "p1", ready: true, now: 120 });
  room = setPlayerReady(room, { playerId: "p2", ready: true, now: 130 });
  room = startRoom(room, { playerId: "p1", now: 140 });
  const finished = finishRoom(room, { now: 900 });
  assert.equal(finished.status, "finished");
  assert.equal(finished.finishedAt, 900);
  assert.throws(() => finishRoom(finished, { now: 901 }), /playing room/);
});
