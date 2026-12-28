# Multiplayer gateway deployment

The multiplayer code now includes an authenticated WebSocket gateway, but the
repository does not include an identity provider, database, or hosted server.
The gateway is designed to be mounted into a Node.js HTTP server and supplied
with the application's own access-token verifier.

## Runtime

- Node.js 20 or newer.
- A TLS-terminated HTTP server (HTTPS/WSS in production).
- The `ws` package for WebSocket transport.
- An authentication provider that verifies access tokens and returns a stable
  user ID. Never decode a token without verifying its signature and claims.

Install the transport dependency in the server deployment:

```sh
npm install ws
```

## Minimal host

```js
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { createWebSocketGateway } from "./websocket-gateway.mjs";

const server = createServer();

const gateway = createWebSocketGateway({
  server,
  WebSocketServer,
  allowedOrigins: ["https://your-game-domain.example"],
  authenticateAccessToken: async accessToken => {
    // Replace with your identity provider's token-verification SDK.
    // Return { id, displayName } only after successful verification.
    return authProvider.verifyAccessToken(accessToken);
  },
  onGatewayError: ({ error, operation, roomId }) => {
    logger.error({ error, operation, roomId }, "Magical Athlete gateway error");
  },
});

server.listen(process.env.PORT ?? 3000);

// On shutdown, stop accepting sockets and close active connections.
process.on("SIGTERM", () => {
  gateway.close(() => server.close());
});
```

The example intentionally leaves `authProvider` and `logger` to the host
application. Do not accept a player ID supplied in a message as an identity;
the gateway derives it from the verified access token. The gateway enforces a
16 KiB WebSocket payload limit, disables per-message compression, supports an
optional origin allowlist, and applies a per-socket message rate limit. Set
`allowedOrigins` to the exact production browser origins; do not leave it
unset for a public deployment.

## Configure the game shell

Before loading the game page, the hosting application may inject this runtime
configuration (for example, from its own bootstrap script):

```js
window.MAGICAL_ATHLETE_MULTIPLAYER = {
  url: "wss://your-game-domain.example/multiplayer",
  getAccessToken: async () => identityProvider.getAccessToken(),
};
```

`getAccessToken()` must return a short-lived access token from the signed-in
identity provider. The game only displays its Online Multiplayer entry point
when both values are present and the URL uses WSS. Never put a service-role key,
private signing secret, or database credential in this browser configuration.
If this object is absent, the multiplayer entry point remains hidden and the
existing offline single-player flow is unaffected.

## Client message flow

1. Connect to the server over WSS.
2. Send `auth` with the provider-issued access token.
3. Create a room with `room.create`, or join using `room.join` and the six
   character room code.
4. Each player sends `room.ready`; the host sends `room.start`.
5. Respond to private `match.prompt` messages with `match.action`.
6. Apply `match.event` messages for live presentation. Use `match.resync`
   after reconnect to receive the latest authorized snapshot and pending prompt.

All client envelopes use wire protocol version 1. The gateway rejects commands
before authentication, overwrites client-supplied player IDs with the verified
socket identity, and sends private prompts only to their intended player.

## Runnable single-process host

A runnable Node host is now included in `server.mjs`. It exposes
`GET /healthz`, mounts the WebSocket gateway only at `/multiplayer`, requires
an explicit origin allowlist, and loads a trusted server-side auth adapter.
The host fails closed when required configuration or the token verifier is
missing.

Install the server dependency and run the tests:

```sh
cd multiplayer
npm install
npm test
```

Create a server-only auth adapter outside the public web root. It must verify
the identity provider's token signature, issuer, audience, expiry, and other
required claims; it must not merely decode the token. Export
`verifyAccessToken(token)` and return `{ id, displayName }` for a valid
identity, or throw/return null for an invalid token.

Configure the process environment (see `.env.example`; the host does not
load dotenv files automatically):

- `MAGICAL_ATHLETE_AUTH_MODULE`: absolute `file://` URL to the trusted adapter,
  or an installed Node package specifier.
- `MAGICAL_ATHLETE_ALLOWED_ORIGINS`: comma-separated exact origins. Production
  accepts HTTPS origins only; HTTP is accepted only for localhost development.
- `PORT`: optional HTTP listen port (defaults to 3000).
- `MAGICAL_ATHLETE_MAX_MESSAGES` and
  `MAGICAL_ATHLETE_RATE_WINDOW_MS`: optional per-socket rate-limit settings.

Start it with:

```sh
MAGICAL_ATHLETE_AUTH_MODULE=file:///opt/app/auth-adapter.mjs \
MAGICAL_ATHLETE_ALLOWED_ORIGINS=https://your-game-domain.example \
NODE_ENV=production npm start
```

Terminate with SIGTERM or SIGINT for graceful socket shutdown. The host reports
`/healthz` for process health and emits structured startup/error logs. Place it
behind a TLS-terminating reverse proxy and expose the matching
`wss://your-game-domain.example/multiplayer` URL to the browser.

**Important:** this is an executable single-process host, not yet a public
production release. Room/match state and reconnect reservations are still
in-memory. Do not run multiple replicas or promise recovery after a process
restart until durable storage, atomic action persistence, and recovery are
implemented. The original offline single-player mode remains independent.

## Production requirements before public launch

The current coordinator and gateway run in one process and keep room state,
match state, reconnect routing, and duplicate-action history in memory. Before
launching publicly, add:

- Durable server-only room and match snapshots, including the seeded RNG state
  and pending prompt metadata. Never send RNG seed/state fields to clients; the
  gateway broadcasts sanitized public snapshots.
- Atomic persistence of action IDs and state transitions (for idempotent retry).
- A durable reconnect credential or identity-provider session policy.
- A shared store / single-room worker strategy if more than one server process
  will accept connections.
- Durable room/match recovery after process restart, structured monitoring,
  and graceful shutdown of active matches. Origin checks and basic per-socket
  rate limiting are available in the gateway; production deployment must
  configure the origin allowlist and tune limits for expected traffic.
- Mount `lobby-view.mjs` in the game shell and provide a configured `createMultiplayerClient()` plus `createMultiplayerLobbyController()` instance. The view covers connect, create/join, ready/start, prompts, and final standings; the host still owns the entry point and styling.
- Add event replay / richer match presentation that maps authoritative events and snapshots into the existing PixiJS board.


Do not deploy the in-memory gateway as a multi-instance service or claim that
reconnect survives a server restart. The browser's single-player path remains
available independently of this server setup.
