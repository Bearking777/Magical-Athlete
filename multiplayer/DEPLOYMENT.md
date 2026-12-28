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
snapshot + optional idempotency receipt commit, server-only recovery loading/abort,\nand atomic match completion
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
configured. The live coordinator keeps active engine and room objects in memory while a
host process is running, then rehydrates validated active room and match
objects before the WebSocket host accepts connections. Accepted action receipts
retain canonical payloads, and a service-role-only RPC loads active room state,
the latest engine snapshot, pending prompt, sequence, and ordered action
history. The authoritative match resumes from validated safe points such as
draft-complete, race-selection, race-ready, between-turns, race-advancing, and
race-complete. Reconnect reservations are restored from persisted room state,
and authenticated players can rediscover their active room after a process
restart.

Startup recovery is enabled, but deliberately conservative. Matches with
unresolved private prompts, incomplete legacy action receipts, missing or
invalid snapshots, or unsupported execution phases are atomically marked
aborted rather than guessed forward. Runtime match failures are also marked
aborted when the database is reachable. Pending prompt reconstruction and
in-flight turn reconstruction are not attempted; only validated scheduler
boundaries resume. Reconnect deadlines remain stored as absolute timestamps,
so a subsequent prompt for an expired disconnected player immediately receives
the existing automatic fallback behavior.

The host first acquires a singleton database lease and renews it while running;
a second process cannot start even when there are no active matches. Each active
match also has its own renewable lease with a monotonically increasing fencing
generation. Checkpoint, prompt, completion, and abort writes verify the current
owner and generation; stale hosts are rejected even if they continue running.
This deliberately enforces single-host operation until cross-host room routing
and affinity are available.

Before public launch, the remaining backend and release milestones are:

- Deploy the Node host behind a production WSS endpoint and configure exact
  HTTPS origin allowlists, TLS, backups, rate limits, and monitoring.
- Add cross-host room routing/affinity and shared room-command coordination.
  The singleton host lease and per-match fencing generations prevent concurrent
  host execution, but the service remains intentionally single-process until
  room ownership and client routing are coordinated across instances.
- Add abandoned-room cleanup and retention policies.
- Simulate two, three, and four real browser clients on separate devices;
  complete mobile Safari and desktop browser QA.
- Keep the existing four-race rules and offline single-player path unchanged.

## Container build and run

The repository includes a non-root Node 22 container with a `/healthz`
health check. CI builds the image and starts it in development smoke-test mode
to verify the health endpoint. Build it from the repository root:

```sh
docker build -t magical-athlete-multiplayer:latest .
```

Supply the server environment through your deployment platform's secret
manager or a local, untracked environment file. Required values are
`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, and
`MAGICAL_ATHLETE_ALLOWED_ORIGINS`. The included image defaults the auth
adapter module path and port to 3000.

For a local container smoke test:

```sh
docker run --rm --env-file ./multiplayer/.env \
  -p 3000:3000 magical-athlete-multiplayer:latest
```

Terminate TLS at a trusted reverse proxy or managed platform so browser
clients use `wss://`. Do not commit the environment file or pass the secret
key as a build argument. The container health check only verifies host
readiness; it does not replace external monitoring or database backups.

## Supabase persistence foundation

The applied migrations are tracked under `supabase/migrations/` using the
versions reported by Supabase: the initial schema, private-schema hardening,
trusted server RPCs (two identical recorded applications), RPC input
validation hardening, room state compare-and-swap, protocol-compatible
action ID receipts, atomic match lifecycle operations, and waiting-room host
transfer support. The action receipt column accepts the wire protocol's
opaque 1–128 character action IDs rather than requiring UUID-shaped IDs.

It also maintains an authenticated aggregate leaderboard table. A trusted
server-side trigger updates aggregate entries atomically when match results are
committed; the gateway creates/updates a profile row when a player authenticates,
so completed matches can appear on the board. The public table contains display
names and totals only, never user IDs. The signed-in player can read only their own raw result rows through RLS
and aggregate statistics through the invoker-rights stats RPC. Leaderboard
reads are limited by the client to 100 entries and tied records share ranks.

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


The host expects `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (or the legacy\n`SUPABASE_SERVICE_ROLE_KEY`) on the server only. The publishable key is used\nby the browser authentication adapter; the secret key is never returned to\nthe client.

For the in-game stats panel, the host page may also inject a
`statsClient` created with `createPlayerStatsClient()`, or supply
`loadLeaderboard` and `loadMyStats` callbacks. The browser client uses only
the Supabase publishable key plus the current user's access token; never pass
the server secret key into the browser. Example:

```js
import { createPlayerStatsClient } from "./player-stats-client.mjs";

const statsClient = createPlayerStatsClient({
  supabaseUrl: SUPABASE_URL,
  publishableKey: SUPABASE_PUBLISHABLE_KEY,
  getAccessToken: () => supabase.auth.getSession().then(
    ({ data }) => data.session?.access_token
  ),
});
window.MAGICAL_ATHLETE_MULTIPLAYER = {
  url: MULTIPLAYER_WEBSOCKET_URL,
  getAccessToken: async () => (await supabase.auth.getSession()).data.session?.access_token,
  statsClient,
};
```
