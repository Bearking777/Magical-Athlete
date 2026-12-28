import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createWebSocketGateway } from "./websocket-gateway.mjs";
import { createAuthoritativeMatch } from "./authoritative-match.mjs";
import { WIRE_PROTOCOL_VERSION, CLIENT_MESSAGE_TYPES, SERVER_MESSAGE_TYPES } from "./wire-protocol.mjs";

class FakeSocket extends EventEmitter {
  constructor() {
    super();
    this.readyState = 1;
    this.sent = [];
  }
  send(value) { this.sent.push(JSON.parse(value)); }
  close(code = 1000, reason = "") {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.emit("close", code, Buffer.from(reason));
  }
  receive(type, payload = {}, requestId = "req-1") {
    this.emit("message", Buffer.from(JSON.stringify({
      version: WIRE_PROTOCOL_VERSION, type, payload, requestId,
    })), false);
  }
  messages(type) { return this.sent.filter(message => message.type === type); }
  latest(type) { return this.messages(type).at(-1); }
}

class FakeWebSocketServer extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    FakeWebSocketServer.latest = this;
  }
  close(callback) { callback?.(); }
  connect() {
    const socket = new FakeSocket();
    this.emit("connection", socket);
    return socket;
  }
}

const tick = () => new Promise(resolve => setImmediate(resolve));
async function waitFor(predicate, message = "Timed out waiting for gateway state.") {
  for (let attempt = 0; attempt < 50; attempt++) {
    if (predicate()) return;
    await tick();
  }
  throw new Error(message);
}

function makeGateway({ persistence = null, onGatewayError = () => {} } = {}) {
  let roomCode = 0;
  let roomId = 0;
  return createWebSocketGateway({
    server: {},
    WebSocketServer: FakeWebSocketServer,
    authenticateAccessToken: async token => {
      if (!token.startsWith("valid-access-token-")) return null;
      const id = token.slice("valid-access-token-".length);
      return { id, displayName: id.toUpperCase() };
    },
    coordinatorOptions: {
      clock: (() => { let now = 100; return () => now++; })(),
      generateRoomCode: () => ["K7M4Q9", "R8T2V6"][roomCode++],
      generateRoomId: () => `gateway-room-${++roomId}`,
      generateSeed: () => "gateway-test-seed",
      persistence,
    },
    onGatewayError,
  });
}

function authenticate(socket, playerId) {
  socket.receive(CLIENT_MESSAGE_TYPES.AUTH, { accessToken: `valid-access-token-${playerId}` });
}


test("closes connections when access-token verification rejects the identity", async () => {
  const gateway = makeGateway();
  const socket = gateway.webSocketServer.connect();
  socket.receive(CLIENT_MESSAGE_TYPES.AUTH, { accessToken: "invalid-access-token-12345" });
  await tick();
  assert.equal(socket.latest(SERVER_MESSAGE_TYPES.ERROR).payload.code, "AUTH_FAILED");
  assert.equal(socket.readyState, 3);
  gateway.close();
});

test("requires authentication before accepting room commands", async () => {
  const gateway = makeGateway();
  const socket = gateway.webSocketServer.connect();
  socket.receive(CLIENT_MESSAGE_TYPES.ROOM_CREATE, { displayName: "Intruder" });
  await tick();
  assert.equal(socket.latest(SERVER_MESSAGE_TYPES.ERROR).payload.code, "AUTH_REQUIRED");
  authenticate(socket, "alice");
  // Send the next command before the asynchronous token verifier settles.
  // The gateway must preserve frame order and process it after auth succeeds.
  socket.receive(CLIENT_MESSAGE_TYPES.ROOM_CREATE, { displayName: "Alice" }, "create-after-auth");
  await tick();
  const authenticated = socket.latest(SERVER_MESSAGE_TYPES.AUTH_OK);
  assert.ok(authenticated, `Expected auth.ok; received: ${JSON.stringify(socket.sent)}`);
  assert.equal(authenticated.payload.playerId, "alice");
  const createdRoom = socket.latest(SERVER_MESSAGE_TYPES.ROOM_STATE);
  assert.ok(createdRoom, `Expected queued room.create to succeed: ${JSON.stringify(socket.sent)}`);
  assert.equal(createdRoom.payload.room.players[0].playerId, "alice");
  gateway.close();
});

test("creates a private room and starts an authenticated two-player match", async () => {
  const gatewayErrors = [];
  const gateway = makeGateway({ onGatewayError: detail => gatewayErrors.push({
    operation: detail.operation, message: detail.error?.message,
  }) });
  const host = gateway.webSocketServer.connect();
  const guest = gateway.webSocketServer.connect();
  authenticate(host, "alice");
  authenticate(guest, "bob");
  await tick();

  host.receive(CLIENT_MESSAGE_TYPES.ROOM_CREATE, { displayName: "Alice" }, "create");
  await tick();
  const roomMessage = host.latest(SERVER_MESSAGE_TYPES.ROOM_STATE);
  assert.ok(roomMessage, `Expected room.state; received: ${JSON.stringify(host.sent)}`);
  const room = roomMessage.payload.room;
  assert.equal(room.players[0].playerId, "alice");

  guest.receive(CLIENT_MESSAGE_TYPES.ROOM_JOIN, { code: room.code, displayName: "Bob" }, "join");
  await tick();
  host.receive(CLIENT_MESSAGE_TYPES.ROOM_READY, { ready: true });
  guest.receive(CLIENT_MESSAGE_TYPES.ROOM_READY, { ready: true });
  await waitFor(() => {
    const state = host.latest(SERVER_MESSAGE_TYPES.ROOM_STATE)?.payload.room;
    return state?.players.length === 2 && state.players.every(player => player.ready);
  }, "Both players should be durably ready before starting.");
  host.receive(CLIENT_MESSAGE_TYPES.ROOM_START, {});
  await waitFor(() => host.latest(SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT) &&
    guest.latest(SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT) &&
    (host.latest(SERVER_MESSAGE_TYPES.MATCH_PROMPT) || guest.latest(SERVER_MESSAGE_TYPES.MATCH_PROMPT)),
  "The first persisted match snapshot and prompt should be published: " + JSON.stringify({
    host: host.sent, guest: guest.sent, gatewayErrors,
  }));

  assert.ok(host.latest(SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT));
  assert.ok(guest.latest(SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT));
  assert.ok(host.messages(SERVER_MESSAGE_TYPES.MATCH_NARRATION).length > 0);
  assert.equal(typeof host.latest(SERVER_MESSAGE_TYPES.MATCH_NARRATION).payload.line, "string");
  assert.ok(guest.messages(SERVER_MESSAGE_TYPES.MATCH_NARRATION).length > 0);
  assert.equal(host.latest(SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT).payload.snapshot.version, 1);
  assert.equal("rng" in host.latest(SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT).payload.snapshot, false);

  const prompt = host.latest(SERVER_MESSAGE_TYPES.MATCH_PROMPT)?.payload.prompt ??
    guest.latest(SERVER_MESSAGE_TYPES.MATCH_PROMPT)?.payload.prompt;
  assert.ok(prompt, "the server should publish the first authoritative prompt");
  const activeSocket = prompt.playerId === "alice" ? host : guest;
  const inactiveSocket = prompt.playerId === "alice" ? guest : host;
  assert.equal(activeSocket.latest(SERVER_MESSAGE_TYPES.MATCH_PROMPT).payload.prompt.turnId, prompt.turnId);
  assert.equal(inactiveSocket.messages(SERVER_MESSAGE_TYPES.MATCH_PROMPT).length, 0);

  const action = {
    version: 1, actionId: "gateway-action-1", type: prompt.type,
    playerId: "spoofed-client-id", turnId: prompt.turnId,
    value: prompt.allowedChoices[0],
  };
  inactiveSocket.receive(CLIENT_MESSAGE_TYPES.MATCH_ACTION, { action }, "spoof");
  await tick();
  assert.equal(inactiveSocket.latest(SERVER_MESSAGE_TYPES.ERROR).payload.code, "NOT_ACTIVE_PLAYER");

  activeSocket.receive(CLIENT_MESSAGE_TYPES.MATCH_ACTION, { action }, "valid");
  await waitFor(() => activeSocket.latest(SERVER_MESSAGE_TYPES.PONG), "Action acknowledgement was not sent.");
  assert.equal(activeSocket.latest(SERVER_MESSAGE_TYPES.PONG).payload.accepted, true);
  assert.ok(inactiveSocket.messages(SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT).length > 1,
    "all room members should receive subsequent authoritative snapshots");

  gateway.coordinator.closeMatch(room.roomId, "test cleanup");
  host.close();
  guest.close();
  gateway.close();
});

test("configures payload limits and optional origin allowlisting", () => {
  const gateway = createWebSocketGateway({
    server: {},
    WebSocketServer: FakeWebSocketServer,
    authenticateAccessToken: async () => ({ id: "p1" }),
    allowedOrigins: ["https://game.example"],
  });
  assert.equal(gateway.webSocketServer.options.path, "/multiplayer");
  assert.equal(gateway.webSocketServer.options.maxPayload, 16 * 1024);
  assert.equal(gateway.webSocketServer.options.perMessageDeflate, false);
  let accepted;
  gateway.webSocketServer.options.verifyClient(
    { origin: "https://game.example" },
    (ok, status) => { accepted = { ok, status }; }
  );
  assert.equal(accepted.ok, true);
  gateway.webSocketServer.options.verifyClient(
    { origin: "https://evil.example" },
    (ok, status) => { accepted = { ok, status }; }
  );
  assert.deepEqual(accepted, { ok: false, status: 403 });
  gateway.close();
});

test("rejects an unsafe WebSocket path", () => {
  assert.throws(() => createWebSocketGateway({
    server: {},
    WebSocketServer: FakeWebSocketServer,
    authenticateAccessToken: async () => ({ id: "p1" }),
    path: "/multiplayer?token=secret",
  }), /absolute WebSocket pathname/);
});

test("rate limits noisy sockets and closes them with policy code", async () => {
  let now = 1000;
  const gateway = createWebSocketGateway({
    server: {},
    WebSocketServer: FakeWebSocketServer,
    authenticateAccessToken: async token => ({ id: token.slice("valid-access-token-".length) }),
    maxMessagesPerWindow: 1,
    rateLimitWindowMs: 10000,
    rateLimitClock: () => now,
  });
  const socket = gateway.webSocketServer.connect();
  authenticate(socket, "alice");
  await tick();
  socket.receive(CLIENT_MESSAGE_TYPES.ROOM_CREATE, { displayName: "Alice" });
  await tick();
  assert.equal(socket.latest(SERVER_MESSAGE_TYPES.ERROR).payload.code, "RATE_LIMITED");
  assert.equal(socket.readyState, 3);
  now += 10001;
  gateway.close();
});
test("persists room and match lifecycle before publication and delays action ack until checkpoint", async () => {
  let sequence = 0;
  let releaseActionCheckpoint;
  let signalActionCheckpoint;
  const actionCheckpointStarted = new Promise(resolve => { signalActionCheckpoint = resolve; });
  const actionCheckpointGate = new Promise(resolve => { releaseActionCheckpoint = resolve; });
  const persistedRooms = [];
  const persistedPrompts = [];
  const persistedActions = [];
  const persistence = {
    async persistRoomState(room) {
      persistedRooms.push({ status: room.status, version: room.stateVersion });
      return { ok: true };
    },
    async startMatchRecord(room) {
      persistedRooms.push({ status: "atomic-start:" + room.status, version: room.stateVersion });
      return "match-persistence-test";
    },
    async setMatchPendingPrompt(matchId, prompt) {
      persistedPrompts.push({ matchId, prompt });
      return true;
    },
    async commitMatchCheckpoint(checkpoint) {
      if (checkpoint.action) {
        persistedActions.push(checkpoint.action);
        signalActionCheckpoint();
        await actionCheckpointGate;
      }
      return { ok: true, sequence: ++sequence };
    },
    async finishMatchRecord() { return { ok: true }; },
  };
  const gatewayErrors = [];
  const gateway = makeGateway({ persistence, onGatewayError: detail => gatewayErrors.push({
    operation: detail.operation, message: detail.error?.message,
  }) });
  const host = gateway.webSocketServer.connect();
  const guest = gateway.webSocketServer.connect();
  authenticate(host, "alice");
  authenticate(guest, "bob");
  await tick();

  host.receive(CLIENT_MESSAGE_TYPES.ROOM_CREATE, { displayName: "Alice" }, "create");
  await tick();
  const room = host.latest(SERVER_MESSAGE_TYPES.ROOM_STATE).payload.room;
  guest.receive(CLIENT_MESSAGE_TYPES.ROOM_JOIN, { code: room.code, displayName: "Bob" }, "join");
  await tick();
  host.receive(CLIENT_MESSAGE_TYPES.ROOM_READY, { ready: true });
  guest.receive(CLIENT_MESSAGE_TYPES.ROOM_READY, { ready: true });
  await waitFor(() => {
    const state = host.latest(SERVER_MESSAGE_TYPES.ROOM_STATE)?.payload.room;
    return state?.players.length === 2 && state.players.every(player => player.ready);
  }, "Both players should be durably ready before starting.");
  host.receive(CLIENT_MESSAGE_TYPES.ROOM_START, {}, "start");
  await waitFor(() => host.latest(SERVER_MESSAGE_TYPES.MATCH_PROMPT) ||
    guest.latest(SERVER_MESSAGE_TYPES.MATCH_PROMPT), "No durable prompt was published: " + JSON.stringify({
      host: host.sent, guest: guest.sent, gatewayErrors, persistedRooms, persistedPrompts,
    }));

  const prompt = host.latest(SERVER_MESSAGE_TYPES.MATCH_PROMPT)?.payload.prompt ??
    guest.latest(SERVER_MESSAGE_TYPES.MATCH_PROMPT)?.payload.prompt;
  assert.ok(prompt, "the prompt should only be sent after it is persisted");
  assert.ok(persistedRooms.some(item => item.status === "waiting" && item.version === 1));
  assert.ok(persistedRooms.some(item => item.status === "waiting" && item.version === 2));
  assert.ok(persistedRooms.some(item => item.status === "atomic-start:playing" && item.version >= 4));
  assert.ok(persistedPrompts.some(item => item.prompt.turnId === prompt.turnId));

  const activeSocket = prompt.playerId === "alice" ? host : guest;
  activeSocket.receive(CLIENT_MESSAGE_TYPES.MATCH_ACTION, {
    action: {
      version: 1,
      actionId: "durable-action-1",
      type: prompt.type,
      playerId: "forged",
      turnId: prompt.turnId,
      value: prompt.allowedChoices[0],
    },
  }, "durable-action");
  await actionCheckpointStarted;
  await tick();
  assert.equal(activeSocket.messages(SERVER_MESSAGE_TYPES.PONG)
    .some(message => message.requestId === "durable-action"), false,
  "the gateway must not acknowledge before the database checkpoint resolves");

  releaseActionCheckpoint();
  await waitFor(() => activeSocket.latest(SERVER_MESSAGE_TYPES.PONG), "Durable action acknowledgement was not sent.");
  assert.equal(persistedActions.length, 1);
  assert.equal(persistedActions[0].playerId, prompt.playerId);
  assert.equal(activeSocket.latest(SERVER_MESSAGE_TYPES.PONG).payload.accepted, true);

  gateway.coordinator.closeMatch(room.roomId, "test cleanup");
  host.close();
  guest.close();
  gateway.close();
});
test("returns a generic persistence error without leaking database details", async () => {
  const secretDetail = "internal database connection detail";
  const persistence = {
    async persistRoomState() {
      const error = new Error(secretDetail);
      error.name = "SupabasePersistenceError";
      throw error;
    },
    async startMatchRecord() { throw new Error("unused"); },
    async setMatchPendingPrompt() { return true; },
    async commitMatchCheckpoint() { return { ok: true, sequence: 1 }; },
    async finishMatchRecord() { return { ok: true }; },
  };
  const gateway = makeGateway({ persistence });
  const socket = gateway.webSocketServer.connect();
  authenticate(socket, "alice");
  await tick();
  socket.receive(CLIENT_MESSAGE_TYPES.ROOM_CREATE, { displayName: "Alice" }, "create-fails");
  await waitFor(() => socket.latest(SERVER_MESSAGE_TYPES.ERROR), "Persistence failure was not returned.");
  const error = socket.latest(SERVER_MESSAGE_TYPES.ERROR);
  assert.equal(error.payload.code, "PERSISTENCE_UNAVAILABLE");
  assert.doesNotMatch(error.payload.message, /internal database connection detail/);
  gateway.close();
});


test("reattaches an authenticated player to a recovered room after host restart", async () => {
  const playerIdsBySeat = ["alice", "bob", null, null];
  const source = createAuthoritativeMatch({
    roomId: "gateway-recovered-room",
    playerIdsBySeat,
    seed: "gateway-recovery-seed",
  });
  const room = {
    roomId: "gateway-recovered-room",
    code: "K7M4Q9",
    status: "playing",
    stateVersion: 2,
    hostPlayerId: "alice",
    createdAt: 1,
    updatedAt: 2,
    startedAt: 2,
    players: [
      { playerId: "alice", displayName: "ALICE", seat: 0, ready: true, connected: true, disconnectedAt: null, reconnectExpiresAt: null },
      { playerId: "bob", displayName: "BOB", seat: 1, ready: true, connected: true, disconnectedAt: null, reconnectExpiresAt: null },
    ],
  };
  let sequence = 1;
  const persistence = {
    persistRoomState: async () => ({ ok: true }),
    startMatchRecord: async () => "new-match",
    setMatchPendingPrompt: async () => true,
    commitMatchCheckpoint: async () => ({ ok: true, sequence: ++sequence }),
    finishMatchRecord: async () => ({ ok: true }),
    loadRecoverableMatches: async () => [{
      room,
      matchId: "gateway-recovered-match",
      engineSnapshot: source.getSnapshot(),
      pendingPrompt: null,
      sequence: 1,
      status: "running",
      historyComplete: true,
      actionHistory: source.getActionHistory(),
    }],
    abortMatchRecovery: async () => ({ ok: true }),
  };
  const gateway = makeGateway({ persistence });
  const recovery = await gateway.coordinator.recoverMatches();
  assert.deepEqual(recovery, { loaded: 1, aborted: 0, skipped: 0 });

  let prompt = null;
  await waitFor(() => {
    prompt = gateway.coordinator.getMatchView({
      roomId: room.roomId, authenticatedPlayerId: "alice",
    }).pendingPrompt ?? gateway.coordinator.getMatchView({
      roomId: room.roomId, authenticatedPlayerId: "bob",
    }).pendingPrompt;
    return !!prompt;
  }, "Recovered engine did not restore its next player prompt.");

  const socket = gateway.webSocketServer.connect();
  authenticate(socket, prompt.playerId);
  await waitFor(() => socket.latest(SERVER_MESSAGE_TYPES.ROOM_STATE) &&
    socket.latest(SERVER_MESSAGE_TYPES.MATCH_PROMPT),
  "Authenticated player was not reattached to the recovered match.");
  assert.equal(socket.latest(SERVER_MESSAGE_TYPES.ROOM_STATE).payload.room.roomId, room.roomId);
  assert.equal(socket.latest(SERVER_MESSAGE_TYPES.MATCH_PROMPT).payload.prompt.turnId, prompt.turnId);
  assert.ok(socket.latest(SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT));
  socket.close();
  gateway.coordinator.closeMatch(room.roomId, "test cleanup");
  gateway.close();
});


test("creates the player profile before confirming authentication", async () => {
  const profiles = [];
  const persistence = {
    persistRoomState: async () => ({ ok: true }),
    startMatchRecord: async () => "match",
    setMatchPendingPrompt: async () => true,
    commitMatchCheckpoint: async () => ({ ok: true, sequence: 1 }),
    finishMatchRecord: async () => ({ ok: true }),
    upsertPlayerProfile: async (playerId, displayName) => {
      profiles.push({ playerId, displayName });
      return true;
    },
  };
  const gateway = makeGateway({ persistence });
  const socket = gateway.webSocketServer.connect();
  authenticate(socket, "alice");
  await waitFor(() => socket.latest(SERVER_MESSAGE_TYPES.AUTH_OK),
    "Authentication acknowledgement was not sent.");
  assert.deepEqual(profiles, [{ playerId: "alice", displayName: "ALICE" }]);
  socket.close();
  gateway.close();
});
