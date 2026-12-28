import { PLAYER_ACTION_PHASES } from "./protocol.mjs";
import { createActionGate } from "./action-gate.mjs";

/**
 * Holds one pending remote choice for an authoritative Engine hook.
 * The server calls submit() when a client intent arrives.
 */
export function createInputBroker({ onPrompt = () => {}, firstTurnNumber = 1 } = {}) {
  if (typeof onPrompt !== "function") throw new TypeError("onPrompt must be a function.");
  if (!Number.isSafeInteger(firstTurnNumber) || firstTurnNumber < 1) {
    throw new RangeError("firstTurnNumber must be a positive safe integer.");
  }

  let nextNumber = firstTurnNumber;
  let pending = null;
  let closed = false;
  let closeReason = null;

  const gate = createActionGate({
    getContext: () => pending?.context ?? null,
  });

  function waitForAction({ type, playerId, allowedChoices, metadata = null }) {
    if (closed) throw closeReason || new Error("Input broker is closed.");
    if (pending) throw new Error("Another player input is already pending.");
    const phase = PLAYER_ACTION_PHASES[type];
    if (!phase) throw new TypeError("Unsupported player action type.");
    if (typeof playerId !== "string" || !playerId.trim()) {
      throw new TypeError("playerId is required.");
    }
    if (!Array.isArray(allowedChoices) || allowedChoices.length === 0 ||
        allowedChoices.some(choice =>
          !(typeof choice === "string" || typeof choice === "boolean" ||
            (typeof choice === "number" && Number.isFinite(choice))))) {
      throw new TypeError("At least one primitive legal choice is required.");
    }

    const turnId = `prompt-${nextNumber++}`;
    const prompt = Object.freeze({
      type,
      phase,
      playerId,
      turnId,
      allowedChoices: Object.freeze([...allowedChoices]),
      metadata,
    });
    let resolvePromise;
    let rejectPromise;
    const promise = new Promise((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    pending = {
      prompt,
      context: {
        phase,
        activePlayerId: playerId,
        turnId,
        allowedChoices: [...allowedChoices],
      },
      resolve: resolvePromise,
      reject: rejectPromise,
    };

    try {
      // Prompt persistence may be asynchronous. Do not expose the prompt to a
      // client until its callback completes; reject the waiting engine hook if
      // durable prompt publication fails.
      Promise.resolve(onPrompt(prompt)).catch(error => {
        if (pending?.prompt === prompt) {
          pending = null;
          rejectPromise(error);
        }
      });
    } catch (error) {
      pending = null;
      rejectPromise(error);
    }
    return promise;
  }

  function submit(action) {
    const result = gate.accept(action);
    if (!result.ok) {
      if (!pending && result.code === "MISSING_CONTEXT") {
        return { ok: false, code: "NO_PENDING_ACTION", message: "There is no pending player input." };
      }
      return result;
    }
    if (result.duplicate) return result;

    const completed = pending;
    if (!completed) {
      return { ok: false, code: "NO_PENDING_ACTION", message: "There is no pending player input." };
    }
    pending = null;
    completed.resolve(result.action.value);
    return result;
  }

  function cancelPending(reason = "Player input was cancelled.") {
    if (!pending) return false;
    const cancelled = pending;
    pending = null;
    cancelled.reject(reason instanceof Error ? reason : new Error(String(reason)));
    return true;
  }

  function close(reason = "Input broker closed.") {
    if (closed) return;
    closed = true;
    closeReason = reason instanceof Error ? reason : new Error(String(reason));
    cancelPending(closeReason);
  }

  return Object.freeze({
    waitForAction,
    submit,
    cancelPending,
    close,
    getPendingPrompt: () => pending?.prompt ?? null,
    // Historical receipts may be checkpointed with the engine snapshot. This
    // restores duplicate protection only; it does not recreate an engine wait.
    getActionHistory: () => ({ ...gate.snapshot(), nextPromptNumber: nextNumber }),
    restoreActionHistory: state => {
      if (!state || !Number.isSafeInteger(state.nextPromptNumber) || state.nextPromptNumber < 1) {
        throw new TypeError("Input broker recovery state is malformed.");
      }
      const restored = gate.restore(state);
      nextNumber = state.nextPromptNumber;
      return restored;
    },
    get isClosed() { return closed; },
  });
}
