/**
 * Versioned, JSON-safe snapshot format for the embedded Magical Athlete engine.
 * Presentation hooks and executable callbacks are deliberately excluded.
 */

export const ENGINE_STATE_VERSION = 1;

const RACER_IDS = new Set([
  "alchemist", "baby", "banana", "centaur", "cheerleader", "coach",
  "duelist", "flipflop", "gunk", "hare", "hypnotist", "legs",
  "mouth", "rocket", "romantic", "scoocher", "suckerfish",
]);

const isInt = (value, min, max) =>
  Number.isSafeInteger(value) && value >= min && value <= max;

function copyFourArrays(value, field) {
  if (!Array.isArray(value) || value.length !== 4 ||
      value.some(row => !Array.isArray(row) ||
        row.some(id => typeof id !== "string" || !RACER_IDS.has(id)))) {
    throw new TypeError(`${field} must contain four arrays of known racer IDs.`);
  }
  return value.map(row => [...row]);
}

function copyRacers(value) {
  if (!Array.isArray(value) || value.length > 4) {
    throw new TypeError("racers must be an array containing at most four racers.");
  }
  const seen = new Set();
  return value.map(racer => {
    if (!racer || typeof racer !== "object" || Array.isArray(racer) ||
        !RACER_IDS.has(racer.id) || seen.has(racer.id) ||
        !isInt(racer.owner, 0, 3) || !isInt(racer.pos, 0, 30) ||
        typeof racer.tripped !== "boolean" ||
        typeof racer.finished !== "boolean" ||
        typeof racer.eliminated !== "boolean" ||
        !isInt(racer.place, 0, 4)) {
      throw new TypeError("A racer record is malformed.");
    }
    seen.add(racer.id);
    return {
      id: racer.id,
      owner: racer.owner,
      pos: racer.pos,
      tripped: racer.tripped,
      finished: racer.finished,
      eliminated: racer.eliminated,
      place: racer.place,
    };
  });
}

function copyRngSnapshot(value) {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      value.algorithm !== "mulberry32-v1" ||
      !isInt(value.seed, 0, 0xffffffff) ||
      !isInt(value.state, 0, 0xffffffff)) {
    throw new TypeError("rng snapshot is malformed.");
  }
  return { algorithm: value.algorithm, seed: value.seed, state: value.state };
}

function validateSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("Engine snapshot must be an object.");
  }
  if (snapshot.version !== ENGINE_STATE_VERSION) {
    throw new RangeError("Unsupported engine snapshot version.");
  }
  if (!Array.isArray(snapshot.scores) || snapshot.scores.length !== 4 ||
      snapshot.scores.some(score => !Number.isSafeInteger(score) || score < 0)) {
    throw new TypeError("scores must contain four non-negative integers.");
  }
  const teams = copyFourArrays(snapshot.teams, "teams");
  const used = copyFourArrays(snapshot.used, "used");
  if (!Array.isArray(snapshot.log) || snapshot.log.some(line => typeof line !== "string")) {
    throw new TypeError("log must be an array of strings.");
  }
  if (!isInt(snapshot.raceIndex, 0, 4) ||
      typeof snapshot.raceOver !== "boolean" ||
      !isInt(snapshot.chain, 0, 1000000) ||
      !isInt(snapshot.scoochQueue, 0, 1000000) ||
      !isInt(snapshot.duelsThisTurn, 0, 1000000)) {
    throw new TypeError("Engine counters or race status are malformed.");
  }

  const execution = snapshot.execution === undefined
    ? { phase: "idle", raceIndex: null, nextSeat: null, turnNumber: 0, activeRacerId: null }
    : snapshot.execution;
  const validPhases = new Set(["idle","drafting","cup-drafting","draft-complete","race-selection","race-picking","race-running","race-advancing","race-ready","turn-running","between-turns","race-finishing","race-complete","cup-complete"]);
  if (!execution || typeof execution !== "object" || Array.isArray(execution) ||
      !validPhases.has(execution.phase) ||
      !(execution.raceIndex === null || isInt(execution.raceIndex,0,3)) ||
      !(execution.nextSeat === null || isInt(execution.nextSeat,0,3)) ||
      !isInt(execution.turnNumber,0,1000000) ||
      !(execution.activeRacerId === null || (typeof execution.activeRacerId === "string" && RACER_IDS.has(execution.activeRacerId))) ||
      (execution.phase === "turn-running") !== (execution.activeRacerId !== null)) {
    throw new TypeError("Engine execution cursor is malformed.");
  }
  const racers = copyRacers(snapshot.racers);
  if (!Array.isArray(snapshot.finishedIds) ||
      snapshot.finishedIds.some(id => typeof id !== "string") ||
      new Set(snapshot.finishedIds).size !== snapshot.finishedIds.length) {
    throw new TypeError("finishedIds must be a unique array of racer IDs.");
  }
  const racerById = new Map(racers.map(racer => [racer.id, racer]));
  for (const id of snapshot.finishedIds) {
    if (!racerById.has(id) || !racerById.get(id).finished) {
      throw new TypeError("finishedIds must refer to racers marked finished.");
    }
  }
  if (snapshot.leftover !== null &&
      (typeof snapshot.leftover !== "string" || !RACER_IDS.has(snapshot.leftover))) {
    throw new TypeError("leftover must be a known racer ID or null.");
  }

  return {
    version: ENGINE_STATE_VERSION,
    scores: [...snapshot.scores],
    teams,
    used,
    log: [...snapshot.log],
    raceIndex: snapshot.raceIndex,
    racers,
    finishedIds: [...snapshot.finishedIds],
    raceOver: snapshot.raceOver,
    chain: snapshot.chain,
    scoochQueue: snapshot.scoochQueue,
    duelsThisTurn: snapshot.duelsThisTurn,
    leftover: snapshot.leftover,
    rng: copyRngSnapshot(snapshot.rng),
    execution: { ...execution },
  };
}

/** Create a detached JSON-serializable snapshot from an Engine instance. */
export function serializeEngineState(engine, { includeLog = true } = {}) {
  if (!engine || typeof engine !== "object") {
    throw new TypeError("An Engine instance is required.");
  }
  if (engine.rng && typeof engine.rng.snapshot !== "function") {
    throw new TypeError("The injected RNG must support snapshot().");
  }
  const snapshot = {
    version: ENGINE_STATE_VERSION,
    scores: engine.scores,
    teams: engine.teams,
    used: engine.used,
    log: includeLog ? engine.log : [],
    raceIndex: engine.raceIndex,
    racers: engine.racers,
    finishedIds: engine.finished.map(racer => racer.id),
    raceOver: engine.raceOver,
    chain: engine.chain,
    scoochQueue: engine.scoochQueue,
    duelsThisTurn: engine.duelsThisTurn,
    leftover: engine.leftover ?? null,
    rng: engine.rng ? engine.rng.snapshot() : null,
    execution: engine.execution ?? { phase: "idle", raceIndex: null, nextSeat: null, turnNumber: 0, activeRacerId: null },
  };
  return validateSnapshot(snapshot);
}

/**
 * Restore a validated snapshot into an existing Engine instance.
 * Finished racers are relinked to the restored racers array by ID.
 */
export function restoreEngineState(engine, snapshot) {
  if (!engine || typeof engine !== "object") {
    throw new TypeError("An Engine instance is required.");
  }
  const clean = validateSnapshot(snapshot);
  if (Boolean(engine.rng) !== Boolean(clean.rng)) {
    throw new TypeError("Snapshot RNG configuration does not match this Engine.");
  }
  if (clean.rng && typeof engine.rng.restore !== "function") {
    throw new TypeError("The injected RNG must support restore().");
  }

  if (clean.rng) engine.rng.restore(clean.rng);
  engine.execution = { ...clean.execution };

  engine.scores = clean.scores;
  engine.teams = clean.teams;
  engine.used = clean.used;
  engine.log = clean.log;
  engine.raceIndex = clean.raceIndex;
  engine.racers = clean.racers;
  const racerById = new Map(engine.racers.map(racer => [racer.id, racer]));
  engine.finished = clean.finishedIds.map(id => racerById.get(id));
  engine.raceOver = clean.raceOver;
  engine.chain = clean.chain;
  engine.scoochQueue = clean.scoochQueue;
  engine.duelsThisTurn = clean.duelsThisTurn;
  if (clean.leftover === null) delete engine.leftover;
  else engine.leftover = clean.leftover;

  return engine;
}

/**
 * Strip server-only random generator state before sending snapshots to clients.
 * Public snapshots are view data and must not be passed to restoreEngineState.
 */
export function toPublicEngineSnapshot(snapshot) {
  const clean = validateSnapshot(snapshot);
  const { rng, ...publicSnapshot } = clean;
  return publicSnapshot;
}


/**
 * A persisted engine snapshot is resumable only at an explicit scheduler
 * boundary. A mid-turn snapshot may contain partially applied powers/moves.
 */
export function isSafeExecutionCheckpoint(snapshot) {
  const clean = validateSnapshot(snapshot);
  return ["idle", "draft-complete", "race-selection", "race-picking", "race-advancing", "race-ready", "between-turns", "race-complete", "cup-complete"]
    .includes(clean.execution.phase);
}
