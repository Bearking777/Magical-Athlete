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

The existing HTML engine now accepts an optional `hooks.random` function. Its draft shuffle, bot draft preferences, bot racer selection, and Cheerleader bot decision use that injected source. Existing callers that do not supply it continue to use `Math.random`, preserving the current single-player behavior. UI effects and the current local dice-roll presentation still use their own randomness; an online host must supply authoritative roll results through the engine's existing `hooks.roll` boundary.
## Player-action protocol

`protocol.mjs` defines versioned player intents for draft picks, race picks,
power confirmations, and target selections. A client sends only its requested
choice; it never sends a replacement game state or trusted score/movement data.

The authoritative host must build the validation context from its live state:
the current phase, active player, turn identifier, and legal choices. It then
calls `validatePlayerAction(action, context)` before applying the corresponding
game rule. A production server should also persist or cache `actionId` values
to make retries idempotent.

Run the protocol tests with:

```sh
node --test multiplayer/protocol.test.mjs
```

These protocol modules are still groundwork: the existing single-player HTML
engine has not yet been switched over to send or receive these actions.

## Duplicate-action protection

`action-gate.mjs` adds a process-local guard around protocol validation. It
rejects reuse of an action ID with a different payload and identifies exact
retries so the caller does not apply the same player choice twice.

This is a small in-memory helper, not durable production idempotency. A real
multiplayer server must persist action IDs and match-state changes atomically,
so a server restart or multiple server instances cannot process the same action
twice. The cache limit is configurable and old in-memory IDs are evicted.

Run all multiplayer foundation tests from the repository root:

```sh
node --test multiplayer/*.test.mjs
```

## Engine RNG regression test

`engine-rng.test.mjs` loads the embedded engine from the existing HTML file
and verifies that the injected random source drives draft ordering and bot
draft choices reproducibly. Run all foundation tests from the repository root:

```sh
node --test multiplayer/*.test.mjs
```

## Versioned engine snapshots

`engine-state.mjs` serializes the embedded engine's gameplay state without
serializing presentation hooks or functions. Snapshots include the four player
score/team/usage arrays, race counters, racer positions/status, finish order,
log, leftover racer, and the seeded RNG state. The format is versioned; finished
racers are restored as references to the corresponding entries in the racers
array.

For deterministic reconnect/replay, construct the engine with
`new Engine({ ...hooks, rng: new SeededRng(matchSeed) })`. The serializer
requires the RNG's `snapshot()` method and the restore path requires
`restore()`. Legacy `hooks.random` functions remain supported for callers
that only need injection, but cannot be checkpointed by this serializer.

## Multi-human engine controller

The embedded engine now accepts an optional `hooks.isHumanPlayer(playerIndex)`
callback. If omitted, the original behavior remains: seat 0 is human and seats
1–3 are bots. A multiplayer controller can return `true` for each occupied
human seat, causing draft picks, race picks, yes/no power prompts, and target
selection prompts to route through that seat's existing hooks. Seats marked
false continue using the existing bot decisions. The engine does not yet own
network transport or wait for remote clients itself; the server/controller
must implement those hooks and enforce turn deadlines.

## Private-room lifecycle

`room-state.mjs` implements backend-neutral room transitions: create, join,
ready checks, host-only start, disconnect/reconnect seat reservation, and host
transfer while in the lobby. Rooms support two to four players and use fixed
seat indexes so turn ownership stays stable.

These pure transitions must run on the trusted server, inside a serialized
command handler or database transaction. The backend must generate unique
room codes, authenticate player IDs, issue and verify reconnect credentials,
persist state, broadcast updates, and expire abandoned rooms. In particular,
`authorizedPlayerId` in `reconnectPlayer` must be derived from a verified
server-side credential, never trusted from the client request.

## Remote input broker

`input-broker.mjs` holds one pending player prompt and resolves the matching
engine hook when a validated client intent arrives. It supports the draft,
race-pick, power-confirm, power-target, and roll-request action types. Invalid
or stale submissions leave the pending prompt intact; exact retries are
recognized as duplicates. A roll request is only a request to roll—the client
cannot choose the resulting die value. The authoritative host must generate
that value from its seeded RNG and publish the result.

The broker is process-local. A production room host must persist enough prompt
metadata to rebuild the pending prompt after restart and reissue it to a
reconnected player. The current broker intentionally supports one pending
choice because the existing engine awaits its hooks serially.

## Server-side engine hook adapter

`multiplayer-engine-hooks.mjs` connects the embedded engine's existing hook
interface to the remote input broker and a snapshot-capable seeded RNG. It maps
verified room seats to human players, leaves unoccupied seats as bots, routes
all human choices to validated prompts, and generates every die result on the
server. Client roll requests only trigger a roll; the client never supplies the
number.

This is the server-side hook adapter, not yet a deployed multiplayer server.
The UI still uses its local hook object, and the engine itself remains embedded
in the large HTML file until the extraction step.

## Extracted rules engine

`engine.mjs` is now the single source of truth for racer definitions, scoring,
track rules, and the Engine class. The main HTML file imports these exports as
an ES module instead of carrying a duplicate copy. This lets a Node-based
authoritative host import the same rules engine used by the browser, while the
existing local presentation continues to call the same hooks.

## Authoritative match runner

`authoritative-match.mjs` assembles the extracted Engine, seeded RNG, remote
input broker, and multiplayer hook adapter into one live four-race cup. A
long-lived server creates one match instance per room, calls `start()`, sends
prompts from `onPrompt` to the addressed player, and forwards received intents
to `submitAction()`. Approved engine events are emitted through `onEvent`.
Snapshots are available while the process is running.

The runner is process-local and intentionally does not pretend to survive a
server restart. A production host must persist snapshots and action history,
retain or rebuild pending prompt state, and choose a durable hosting model.

## Browser/server wire protocol

`wire-protocol.mjs` defines a versioned JSON envelope for authentication,
private-room commands, validated match actions, resync requests, and server
events/prompts/snapshots. Client messages are size-limited and sanitized; room
IDs, player IDs, host status, and authoritative state are never accepted from
client payloads. The WebSocket layer must convert incoming frames to text,
authenticate first, and then dispatch only the parsed command types.

## In-memory room coordinator

`room-coordinator.mjs` connects private-room transitions to the authoritative
match runner. It generates unique short room codes with a cryptographic random
source, assigns verified user IDs to stable seats, enforces ready/host-start
rules, forwards only authenticated player actions, and restores a disconnected
player's seat and private pending prompt after reauthentication.

This coordinator is deliberately in-memory. It is the application layer for a
future server transport, not a deployed backend: production still needs durable
room/match storage, cross-process coordination, authentication middleware,
room expiry, and a persistent host.
