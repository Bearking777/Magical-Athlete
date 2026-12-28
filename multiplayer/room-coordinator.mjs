import {
  createRoomState,
  joinRoom as joinRoomState,
  setPlayerReady as setPlayerReadyState,
  startRoom as startRoomState,
  disconnectPlayer as disconnectPlayerState,
  reconnectPlayer as reconnectPlayerState,
  leaveWaitingRoom,
  finishRoom,
  restoreRoomState,
} from "./room-state.mjs";
import { createAuthoritativeMatch } from "./authoritative-match.mjs";
import { ENGINE_STATE_VERSION } from "./engine-state.mjs";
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
  generateLeaseOwner = secureId,
  leaseTtlSeconds = 30,
  leaseRenewIntervalMs = 10000,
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
  persistence = null,
} = {}) {
  for (const [name, callback] of Object.entries({
    clock, generateRoomCode, generateRoomId, generateSeed, generateActionId, generateLeaseOwner,
    schedule, cancelSchedule, onRoomState, onPrompt, onEvent, onNarration,
    onMatchFinished, onMatchError, onCallbackError,
  })) {
    if (typeof callback !== "function") throw new TypeError(`${name} must be a function.`);
  }

  if (!Number.isSafeInteger(leaseTtlSeconds) || leaseTtlSeconds < 10 || leaseTtlSeconds > 120 ||
      !Number.isSafeInteger(leaseRenewIntervalMs) || leaseRenewIntervalMs < 1000 || leaseRenewIntervalMs >= leaseTtlSeconds * 1000) {
    throw new TypeError("Lease TTL and renewal interval are invalid.");
  }
  const leaseOwner = generateLeaseOwner();
  if (typeof leaseOwner !== "string" || !leaseOwner.trim() || leaseOwner.length > 128) {
    throw new TypeError("generateLeaseOwner must return a non-empty identifier of at most 128 characters.");
  }
  const rooms = new Map();
  const roomIdsByCode = new Map();
  const matches = new Map();
  const fallbackTimers = new Map();
  const leaseTimers = new Map();
  const leaseGenerations = new Map();
  const matchIdsByRoom = new Map();
  const pendingActions = new Map();
  const roomCommandQueues = new Map();

  function enqueueRoomCommand(roomId, operation) {
    const previous = roomCommandQueues.get(roomId) ?? Promise.resolve();
    const current = previous.then(operation, operation);
    const tail = current.catch(() => {});
    roomCommandQueues.set(roomId, tail);
    void tail.then(() => {
      if (roomCommandQueues.get(roomId) === tail) roomCommandQueues.delete(roomId);
    });
    return current;
  }

  if (persistence !== null && (!persistence ||
      typeof persistence.persistRoomState !== "function" ||
      typeof persistence.startMatchRecord !== "function" ||
      typeof persistence.setMatchPendingPrompt !== "function" ||
      typeof persistence.commitMatchCheckpoint !== "function" ||
      typeof persistence.finishMatchRecord !== "function")) {
    throw new TypeError("persistence must implement the complete multiplayer persistence contract.");
  }

  const leasesEnabled = !!persistence &&
    typeof persistence.acquireMatchLease === "function" &&
    typeof persistence.renewMatchLease === "function" &&
    typeof persistence.releaseMatchLease === "function";

  async function persistRoom(room) {
    if (!persistence) return;
    const result = await persistence.persistRoomState(room);
    if (!result || result.ok !== true) {
      throw new Error("Durable room state write was rejected.");
    }
  }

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
      void Promise.resolve(submitAction({
        roomId,
        authenticatedPlayerId: playerId,
        allowDisconnected: true,
        action: {
          version: ACTION_PROTOCOL_VERSION,
          actionId,
          type: prompt.type,
          playerId,
          turnId: prompt.turnId,
          value,
        },
      })).catch(error => reportCallbackError(error, "fallbackAction", roomId));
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

  async function createRoom({ authenticatedPlayerId, displayName }) {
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
    await persistRoom(room);
    rooms.set(roomId, room);
    roomIdsByCode.set(code, roomId);
    emitRoom(room);
    return clone(room);
  }

  async function joinRoomNow({ code, authenticatedPlayerId, displayName }) {
    const roomId = roomIdsByCode.get(typeof code === "string" ? code.trim().toUpperCase() : "");
    if (!roomId) throw new Error("Room code was not found.");
    const room = requireRoom(roomId);
    const next = joinRoomState(room, {
      playerId: authenticatedPlayerId,
      displayName,
      now: clock(),
    });
    if (next.stateVersion !== room.stateVersion) await persistRoom(next);
    rooms.set(roomId, next);
    emitRoom(next);
    return clone(next);
  }

  async function setReadyNow({ roomId, authenticatedPlayerId, ready }) {
    const room = requireRoom(roomId);
    const next = setPlayerReadyState(room, {
      playerId: authenticatedPlayerId,
      ready,
      now: clock(),
    });
    await persistRoom(next);
    rooms.set(roomId, next);
    emitRoom(next);
    return clone(next);
  }

  function cancelLeaseRenewal(roomId) {
    const timer = leaseTimers.get(roomId);
    if (timer !== undefined) cancelSchedule(timer);
    leaseTimers.delete(roomId);
  }

  function scheduleLeaseRenewal(roomId, matchId, generation) {
    if (!leasesEnabled || !Number.isSafeInteger(generation) || generation < 1) return;
    cancelLeaseRenewal(roomId);
    const timer = schedule(async () => {
      try {
        const renewed = await persistence.renewMatchLease(matchId, leaseOwner, generation, leaseTtlSeconds);
        if (renewed !== true) throw new Error("Durable match ownership lease was lost.");
        if (matches.get(roomId)?.getStatus() === "running") scheduleLeaseRenewal(roomId, matchId, generation);
      } catch (error) {
        cancelLeaseRenewal(roomId);
        reportCallbackError(error, "renewMatchLease", roomId);
        const active = matches.get(roomId);
        if (active?.getStatus() === "running") active.close("Host lost its durable match lease.");
      }
    }, leaseRenewIntervalMs);
    leaseTimers.set(roomId, timer);
  }

  function createMatchInstance({
    room,
    playerIdsBySeat,
    seed,
    matchId = null,
    expectedSequence = 0,
    recoverySnapshot = null,
    actionHistory = null,
    leaseGeneration = null,
  }) {
    const roomId = room.roomId;
    let durableMatchId = matchId;
    let durableSequence = expectedSequence;
    let durableLeaseGeneration = leaseGeneration;
    let match;
    match = createAuthoritativeMatch({
      roomId,
      playerIdsBySeat,
      seed,
      recoverySnapshot,
      actionHistory,
      onPrompt: async prompt => {
        if (persistence && durableMatchId) {
          const saved = await persistence.setMatchPendingPrompt(durableMatchId, prompt, leaseOwner, durableLeaseGeneration);
          if (saved !== true) throw new Error("Could not durably save the pending match prompt.");
        }
        const currentRoom = rooms.get(roomId) ?? room;
        const currentPlayer = currentRoom?.players.find(player => player.playerId === prompt.playerId);
        if (currentPlayer && !currentPlayer.connected) {
          scheduleFallback(roomId, prompt.playerId, currentPlayer.reconnectExpiresAt);
          return;
        }
        await onPrompt(roomId, prompt);
      },
      onEvent: event => onEvent(roomId, event),
      onSnapshot: async (snapshot, event, serverSnapshot) => {
        if (persistence && durableMatchId) {
          const pending = pendingActions.get(roomId) ?? null;
          const checkpoint = await persistence.commitMatchCheckpoint({
            matchId: durableMatchId,
            expectedSequence: durableSequence,
            event,
            engineSnapshot: serverSnapshot,
            pendingPrompt: match.getPendingPrompt(),
            action: pending?.action ?? null,
            actionOutcome: pending ? { accepted: true, source: pending.source } : null,
            leaseOwner,
            leaseGeneration: durableLeaseGeneration,
          });
          if (!checkpoint || checkpoint.ok !== true || !Number.isSafeInteger(checkpoint.sequence)) {
            throw new Error(checkpoint?.code === "SEQUENCE_CONFLICT"
              ? "Durable match sequence conflict; match stopped safely."
              : "Durable match checkpoint was rejected.");
          }
          durableSequence = checkpoint.sequence;
          if (pending && pendingActions.get(roomId) === pending) {
            pendingActions.delete(roomId);
            pending.resolve(checkpoint);
          }
        }
        await onSnapshot(roomId, snapshot, event, serverSnapshot);
      },
      onCallbackError: (error, callbackName) => reportCallbackError(error, callbackName, roomId),
      onNarration: line => {
        try { onNarration(roomId, line); } catch (error) {
          reportCallbackError(error, "onNarration", roomId);
        }
      },
    });
    return Object.freeze({
      match,
      setDurableCursor(id, sequence, generation = null) {
        durableMatchId = id;
        durableSequence = sequence;
        durableLeaseGeneration = generation;
      },
    });
  }

  function observeMatchCompletion(roomId, match, matchId, leaseGeneration = null) {
    const completion = match.start();
    if (matchId && leaseGeneration !== null) scheduleLeaseRenewal(roomId, matchId, leaseGeneration);
    completion.then(async standings => {
      cancelRoomFallbacks(roomId);
      cancelLeaseRenewal(roomId);
      await enqueueRoomCommand(roomId, async () => {
        const current = rooms.get(roomId);
        if (current?.status === "playing") {
          const finished = finishRoom(current, { now: clock() });
          if (persistence) {
            const result = await persistence.finishMatchRecord({ matchId, room: finished, standings, leaseOwner, leaseGeneration });
            if (!result || result.ok !== true) throw new Error("Durable match completion was rejected.");
          }
          rooms.set(roomId, finished);
          emitRoom(finished);
        }
      });
      leaseGenerations.delete(roomId);
      matchIdsByRoom.delete(roomId);
      try { onMatchFinished(roomId, standings); } catch (error) {
        reportCallbackError(error, "onMatchFinished", roomId);
      }
    }).catch(async error => {
      cancelRoomFallbacks(roomId);
      cancelLeaseRenewal(roomId);
      const pending = pendingActions.get(roomId);
      if (pending) {
        pendingActions.delete(roomId);
        pending.reject(error);
      }
      const shuttingDown = error instanceof Error && error.message === "Host is shutting down.";
      const generation = leaseGenerations.get(roomId) ?? leaseGeneration;
      if (!shuttingDown && persistence && matchId && generation !== null && typeof persistence.abortMatchRecovery === "function") {
        try { await persistence.abortMatchRecovery(matchId, "runtime-match-failure", leaseOwner, generation); } catch (abortError) {
          reportCallbackError(abortError, "abortFailedMatch", roomId);
        }
      }
      leaseGenerations.delete(roomId);
      matchIdsByRoom.delete(roomId);
      try { onMatchError(roomId, error); } catch (callbackError) {
        reportCallbackError(callbackError, "onMatchError", roomId);
      }
    });
    return completion;
  }

  async function startRoomNow({ roomId, authenticatedPlayerId }) {
    const room = requireRoom(roomId);
    const next = startRoomState(room, {
      playerId: authenticatedPlayerId,
      now: clock(),
    });
    const playerIdsBySeat = [null, null, null, null];
    for (const player of next.players) playerIdsBySeat[player.seat] = player.playerId;

    const instance = createMatchInstance({
      room: next,
      playerIdsBySeat,
      seed: generateSeed(),
      leaseGeneration: leasesEnabled ? 1 : null,
    });
    let matchId = null;
    let expectedSequence = 0;
    if (persistence) {
      matchId = await persistence.startMatchRecord(next, ENGINE_STATE_VERSION, leasesEnabled ? leaseOwner : null);
      if (typeof matchId !== "string" || !matchId.trim()) {
        throw new Error("Supabase did not return a match ID.");
      }
      const initial = await persistence.commitMatchCheckpoint({
        matchId,
        expectedSequence: 0,
        event: { type: "matchStarted", data: { roomId } },
        engineSnapshot: instance.match.getSnapshot(),
        pendingPrompt: null,
        leaseOwner: leasesEnabled ? leaseOwner : null,
        leaseGeneration: leasesEnabled ? 1 : null,
      });
      if (!initial || initial.ok !== true || initial.sequence !== 1) {
        throw new Error("Could not durably initialize the match checkpoint.");
      }
      expectedSequence = initial.sequence;
      instance.setDurableCursor(matchId, expectedSequence, leasesEnabled ? 1 : null);
      if (leasesEnabled) {
        leaseGenerations.set(roomId, 1);
        matchIdsByRoom.set(roomId, matchId);
      }
    }

    rooms.set(roomId, next);
    matches.set(roomId, instance.match);
    emitRoom(next);
    observeMatchCompletion(roomId, instance.match, matchId, leasesEnabled ? 1 : null);
    return { room: clone(next), matchStatus: instance.match.getStatus() };
  }

  async function recoverMatches() {
    if (!persistence) return { loaded: 0, aborted: 0, skipped: 0 };
    if (typeof persistence.loadRecoverableMatches !== "function" ||
        typeof persistence.abortMatchRecovery !== "function") {
      throw new Error("Persistence does not implement the startup recovery contract.");
    }
    const records = await persistence.loadRecoverableMatches();
    if (!Array.isArray(records)) throw new Error("Recovery loader returned a malformed result.");
    const result = { loaded: 0, aborted: 0, skipped: 0 };
    for (const record of records) {
      const matchId = record?.matchId;
      if (typeof matchId !== "string" || !matchId.trim()) {
        result.skipped++;
        continue;
      }
      let leaseGeneration = null;
      if (leasesEnabled) {
        const lease = await persistence.acquireMatchLease(matchId, leaseOwner, leaseTtlSeconds);
        if (!lease || lease.ok !== true || !Number.isSafeInteger(lease.leaseGeneration) || lease.leaseGeneration < 1) {
          result.skipped++;
          continue;
        }
        leaseGeneration = lease.leaseGeneration;
      }
      let reason = null;
      if (record.status !== "running") reason = "match-not-running";
      else if (record.historyComplete !== true || !record.actionHistory ||
          record.actionHistory.version !== 1 || !Array.isArray(record.actionHistory.actions) ||
          !Number.isSafeInteger(record.actionHistory.nextPromptNumber) || record.actionHistory.nextPromptNumber < 1) reason = "action-history-incomplete";
      else if (!record.engineSnapshot || typeof record.engineSnapshot !== "object" || Array.isArray(record.engineSnapshot)) reason = "missing-engine-snapshot";
      else if (record.pendingPrompt !== null) reason = "unresolved-player-prompt";
      else if (!Number.isSafeInteger(record.sequence) || record.sequence < 1) reason = "invalid-action-sequence";
      else if (!record.room || record.room.status !== "playing") reason = "invalid-room-state";

      let room = null;
      let registered = false;
      if (!reason) {
        try {
          room = restoreRoomState(record.room);
          if (rooms.has(room.roomId) || roomIdsByCode.has(room.code)) {
            throw new Error("duplicate-room-identity");
          }
          const playerIdsBySeat = [null, null, null, null];
          for (const player of room.players) playerIdsBySeat[player.seat] = player.playerId;
          const instance = createMatchInstance({
            room,
            playerIdsBySeat,
            seed: "recovered-" + matchId,
            matchId,
            expectedSequence: record.sequence,
            recoverySnapshot: record.engineSnapshot,
            actionHistory: record.actionHistory,
            leaseGeneration,
          });
          rooms.set(room.roomId, room);
          roomIdsByCode.set(room.code, room.roomId);
          matches.set(room.roomId, instance.match);
          if (leaseGeneration !== null) {
            leaseGenerations.set(room.roomId, leaseGeneration);
            matchIdsByRoom.set(room.roomId, matchId);
          }
          registered = true;
          emitRoom(room);
          observeMatchCompletion(room.roomId, instance.match, matchId, leaseGeneration);
          result.loaded++;
        } catch (error) {
          reason = error instanceof Error ? error.message : "invalid-recovery-state";
          if (room && registered) {
            rooms.delete(room.roomId);
            roomIdsByCode.delete(room.code);
            matches.delete(room.roomId);
            leaseGenerations.delete(room.roomId);
            matchIdsByRoom.delete(room.roomId);
          }
        }
      }
      if (reason) {
        const aborted = await persistence.abortMatchRecovery(matchId, reason.slice(0, 160), leaseOwner, leaseGeneration);
        if (!aborted || aborted.ok !== true) {
          throw new Error("Could not safely abort an unrecoverable persisted match.");
        }
        result.aborted++;
      }
    }
    return result;
  }

  function submitActionInternal({ roomId, authenticatedPlayerId, action, allowDisconnected = false }) {
    const room = requireRoom(roomId);
    if (room.status !== "playing") {
      return { ok: false, code: "MATCH_NOT_RUNNING", message: "Room is not in an active match." };
    }
    const member = requireMember(room, authenticatedPlayerId, { connected: !allowDisconnected });
    if (allowDisconnected && (member.connected || member.reconnectExpiresAt === null ||
        clock() < member.reconnectExpiresAt)) {
      return { ok: false, code: "FALLBACK_CANCELLED", message: "The player reconnected before automatic input was committed." };
    }
    const match = matches.get(roomId);
    if (!match) return { ok: false, code: "MATCH_NOT_FOUND", message: "Active match was not found." };
    if (!action || typeof action !== "object" || Array.isArray(action)) {
      return { ok: false, code: "INVALID_ACTION", message: "Action must be an object." };
    }
    // The authenticated socket identity always wins over client-supplied playerId.
    const trustedAction = { ...action, playerId: authenticatedPlayerId };
    if (!persistence) return match.submitAction(trustedAction);
    if (pendingActions.has(roomId)) {
      return { ok: false, code: "ACTION_COMMIT_PENDING", message: "The previous action is still being committed." };
    }
    let resolveCommit;
    let rejectCommit;
    const committed = new Promise((resolve, reject) => { resolveCommit = resolve; rejectCommit = reject; });
    const pending = {
      action: trustedAction,
      source: allowDisconnected ? "automatic" : "player",
      resolve: resolveCommit,
      reject: rejectCommit,
    };
    pendingActions.set(roomId, pending);
    const result = match.submitAction(trustedAction);
    if (!result.ok || result.duplicate) {
      pendingActions.delete(roomId);
      return result;
    }
    return committed.then(() => result);
  }

  function submitAction(args) {
    return submitActionInternal(args);
  }

  async function disconnectNow({ roomId, authenticatedPlayerId, reconnectWindowMs }) {
    const room = requireRoom(roomId);
    requireMember(room, authenticatedPlayerId);
    const next = disconnectPlayerState(room, {
      playerId: authenticatedPlayerId,
      now: clock(),
      ...(reconnectWindowMs === undefined ? {} : { reconnectWindowMs }),
    });
    await persistRoom(next);
    rooms.set(roomId, next);
    emitRoom(next);
    const disconnectedPlayer = next.players.find(player => player.playerId === authenticatedPlayerId);
    const pending = matches.get(roomId)?.getPendingPrompt();
    if (pending?.playerId === authenticatedPlayerId) {
      scheduleFallback(roomId, authenticatedPlayerId, disconnectedPlayer?.reconnectExpiresAt);
    }
    return clone(next);
  }

  async function reconnectNow({ roomId, authenticatedPlayerId }) {
    const room = requireRoom(roomId);
    const next = reconnectPlayerState(room, {
      playerId: authenticatedPlayerId,
      authorizedPlayerId: authenticatedPlayerId,
      now: clock(),
    });
    await persistRoom(next);
    cancelFallback(roomId, authenticatedPlayerId);
    rooms.set(roomId, next);
    emitRoom(next);
    return getMatchView({ roomId, authenticatedPlayerId });
  }

  async function leaveNow({ roomId, authenticatedPlayerId }) {
    const room = requireRoom(roomId);
    requireMember(room, authenticatedPlayerId);
    if (room.status === "waiting") {
      const next = leaveWaitingRoom(room, {
        playerId: authenticatedPlayerId,
        now: clock(),
      });
      await persistRoom(next);
      rooms.set(roomId, next);
      if (next.status === "closed") roomIdsByCode.delete(room.code);
      emitRoom(next);
      return clone(next);
    }
    return disconnectNow({ roomId, authenticatedPlayerId });
  }

  function joinRoom(args) {
    const roomId = roomIdsByCode.get(typeof args?.code === "string" ? args.code.trim().toUpperCase() : "");
    if (!roomId) return Promise.reject(new Error("Room code was not found."));
    return enqueueRoomCommand(roomId, () => joinRoomNow(args));
  }

  function setReady(args) {
    return enqueueRoomCommand(args?.roomId, () => setReadyNow(args));
  }

  function startRoom(args) {
    return enqueueRoomCommand(args?.roomId, () => startRoomNow(args));
  }

  function submitAction(args) {
    return enqueueRoomCommand(args?.roomId, () => submitActionInternal(args));
  }

  function disconnect(args) {
    return enqueueRoomCommand(args?.roomId, () => disconnectNow(args));
  }

  function reconnect(args) {
    return enqueueRoomCommand(args?.roomId, () => reconnectNow(args));
  }

  function leave(args) {
    return enqueueRoomCommand(args?.roomId, () => leaveNow(args));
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

  async function ensurePlayerProfile(playerId, displayName) {
    if (!persistence || typeof persistence.upsertPlayerProfile !== "function") return false;
    await persistence.upsertPlayerProfile(playerId, displayName);
    return true;
  }

  function getRoomIdForPlayer(playerId) {
    for (const room of rooms.values()) {
      if (room.status !== "closed" && room.status !== "finished" &&
          room.players.some(player => player.playerId === playerId)) return room.roomId;
    }
    return null;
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

  async function stopLeaseRenewals() {
    const releases = [];
    for (const [roomId, matchId] of matchIdsByRoom) {
      cancelLeaseRenewal(roomId);
      const match = matches.get(roomId);
      if (match?.getStatus() === "running") match.close("Host is shutting down.");
      const generation = leaseGenerations.get(roomId);
      if (generation !== undefined && leasesEnabled) releases.push(persistence.releaseMatchLease(matchId, leaseOwner, generation));
      leaseGenerations.delete(roomId);
      matchIdsByRoom.delete(roomId);
    }
    const results = await Promise.allSettled(releases);
    for (const result of results) if (result.status === "rejected") reportCallbackError(result.reason, "releaseMatchLease", null);
  }

  function closeMatch(roomId, reason) {
    cancelRoomFallbacks(roomId);
    cancelLeaseRenewal(roomId);
    const match = matches.get(roomId);
    if (match) match.close(reason);
    const pending = pendingActions.get(roomId);
    if (pending) { pendingActions.delete(roomId); pending.reject(new Error(reason || "Match closed.")); }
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
    getRoomIdForPlayer,
    ensurePlayerProfile,
    getMatchView,
    getMatchCompletion,
    closeMatch,
    recoverMatches,
    stopLeaseRenewals,
  });
}
