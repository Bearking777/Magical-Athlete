/**
 * Versioned client-intent protocol for authoritative Magical Athlete matches.
 *
 * Clients submit choices only. The server remains responsible for validating
 * them against live match state and applying all game-state changes.
 */

export const ACTION_PROTOCOL_VERSION = 1;

export const PLAYER_ACTION_TYPES = Object.freeze({
  DRAFT_PICK: "draft.pick",
  RACE_PICK: "race.pick",
  POWER_CONFIRM: "power.confirm",
  POWER_TARGET: "power.target",
  ROLL_REQUEST: "roll.request",
});

export const PLAYER_PLAYER_ACTION_PHASES = Object.freeze({
  [PLAYER_ACTION_TYPES.DRAFT_PICK]: "draft",
  [PLAYER_ACTION_TYPES.RACE_PICK]: "race-pick",
  [PLAYER_ACTION_TYPES.POWER_CONFIRM]: "power-confirm",
  [PLAYER_ACTION_TYPES.POWER_TARGET]: "power-target",
  [PLAYER_ACTION_TYPES.ROLL_REQUEST]: "roll-request",
});

const isNonEmptyString = (value, maxLength = 128) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;

const isPrimitiveChoice = (value) =>
  typeof value === "string" || typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value));

/**
 * Build a small, serializable player intent. This does not make it trusted:
 * the authoritative host must still call validatePlayerAction.
 */
export function createPlayerAction({ actionId, type, playerId, turnId, value }) {
  if (!isNonEmptyString(actionId)) throw new TypeError("actionId must be a non-empty string.");
  if (!Object.hasOwn(PLAYER_ACTION_PHASES, type)) throw new TypeError("Unsupported player action type.");
  if (!isNonEmptyString(playerId)) throw new TypeError("playerId must be a non-empty string.");
  if (!isNonEmptyString(turnId)) throw new TypeError("turnId must be a non-empty string.");
  if (!isPrimitiveChoice(value)) throw new TypeError("Action value must be a string, boolean, or finite number.");

  return Object.freeze({
    version: ACTION_PROTOCOL_VERSION,
    actionId,
    type,
    playerId,
    turnId,
    value,
  });
}

/**
 * Validate an intent against server-owned context.
 *
 * Required context:
 *   { phase, activePlayerId, turnId, allowedChoices }
 *
 * allowedChoices must be generated from the current authoritative game state.
 */
export function validatePlayerAction(action, context) {
  const reject = (code, message) => ({ ok: false, code, message });

  if (!action || typeof action !== "object" || Array.isArray(action)) {
    return reject("INVALID_ACTION", "Action must be an object.");
  }
  if (action.version !== ACTION_PROTOCOL_VERSION) {
    return reject("UNSUPPORTED_VERSION", "Action protocol version is not supported.");
  }
  if (!isNonEmptyString(action.actionId) ||
      !isNonEmptyString(action.playerId) ||
      !isNonEmptyString(action.turnId) ||
      !isPrimitiveChoice(action.value) ||
      !Object.hasOwn(PLAYER_ACTION_PHASES, action.type)) {
    return reject("MALFORMED_ACTION", "Action fields are missing or invalid.");
  }
  if (!context || typeof context !== "object") {
    return reject("MISSING_CONTEXT", "Authoritative match context is required.");
  }
  if (context.phase !== PLAYER_ACTION_PHASES[action.type]) {
    return reject("WRONG_PHASE", "This action is not valid during the current phase.");
  }
  if (action.playerId !== context.activePlayerId) {
    return reject("NOT_ACTIVE_PLAYER", "Only the active player may submit this action.");
  }
  if (action.turnId !== context.turnId) {
    return reject("STALE_TURN", "This action belongs to an old or expired turn.");
  }
  if (!Array.isArray(context.allowedChoices) ||
      !context.allowedChoices.some((choice) => choice === action.value)) {
    return reject("ILLEGAL_CHOICE", "That choice is not currently available.");
  }

  // Strip unknown client-supplied fields before handing the intent to game logic.
  const safeAction = Object.freeze({
    version: action.version,
    actionId: action.actionId,
    type: action.type,
    playerId: action.playerId,
    turnId: action.turnId,
    value: action.value,
  });
  return { ok: true, action: safeAction };
}
