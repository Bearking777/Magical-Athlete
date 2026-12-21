# Multiplayer Foundation

## Goal

Add 2–4 player online multiplayer to Magical Athlete while preserving the current single-player experience and its visual presentation.

## Current implementation

The game is a single-page HTML application using PixiJS 7.4.2. Its presentation remains in the HTML file, while the shared rules engine now lives in `multiplayer/engine.mjs` and is imported by the browser as an ES module. The engine exposes hooks for narration, events, dice rolls, and player choices, and runs the original four-race cup.

The default interaction model remains local-human-versus-bots: player 0 uses the human input flow, while other seats are automated. Optional hooks now support deterministic random sources and any number of human seats. Versioned state snapshots, a validated action protocol, a remote input broker, and a server-side hook adapter are in place as groundwork.

There is not yet a deployed room service, authoritative multiplayer host, persistent identity, or browser realtime transport.

## Architecture decision

Use an authoritative server model. The server owns the canonical match state, turn order, random number generator, legal-action validation, timers, and scoring. Browsers send player intents; they do not submit trusted state changes. Each client renders server-approved state and events.

Do not place server secrets or privileged database keys in the browser HTML.

## Milestones

### 1. Prepare the rules engine
- [x] Extract the shared rules engine into `multiplayer/engine.mjs` and import it from the browser HTML.
- [x] Add an injectable seeded random source for draft shuffle and bot decisions, preserving the default single-player behavior.
- [x] Route draft/race picks and power prompts through any seat configured as human; retain player-zero-only behavior by default.
- [x] Define versioned, serializable player intents and validate them against server-owned phase, player, turn, and legal-choice context.
- [x] Add versioned engine-state snapshots, including racer finish-order relinking and seeded RNG checkpoint/restore.
- [x] Add deterministic draft, protocol, action-deduplication, and snapshot tests.
- [x] Add a server-side hook adapter that routes human picks, power prompts, and roll requests through the validated input broker; the server generates die values from its seeded RNG.
- [x] Add an in-process authoritative match runner that executes the complete four-race cup and exposes validated action submission, event callbacks, and snapshots.
- [x] Add a browser transport wrapper for authentication, room commands, player actions, reconnect, and resync.
- [x] Add an accessible DOM lobby/prompt view and observable lobby controller; the host app can mount it when auth and a WebSocket endpoint are configured.
- [x] Add an optional Online Multiplayer entry point on the welcome screen; it mounts the responsive lobby only when the host injects a WSS URL and verified access-token provider.
- [ ] Select and deploy a real auth provider, persistent backend, and WSS endpoint; multiplayer remains hidden until those are configured.
- [ ] Deploy the runner in a persistent host with durable match recovery.

### 2. Add authoritative match coordination
- [x] Define backend-neutral room lifecycle transitions for private room creation/join, 2–4 seats, ready checks, host-only start, disconnect, reconnect reservation, and match completion.
- [x] Add an in-memory coordinator joining rooms to the authoritative match runner, including authenticated action identity and private prompt resync.
- [x] Define a versioned browser/server JSON wire protocol for auth, room commands, actions, prompts, events, snapshots, and errors.
- [x] Add an authenticated WebSocket gateway with private prompt delivery, frame-size limits, optional origin allowlisting, and per-socket rate limiting.
- [x] Add a browser WebSocket client and synchronized client-side view model for room, prompt, event, snapshot, and standings messages.
- [x] Add a UI-facing lobby controller with guarded prompt responses and room commands.
- [x] Add engine hooks so any configured human seat can make draft/race/power choices while the default remains single-player versus bots.
- [ ] Connect the gateway to a durable store and configure a real authentication provider/production origin.
- [x] Build the authoritative game loop and route dice-roll requests, draft choices, racer picks, and power decisions through validated player intents.
- [ ] Deploy the authoritative game loop with durable persistence and realtime broadcasts.
- [ ] Keep the four-race cup and existing rules intact.

### 3. Add reliability and identity
- Issue reconnect tokens and restore a player's seat after a temporary disconnect.
- Handle abandoned rooms, host departure, and expired rooms safely.
- Add player profiles and persistent statistics only after the match loop is reliable.

### 4. Test and release
- Test deterministic engine behavior and invalid actions.
- Simulate two, three, and four clients.
- Test disconnect/reconnect during draft, race, and between races.
- Verify mobile touch controls and desktop layouts.
- Release behind a multiplayer entry point so single-player remains available.

## Acceptance criteria

- 2–4 people can join the same private room.
- The match starts only when the required seats are ready.
- Only the active player can perform a turn action.
- Dice, draft choices, racer picks, movement, powers, and scoring are authoritative.
- All clients converge on the same match state.
- A disconnected player can reclaim their seat during the reconnect window.
- Single-player still works without requiring an account or network connection.

## Backend choice

The repository now contains a provider-neutral Node WebSocket gateway, browser transport, and in-memory coordinator. No identity provider, database, deployment target, or credentials are configured. The host must supply a verified access-token function and durable storage before public deployment. Keep the game rules independent of that provider so the transport can be changed without rewriting gameplay.

## Current implementation notes

The rules engine is extracted into `multiplayer/engine.mjs` and imported by the browser HTML. Multiplayer seat routing is available through `hooks.isHumanPlayer`, and a snapshot-capable RNG can be supplied through `hooks.rng`. The existing local presentation still generates its own die result; the server-side adapter instead accepts a roll request and generates the number itself. The visible game has not yet been connected to the remote adapter.

The room state machine, coordinator, and wire contract are implemented and tested in-process. Reconnect identity is derived from the authenticated player ID, room-code generation uses a cryptographic random source, and reconnect windows are enforced. Durable persistence, socket authentication, room expiry cleanup, and cross-process broadcasts still require a deployed trusted backend.

## Verification

The repository CI workflow runs the Node built-in test runner across all
`multiplayer/*.test.mjs` files on pushes to the development branch. The tests
exercise the extracted engine, deterministic RNG and snapshots, action
validation/idempotency, 2–4 seat room lifecycle, reconnect timeout fallback,
complete authoritative cups, WebSocket gateway, browser transport, and lobby
controller. The original single-player controller remains the default.
