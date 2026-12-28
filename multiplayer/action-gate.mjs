import { ACTION_PROTOCOL_VERSION, PLAYER_ACTION_PHASES, validatePlayerAction } from "./protocol.mjs";

export const ACTION_GATE_STATE_VERSION = 1;

const DEFAULT_CACHE_LIMIT = 256;

function sameAction(left, right) {
  return left.version === right.version &&
    left.actionId === right.actionId &&
    left.type === right.type &&
    left.playerId === right.playerId &&
    left.turnId === right.turnId &&
    Object.is(left.value, right.value);
}

/**
 * Small in-memory duplicate-action guard for a single authoritative process.
 *
 * Production deployments must persist action IDs transactionally with match
 * state. This helper is intentionally process-local and is not a database.
 */
export function createActionGate({ getContext, maxRememberedActions = DEFAULT_CACHE_LIMIT }) {
  if (typeof getContext !== "function") {
    throw new TypeError("getContext must be a function.");
  }
  if (!Number.isSafeInteger(maxRememberedActions) || maxRememberedActions < 1) {
    throw new RangeError("maxRememberedActions must be a positive safe integer.");
  }

  const accepted = new Map();

  function accept(action) {
    if (!action || typeof action !== "object" || typeof action.actionId !== "string") {
      return { ok: false, code: "INVALID_ACTION", message: "Action must include an actionId." };
    }

    const known = accepted.get(action.actionId);
    if (known !== undefined) {
      if (!sameAction(known, action)) {
        return {
          ok: false,
          code: "ACTION_ID_REUSE",
          message: "This actionId was already used for a different action.",
        };
      }
      // Return the sanitized, previously accepted action, never raw retry data.
      return { ok: true, duplicate: true, action: known };
    }

    const result = validatePlayerAction(action, getContext());
    if (!result.ok) return result;

    accepted.set(action.actionId, result.action);
    if (accepted.size > maxRememberedActions) {
      const oldestKey = accepted.keys().next().value;
      accepted.delete(oldestKey);
    }

    return { ok: true, duplicate: false, action: result.action };
  }

  function snapshot() {
    return {
      version: ACTION_GATE_STATE_VERSION,
      actions: [...accepted.values()].map(action => ({ ...action })),
    };
  }

  function restore(state) {
    if (accepted.size !== 0) throw new Error("Action history can only be restored into an empty gate.");
    if (!state || typeof state !== "object" || Array.isArray(state) ||
        state.version !== ACTION_GATE_STATE_VERSION || !Array.isArray(state.actions) ||
        state.actions.length > maxRememberedActions) {
      throw new TypeError("Action gate snapshot is malformed.");
    }
    const restored = new Map();
    for (const action of state.actions) {
      if (!action || typeof action !== "object" || Array.isArray(action) ||
          action.version !== ACTION_PROTOCOL_VERSION ||
          typeof action.actionId !== "string" || !action.actionId.trim() || action.actionId.length > 128 ||
          !Object.hasOwn(PLAYER_ACTION_PHASES, action.type) ||
          typeof action.playerId !== "string" || !action.playerId.trim() || action.playerId.length > 128 ||
          typeof action.turnId !== "string" || !action.turnId.trim() || action.turnId.length > 128 ||
          !(typeof action.value === "string" && action.value.length <= 128 || typeof action.value === "boolean" ||
            (typeof action.value === "number" && Number.isFinite(action.value))) ||
          restored.has(action.actionId)) {
        throw new TypeError("Action gate snapshot contains a malformed or duplicate action.");
      }
      restored.set(action.actionId, Object.freeze({
        version: action.version,
        actionId: action.actionId,
        type: action.type,
        playerId: action.playerId,
        turnId: action.turnId,
        value: action.value,
      }));
    }
    for (const [id, action] of restored) accepted.set(id, action);
    return restored.size;
  }

  return Object.freeze({
    accept,
    snapshot,
    restore,
    get rememberedActionCount() {
      return accepted.size;
    },
  });
}
