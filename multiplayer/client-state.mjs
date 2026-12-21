import { SERVER_MESSAGE_TYPES } from "./wire-protocol.mjs";

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export function createMultiplayerClientState({ maxEvents = 200, onChange = () => {} } = {}) {
  if (!Number.isSafeInteger(maxEvents) || maxEvents < 1) {
    throw new RangeError("maxEvents must be a positive safe integer.");
  }
  if (typeof onChange !== "function") throw new TypeError("onChange must be a function.");

  let state = {
    connection: "disconnected",
    identity: null,
    room: null,
    snapshot: null,
    pendingPrompt: null,
    events: [],
    eventSequence: 0,
    narration: [],
    narrationSequence: 0,
    standings: null,
    error: null,
    matchStatus: null,
  };

  function getState() {
    return clone(state);
  }

  function update(patch) {
    state = { ...state, ...patch };
    try { onChange(getState()); } catch { /* UI callbacks cannot break state updates */ }
  }

  function setConnection(connection) {
    if (!["disconnected", "connecting", "authenticating", "authenticated"].includes(connection)) {
      throw new TypeError("Unknown connection state.");
    }
    update({ connection });
  }

  function applyMessage(message) {
    if (!message || typeof message !== "object" || !Object.values(SERVER_MESSAGE_TYPES).includes(message.type)) {
      return false;
    }
    const payload = message.payload && typeof message.payload === "object" ? message.payload : {};
    switch (message.type) {
      case SERVER_MESSAGE_TYPES.AUTH_OK:
        update({
          identity: { playerId: payload.playerId, displayName: payload.displayName },
          connection: "authenticated",
          error: null,
        });
        return true;
      case SERVER_MESSAGE_TYPES.ROOM_STATE: {
        const nextRoom = clone(payload.room);
        const roomChanged = state.room?.roomId !== nextRoom?.roomId;
        update({
          room: nextRoom,
          ...(roomChanged ? {
            snapshot: null,
            pendingPrompt: null,
            events: [],
            eventSequence: 0,
            narration: [],
            narrationSequence: 0,
            standings: null,
            matchStatus: null,
          } : {}),
          error: null,
        });
        return true;
      }
      case SERVER_MESSAGE_TYPES.MATCH_PROMPT:
        update({ pendingPrompt: clone(payload.prompt), error: null });
        return true;
      case SERVER_MESSAGE_TYPES.MATCH_EVENT:
        update({ events: [...state.events, clone(payload.event)].slice(-maxEvents),
          eventSequence: state.eventSequence + 1 });
        return true;
      case SERVER_MESSAGE_TYPES.MATCH_NARRATION:
        if (typeof payload.line !== "string") return false;
        update({ narration: [...state.narration, payload.line].slice(-maxEvents),
          narrationSequence: state.narrationSequence + 1 });
        return true;
      case SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT:
        update({
          snapshot: clone(payload.snapshot),
          ...(Object.hasOwn(payload, "pendingPrompt")
            ? { pendingPrompt: clone(payload.pendingPrompt) }
            : {}),
          matchStatus: payload.matchStatus ?? state.matchStatus,
          error: null,
        });
        return true;
      case SERVER_MESSAGE_TYPES.MATCH_FINISHED:
        update({ standings: clone(payload.standings), pendingPrompt: null, matchStatus: "finished" });
        return true;
      case SERVER_MESSAGE_TYPES.ERROR:
        update({ error: { code: payload.code, message: payload.message } });
        return true;
      case SERVER_MESSAGE_TYPES.PONG:
        update({ lastAcknowledgement: clone(payload) });
        return true;
      default:
        return false;
    }
  }

  function clearPendingPrompt(turnId) {
    if (turnId !== undefined && state.pendingPrompt?.turnId !== turnId) return false;
    update({ pendingPrompt: null });
    return true;
  }

  function clearRoom() {
    update({
      room: null,
      snapshot: null,
      pendingPrompt: null,
      events: [],
      eventSequence: 0,
      narration: [],
      narrationSequence: 0,
      standings: null,
      matchStatus: null,
      error: null,
    });
  }

  return Object.freeze({
    getState,
    setConnection,
    applyMessage,
    clearPendingPrompt,
    clearRoom,
  });
}
