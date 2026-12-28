# Multiplayer Foundation

## Goal

Add 2–4 player online multiplayer to Magical Athlete while preserving the
current single-player experience and its visual presentation.

## Current implementation

The game remains a single-page HTML/PixiJS application. The shared rules
engine is extracted into `multiplayer/engine.mjs` and imported by the browser
and authoritative Node host. The server owns the canonical match state, turn
order, seeded random generator, legal-action validation, dice, movement,
powers, and scoring. Browsers send validated player intents and render
server-approved snapshots/events.

The original offline single-player path remains the default. It uses the shared
rules engine with the original local hooks and bot seats; it does not require an
account, a running multiplayer host, or multiplayer configuration. The online
entry point is omitted unless a trusted `wss://` URL and access-token provider
are injected by the host application.

## Architecture

- **Game host:** Node.js WebSocket gateway and authoritative match runner.
- **Identity:** Supabase Auth access tokens verified by the server-side adapter.
- **Persistence:** Supabase Postgres with a private `game_private` schema and
  trusted server-only RPCs.
- **Browser:** WebSocket transport, synchronized state, lobby controller,
  accessible lobby/prompt view, and the existing PixiJS board.
- **Secrets:** The Supabase secret/service-role key is server-only. The browser
  uses only a publishable key and the signed-in player's access token.

## Milestones

### 1. Prepare the rules engine

- [x] Extract the shared rules engine into `multiplayer/engine.mjs`.
- [x] Add an injectable seeded RNG while preserving offline behavior.
- [x] Route picks and power prompts through any configured human seat.
- [x] Define and validate versioned player intents against server-owned state.
- [x] Add versioned engine snapshots with RNG checkpoint/restore.
- [x] Add deterministic engine, protocol, action-gate, and snapshot tests.
- [x] Add the authoritative hook adapter and four-race match runner.
- [x] Add the browser WebSocket transport and synchronized client state.
- [x] Add the accessible lobby, prompt UI, and lobby controller.
- [x] Integrate the shared rules engine into the existing PixiJS HTML game.
- [x] Preserve the original offline welcome screen, draft, local hooks, and bot
  seats as the default path.
- [x] Add the Online Multiplayer entry point; it stays hidden until the host
  injects a WSS URL and verified access-token provider.
- [x] Add regression tests proving offline launch and overlay restoration do
  not depend on multiplayer configuration.

### 2. Authoritative match coordination

- [x] Implement private rooms, 2–4 stable seats, readiness, host-only start,
  disconnect/reconnect reservations, host transfer, and completion.
- [x] Add the versioned browser/server wire protocol and authenticated gateway.
- [x] Enforce frame-size limits, origin allowlists, per-socket rate limits,
  authenticated player identity, and private prompt delivery.
- [x] Connect the lobby controller and existing PixiJS board to authoritative
  snapshots, structured events, and server narration.
- [x] Persist room transitions with state-version compare-and-swap.
- [x] Persist match start, checkpoints, pending prompts, accepted-action
  receipts, and final results through atomic server-only database operations.
- [x] Restore active rooms and safe match checkpoints before the WebSocket host
  begins accepting connections.
- [x] Restore recent accepted-action history and player reconnect reservations.
- [x] Safely abort matches with unresolved prompts, incomplete legacy action
  history, invalid snapshots, or unsupported execution phases.
- [x] Initialize player profiles on authenticated connection.
- [x] Add an RLS-protected aggregate leaderboard and own-player statistics.
- [ ] Deploy the Node host behind a production WSS endpoint and configure
  production origin allowlists.
- [x] Add a singleton host lease plus per-match ownership leases, heartbeat
  renewal, and database fencing generations to every match mutation.
- [ ] Add cross-host room routing/affinity and shared room-command coordination.
  The service remains single-process until cross-host room routing and shared room-command coordination are implemented.

### 3. Reliability, identity, and player data

- [x] Verify Supabase Auth access tokens on the server and use stable user IDs.
- [x] Persist disconnect/reconnect reservations and rehydrate them on restart.
- [x] Persist accepted actions atomically with their resulting checkpoints.
- [x] Resume cups from validated safe scheduler boundaries.
- [x] Keep pending prompts durable before delivery; abort rather than guess if
  a process restarts while a private prompt is unresolved.
- [x] Create/update player profiles on authenticated connection.
- [x] Aggregate completed match results into a public leaderboard table without
  exposing user IDs.
- [x] Restrict raw match-result reads to the signed-in player with RLS.
- [x] Add per-match ownership leases, heartbeat renewal, and database fencing generations for every match mutation.
- [ ] Add cross-host room routing/affinity and shared room-command coordination before enabling multiple host instances.
- [ ] Decide whether pending prompt reconstruction is worth supporting; the
  current fail-closed abort policy is deterministic and safe.
- [ ] Add abandoned-room cleanup and operational retention policies.

### 4. Test and release

- [x] Run deterministic engine, invalid-action, room lifecycle, reconnect,
  gateway, browser transport, and lobby tests in CI.
- [x] Test safe-checkpoint restart recovery against an uninterrupted match.
- [x] Test server startup waits for recovery and fails closed if recovery state
  cannot be loaded.
- [x] Test authenticated reconnect to a restored room.
- [x] Build the production Docker image and smoke-test its health endpoint in CI.
- [x] Test leaderboard aggregation in a rolled-back database transaction.
- [ ] Simulate two, three, and four real browser clients on separate devices.
- [ ] Test full disconnect/reconnect during draft, race, and between races.
- [ ] Complete mobile Safari and desktop browser QA.
- [ ] Configure production monitoring, database backups, TLS, rate limits, and
  deployment health checks.
- [ ] Release behind the existing multiplayer entry point.

## Crash-recovery behavior

The server loads active matches from a service-role-only recovery RPC before
accepting WebSocket connections. It validates the room, engine snapshot,
execution cursor, and accepted-action history before rebuilding a match. Safe
phases include completed draft, race selection without an outstanding prompt,
race-ready, between-turns, race advancement, and race completion.

A pending private prompt is persisted before it is sent to a player. The
current broker cannot reconstruct the original awaiting promise after process
loss, so a match with an unresolved prompt is atomically marked aborted. The
same fail-closed policy applies to incomplete legacy receipts, missing or
invalid snapshots, and unsupported phases. This avoids silently replaying or
skipping a player decision.

Reconnect reservations are restored from the persisted room state. A player
can rediscover their room using their authenticated identity after restart.
A singleton host lease prevents a second host process from starting, and
per-match fencing prevents stale owners from mutating a match. These controls
are deliberately conservative; they do not route a reconnecting client to a
host that owns its room. Shared
room routing/affinity and cross-host room-command coordination are still
required before enabling multiple host instances.

## Player statistics and leaderboard

The gateway upserts a profile after authentication. When a match completes,
a trusted server-side trigger updates an aggregate leaderboard entry in the
same transaction as the match result. The public aggregate table contains
display names and totals only; a private mapping table retains user IDs.
Authenticated players can read the leaderboard and only their own raw match
results/statistics. Supabase security, performance, and health checks currently
report no issues.

The browser stats client uses only the publishable key and the current user's
access token. Never place the secret/service-role key in the HTML or any
browser bundle.

## Backend status

A Supabase project named `magical-athlete` has been created in `us-east-1`.
The repository contains the migrations, generated database types, Node host,
Supabase Auth adapter, persistence adapter, and deployment guide. No production
WSS host has been deployed, no secrets have been added to the repository, and
the draft pull request remains unmerged.

## Verification

GitHub Actions currently runs the full `multiplayer/*.test.mjs` suite on
pushes. The latest verified run completed with **197 tests passing and zero
failures**. Database migrations are applied to the connected Supabase project;
security, performance, and health checks report no issues.

The online system is a tested development foundation, not yet a public
production release. Keep the multiplayer entry point hidden until a trusted
host URL and authentication provider are configured. The offline single-player
path remains the default and is protected by dedicated integration regression
tests. The original `main` branch is not modified by this development work.
