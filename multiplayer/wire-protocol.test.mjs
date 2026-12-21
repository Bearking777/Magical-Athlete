import test from "node:test";
import assert from "node:assert/strict";
import {
  WIRE_PROTOCOL_VERSION, CLIENT_MESSAGE_TYPES, SERVER_MESSAGE_TYPES,
  parseClientMessage, createServerMessage, serializeServerMessage,
} from "./wire-protocol.mjs";

const encode = (type, payload, extra = {}) => JSON.stringify({
  version: WIRE_PROTOCOL_VERSION, type, payload, ...extra,
});

test("parses and sanitizes room creation and join messages", () => {
  const create = parseClientMessage(encode(CLIENT_MESSAGE_TYPES.ROOM_CREATE, {
    displayName: "  Player One  ", isHost: true,
  }));
  assert.deepEqual(create.message.payload, { displayName: "Player One" });
  const join = parseClientMessage(encode(CLIENT_MESSAGE_TYPES.ROOM_JOIN, {
    code: "K7M4Q9", displayName: "Guest", roomId: "spoofed",
  }));
  assert.deepEqual(join.message.payload, { displayName: "Guest", code: "K7M4Q9" });
});

test("parses auth, ready, start, leave, action, and resync messages", () => {
  assert.equal(parseClientMessage(encode(CLIENT_MESSAGE_TYPES.AUTH, {
    accessToken: "a".repeat(40),
  })).ok, true);
  assert.equal(parseClientMessage(encode(CLIENT_MESSAGE_TYPES.ROOM_READY, {
    ready: true,
  })).message.payload.ready, true);
  assert.equal(parseClientMessage(encode(CLIENT_MESSAGE_TYPES.ROOM_START, {})).ok, true);
  assert.equal(parseClientMessage(encode(CLIENT_MESSAGE_TYPES.ROOM_LEAVE, {})).ok, true);
  assert.equal(parseClientMessage(encode(CLIENT_MESSAGE_TYPES.MATCH_ACTION, {
    action: { actionId: "a1" },
  })).ok, true);
  assert.equal(parseClientMessage(encode(CLIENT_MESSAGE_TYPES.MATCH_RESYNC, {})).ok, true);
});

test("rejects malformed JSON, unsupported versions, unknown types, and binary frames", () => {
  assert.equal(parseClientMessage("{").code, "INVALID_JSON");
  assert.equal(parseClientMessage(JSON.stringify({ version: 99, type: "auth", payload: {} })).code, "UNSUPPORTED_VERSION");
  assert.equal(parseClientMessage(encode("room.admin", {})).code, "UNKNOWN_MESSAGE_TYPE");
  assert.equal(parseClientMessage(new Uint8Array([1, 2])).code, "INVALID_FRAME");
});

test("rejects invalid room codes, display names, tokens, and ready flags", () => {
  assert.equal(parseClientMessage(encode(CLIENT_MESSAGE_TYPES.ROOM_JOIN, {
    code: "ABC123", displayName: "Guest",
  })).code, "INVALID_ROOM_CODE");
  assert.equal(parseClientMessage(encode(CLIENT_MESSAGE_TYPES.ROOM_CREATE, {
    displayName: "   ",
  })).code, "INVALID_DISPLAY_NAME");
  assert.equal(parseClientMessage(encode(CLIENT_MESSAGE_TYPES.AUTH, {
    accessToken: "short",
  })).code, "INVALID_AUTH");
  assert.equal(parseClientMessage(encode(CLIENT_MESSAGE_TYPES.ROOM_READY, {
    ready: "yes",
  })).code, "INVALID_READY_STATE");
});

test("rejects unexpected fields for commands with empty payloads", () => {
  assert.equal(parseClientMessage(encode(CLIENT_MESSAGE_TYPES.ROOM_START, {
    host: true,
  })).code, "UNEXPECTED_PAYLOAD");
});

test("enforces client frame size limits", () => {
  const raw = encode(CLIENT_MESSAGE_TYPES.ROOM_CREATE, {
    displayName: "A", padding: "x".repeat(20000),
  });
  assert.equal(parseClientMessage(raw).code, "MESSAGE_TOO_LARGE");
});

test("creates versioned server messages and validates message types", () => {
  const message = createServerMessage(SERVER_MESSAGE_TYPES.MATCH_EVENT, {
    event: "move", revision: 12,
  }, "request-1");
  assert.equal(message.version, WIRE_PROTOCOL_VERSION);
  assert.equal(message.requestId, "request-1");
  assert.equal(JSON.parse(serializeServerMessage(SERVER_MESSAGE_TYPES.PONG, {})).type, "pong");
  assert.equal(JSON.parse(serializeServerMessage(SERVER_MESSAGE_TYPES.MATCH_NARRATION, { line: "Race begins" })).type, "match.narration");
  assert.throws(() => createServerMessage("room.admin", {}), TypeError);
  assert.throws(() => createServerMessage(SERVER_MESSAGE_TYPES.ERROR, "not-object"), TypeError);
});

test("parses server messages and builds only valid client envelopes", async () => {
  const server = JSON.stringify({
    version: WIRE_PROTOCOL_VERSION,
    type: SERVER_MESSAGE_TYPES.ROOM_STATE,
    payload: { room: { status: "waiting" } },
    requestId: "response-1",
  });
  const parsed = (await import("./wire-protocol.mjs")).parseServerMessage(server);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.message.requestId, "response-1");
  const { createClientMessage, serializeClientMessage } = await import("./wire-protocol.mjs");
  assert.deepEqual(createClientMessage(CLIENT_MESSAGE_TYPES.ROOM_READY, { ready: true }).payload, { ready: true });
  assert.equal(JSON.parse(serializeClientMessage(CLIENT_MESSAGE_TYPES.ROOM_START, {})).type, "room.start");
  assert.throws(() => createClientMessage(CLIENT_MESSAGE_TYPES.ROOM_READY, { ready: "yes" }), TypeError);
  assert.equal((await import("./wire-protocol.mjs")).parseServerMessage("{}").ok, false);
});
