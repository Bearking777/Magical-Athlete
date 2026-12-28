/**
 * Convert trusted-server public snapshots into a renderer-safe Pixi board model.
 * This module contains no Pixi dependency so its contract can be tested in Node.
 */
export function toPixiBoardModel(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot) ||
      snapshot.version !== 1) throw new TypeError("A version 1 public engine snapshot is required.");
  if (!Array.isArray(snapshot.scores) || snapshot.scores.length !== 4 ||
      snapshot.scores.some(value => !Number.isSafeInteger(value) || value < 0)) {
    throw new TypeError("Snapshot scores are malformed.");
  }
  if (!Array.isArray(snapshot.teams) || snapshot.teams.length !== 4 ||
      snapshot.teams.some(team => !Array.isArray(team))) {
    throw new TypeError("Snapshot teams are malformed.");
  }
  if (!Array.isArray(snapshot.racers)) throw new TypeError("Snapshot racers are malformed.");
  const seen = new Set();
  const racers = snapshot.racers.map(racer => {
    if (!racer || typeof racer.id !== "string" || seen.has(racer.id) ||
        !Number.isInteger(racer.owner) || racer.owner < 0 || racer.owner > 3 ||
        !Number.isInteger(racer.pos) || racer.pos < 0 || racer.pos > 30 ||
        !["tripped", "finished", "eliminated"].every(key => typeof racer[key] === "boolean")) {
      throw new TypeError("Snapshot contains a malformed racer.");
    }
    seen.add(racer.id);
    return Object.freeze({
      id: racer.id, owner: racer.owner, pos: racer.pos,
      tripped: racer.tripped, finished: racer.finished,
      eliminated: racer.eliminated, place: racer.place,
    });
  });
  const raceIndex = Number.isInteger(snapshot.raceIndex)
    ? Math.max(0, Math.min(3, snapshot.raceIndex)) : 0;
  return Object.freeze({
    track: raceIndex % 2 === 0 ? "mild" : "wild",
    raceIndex,
    scores: Object.freeze([...snapshot.scores]),
    teams: Object.freeze(snapshot.teams.map(team => Object.freeze([...team]))),
    racers: Object.freeze(racers),
    raceOver: Boolean(snapshot.raceOver),
  });
}
