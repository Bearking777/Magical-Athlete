# Multiplayer foundation modules

## Seeded random generator

`seeded-rng.mjs` provides a small deterministic random-number generator for game logic.

```js
import { SeededRng } from "./seeded-rng.mjs";

const rng = new SeededRng("match-room-code");
const dieRoll = rng.int(1, 7); // 1 through 6
const draftOrder = rng.shuffle([0, 1, 2, 3]);

// Save with a match snapshot so a reconnect can resume the same sequence.
const randomState = rng.snapshot();
```

Use one RNG instance for a match and route every authoritative random choice through it. Do not use `Math.random()` for server-owned outcomes.

The snapshot includes an algorithm version. If the algorithm ever changes, add a new version rather than silently changing the meaning of old saved snapshots.

## Tests

Run from the repository root with Node.js 18 or newer:

```sh
node --test multiplayer/seeded-rng.test.mjs
```

## Integration status

This module is an isolated foundation and is not wired into the existing HTML game yet. The current game still uses its original random calls. The next engine-refactor change must inject this RNG into the existing draft, bot decisions, and game mechanics, then run regression checks to confirm single-player behavior is preserved.