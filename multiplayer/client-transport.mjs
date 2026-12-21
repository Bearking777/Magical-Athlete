import {
  CLIENT_MESSAGE_TYPES,
  SERVER_MESSAGE_TYPES,
  parseServerMessage,
  serializeClientMessage,
} from "./wire-protocol.mjs";

const SOCKET_OPEN = 1;
const SOCKET_CLOSED = 3;

function safeCallback(callback, value) {
  try { callback(value); } catch { /* user callbacks cannot break transport state */ }
}

function toText(data) {
  if (typeof data === "string") return data;
  if (data && typeof data.toString === "function") return data.toString();
  return null;
}

/**
 * Small browser WebSocket client. Reconnect is explicit: call connect() again
 * after a close, then resync to receive the room snapshot and any private prompt.
 */
export function createMultiplayerClient({
  url,
  WebSocketImpl = globalThis.WebSocket,
  getAccessToken,
  onMessage = () => {},
  onState = () => {},
  onError = () => {},
}) {
  if (typeof url !== "string" || !/^wss?:\/\//.test(url)) {
    throw new TypeError("A ws:// or wss:// URL is required.");
  }
  if (typeof WebSocketImpl !== "function") throw new TypeError("A WebSocket implementation is required.");
  if (typeof getAccessToken !== "function") throw new TypeError("getAccessToken must be a function.");
  for (const [name, callback] of Object.entries({ onMessage, onState, onError })) {
    if (typeof callback !== "function") throw new TypeError(`${name} must be a function.`);
  }

  let socket = null;
  let authenticated = false;
  let state = "disconnected";
  let requestNumber = 0;
  const messageListeners = new Set();
  const stateListeners = new Set();

  function setState(next) {
    state = next;
    safeCallback(onState, next);
    for (const listener of messageSafeSnapshot(stateListeners)) safeCallback(listener, next);
  }

  function messageSafeSnapshot(listeners) {
    return [...listeners];
  }

  function report(error) {
    safeCallback(onError, error instanceof Error ? error : new Error(String(error)));
  }

  function send(type, payload) {
    if (!authenticated || !socket || socket.readyState !== SOCKET_OPEN) return false;
    const requestId = `client-${++requestNumber}`;
    socket.send(serializeClientMessage(type, payload, requestId));
    return true;
  }

  function connect() {
    if (socket && socket.readyState !== SOCKET_CLOSED) {
      throw new Error("A WebSocket connection is already active.");
    }

    authenticated = false;
    setState("connecting");
    const current = new WebSocketImpl(url);
    socket = current;

    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = error => {
        if (settled) return;
        settled = true;
        reject(error instanceof Error ? error : new Error(String(error)));
      };

      current.onopen = async () => {
        setState("authenticating");
        try {
          const accessToken = await getAccessToken();
          if (current !== socket || current.readyState !== SOCKET_OPEN) return;
          current.send(serializeClientMessage(CLIENT_MESSAGE_TYPES.AUTH, { accessToken }, `client-${++requestNumber}`));
        } catch (error) {
          report(error);
          fail(error);
          try { current.close(); } catch { /* ignore */ }
        }
      };

      current.onmessage = event => {
        const parsed = parseServerMessage(toText(event.data));
        if (!parsed.ok) {
          report(new Error(parsed.message));
          return;
        }
        const message = parsed.message;
        if (message.type === SERVER_MESSAGE_TYPES.AUTH_OK) {
          authenticated = true;
          setState("authenticated");
          if (!settled) {
            settled = true;
            resolve(message.payload);
          }
        } else if (message.type === SERVER_MESSAGE_TYPES.ERROR && !authenticated) {
          const error = new Error(message.payload.message || "Authentication failed.");
          fail(error);
          try { current.close(4003, "Authentication failed."); } catch { /* ignore */ }
        }
        safeCallback(onMessage, message);
        for (const listener of messageSafeSnapshot(messageListeners)) safeCallback(listener, message);
      };

      current.onerror = event => {
        const error = event instanceof Error ? event : new Error("WebSocket connection error.");
        report(error);
        fail(error);
      };

      current.onclose = event => {
        authenticated = false;
        setState("disconnected");
        if (!settled) fail(new Error(`WebSocket closed before authentication (code ${event?.code ?? 0}).`));
      };
    });
  }

  function subscribe(listener) {
    if (typeof listener !== "function") throw new TypeError("Message listener must be a function.");
    messageListeners.add(listener);
    return () => messageListeners.delete(listener);
  }

  function subscribeState(listener) {
    if (typeof listener !== "function") throw new TypeError("State listener must be a function.");
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
  }

  function close(code = 1000, reason = "Client closed connection.") {
    authenticated = false;
    if (socket && socket.readyState !== SOCKET_CLOSED) socket.close(code, reason);
    else setState("disconnected");
  }

  return Object.freeze({
    connect,
    close,
    subscribe,
    subscribeState,
    createRoom: displayName => send(CLIENT_MESSAGE_TYPES.ROOM_CREATE, { displayName }),
    joinRoom: (code, displayName) => send(CLIENT_MESSAGE_TYPES.ROOM_JOIN, { code, displayName }),
    setReady: ready => send(CLIENT_MESSAGE_TYPES.ROOM_READY, { ready }),
    startRoom: () => send(CLIENT_MESSAGE_TYPES.ROOM_START, {}),
    leaveRoom: () => send(CLIENT_MESSAGE_TYPES.ROOM_LEAVE, {}),
    sendAction: action => send(CLIENT_MESSAGE_TYPES.MATCH_ACTION, { action }),
    resync: () => send(CLIENT_MESSAGE_TYPES.MATCH_RESYNC, {}),
    getState: () => state,
    get isAuthenticated() { return authenticated; },
  });
}
