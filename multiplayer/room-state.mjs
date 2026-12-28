/**
 * Backend-neutral private-room lifecycle state machine.
 *
 * Call these transitions inside an authoritative database transaction or
 * serialized server command handler. This module does not provide networking,
 * persistence, authentication, or globally unique room-code allocation.
 */

export const ROOM_LIMITS = Object.freeze({ minPlayers: 2, maxPlayers: 4 });
const ROOM_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{6}$/;
const PLAYER_ID_MAX = 128;
const DISPLAY_NAME_MAX = 24;

function requireString(value, field, maxLength = 128) {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength) {
    throw new TypeError(`${field} must be a non-empty string of at most ${maxLength} characters.`);
  }
  return value.trim();
}

function requireTime(now) {
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new TypeError("now must be a non-negative integer timestamp.");
  }
}

function copyRoom(room) {
  return {
    ...room,
    stateVersion: (Number.isSafeInteger(room.stateVersion) ? room.stateVersion : 0) + 1,
    players: room.players.map(player => ({ ...player })),
  };
}

function assertRoom(room) {
  if (!room || typeof room !== "object" || Array.isArray(room) ||
      !["waiting", "playing", "finished", "closed"].includes(room.status) ||
      !Number.isSafeInteger(room.stateVersion) || room.stateVersion < 1 ||
      !Array.isArray(room.players) || room.players.length > ROOM_LIMITS.maxPlayers) {
    throw new TypeError("Room state is malformed.");
  }
  const ids = new Set();
  const seats = new Set();
  for (const player of room.players) {
    if (!player || typeof player.playerId !== "string" ||
        !Number.isInteger(player.seat) || player.seat < 0 ||
        player.seat >= ROOM_LIMITS.maxPlayers ||
        ids.has(player.playerId) || seats.has(player.seat) ||
        typeof player.ready !== "boolean" || typeof player.connected !== "boolean" ||
        (player.disconnectedAt !== null && !Number.isSafeInteger(player.disconnectedAt)) ||
        (player.reconnectExpiresAt !== null && !Number.isSafeInteger(player.reconnectExpiresAt))) {
      throw new TypeError("Room player seats are malformed or duplicated.");
    }
    ids.add(player.playerId);
    seats.add(player.seat);
  }
  if (room.status !== "closed" && !ids.has(room.hostPlayerId)) {
    throw new TypeError("An active room must have a seated host.");
  }
  return room;
}

function findPlayer(room, playerId) {
  return room.players.find(player => player.playerId === playerId);
}

function requireWaiting(room) {
  assertRoom(room);
  if (room.status !== "waiting") throw new Error("Room is not accepting lobby changes.");
}

export function createRoomState({ roomId, code, hostPlayerId, hostDisplayName, now }) {
  roomId = requireString(roomId, "roomId");
  hostPlayerId = requireString(hostPlayerId, "hostPlayerId", PLAYER_ID_MAX);
  hostDisplayName = requireString(hostDisplayName, "hostDisplayName", DISPLAY_NAME_MAX);
  if (typeof code !== "string" || !ROOM_CODE_PATTERN.test(code)) {
    throw new TypeError("Room code must be six uppercase, unambiguous letters or digits.");
  }
  requireTime(now);
  return {
    roomId,
    code,
    status: "waiting",
    stateVersion: 1,
    hostPlayerId,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    players: [{
      playerId: hostPlayerId,
      displayName: hostDisplayName,
      seat: 0,
      ready: false,
      connected: true,
      disconnectedAt: null,
      reconnectExpiresAt: null,
    }],
  };
}

export function joinRoom(room, { playerId, displayName, now }) {
  requireWaiting(room);
  playerId = requireString(playerId, "playerId", PLAYER_ID_MAX);
  displayName = requireString(displayName, "displayName", DISPLAY_NAME_MAX);
  requireTime(now);

  const existing = findPlayer(room, playerId);
  if (existing) {
    if (existing.displayName !== displayName) {
      throw new Error("Player ID is already seated with a different display name.");
    }
    return { ...room, players: room.players.map(player => ({ ...player })) };
  }
  if (room.players.length >= ROOM_LIMITS.maxPlayers) {
    throw new Error("Room is full.");
  }

  const next = copyRoom(room);
  const occupied = new Set(next.players.map(player => player.seat));
  let seat = 0;
  while (occupied.has(seat)) seat++;
  next.players.push({
    playerId,
    displayName,
    seat,
    ready: false,
    connected: true,
    disconnectedAt: null,
    reconnectExpiresAt: null,
  });
  next.updatedAt = now;
  return assertRoom(next);
}

export function setPlayerReady(room, { playerId, ready, now }) {
  requireWaiting(room);
  playerId = requireString(playerId, "playerId", PLAYER_ID_MAX);
  if (typeof ready !== "boolean") throw new TypeError("ready must be a boolean.");
  requireTime(now);
  const next = copyRoom(room);
  const player = findPlayer(next, playerId);
  if (!player) throw new Error("Player is not seated in this room.");
  if (!player.connected) throw new Error("Disconnected players cannot ready up.");
  player.ready = ready;
  next.updatedAt = now;
  return assertRoom(next);
}

export function canStartRoom(room) {
  assertRoom(room);
  return room.status === "waiting" &&
    room.players.length >= ROOM_LIMITS.minPlayers &&
    room.players.every(player => player.connected && player.ready);
}

export function startRoom(room, { playerId, now }) {
  requireWaiting(room);
  playerId = requireString(playerId, "playerId", PLAYER_ID_MAX);
  requireTime(now);
  if (playerId !== room.hostPlayerId) throw new Error("Only the room host can start the match.");
  if (!canStartRoom(room)) {
    throw new Error("At least two connected players must be seated and everyone must be ready.");
  }
  const next = copyRoom(room);
  next.status = "playing";
  next.startedAt = now;
  next.updatedAt = now;
  return assertRoom(next);
}

export function disconnectPlayer(room, { playerId, now, reconnectWindowMs = 120000 }) {
  assertRoom(room);
  playerId = requireString(playerId, "playerId", PLAYER_ID_MAX);
  requireTime(now);
  if (!Number.isSafeInteger(reconnectWindowMs) || reconnectWindowMs < 1000 ||
      reconnectWindowMs > 24 * 60 * 60 * 1000) {
    throw new RangeError("reconnectWindowMs must be between one second and 24 hours.");
  }
  if (room.status === "closed") throw new Error("Room is closed.");
  const next = copyRoom(room);
  const player = findPlayer(next, playerId);
  if (!player) throw new Error("Player is not seated in this room.");
  player.connected = false;
  player.ready = false;
  player.disconnectedAt = now;
  player.reconnectExpiresAt = now + reconnectWindowMs;
  next.updatedAt = now;
  return assertRoom(next);
}

/**
 * authorizedPlayerId must come from the server's verified reconnect credential.
 * Never accept it directly from an untrusted client request body.
 */
export function reconnectPlayer(room, { playerId, authorizedPlayerId, now }) {
  assertRoom(room);
  playerId = requireString(playerId, "playerId", PLAYER_ID_MAX);
  authorizedPlayerId = requireString(authorizedPlayerId, "authorizedPlayerId", PLAYER_ID_MAX);
  requireTime(now);
  if (room.status === "closed") throw new Error("Room is closed.");
  if (authorizedPlayerId !== playerId) throw new Error("Reconnect identity could not be verified.");
  const next = copyRoom(room);
  const player = findPlayer(next, playerId);
  if (!player) throw new Error("No reserved seat exists for this player.");
  if (!player.connected && (player.reconnectExpiresAt === null || now >= player.reconnectExpiresAt)) {
    throw new Error("Reconnect window has expired.");
  }
  player.connected = true;
  player.disconnectedAt = null;
  player.reconnectExpiresAt = null;
  if (next.status === "waiting") player.ready = false;
  next.updatedAt = now;
  return assertRoom(next);
}

export function leaveWaitingRoom(room, { playerId, now }) {
  requireWaiting(room);
  playerId = requireString(playerId, "playerId", PLAYER_ID_MAX);
  requireTime(now);
  if (!findPlayer(room, playerId)) throw new Error("Player is not seated in this room.");
  const next = copyRoom(room);
  next.players = next.players.filter(player => player.playerId !== playerId);
  if (playerId === next.hostPlayerId) {
    const nextHost = [...next.players].sort((a, b) => a.seat - b.seat)[0];
    if (nextHost) next.hostPlayerId = nextHost.playerId;
    else next.status = "closed";
  }
  next.updatedAt = now;
  return assertRoom(next);
}

export function finishRoom(room, { now }) {
  assertRoom(room);
  requireTime(now);
  if (room.status !== "playing") throw new Error("Only a playing room can be finished.");
  const next = copyRoom(room);
  next.status = "finished";
  next.finishedAt = now;
  next.updatedAt = now;
  return assertRoom(next);
}


/** Validate and detach a private room restored from trusted persistence. */
export function restoreRoomState(room) {
  assertRoom(room);
  if (typeof room.roomId !== "string" || !room.roomId.trim() ||
      typeof room.code !== "string" || !ROOM_CODE_PATTERN.test(room.code) ||
      typeof room.hostPlayerId !== "string" || !Number.isSafeInteger(room.createdAt) ||
      !Number.isSafeInteger(room.updatedAt)) {
    throw new TypeError("Persisted room identity or timestamps are malformed.");
  }
  return {
    ...room,
    players: room.players.map(player => ({ ...player })),
  };
}
