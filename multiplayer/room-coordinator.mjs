import {
  createRoomState,
  joinRoom as joinRoomState,
  setPlayerReady as setPlayerReadyState,
  startRoom as startRoomState,
  disconnectPlayer as disconnectPlayerState,
  reconnectPlayer as reconnectPlayerState,
  leaveWaitingRoom,
  finishRoom,
} from "./room-state.mjs";
import { createAuthoritativeMatch } from "./authoritative-match.mjs";
import { ACTION_PROTOCOL_VERSION, PLAYER_ACTION_TYPES } from "./protocol.mjs";

const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function secureBytes(length) {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi || typeof cryptoApi.getRandomValues !== "function") {
    throw new Error("A cryptographically secure random source is required.");
  }
  const bytes = new Uint8Array(length);
  cryptoApi.getRandomValues(bytes);
  return bytes;
}

function secureRoomCode() {
  const bytes = secureBytes(6);
  return [...bytes].map(byte => ROOM_CODE_ALPHABET[byte % ROOM_CODE_ALPHABET.length]).join("");
}

function secureId() {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  return [...secureBytes(16)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function secureSeed() {
  return [...secureBytes(4)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * In-memory coordinator that joins the room state machine to authoritative
 * matches. All identity values must come from the server's auth layer.
 */
export function createRoomCoordinator({
  clock = () => Date.now(),
  generateRoomCode = secureRoomCode,
  generateRoomId = secureId,
  generateSeed = secureSeed,
  generateActionId = secureId,
  schedule = (callback, delay) => setTimeout(callback, delay),
  cancelSchedule = handle => clearTimeout(handle),
  onRoomState = () => {},
  onPrompt = () => {},
  onEvent = async () => {},
  onSnapshot = async () => {},
  onNarration = () => {},
  onMatchFinished = () => {},
  onMatchError = () => {},
  onCallbackError = () => {},
} = {}) {
  for (const [name, callback] of Object.entries({
    clock, generateRoomCode, generateRoomId, generateSeed, generateActionId,
    schedule, cancelSchedule, onRoomState, onPrompt, onEvent, onNarration,
    onMatchFinished, onMatchError, onCallbackError,
  })) {
    if (typeof callback !== "function") throw new TypeError(`${name} must be a function.`);
  }

  const rooms = new Map();
  const roomIdsByCode = new Map();
  const matches = new Map();
  const fallbackTimers = new Map();

  function reportCallbackError(error, callbackName, roomId) {
    try { onCallbackError({ error, callbackName, roomId }); } catch { /* isolate transport callbacks */ }
  }

  function emitRoom(room) {
    try { onRoomState(clone(room)); } catch (error) {
      reportCallbackError(error, "onRoomState", room.roomId);
    }
  }

  function fallbackKey(roomId, playerId) {
    return `${roomId}:${playerId}`;
  }

  function cancelFallback(roomId, playerId) {
    const key = fallbackKey(roomId, playerId);
    if (fallbackTimers.has(key)) {
      const handle = fallbackTimers.get(key);
      if (handle !== undefined) {
        try { cancelSchedule(handle); } catch (error) {
          reportCallbackError(error, "cancelSchedule", roomId);
        }
      }
      fallbackTimers.delete(key);
    }
  }

  function cancelRoomFallbacks(roomId) {
    for (const key of [...fallbackTimers.keys()]) {
      if (key.startsWith(`${roomId}:`)) {
        const handle = fallbackTimers.get(key);
        try { cancelSchedule(handle); } catch (error) {
          reportCallbackError(error, "cancelSchedule", roomId);
        }
        fallbackTimers.delete(key);
      }
    }
  }

  function scheduleFallback(roomId, playerId, reconnectExpiresAt) {
    if (!Number.isSafeInteger(reconnectExpiresAt)) return;
    cancelFallback(roomId, playerId);
    const delay = Math.max(0, reconnectExpiresAt - clock());
    const key = fallbackKey(roomId, playerId);
    const handle = schedule(() => {
      fallbackTimers.delete(key);
      const room = rooms.get(roomId);
      const player = room?.players.find(item => item.playerId === playerId);
      const match = matches.get(roomId);
      if (!room || room.status !== "playing" || !player || player.connected ||
          player.reconnectExpiresAt !== reconnectExpiresAt ||
          !match || match.getStatus() !== "running") return;
      const prompt = match.getPendingPrompt();
      if (!prompt || prompt.playerId !== playerId) return;

      let value;
      if (prompt.type === PLAYER_ACTION_TYPES.POWER_CONFIRM) value = false;
      else if (prompt.type === PLAYER_ACTION_TYPES.ROLL_REQUEST) value = true;
      else value = prompt.allowedChoices[0];

      const actionId = generateActionId();
      if (typeof actionId !== "string" || !actionId.trim()) {
        reportCallbackError(new Error("Fallback action ID generator returned an invalid ID."), "generateActionId", roomId);
        return;
      }
      match.submitAction({
        version: ACTION_PROTOCOL_VERSION,
        actionId,
        type: prompt.type,
        playerId,
        turnId: prompt.turnId,
        value,
      });
    }, delay);
    fallbackTimers.set(key, handle);
  }

  function requireRoom(roomId) {
    const room = rooms.get(roomId);
    if (!room) throw new Error("Room was not found.");
    return room;
  }

  function requireMember(room, playerId, { connected = false } = {}) {
    const player = room.players.find(item => item.playerId === playerId);
    if (!player) throw new Error("Authenticated player is not seated in this room.");
    if (connected && !player.connected) throw new Error("Player is disconnected.");
    return player;
  }

  function createRoom({ authenticatedPlayerId, displayName }) {
    if (typeof authenticatedPlayerId !== "string" || !authenticatedPlayerId.trim()) {
      throw new TypeError("Authenticated player ID is required.");
    }
    let code = null;
    for (let attempt = 0; attempt < 16; attempt++) {
      const candidate = generateRoomCode();
      if (typeof candidate === "string" && !roomIdsByCode.has(candidate)) {
        code = candidate;
        break;
      }
    }
    if (!code) throw new Error("Could not allocate a unique room code.");
    const roomId = generateRoomId();
    if (typeof roomId !== "string" || !roomId.trim() || rooms.has(roomId)) {
      throw new Error("Room ID generator returned an invalid or duplicate ID.");
    }
    const room = createRoomState({
      roomId,
      code,
      hostPlayerId: authenticatedPlayerId,
      hostDisplayName: displayName,
      now: clock(),
    });
    rooms.set(roomId, room);
    roomIdsByCode.set(code, roomId);
    emitRoom(room);
    return clone(room);
  }

  function joinRoom({ code, authenticatedPlayerId, displayName }) {
    const roomId = roomIdsByCode.get(typeof code === "string" ? code.trim().toUpperCase() : "");
    if (!roomId) throw new Error("Room code was not found.");
    const room = requireRoom(roomId);
    const next = joinRoomState(room, {
      playerId: authenticatedPlayerId,
      displayName,
      now: clock(),
    });
    rooms.set(roomId, next);
    emitRoom(next);
    return clone(next);
  }

  function setReady({ roomId, authenticatedPlayerId, ready }) {
    const room = requireRoom(roomId);
    const next = setPlayerReadyState(room, {
      playerId: authenticatedPlayerId,
      ready,
      now: clock(),
    });
    rooms.set(roomId, next);
    emitRoom(next);
    return clone(next);
  }

  function startRoom({ roomId, authenticatedPlayerId }) {
    const room = requireRoom(roomId);
    const next = startRoomState(room, {
      playerId: authenticatedPlayerId,
      now: clock(),
    });
    const playerIdsBySeat = [null, null, null, null];
    for (const player of next.players) playerIdsBySeat[player.seat] = player.playerId;

    const match = createAuthoritativeMatch({
      roomId,
      playerIdsBySeat,
      seed: generateSeed(),
      onPrompt: prompt => {
        const currentRoom = rooms.get(roomId);
        const currentPlayer = currentRoom?.players.find(player => player.playerId === prompt.playerId);
        if (currentPlayer && !currentPlayer.connected) {
          scheduleFallback(roomId, prompt.playerId, currentPlayer.reconnectExpiresAt);
          return;
        }
        try { onPrompt(roomId, prompt); } catch (error) {
          reportCallbackError(error, "onPrompt", roomId);
        }
      },
      onEvent: async event => {
        try { await onEvent(roomId, event); } catch (error) {
          reportCallbackError(error, "onEvent", roomId);
        }
      },
      onSnapshot: async (snapshot, event, serverSnapshot) => {
        try { await onSnapshot(roomId, snapshot, event, serverSnapshot); } catch (error) {
          reportCallbackError(error, "onSnapshot", roomId);
        }
      },
      onCallbackError: (error, callbackName) => reportCallbackError(error, callbackName, roomId),
      onNarration: line => {
        try { onNarration(roomId, line); } catch (error) {
          reportCallbackError(error, "onNarration", roomId);
        }
      },
    });

    rooms.set(roomId, next);
    matches.set(roomId, match);
    emitRoom(next);

    const completion = match.start();
    completion.then(
      standings => {
        const current = rooms.get(roomId);
        cancelRoomFallbacks(roomId);
        if (current?.status === "playing") {
          const finished = finishRoom(current, { now: clock() });
          rooms.set(roomId, finished);
          emitRoom(finished);
        }
        try { onMatchFinished(roomId, standings); } catch (error) {
          reportCallbackError(error, "onMatchFinished", roomId);
        }
      },
      error => {
        cancelRoomFallbacks(roomId);
        try { onMatchError(roomId, error); } catch (callbackError) {
          reportCallbackError(callbackError, "onMatchError", roomId);
        }
      }
    );

    return { room: clone(next), matchStatus: match.getStatus() };
  }

  function submitAction({ roomId, authenticatedPlayerId, action }) {
    const room = requireRoom(roomId);
    if (room.status !== "playing") {
      return { ok: false, code: "MATCH_NOT_RUNNING", message: "Room is not in an active match." };
    }
    requireMember(room, authenticatedPlayerId, { connected: true });
    const match = matches.get(roomId);
    if (!match) return { ok: false, code: "MATCH_NOT_FOUND", message: "Active match was not found." };
    if (!action || typeof action !== "object" || Array.isArray(action)) {
      return { ok: false, code: "INVALID_ACTION", message: "Action must be an object." };
    }
    // The authenticated socket identity always wins over client-supplied playerId.
    return match.submitAction({ ...action, playerId: authenticatedPlayerId });
  }

  function disconnect({ roomId, authenticatedPlayerId, reconnectWindowMs }) {
    const room = requireRoom(roomId);
    requireMember(room, authenticatedPlayerId);
    const next = disconnectPlayerState(room, {
      playerId: authenticatedPlayerId,
      now: clock(),
      ...(reconnectWindowMs === undefined ? {} : { reconnectWindowMs }),
    });
    rooms.set(roomId, next);
    emitRoom(next);
    const disconnectedPlayer = next.players.find(player => player.playerId === authenticatedPlayerId);
    const pending = matches.get(roomId)?.getPendingPrompt();
    if (pending?.playerId === authenticatedPlayerId) {
      scheduleFallback(roomId, authenticatedPlayerId, disconnectedPlayer?.reconnectExpiresAt);
    }
    return clone(next);
  }

  function reconnect({ roomId, authenticatedPlayerId }) {
    const room = requireRoom(roomId);
    cancelFallback(roomId, authenticatedPlayerId);
    const next = reconnectPlayerState(room, {
      playerId: authenticatedPlayerId,
      authorizedPlayerId: authenticatedPlayerId,
      now: clock(),
    });
    rooms.set(roomId, next);
    emitRoom(next);
    return getMatchView({ roomId, authenticatedPlayerId });
  }

  function leave({ roomId, authenticatedPlayerId }) {
    const room = requireRoom(roomId);
    requireMember(room, authenticatedPlayerId);
    if (room.status === "waiting") {
      const next = leaveWaitingRoom(room, {
        playerId: authenticatedPlayerId,
        now: clock(),
      });
      rooms.set(roomId, next);
      if (next.status === "closed") roomIdsByCode.delete(room.code);
      emitRoom(next);
      return clone(next);
    }
    return disconnect({ roomId, authenticatedPlayerId });
  }

  function getMatchView({ roomId, authenticatedPlayerId }) {
    const room = requireRoom(roomId);
    requireMember(room, authenticatedPlayerId);
    const match = matches.get(roomId);
    if (!match) return { room: clone(room), snapshot: null, pendingPrompt: null };
    const prompt = match.getPendingPrompt();
    return {
      room: clone(room),
      snapshot: match.getPublicSnapshot(),
      pendingPrompt: prompt?.playerId === authenticatedPlayerId ? prompt : null,
      matchStatus: match.getStatus(),
    };
  }

  function getRoom(roomId) {
    return clone(requireRoom(roomId));
  }

  function getRoomByCode(code) {
    const roomId = roomIdsByCode.get(typeof code === "string" ? code.trim().toUpperCase() : "");
    return roomId ? clone(requireRoom(roomId)) : null;
  }

  function getMatchCompletion(roomId) {
    const match = matches.get(roomId);
    if (!match) throw new Error("Match was not found.");
    return match.getCompletion();
  }

  function closeMatch(roomId, reason) {
    cancelRoomFallbacks(roomId);
    const match = matches.get(roomId);
    if (match) match.close(reason);
  }

  return Object.freeze({
    createRoom,
    joinRoom,
    setReady,
    startRoom,
    submitAction,
    disconnect,
    reconnect,
    leave,
    getRoom,
    getRoomByCode,
    getMatchView,
    getMatchCompletion,
    closeMatch,
  });
}
