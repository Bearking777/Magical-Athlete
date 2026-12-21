import test from "node:test";
import assert from "node:assert/strict";
import { createMultiplayerClient } from "./client-transport.mjs";
import { createMultiplayerLobbyController } from "./lobby-controller.mjs";
import { SERVER_MESSAGE_TYPES, WIRE_PROTOCOL_VERSION } from "./wire-protocol.mjs";

class FakeWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => { this.readyState = 1; this.onopen?.({}); });
  }
  send(raw) { this.sent.push(JSON.parse(raw)); }
  receive(type, payload) {
    this.onmessage?.({ data: JSON.stringify({ version: WIRE_PROTOCOL_VERSION, type, payload }) });
  }
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1000 });
  }
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test("controller mirrors auth and room messages into view state", async () => {
  FakeWebSocket.instances = [];
  const updates = [];
  const client = createMultiplayerClient({
    url: "wss://game.example/ws",
    WebSocketImpl: FakeWebSocket,
    getAccessToken: async () => "a-valid-access-token-long-enough",
  });
  const controller = createMultiplayerLobbyController({
    client, onChange: state => updates.push(state),
  });
  const connecting = controller.connect();
  await tick();
  const socket = FakeWebSocket.instances[0];
  socket.receive(SERVER_MESSAGE_TYPES.AUTH_OK, { playerId: "p1", displayName: "Alice" });
  await connecting;
  socket.receive(SERVER_MESSAGE_TYPES.ROOM_STATE, { room: { code: "K7M4Q9", status: "waiting" } });
  assert.equal(controller.getState().identity.playerId, "p1");
  assert.equal(controller.getState().room.code, "K7M4Q9");
  assert.ok(updates.length > 0);
  controller.dispose({ close: true });
});

test("controller sends only an allowed response to the current server prompt", async () => {
  FakeWebSocket.instances = [];
  const client = createMultiplayerClient({
    url: "wss://game.example/ws",
    WebSocketImpl: FakeWebSocket,
    getAccessToken: async () => "a-valid-access-token-long-enough",
  });
  const controller = createMultiplayerLobbyController({ client });
  const connecting = controller.connect();
  await tick();
  const socket = FakeWebSocket.instances[0];
  socket.receive(SERVER_MESSAGE_TYPES.AUTH_OK, { playerId: "p1" });
  await connecting;
  socket.receive(SERVER_MESSAGE_TYPES.MATCH_PROMPT, { prompt: {
    type: "draft.pick", playerId: "p1", turnId: "prompt-1",
    allowedChoices: ["hare", "rocket"],
  }});
  assert.throws(() => controller.respondToPrompt("banana"), /server-provided choices/);
  assert.equal(controller.respondToPrompt("rocket"), true);
  const action = socket.sent.at(-1).payload.action;
  assert.equal(action.type, "draft.pick");
  assert.equal(action.playerId, "p1");
  assert.equal(action.turnId, "prompt-1");
  assert.equal(action.value, "rocket");
  assert.equal(controller.getState().pendingPrompt, null);
  controller.dispose({ close: true });
});

test("controller exposes room commands and rejects response without a prompt", async () => {
  FakeWebSocket.instances = [];
  const client = createMultiplayerClient({
    url: "wss://game.example/ws",
    WebSocketImpl: FakeWebSocket,
    getAccessToken: async () => "a-valid-access-token-long-enough",
  });
  const controller = createMultiplayerLobbyController({ client });
  assert.throws(() => controller.respondToPrompt(true), /no active player prompt/);
  const connecting = controller.connect();
  await tick();
  const socket = FakeWebSocket.instances[0];
  socket.receive(SERVER_MESSAGE_TYPES.AUTH_OK, { playerId: "p1" });
  await connecting;
  assert.equal(controller.createRoom("Alice"), true);
  assert.equal(controller.setReady(true), true);
  assert.equal(controller.startRoom(), true);
  assert.equal(controller.resync(), true);
  controller.dispose({ close: true });
});

test("controller subscriptions receive an immediate state and later server updates", async () => {
  FakeWebSocket.instances = [];
  const client = createMultiplayerClient({
    url: "wss://game.example/ws",
    WebSocketImpl: FakeWebSocket,
    getAccessToken: async () => "a-valid-access-token-long-enough",
  });
  const controller = createMultiplayerLobbyController({ client });
  const seen = [];
  const unsubscribe = controller.subscribe(state => seen.push(state.connection));
  assert.equal(seen[0], "disconnected");
  const connecting = controller.connect();
  await tick();
  const socket = FakeWebSocket.instances[0];
  socket.receive(SERVER_MESSAGE_TYPES.AUTH_OK, { playerId: "p1" });
  await connecting;
  assert.ok(seen.includes("authenticated"));
  unsubscribe();
  controller.dispose({ close: true });
});
