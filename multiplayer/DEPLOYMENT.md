# Multiplayer gateway deployment

The multiplayer code includes an authenticated WebSocket gateway and a runnable
Node.js host. Supabase Auth can verify player access tokens; durable database
persistence is the next integration layer and is not enabled by this host yet.

## Runtime

- Node.js 20 or newer.
- A TLS-terminated HTTP server (HTTPS/WSS in production).
- The `ws` package for WebSocket transport.
- A Supabase project with Auth enabled for the built-in authentication adapter.

## Configure the game shell

Before loading the game page, the hosting application may inject this runtime
configuration (for example, from its own bootstrap script):

```js
window.MAGICAL_ATHLETE_MULTIPLAYER = {
  url: "wss://your-game-domain.example/multiplayer",
  getAccessToken: async () => supabase.auth.getSession()
    .then(({ data }) => data.session?.access_token ?? null),
};
```

The browser receives only the Supabase publishable key and a user's short-lived
access token. Never put a Supabase secret/service-role key, private signing
secret, or database credential in browser code. If this object is absent, the
existing offline single-player flow remains independent.

## Client message flow

1. Connect to the server over WSS.
2. Send `auth` with the Supabase Auth access token.
3. Create a room with `room.create`, or join using the six-character room code.
4. Each player sends `room.ready`; the host sends `room.start`.
5. Respond to private `match.prompt` messages with `match.action`.
6. Apply `match.event` messages. Use `match.resync` after reconnect to receive
   the latest authorized snapshot and pending prompt.

All client envelopes use wire protocol version 1. The gateway rejects commands
before authentication, overwrites client-supplied player IDs with the verified
socket identity, and sends private prompts only to their intended player.

## Runnable host

Install and test:

```sh
cd multiplayer
npm install
npm test
```

The host exposes `GET /healthz`, mounts the WebSocket gateway at
`/multiplayer`, requires an explicit browser-origin allowlist, and loads the
trusted auth adapter named by `MAGICAL_ATHLETE_AUTH_MODULE`.

The repository includes `supabase-auth-adapter.mjs`. It verifies a token by
calling the Supabase Auth `/auth/v1/user` endpoint over HTTPS with the
server-side publishable key and the presented bearer token. The Auth service
validates the token and returns the stable user ID. The adapter does not decode
JWTs itself and fails closed for rejected or malformed identities. A cosmetic
display name may come from user-editable metadata; it is never used for
authorization.

Configure the process environment (see `.env.example`; the host does not load
dotenv files automatically):

- `MAGICAL_ATHLETE_AUTH_MODULE=./supabase-auth-adapter.mjs`
- `SUPABASE_URL`: the project URL, e.g. `https://your-project-ref.supabase.co`.
- `SUPABASE_PUBLISHABLE_KEY`: a publishable key, kept server-side for this
  adapter. A legacy anon key also works if that is what the project provides.
- `MAGICAL_ATHLETE_ALLOWED_ORIGINS`: comma-separated exact browser origins.
  Production accepts HTTPS origins only; HTTP is accepted only for localhost.
- `PORT`: optional HTTP listen port (defaults to 3000).
- `MAGICAL_ATHLETE_MAX_MESSAGES` and `MAGICAL_ATHLETE_RATE_WINDOW_MS`:
  optional per-socket rate-limit settings.

Example local start:

```sh
MAGICAL_ATHLETE_AUTH_MODULE=./supabase-auth-adapter.mjs \
SUPABASE_URL=https://your-project-ref.supabase.co \
SUPABASE_PUBLISHABLE_KEY=sb_publishable_replace_me \
MAGICAL_ATHLETE_ALLOWED_ORIGINS=http://localhost:5173 \
npm start
```

For production, use a secret manager or host environment configuration, set
`NODE_ENV=production`, provide HTTPS origins, and place the host behind a
TLS-terminating reverse proxy. The browser connects to
`wss://your-game-domain.example/multiplayer`. Terminate with SIGTERM or SIGINT
for graceful socket shutdown.

## Persistence status and next milestone

The room coordinator and match engine still keep room state, active engine
state, reconnect reservations, and duplicate-action history in memory. Supabase
Auth is now supported, but PostgreSQL persistence is not yet wired in. Do not
run multiple server replicas or promise recovery after a process restart.

The durable-storage implementation must preserve, server-side:

- Room ownership, membership, seat assignment, ready state, and lifecycle.
- The complete authoritative engine snapshot, including deterministic RNG
  state and pending prompt metadata. Never send RNG state or private prompt
  data to other players.
- Ordered match events and action IDs, committed atomically with the resulting
  snapshot so retries cannot apply an action twice.
- Reconnect reservations and match completion/standings.

The intended database access model is server-only for multiplayer internals.
Enable RLS on exposed tables and grant no direct access to `anon` or
`authenticated`; clients must not be able to read or mutate room snapshots,
RNG state, private prompts, or action receipts. The game server will perform
authorized persistence operations with a server-only Supabase secret key or
a restricted server-side database role. Never expose that credential to the
browser or commit it to Git.

Before public launch, also implement durable recovery and shared coordination
(or a single-room worker strategy), connect the lobby controller to the existing
game shell, map authoritative events into the PixiJS board, and complete
multi-device reconnect/recovery tests. The offline single-player path remains
available independently.
