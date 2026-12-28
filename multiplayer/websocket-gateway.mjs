import { createRoomCoordinator } from "./room-coordinator.mjs";
import {
  CLIENT_MESSAGE_TYPES,
  SERVER_MESSAGE_TYPES,
  MAX_CLIENT_MESSAGE_BYTES,
  parseClientMessage,
  serializeServerMessage,
} from "./wire-protocol.mjs";

const OPEN = 1;

function isSocketOpen(socket) {
  return socket.readyState === OPEN;
}

/**
 * Attach an authenticated WebSocket gateway to an existing Node HTTP server.
 *
 * The caller supplies the WebSocketServer constructor (for example, from the
 * "ws" package) and an auth verifier that validates access tokens server-side.
 * The gateway owns protocol parsing and dispatch; room/match state remains in
 * the coordinator. This is a single-process host and requires durable storage
 * and shared coordination before horizontal scaling.
 */
export function createWebSocketGateway({
  server,
  WebSocketServer,
  authenticateAccessToken,
  coordinatorOptions = {},
  allowedOrigins = null,
  path = "/multiplayer",
  maxMessagesPerWindow = 60,
  rateLimitWindowMs = 10000,
  rateLimitClock = () => Date.now(),
  onGatewayError = () => {},
}) {
  if (!server || typeof server !== "object") throw new TypeError("An HTTP server is required.");
  if (typeof WebSocketServer !== "function") throw new TypeError("WebSocketServer constructor is required.");
  if (typeof authenticateAccessToken !== "function") {
    throw new TypeError("authenticateAccessToken must verify access tokens server-side.");
  }
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("?") || path.includes("#")) {
    throw new TypeError("path must be an absolute WebSocket pathname without a query or fragment.");
  }
  if (allowedOrigins !== null &&
      (!Array.isArray(allowedOrigins) || allowedOrigins.some(origin => typeof origin !== "string" || !origin.trim()))) {
    throw new TypeError("allowedOrigins must be null or an array of non-empty origin strings.");
  }
  if (!Number.isSafeInteger(maxMessagesPerWindow) || maxMessagesPerWindow < 1 ||
      !Number.isSafeInteger(rateLimitWindowMs) || rateLimitWindowMs < 1000) {
    throw new RangeError("WebSocket rate-limit settings are invalid.");
  }
  if (typeof rateLimitClock !== "function") throw new TypeError("rateLimitClock must be a function.");
  if (typeof onGatewayError !== "function") throw new TypeError("onGatewayError must be a function.");

  const sessions = new Set();
  const sessionsByPlayer = new Map();
  const roomIdByPlayer = new Map();
  const sessionsByRoom = new Map();

  function report(error, context) {
    try { onGatewayError({ error, ...context }); } catch { /* isolate application logging */ }
  }

  function send(session, type, payload, requestId) {
    if (!session || !isSocketOpen(session.socket)) return false;
    try {
      session.socket.send(serializeServerMessage(type, payload, requestId));
      return true;
    } catch (error) {
      report(error, { operation: "send", playerId: session.playerId ?? null });
      return false;
    }
  }

  function sendError(session, code, message, requestId) {
    return send(session, SERVER_MESSAGE_TYPES.ERROR, { code, message }, requestId);
  }

  function allowMessage(session) {
    const now = rateLimitClock();
    session.messageTimes = session.messageTimes.filter(timestamp => now - timestamp < rateLimitWindowMs);
    if (session.messageTimes.length >= maxMessagesPerWindow) return false;
    session.messageTimes.push(now);
    return true;
  }

  function roomSessions(roomId) {
    return sessionsByRoom.get(roomId) ?? new Set();
  }

  function broadcast(roomId, type, payload) {
    for (const session of roomSessions(roomId)) send(session, type, payload);
  }

  function attachRoom(session, roomId) {
    if (session.roomId && session.roomId !== roomId) detachRoom(session);
    session.roomId = roomId;
    let members = sessionsByRoom.get(roomId);
    if (!members) sessionsByRoom.set(roomId, members = new Set());
    members.add(session);
    roomIdByPlayer.set(session.playerId, roomId);
  }

  function detachRoom(session, { clearPlayerRoom = true } = {}) {
    if (!session.roomId) return;
    const roomId = session.roomId;
    const members = sessionsByRoom.get(roomId);
    members?.delete(session);
    if (members?.size === 0) sessionsByRoom.delete(roomId);
    session.roomId = null;
    if (clearPlayerRoom && roomIdByPlayer.get(session.playerId) === roomId) {
      roomIdByPlayer.delete(session.playerId);
    }
  }

  const coordinator = createRoomCoordinator({
    ...coordinatorOptions,
    onRoomState(room) {
      broadcast(room.roomId, SERVER_MESSAGE_TYPES.ROOM_STATE, { room });
      try { coordinatorOptions.onRoomState?.(room); } catch (error) {
        report(error, { operation: "onRoomState", roomId: room.roomId });
      }
    },
    async onPrompt(roomId, prompt) {
      await coordinatorOptions.onPrompt?.(roomId, prompt);
      for (const session of roomSessions(roomId)) {
        if (session.playerId === prompt.playerId) {
          send(session, SERVER_MESSAGE_TYPES.MATCH_PROMPT, { prompt });
        }
      }
    },
    async onEvent(roomId, event) {
      // Event observers may perform non-transport work, but clients do not see
      // the event until the matching durable snapshot checkpoint succeeds.
      await coordinatorOptions.onEvent?.(roomId, event);
    },
    async onSnapshot(roomId, snapshot, event, serverSnapshot) {
      // Await persistence before publishing either half of this state change.
      // A rejected checkpoint propagates into the engine and stops progression.
      await coordinatorOptions.onSnapshot?.(roomId, snapshot, event, serverSnapshot);
      broadcast(roomId, SERVER_MESSAGE_TYPES.MATCH_EVENT, { event });
      broadcast(roomId, SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT, {
        snapshot,
        matchStatus: "running",
      });
    },
    onNarration(roomId, line) {
      broadcast(roomId, SERVER_MESSAGE_TYPES.MATCH_NARRATION, { line });
      try { coordinatorOptions.onNarration?.(roomId, line); } catch (error) {
        report(error, { operation: "onNarration", roomId });
      }
    },
    onMatchFinished(roomId, standings) {
      broadcast(roomId, SERVER_MESSAGE_TYPES.MATCH_FINISHED, { standings });
      try { coordinatorOptions.onMatchFinished?.(roomId, standings); } catch (error) {
        report(error, { operation: "onMatchFinished", roomId });
      }
    },
    onMatchError(roomId, error) {
      report(error, { operation: "match", roomId });
      try { coordinatorOptions.onMatchError?.(roomId, error); } catch (callbackError) {
        report(callbackError, { operation: "onMatchError", roomId });
      }
    },
    onCallbackError(details) {
      report(details.error, { operation: details.callbackName, roomId: details.roomId });
      try { coordinatorOptions.onCallbackError?.(details); } catch (error) {
        report(error, { operation: "onCallbackError", roomId: details.roomId });
      }
    },
  });

  async function handleMessage(session, raw, isBinary) {
    if (isBinary) {
      sendError(session, "INVALID_FRAME", "Only text messages are supported.");
      return;
    }
    const parsed = parseClientMessage(typeof raw === "string" ? raw : raw?.toString?.());
    if (!parsed.ok) {
      sendError(session, parsed.code, parsed.message);
      return;
    }
    const { type, payload, requestId } = parsed.message;

    if (!session.playerId) {
      if (type !== CLIENT_MESSAGE_TYPES.AUTH) {
        sendError(session, "AUTH_REQUIRED", "Authenticate before sending room or match commands.", requestId);
        return;
      }
      let identity;
      try {
        identity = await authenticateAccessToken(payload.accessToken);
      } catch (error) {
        report(error, { operation: "authenticate" });
        sendError(session, "AUTH_FAILED", "Authentication failed.", requestId);
        try { session.socket.close(4003, "Authentication failed."); } catch { /* ignore */ }
        return;
      }
      if (!identity || typeof identity.id !== "string" || !identity.id.trim()) {
        sendError(session, "AUTH_FAILED", "Authentication token is invalid or expired.", requestId);
        try { session.socket.close(4003, "Authentication failed."); } catch { /* ignore */ }
        return;
      }

      const previous = sessionsByPlayer.get(identity.id);
      if (previous && previous !== session) {
        previous.superseded = true;
        try { previous.socket.close(4001, "Session replaced by a new connection."); } catch { /* ignore */ }
      }
      session.playerId = identity.id;
      session.displayName = typeof identity.displayName === "string" && identity.displayName.trim()
        ? identity.displayName.trim().slice(0, 24)
        : "Player";
      try {
        await coordinator.ensurePlayerProfile(identity.id, session.displayName);
      } catch (error) {
        report(error, { operation: "profile-upsert", playerId: identity.id });
      }
      sessionsByPlayer.set(identity.id, session);
      send(session, SERVER_MESSAGE_TYPES.AUTH_OK, {
        playerId: session.playerId,
        displayName: session.displayName,
      }, requestId);

      const previousRoomId = roomIdByPlayer.get(identity.id) ?? coordinator.getRoomIdForPlayer(identity.id);
      if (previousRoomId) {
        try {
          const view = await coordinator.reconnect({
            roomId: previousRoomId,
            authenticatedPlayerId: identity.id,
          });
          attachRoom(session, previousRoomId);
          send(session, SERVER_MESSAGE_TYPES.ROOM_STATE, { room: view.room });
          if (view.snapshot) {
            send(session, SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT, {
              snapshot: view.snapshot,
              matchStatus: view.matchStatus,
              pendingPrompt: view.pendingPrompt,
            });
            if (view.pendingPrompt) {
              send(session, SERVER_MESSAGE_TYPES.MATCH_PROMPT, { prompt: view.pendingPrompt });
            }
          }
        } catch (error) {
          roomIdByPlayer.delete(identity.id);
          report(error, { operation: "reconnect", playerId: identity.id });
        }
      }
      return;
    }

    if (type === CLIENT_MESSAGE_TYPES.AUTH) {
      sendError(session, "ALREADY_AUTHENTICATED", "This connection is already authenticated.", requestId);
      return;
    }

    try {
      switch (type) {
        case CLIENT_MESSAGE_TYPES.ROOM_CREATE: {
          if (session.roomId) throw new Error("Leave your current room before creating another.");
          const room = await coordinator.createRoom({
            authenticatedPlayerId: session.playerId,
            displayName: payload.displayName || session.displayName,
          });
          attachRoom(session, room.roomId);
          send(session, SERVER_MESSAGE_TYPES.ROOM_STATE, { room }, requestId);
          break;
        }
        case CLIENT_MESSAGE_TYPES.ROOM_JOIN: {
          if (session.roomId) throw new Error("Leave your current room before joining another.");
          const room = await coordinator.joinRoom({
            code: payload.code,
            authenticatedPlayerId: session.playerId,
            displayName: payload.displayName || session.displayName,
          });
          attachRoom(session, room.roomId);
          send(session, SERVER_MESSAGE_TYPES.ROOM_STATE, { room }, requestId);
          break;
        }
        case CLIENT_MESSAGE_TYPES.ROOM_READY: {
          if (!session.roomId) throw new Error("Join a room before changing readiness.");
          await coordinator.setReady({
            roomId: session.roomId,
            authenticatedPlayerId: session.playerId,
            ready: payload.ready,
          });
          break;
        }
        case CLIENT_MESSAGE_TYPES.ROOM_START: {
          if (!session.roomId) throw new Error("Join a room before starting a match.");
          await coordinator.startRoom({
            roomId: session.roomId,
            authenticatedPlayerId: session.playerId,
          });
          // The first public match snapshot is sent by the checkpoint callback,
          // after persistence has succeeded. Do not publish an uncommitted view.
          break;
        }
        case CLIENT_MESSAGE_TYPES.ROOM_LEAVE: {
          if (!session.roomId) throw new Error("You are not in a room.");
          const roomId = session.roomId;
          const room = await coordinator.leave({
            roomId,
            authenticatedPlayerId: session.playerId,
          });
          send(session, SERVER_MESSAGE_TYPES.ROOM_STATE, { room }, requestId);
          if (room.status === "waiting" || room.status === "closed") detachRoom(session);
          break;
        }
        case CLIENT_MESSAGE_TYPES.MATCH_ACTION: {
          if (!session.roomId) throw new Error("Join an active room before sending match actions.");
          const result = await coordinator.submitAction({
            roomId: session.roomId,
            authenticatedPlayerId: session.playerId,
            action: payload.action,
          });
          if (!result.ok) sendError(session, result.code, result.message, requestId);
          else send(session, SERVER_MESSAGE_TYPES.PONG, { accepted: true, duplicate: !!result.duplicate }, requestId);
          break;
        }
        case CLIENT_MESSAGE_TYPES.MATCH_RESYNC: {
          if (!session.roomId) throw new Error("There is no room to resynchronize.");
          const view = coordinator.getMatchView({
            roomId: session.roomId,
            authenticatedPlayerId: session.playerId,
          });
          send(session, SERVER_MESSAGE_TYPES.ROOM_STATE, { room: view.room }, requestId);
          if (view.snapshot) {
            send(session, SERVER_MESSAGE_TYPES.MATCH_SNAPSHOT, {
              snapshot: view.snapshot,
              matchStatus: view.matchStatus,
              pendingPrompt: view.pendingPrompt,
            }, requestId);
            if (view.pendingPrompt) {
              send(session, SERVER_MESSAGE_TYPES.MATCH_PROMPT, { prompt: view.pendingPrompt }, requestId);
            }
          }
          break;
        }
        default:
          sendError(session, "UNKNOWN_MESSAGE_TYPE", "Message type is not supported.", requestId);
      }
    } catch (error) {
      report(error, { operation: "command", playerId: session.playerId, roomId: session.roomId });
      const persistenceFailure = error?.name === "SupabasePersistenceError" ||
        (error instanceof Error && /^(?:Durable |Could not durably )/.test(error.message));
      if (persistenceFailure) {
        sendError(session, "PERSISTENCE_UNAVAILABLE",
          "The server could not safely save that change. Please retry or reconnect.", requestId);
      } else {
        sendError(session, "COMMAND_REJECTED",
          error instanceof Error ? error.message : "Command was rejected.", requestId);
      }
    }
  }

  const socketOptions = {
    server,
    path,
    maxPayload: MAX_CLIENT_MESSAGE_BYTES,
    perMessageDeflate: false,
  };
  if (allowedOrigins !== null) {
    socketOptions.verifyClient = (info, done) => {
      const allowed = typeof info.origin === "string" && allowedOrigins.includes(info.origin);
      done(allowed, 403, "Origin not allowed");
    };
  }
  const wss = new WebSocketServer(socketOptions);
  wss.on("connection", socket => {
    const session = { socket, playerId: null, displayName: null, roomId: null, messageTimes: [] };
    sessions.add(session);
    // Preserve per-connection command order. Authentication is asynchronous;
    // without a queue, a room command sent immediately after auth could race
    // the token verifier and be rejected as unauthenticated.
    session.messageQueue = Promise.resolve();
    socket.on("message", (data, isBinary) => {
      if (!allowMessage(session)) {
        sendError(session, "RATE_LIMITED", "Too many messages. Please slow down.");
        try { socket.close(1008, "Rate limit exceeded."); } catch { /* ignore */ }
        return;
      }
      session.messageQueue = session.messageQueue.then(
        () => handleMessage(session, data, isBinary)
      ).catch(error => {
        report(error, { operation: "message", playerId: session.playerId });
        sendError(session, "INTERNAL_ERROR", "The server could not process that message.");
      });
    });
    socket.on("close", () => {
      sessions.delete(session);
      if (session.playerId && sessionsByPlayer.get(session.playerId) === session) {
        sessionsByPlayer.delete(session.playerId);
      }
      if (!session.superseded && session.roomId && session.playerId) {
        try {
          void coordinator.disconnect({
            roomId: session.roomId,
            authenticatedPlayerId: session.playerId,
          }).catch(error => report(error, { operation: "disconnect", playerId: session.playerId, roomId: session.roomId }));
        } catch (error) {
          report(error, { operation: "disconnect", playerId: session.playerId, roomId: session.roomId });
        }
      }
      detachRoom(session, { clearPlayerRoom: false });
    });
    socket.on("error", error => report(error, { operation: "socket", playerId: session.playerId }));
  });

  return Object.freeze({
    coordinator,
    webSocketServer: wss,
    close(callback) {
      for (const session of sessions) {
        try { session.socket.close(1001, "Server shutting down."); } catch { /* ignore */ }
      }
      wss.close(callback);
    },
  });
}
