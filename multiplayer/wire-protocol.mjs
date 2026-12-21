/**
 * Versioned JSON wire contract for browser <-> authoritative server messages.
 * The transport layer is responsible for authenticating the socket and
 * associating it with a room before dispatching room/match commands.
 */

export const WIRE_PROTOCOL_VERSION = 1;
export const MAX_CLIENT_MESSAGE_BYTES = 16 * 1024;
export const MAX_SERVER_MESSAGE_BYTES = 64 * 1024;

export const CLIENT_MESSAGE_TYPES = Object.freeze({
  AUTH: "auth",
  ROOM_CREATE: "room.create",
  ROOM_JOIN: "room.join",
  ROOM_READY: "room.ready",
  ROOM_START: "room.start",
  ROOM_LEAVE: "room.leave",
  MATCH_ACTION: "match.action",
  MATCH_RESYNC: "match.resync",
});

export const SERVER_MESSAGE_TYPES = Object.freeze({
  AUTH_OK: "auth.ok",
  ROOM_STATE: "room.state",
  MATCH_PROMPT: "match.prompt",
  MATCH_EVENT: "match.event",
  MATCH_SNAPSHOT: "match.snapshot",
  MATCH_FINISHED: "match.finished",
  MATCH_NARRATION: "match.narration",
  ERROR: "error",
  PONG: "pong",
});

const ROOM_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{6}$/;

const isRecord = value =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const cleanText = (value, maxLength) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= maxLength
    ? value.trim()
    : null;

function invalid(code, message) {
  return { ok: false, code, message };
}

function validateEmptyPayload(payload) {
  return isRecord(payload) && Object.keys(payload).length === 0;
}

/** Parse and sanitize an untrusted client JSON message. */
export function parseClientMessage(raw, { maxBytes = MAX_CLIENT_MESSAGE_BYTES } = {}) {
  if (typeof raw !== "string") return invalid("INVALID_FRAME", "Client frame must be a text message.");
  if (new TextEncoder().encode(raw).length > maxBytes) {
    return invalid("MESSAGE_TOO_LARGE", "Client message exceeds the size limit.");
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return invalid("INVALID_JSON", "Client message is not valid JSON.");
  }
  if (!isRecord(parsed)) return invalid("INVALID_ENVELOPE", "Client message must be an object.");
  if (parsed.version !== WIRE_PROTOCOL_VERSION) {
    return invalid("UNSUPPORTED_VERSION", "Wire protocol version is not supported.");
  }
  if (typeof parsed.type !== "string" || !isRecord(parsed.payload)) {
    return invalid("INVALID_ENVELOPE", "Client message requires a type and object payload.");
  }

  let payload;
  switch (parsed.type) {
    case CLIENT_MESSAGE_TYPES.AUTH: {
      const accessToken = cleanText(parsed.payload.accessToken, 8192);
      if (!accessToken || accessToken.length < 20) {
        return invalid("INVALID_AUTH", "A valid access token is required.");
      }
      payload = { accessToken };
      break;
    }
    case CLIENT_MESSAGE_TYPES.ROOM_CREATE: {
      const displayName = cleanText(parsed.payload.displayName, 24);
      if (!displayName) return invalid("INVALID_DISPLAY_NAME", "Display name must be 1–24 characters.");
      payload = { displayName };
      break;
    }
    case CLIENT_MESSAGE_TYPES.ROOM_JOIN: {
      const displayName = cleanText(parsed.payload.displayName, 24);
      const code = typeof parsed.payload.code === "string" ? parsed.payload.code.trim() : "";
      if (!displayName) return invalid("INVALID_DISPLAY_NAME", "Display name must be 1–24 characters.");
      if (!ROOM_CODE_PATTERN.test(code)) return invalid("INVALID_ROOM_CODE", "Room code is invalid.");
      payload = { displayName, code };
      break;
    }
    case CLIENT_MESSAGE_TYPES.ROOM_READY:
      if (typeof parsed.payload.ready !== "boolean") {
        return invalid("INVALID_READY_STATE", "ready must be a boolean.");
      }
      payload = { ready: parsed.payload.ready };
      break;
    case CLIENT_MESSAGE_TYPES.ROOM_START:
    case CLIENT_MESSAGE_TYPES.ROOM_LEAVE:
    case CLIENT_MESSAGE_TYPES.MATCH_RESYNC:
      if (!validateEmptyPayload(parsed.payload)) {
        return invalid("UNEXPECTED_PAYLOAD", "This command does not accept payload fields.");
      }
      payload = {};
      break;
    case CLIENT_MESSAGE_TYPES.MATCH_ACTION:
      if (!isRecord(parsed.payload.action)) {
        return invalid("INVALID_ACTION", "A player action object is required.");
      }
      payload = { action: parsed.payload.action };
      break;
    default:
      return invalid("UNKNOWN_MESSAGE_TYPE", "Client message type is not supported.");
  }

  let requestId;
  if (parsed.requestId !== undefined) {
    requestId = cleanText(parsed.requestId, 64);
    if (!requestId) return invalid("INVALID_REQUEST_ID", "requestId must be 1–64 characters.");
  }

  return {
    ok: true,
    message: {
      version: WIRE_PROTOCOL_VERSION,
      type: parsed.type,
      payload,
      ...(requestId ? { requestId } : {}),
    },
  };
}

/** Build a server message envelope from trusted server-side values. */
export function createServerMessage(type, payload, requestId) {
  if (!Object.values(SERVER_MESSAGE_TYPES).includes(type)) {
    throw new TypeError("Unsupported server message type.");
  }
  if (!isRecord(payload)) throw new TypeError("Server payload must be an object.");
  const message = {
    version: WIRE_PROTOCOL_VERSION,
    type,
    payload,
  };
  if (requestId !== undefined) {
    const cleanId = cleanText(requestId, 64);
    if (!cleanId) throw new TypeError("requestId must be 1–64 characters.");
    message.requestId = cleanId;
  }
  const serialized = JSON.stringify(message);
  if (new TextEncoder().encode(serialized).length > MAX_SERVER_MESSAGE_BYTES) {
    throw new RangeError("Server message exceeds the size limit.");
  }
  return message;
}

export function serializeServerMessage(type, payload, requestId) {
  return JSON.stringify(createServerMessage(type, payload, requestId));
}

/** Validate a server-to-client text envelope. */
export function parseServerMessage(raw, { maxBytes = MAX_SERVER_MESSAGE_BYTES } = {}) {
  if (typeof raw !== "string") return invalid("INVALID_FRAME", "Server frame must be a text message.");
  if (new TextEncoder().encode(raw).length > maxBytes) {
    return invalid("MESSAGE_TOO_LARGE", "Server message exceeds the size limit.");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return invalid("INVALID_JSON", "Server message is not valid JSON.");
  }
  if (!isRecord(parsed)) return invalid("INVALID_ENVELOPE", "Server message must be an object.");
  if (parsed.version !== WIRE_PROTOCOL_VERSION) {
    return invalid("UNSUPPORTED_VERSION", "Server wire protocol version is not supported.");
  }
  if (!Object.values(SERVER_MESSAGE_TYPES).includes(parsed.type) || !isRecord(parsed.payload)) {
    return invalid("INVALID_ENVELOPE", "Server message type or payload is invalid.");
  }
  let requestId;
  if (parsed.requestId !== undefined) {
    requestId = cleanText(parsed.requestId, 64);
    if (!requestId) return invalid("INVALID_REQUEST_ID", "requestId must be 1–64 characters.");
  }
  return {
    ok: true,
    message: {
      version: WIRE_PROTOCOL_VERSION,
      type: parsed.type,
      payload: parsed.payload,
      ...(requestId ? { requestId } : {}),
    },
  };
}

/** Build a client message only if it satisfies the same parser used by the server. */
export function createClientMessage(type, payload, requestId) {
  const candidate = {
    version: WIRE_PROTOCOL_VERSION,
    type,
    payload,
    ...(requestId === undefined ? {} : { requestId }),
  };
  const result = parseClientMessage(JSON.stringify(candidate));
  if (!result.ok) throw new TypeError(result.message);
  return result.message;
}

export function serializeClientMessage(type, payload, requestId) {
  return JSON.stringify(createClientMessage(type, payload, requestId));
}
