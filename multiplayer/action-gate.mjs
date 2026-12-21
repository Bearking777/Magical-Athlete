import { validatePlayerAction } from "./protocol.mjs";

const DEFAULT_CACHE_LIMIT = 256;

function fingerprint(action) {
  return JSON.stringify([
    action.version,
    action.actionId,
    action.type,
    action.playerId,
    action.turnId,
    action.value,
  ]);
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

    const key = action.actionId;
    const knownFingerprint = accepted.get(key);
    if (knownFingerprint !== undefined) {
      if (knownFingerprint !== fingerprint(action)) {
        return {
          ok: false,
          code: "ACTION_ID_REUSE",
          message: "This actionId was already used for a different action.",
        };
      }
      // Do not re-apply a previously accepted action.
      return { ok: true, duplicate: true, action };
    }

    const result = validatePlayerAction(action, getContext());
    if (!result.ok) return result;

    accepted.set(key, fingerprint(result.action));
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
