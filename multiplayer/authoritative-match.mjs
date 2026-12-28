import { Engine } from "./engine.mjs";
import { SeededRng } from "./seeded-rng.mjs";
import { createInputBroker } from "./input-broker.mjs";
import { createMultiplayerEngineHooks } from "./multiplayer-engine-hooks.mjs";
import { serializeEngineState, restoreEngineState, toPublicEngineSnapshot, isSafeExecutionCheckpoint } from "./engine-state.mjs";

/**
 * Run one authoritative four-race cup in a long-lived server process.
 *
 * Keep this instance alive for the duration of the match. The caller owns
 * transport, durable persistence, reconnect credentials, and event delivery.
 */
export function createAuthoritativeMatch({
  roomId,
  playerIdsBySeat,
  seed,
  onPrompt = () => {},
  onEvent = async () => {},
  onSnapshot = async () => {},
  onNarration = () => {},
  onCallbackError = () => {},
  recoverySnapshot = null,
  actionHistory = null,
  pendingPrompt = null,
}) {
  if (typeof roomId !== "string" || !roomId.trim()) {
    throw new TypeError("roomId is required.");
  }
  if (typeof seed !== "string" && !(typeof seed === "number" && Number.isFinite(seed))) {
    throw new TypeError("seed must be a string or finite number.");
  }
  if (typeof onPrompt !== "function" || typeof onEvent !== "function" ||
      typeof onSnapshot !== "function" || typeof onNarration !== "function" ||
      typeof onCallbackError !== "function") {
    throw new TypeError("Match callbacks must be functions.");
  }

  const rng = new SeededRng(seed);
  const broker = createInputBroker({ onPrompt });
  let engine;
  const hooks = createMultiplayerEngineHooks({
    broker,
    rng,
    playerIdsBySeat,
    say: onNarration,
    event: async event => {
      await onEvent(event);
      // A failed durable checkpoint must fail the engine event itself. Do not
      // swallow persistence errors here: advancing after a failed write would
      // leave the live match ahead of its recoverable database state.
      const serverSnapshot = serializeEngineState(engine, { includeLog: false });
      await onSnapshot(toPublicEngineSnapshot(serverSnapshot), event, serverSnapshot);
    },
  });
  engine = new Engine(hooks);

  if (recoverySnapshot !== null) {
    if (pendingPrompt !== null) {
      throw new Error("Cannot resume a match with an unresolved player prompt.");
    }
    if (!isSafeExecutionCheckpoint(recoverySnapshot)) {
      throw new Error("Match snapshot is not at a safe recovery checkpoint.");
    }
    restoreEngineState(engine, recoverySnapshot);
  }

  if (actionHistory !== null) broker.restoreActionHistory(actionHistory);

  let status = "created";
  let completionPromise = null;
  let failure = null;

  async function checkpointCupPhase(phase, raceIndex = null) {
    engine.execution = {
      ...engine.execution,
      phase,
      raceIndex,
      nextSeat: null,
      activeRacerId: null,
    };
    await engine.ev("cupPhase", { phase, raceIndex });
  }

  async function runCup() {
    let phase = engine.execution.phase;
    let firstRace = 0;
    let raceAlreadySelected = false;

    if (phase === "idle") {
      await checkpointCupPhase("cup-drafting");
      await engine.draft();
      await checkpointCupPhase("draft-complete");
      phase = "draft-complete";
    }
    if (phase === "cup-complete") return engine.standings();
    if (phase === "draft-complete") {
      firstRace = 0;
    } else if (phase === "race-selection") {
      firstRace = engine.raceIndex;
    } else if (phase === "race-ready" || phase === "between-turns") {
      firstRace = engine.raceIndex;
      raceAlreadySelected = true;
    } else if (phase === "race-advancing" || phase === "race-complete") {
      firstRace = engine.raceIndex + 1;
    } else {
      throw new Error(`Cannot resume cup from execution phase: ${phase}.`);
    }

    for (let race = firstRace; race < 4; race++) {
      engine.raceIndex = race;
      if (!(race === firstRace && raceAlreadySelected)) {
        await checkpointCupPhase("race-selection", race);
        await engine.pickRacers();
        await checkpointCupPhase("race-running", race);
      }
      // Preserve the restored turn cursor: checkpointCupPhase intentionally
      // clears it, so an already-selected race must go straight to runRace().
      await engine.runRace();
      await checkpointCupPhase("race-advancing", race);
    }
    await checkpointCupPhase("cup-complete", 3);
    return engine.standings();
  }

  function start() {
    if (status !== "created") throw new Error("Match can only be started once.");
    status = "running";
    completionPromise = runCup().then(
      standings => {
        if (status !== "closed") status = "completed";
        return standings;
      },
      error => {
        failure = error;
        if (status !== "closed") status = "failed";
        throw error;
      }
    );
    // Attach a handler so a transport-driven caller can retain the promise
    // without producing an unhandled rejection if the match fails asynchronously.
    completionPromise.catch(() => {});
    return completionPromise;
  }

  function submitAction(action) {
    if (status !== "running") {
      return {
        ok: false,
        code: "MATCH_NOT_RUNNING",
        message: "The match is not accepting player actions.",
      };
    }
    return broker.submit(action);
  }

  function close(reason = "Match closed by the host.") {
    if (status === "completed" || status === "failed" || status === "closed") return;
    status = "closed";
    broker.close(reason);
  }

  return Object.freeze({
    roomId,
    start,
    submitAction,
    close,
    getStatus: () => status,
    getSnapshot: () => serializeEngineState(engine),
    getRecoveryStatus: () => {
      const snapshot = serializeEngineState(engine);
      return Object.freeze({
        phase: snapshot.execution.phase,
        safeCheckpoint: isSafeExecutionCheckpoint(snapshot),
        raceIndex: snapshot.execution.raceIndex,
        nextSeat: snapshot.execution.nextSeat,
        turnNumber: snapshot.execution.turnNumber,
        activeRacerId: snapshot.execution.activeRacerId,
      });
    },
    getPublicSnapshot: () => toPublicEngineSnapshot(serializeEngineState(engine)),
    getPendingPrompt: () => broker.getPendingPrompt(),
    getActionHistory: () => broker.getActionHistory(),
    restoreActionHistory: state => {
      if (status !== "created") throw new Error("Action history must be restored before the match starts.");
      return broker.restoreActionHistory(state);
    },
    getFailure: () => failure,
    getCompletion: () => completionPromise,
  });
}
