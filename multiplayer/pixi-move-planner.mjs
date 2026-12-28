/**
 * Plan visual racer movement from two authoritative snapshots.
 * A matching server move event supplies whether movement is a warp.
 */
export function planPixiMoves(previousRacers, nextRacers, events = []) {
  if (!Array.isArray(previousRacers) || !Array.isArray(nextRacers) ||
      !Array.isArray(events)) {
    throw new TypeError("Racer snapshots and events must be arrays.");
  }
  const previous = new Map(previousRacers.map(racer => [racer.id, racer]));
  return nextRacers.flatMap(racer => {
    const old = previous.get(racer.id);
    if (!old || old.pos === racer.pos || old.finished || old.eliminated ||
        racer.finished || racer.eliminated) return [];
    const move = [...events].reverse().find(event =>
      event?.type === "move" && event.data?.racer === racer.id &&
      event.data.from === old.pos && event.data.to === racer.pos);
    return [Object.freeze({
      id: racer.id, from: old.pos, to: racer.pos,
      warp: Boolean(move?.data?.warp),
    })];
  });
}
