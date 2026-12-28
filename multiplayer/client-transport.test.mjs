import test from "node:test";
import assert from "node:assert/strict";
import { createMultiplayerClient } from "./client-transport.mjs";
import { SERVER_MESSAGE_TYPES, WIRE_PROTOCOL_VERSION } from "./wire-protocol.mjs";

class FakeWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.({});
    });
  }
  send(raw) { this.sent.push(JSON.parse(raw)); }
  receive(type, payload = {}) {
    this.onmessage?.({ data: JSON.stringify({ version: WIRE_PROTOCOL_VERSION, type, payload }) });
  }
  close(code = 1000, reason = "") {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test("connects, authenticates, and exposes the authenticated state", async () => {
  FakeWebSocket.instances = [];
  const states = [];
  const client = createMultiplayerClient({
    url: "wss://game.example/ws",
    WebSocketImpl: FakeWebSocket,
    getAccessToken: async () => "a-valid-access-token-long-enough",
    onState: state => states.push(state),
  });
  const connected = client.connect();
  await tick();
  const socket = FakeWebSocket.instances[0];
  assert.equal(socket.sent[0].type, "auth");
  socket.receive(SERVER_MESSAGE_TYPES.AUTH_OK, { playerId: "p1" });
  const identity = await connected;
  assert.equal(identity.playerId, "p1");
  assert.equal(client.isAuthenticated, true);
  assert.equal(client.getState(), "authenticated");
  assert.ok(states.includes("authenticating"));
});

test("sends only validated room and match command envelopes after auth", async () => {
  FakeWebSocket.instances = [];
  const client = createMultiplayerClient({
    url: "wss://game.example/ws",
    WebSocketImpl: FakeWebSocket,
    getAccessToken: async () => "a-valid-access-token-long-enough",
  });
  const connected = client.connect();
  await tick();
  const socket = FakeWebSocket.instances[0];
  socket.receive(SERVER_MESSAGE_TYPES.AUTH_OK, { playerId: "p1" });
  await connected;

  assert.equal(client.createRoom("Alice"), true);
  assert.equal(client.joinRoom("K7M4Q9", "Alice"), true);
  assert.equal(client.setReady(true), true);
  assert.equal(client.startRoom(), true);
  assert.equal(client.leaveRoom(), true);
  assert.equal(client.sendAction({ actionId: "a1" }), true);
  assert.equal(client.resync(), true);
  assert.deepEqual(socket.sent.slice(1).map(message => message.type), [
    "room.create", "room.join", "room.ready", "room.start",
    "room.leave", "match.action", "match.resync",
  ]);
});

test("does not send room commands before authentication", () => {
  const client = createMultiplayerClient({
    url: "ws://localhost:3000",
    WebSocketImpl: FakeWebSocket,
    getAccessToken: async () => "a-valid-access-token-long-enough",
  });
  assert.equal(client.createRoom("Alice"), false);
  assert.equal(client.sendAction({}), false);
});

test("reports invalid server frames and transitions to disconnected on close", async () => {
  FakeWebSocket.instances = [];
  const errors = [];
  const states = [];
  const client = createMultiplayerClient({
    url: "wss://game.example/ws",
    WebSocketImpl: FakeWebSocket,
    getAccessToken: async () => "a-valid-access-token-long-enough",
    onError: error => errors.push(error),
    onState: state => states.push(state),
  });
  const connected = client.connect();
  await tick();
  const socket = FakeWebSocket.instances[0];
  socket.receive(SERVER_MESSAGE_TYPES.AUTH_OK, { playerId: "p1" });
  await connected;
  socket.onmessage({ data: "not json" });
  assert.equal(errors.length, 1);
  client.close();
  assert.equal(client.isAuthenticated, false);
  assert.equal(client.getState(), "disconnected");
  assert.ok(states.includes("disconnected"));
});

test("supports explicit reconnect after the previous socket closes", async () => {
  FakeWebSocket.instances = [];
  const client = createMultiplayerClient({
    url: "wss://game.example/ws",
    WebSocketImpl: FakeWebSocket,
    getAccessToken: async () => "a-valid-access-token-long-enough",
  });
  const first = client.connect();
  await tick();
  FakeWebSocket.instances[0].receive(SERVER_MESSAGE_TYPES.AUTH_OK, { playerId: "p1" });
  await first;
  client.close();

  const second = client.connect();
  await tick();
  assert.equal(FakeWebSocket.instances.length, 2);
  FakeWebSocket.instances[1].receive(SERVER_MESSAGE_TYPES.AUTH_OK, { playerId: "p1" });
  await second;
  assert.equal(client.isAuthenticated, true);
});

test("rejects duplicate active connections and invalid URLs", async () => {
  const client = createMultiplayerClient({
    url: "ws://localhost:3000",
    WebSocketImpl: FakeWebSocket,
    getAccessToken: async () => "a-valid-access-token-long-enough",
  });
  const first = client.connect();
  await tick();
  assert.throws(() => client.connect(), /already active/);
  FakeWebSocket.instances.at(-1).receive(SERVER_MESSAGE_TYPES.AUTH_OK, { playerId: "p1" });
  await first;
  client.close();
  assert.throws(() => createMultiplayerClient({
    url: "https://invalid.example",
    WebSocketImpl: FakeWebSocket,
    getAccessToken: async () => "a-valid-access-token-long-enough",
  }), /ws:\/\//);
});

test("rejects authentication failures and closes the unauthenticated socket", async () => {
  FakeWebSocket.instances = [];
  const client = createMultiplayerClient({
    url: "wss://game.example/ws",
    WebSocketImpl: FakeWebSocket,
    getAccessToken: async () => "a-valid-access-token-long-enough",
  });
  const connected = client.connect();
  await tick();
  const socket = FakeWebSocket.instances[0];
  socket.receive(SERVER_MESSAGE_TYPES.ERROR, {
    code: "AUTH_FAILED",
    message: "Access token expired.",
  });
  await assert.rejects(connected, /Access token expired/);
  assert.equal(socket.readyState, 3);
  assert.equal(client.isAuthenticated, false);
  assert.equal(client.getState(), "disconnected");
});

test("rejects the connection promise and closes after an authentication error", async () => {
  FakeWebSocket.instances = [];
  const client = createMultiplayerClient({
    url: "wss://game.example/ws",
    WebSocketImpl: FakeWebSocket,
    getAccessToken: async () => "a-valid-access-token-long-enough",
  });
  const connecting = client.connect();
  await tick();
  const socket = FakeWebSocket.instances[0];
  socket.receive(SERVER_MESSAGE_TYPES.ERROR, { code: "AUTH_FAILED", message: "Bad token" });
  await assert.rejects(connecting, /Bad token/);
  assert.equal(socket.readyState, 3);
  assert.equal(client.isAuthenticated, false);
});
