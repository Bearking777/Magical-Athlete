/**
 * Plan visual racer movement from two authoritative snapshots.
 * Only existing, still-active racers produce travel animations; new race
 * setup, finishes, eliminations, and reconnect resyncs are rendered directly.
 */
export function planPixiMoves(previousRacers, nextRacers) {
  if (!Array.isArray(previousRacers) || !Array.isArray(nextRacers)) {
    throw new TypeError("Racer snapshots must be arrays.");
  }
  const previous = new Map(previousRacers.map(racer => [racer.id, racer]));
  return nextRacers.flatMap(racer => {
    const old = previous.get(racer.id);
    if (!old || old.pos === racer.pos || old.finished || old.eliminated ||
        racer.finished || racer.eliminated) return [];
    return [Object.freeze({
      id: racer.id, from: old.pos, to: racer.pos,
    })];
  });
}
