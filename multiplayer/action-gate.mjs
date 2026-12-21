import { validatePlayerAction } from "./protocol.mjs";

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

  return Object.freeze({
    accept,
    get rememberedActionCount() {
      return accepted.size;
    },
  });
}
