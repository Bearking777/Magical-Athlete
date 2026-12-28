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
- `SUPABASE_PUBLISHABLE_KEY`: the project's publishable key. A publishable
  key is appropriate here; do not use a service-role or secret key.
- `MAGICAL_ATHLETE_AUTH_MODULE`: absolute `file://` URL to the included
  adapter, or an installed Node package specifier.
- `MAGICAL_ATHLETE_ALLOWED_ORIGINS`: comma-separated exact browser origins.
  Production origins must use HTTPS; HTTP is accepted only for localhost.

The included `.env.example` lists the variables. The host does not load dotenv
files automatically; inject values through your hosting provider's environment
or secret manager. The publishable key is not a database password, but it
should still be configured per environment. Never commit real credentials.

Example:

```sh
MAGICAL_ATHLETE_AUTH_MODULE=file:///opt/app/multiplayer/supabase-auth-adapter.mjs \
SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co \
SUPABASE_PUBLISHABLE_KEY=sb_publishable_REPLACE_ME \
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

The runnable host and Supabase Auth adapter are implemented, but the system is
not yet a public production release. Room/match state, reconnect reservations,
and duplicate-action history remain in memory. The current match engine does
not expose a validated state-restoration constructor, so simply saving JSON
snapshots would not make process-restart recovery safe or correct.

Before public launch, the next backend milestones are:

- Add durable room, match, action-idempotency, and match-result records.
- Add an atomic server-side transaction for action acceptance and state/event
  persistence; never acknowledge a player action before its durable commit.
- Implement and test deterministic engine restoration, including private RNG
  state, pending prompt/broker state, timers, and action history. Private
  state must never be broadcast to clients.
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

The initial database migration is stored at
`supabase/migrations/20261228132552_initial_multiplayer_persistence.sql`
and the hardening migration `supabase/migrations/20261228132634_harden_private_schema_and_profile_timestamps.sql` have both been applied to the `magical-athlete` project.

It creates:
- `public.player_profiles` for player-facing profile data, protected by
  authenticated-user Row Level Security and column-level write grants.
- The non-exposed `game_private` schema for rooms, room membership, matches,
  private engine snapshots, ordered match events, idempotency receipts, and
  results. The schema is unavailable to `anon` and `authenticated`; only the
  trusted server role receives access.

This is the database foundation, not a claim that multiplayer persistence is
already active. The current coordinator still runs in memory. Before enabling
persistent matches, implement and test a server-side transaction boundary that
records accepted actions, state checkpoints, and events atomically; then add
validated engine + pending-input restoration and startup recovery. Do not
acknowledge an action to a client before the durable transaction commits.
