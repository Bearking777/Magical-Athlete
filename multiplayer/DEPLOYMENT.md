# Multiplayer gateway deployment

The multiplayer code includes an authenticated WebSocket gateway and a
Supabase Auth adapter. The game server remains authoritative: clients never
choose their player ID, submit trusted match state, or control random seeds.

## Runtime

- Node.js 20 or newer.
- A TLS-terminated HTTP server (HTTPS/WSS in production).
- The `ws` package for WebSocket transport.
- A Supabase project with Auth enabled.

Install the server dependency and run the tests:

```sh
cd multiplayer
npm install
npm test
```

## Supabase Auth setup

The included `supabase-auth-adapter.mjs` validates each new WebSocket access
token by calling the project's Auth user endpoint over HTTPS. It returns the
stable Supabase user ID and a cosmetic display name only after Auth accepts
the token. User-editable metadata is never used for permissions or identity.

Configure these server environment variables:

- `SUPABASE_URL`: the project URL, such as
  `https://YOUR_PROJECT_REF.supabase.co`.
- `SUPABASE_PUBLISHABLE_KEY`: the project's publishable key for Auth token
  verification.
- `SUPABASE_SECRET_KEY`: the project's modern secret API key, used only by
  the server-side persistence adapter. It bypasses RLS and must never be sent
  to a browser, committed, or logged. The adapter sends it only in the
  `apikey` header; legacy JWT `service_role` keys are also supported.
- `MAGICAL_ATHLETE_AUTH_MODULE`: absolute `file://` URL to the included
  adapter, or an installed Node package specifier.
- `MAGICAL_ATHLETE_ALLOWED_ORIGINS`: comma-separated exact browser origins.
  Production origins must use HTTPS; HTTP is accepted only for localhost.

The persistence adapter in `supabase-persistence.mjs` calls narrowly
granted Postgres RPCs for atomic room/member upsert, atomic room + match
creation, pending-prompt checkpointing, sequence-guarded match event +
snapshot + optional idempotency receipt commit, and atomic match completion
with result rows. Room transitions carry monotonic state versions, and room
upserts use compare-and-swap semantics with safe same-version retries. The SQL
functions are SECURITY INVOKER and their EXECUTE grants are limited to
`service_role`.

When `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (or the legacy
`SUPABASE_SERVICE_ROLE_KEY`) are configured together, server startup injects
the persistence adapter into the coordinator. Room create/join/ready/
disconnect/reconnect/leave transitions are committed before the updated room
is broadcast. Match creation and the initial private engine checkpoint are
saved before the engine starts. Pending prompts are saved before they are
sent to the active player. Every engine event is committed with its private
engine snapshot and pending prompt; a newly accepted player action is included
as an idempotency receipt in the same transaction. The gateway waits for that
checkpoint before acknowledging the action. Match completion and player
results are persisted atomically. Room commands are serialized per room so
concurrent ready/disconnect/reconnect transitions cannot overwrite one
another's state version. Database errors are logged server-side and returned
to clients as generic persistence failures without exposing database details.

If persistence is not configured, the host retains its in-memory development
mode. A persistence failure is fail-closed: the engine stops rather than
publishing uncommitted match state.

The included `.env.example` lists the variables. The host does not load dotenv
files automatically; inject values through your hosting provider's environment
or secret manager. The publishable key is not a database password, but it
should still be configured per environment. Never commit real credentials.

Example:

```sh
MAGICAL_ATHLETE_AUTH_MODULE=file:///opt/app/multiplayer/supabase-auth-adapter.mjs \
SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co \
SUPABASE_PUBLISHABLE_KEY=sb_publishable_REPLACE_ME \
SUPABASE_SECRET_KEY=sb_secret_REPLACE_ME \
MAGICAL_ATHLETE_ALLOWED_ORIGINS=https://your-game-domain.example \
NODE_ENV=production npm start
```

Supabase's Auth user endpoint is called for each newly authenticated socket.
This favors fresh server-confirmed identity over trusting decoded JWT claims.
If connection volume later requires local JWKS verification, switch only after
confirming the project's signing-key configuration and adding equivalent
issuer, audience, expiry, and key-rotation tests.

## Game host configuration

The server exposes `GET /healthz` and mounts the WebSocket gateway only at
`/multiplayer`. Place it behind a TLS-terminating reverse proxy and expose
the matching `wss://your-game-domain.example/multiplayer` URL to the browser.

Before loading the game page, the hosting application may inject:

```js
window.MAGICAL_ATHLETE_MULTIPLAYER = {
  url: "wss://your-game-domain.example/multiplayer",
  getAccessToken: async () => supabase.auth.getSession()
    .then(({ data }) => data.session?.access_token ?? null),
};
```

The client must obtain a short-lived access token from the signed-in Supabase
session. Never put a service-role key, secret key, database password, or JWT
signing secret in this browser configuration. If the configuration is absent,
the existing offline single-player flow remains unaffected.

## Client message flow

1. Connect to the server over WSS.
2. Send `auth` with the Supabase access token.
3. Create a room with `room.create`, or join using `room.join` and the six
   character room code.
4. Each player sends `room.ready`; the host sends `room.start`.
5. Respond to private `match.prompt` messages with `match.action`.
6. Apply `match.event` messages for live presentation. Use `match.resync`
   after reconnect to receive the latest authorized snapshot and pending prompt.

All client envelopes use wire protocol version 1. The gateway rejects commands
before authentication, overwrites client-supplied player IDs with the verified
socket identity, and sends private prompts only to their intended player.

## Current production boundary

The runnable host, Supabase Auth adapter, and live persistence integration
are implemented, but the system is not yet a public production release. Room
states, match snapshots, ordered events, pending prompts, accepted action
receipts, and match results are written to Supabase when persistence is
configured. The live coordinator still keeps the active engine and room
objects in memory while a host process is running. Reconnect reservations
are stored in room state, but are not rehydrated after a process restart.
The engine persists a cup-level scheduler phase and turn cursor in private
checkpoints. Accepted action receipts now retain their canonical action payload,
and a service-role-only RPC can load active room state, the latest engine
snapshot, pending prompt, sequence, and ordered action history. The authoritative
match can be constructed from a validated engine snapshot and action-history
snapshot, and it resumes from safe points
such as draft-complete, race-selection (only when no prompt is pending),
race-ready, between-turns, race-advancing, and race-complete. A deterministic
restart test interrupts a bot-only cup after a committed turn checkpoint and
verifies that the resumed standings match an uninterrupted run. This is a
recovery primitive, not yet automatic server-start recovery: pending private
prompts are deliberately rejected, legacy receipts without action payloads are
not history-complete, draft-internal checkpoints are not resumable, timers are
not reconstructed, and room/match lifecycle hydration is not yet connected. A saved board snapshot and restored action receipts alone
do not make crash recovery safe.

Before public launch, the next backend milestones are:

- Complete deterministic engine restoration across cup phases, including draft
  sub-step cursors, private RNG state, pending prompt/broker state, timers, and
  action history. Resume only from validated safe scheduler boundaries. Private
  state must never be broadcast to clients. Current recovery rejects any
  checkpoint with an unresolved private prompt.
- Restore active rooms and matches on server startup, including reconnect
  reservations, or explicitly mark unrecoverable matches as aborted.
- Add player profiles, statistics, and leaderboard reads with Row Level
  Security. Match results must be written only by the trusted game server.
- Add multi-process coordination before running more than one server instance.
- Mount `lobby-view.mjs` in the game shell and provide configured
  `createMultiplayerClient()` and `createMultiplayerLobbyController()`
  instances; connect authoritative snapshots/events to the PixiJS board.
- Configure monitoring, backups, rate limits, TLS, and production origin
  allowlists, then test on multiple real devices.

Do not run multiple replicas or claim restart recovery until the persistence,
atomicity, and restoration requirements above have been implemented and tested.
The offline single-player path remains independent of this server setup.


## Supabase persistence foundation

The applied migrations are tracked under `supabase/migrations/` using the
versions reported by Supabase: the initial schema, private-schema hardening,
trusted server RPCs (two identical recorded applications), RPC input
validation hardening, room state compare-and-swap, protocol-compatible
action ID receipts, atomic match lifecycle operations, and waiting-room host
transfer support. The action receipt column accepts the wire protocol's
opaque 1–128 character action IDs rather than requiring UUID-shaped IDs.

It creates:
- `public.player_profiles` for player-facing profile data, protected by
  authenticated-user Row Level Security and column-level write grants.
- The non-exposed `game_private` schema for rooms, room membership, matches,
  private engine snapshots, ordered match events, idempotency receipts, and
  results. The schema is unavailable to `anon` and `authenticated`; only the
  trusted server role receives access.

The coordinator now uses these RPCs when server persistence credentials
are configured. Room state transitions are persisted before publication;
match start and completion are atomic with their room lifecycle updates; and
each accepted action is stored as a receipt in the same transaction as its
first resulting event and private engine checkpoint. The server acknowledges
the action only after that transaction commits. Remaining work is validated
engine + pending-input restoration, startup recovery, and multi-process
coordination.
