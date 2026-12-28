import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createMagicalAthleteServer } from "./server.mjs";

class FakeWebSocketServer extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
  }
  close(callback) { callback?.(); }
}

const env = {
  NODE_ENV: "production",
  PORT: "3000",
  MAGICAL_ATHLETE_AUTH_MODULE: "trusted-auth-adapter",
  MAGICAL_ATHLETE_ALLOWED_ORIGINS: "https://game.example",
};

test("builds a fail-closed host with exact origin and WebSocket path restrictions", async () => {
  let loadedSpecifier = null;
  const app = await createMagicalAthleteServer({
    env,
    WebSocketServerImpl: FakeWebSocketServer,
    loadAuthModule: async specifier => {
      loadedSpecifier = specifier;
      return { verifyAccessToken: async token => token === "valid" ? { id: "player-1" } : null };
    },
    logger: { error() {} },
  });

  assert.equal(loadedSpecifier, "trusted-auth-adapter");
  assert.equal(app.gateway.webSocketServer.options.path, "/multiplayer");
  assert.deepEqual(app.gateway.webSocketServer.options.allowedOrigins, undefined);
  assert.equal(app.gateway.webSocketServer.options.perMessageDeflate, false);
  let result;
  app.gateway.webSocketServer.options.verifyClient(
    { origin: "https://game.example" },
    (ok, status) => { result = { ok, status }; },
  );
  assert.deepEqual(result, { ok: true, status: undefined });
  await app.close();
});

test("refuses to start when the auth adapter has no verifier", async () => {
  await assert.rejects(
    createMagicalAthleteServer({
      env,
      WebSocketServerImpl: FakeWebSocketServer,
      loadAuthModule: async () => ({}),
      logger: { error() {} },
    }),
    /must export verifyAccessToken/,
  );
});
