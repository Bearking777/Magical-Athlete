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
  NODE_ENV: "development",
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
  assert.equal(app.gateway.webSocketServer.options.perMessageDeflate, false);
  let result;
  app.gateway.webSocketServer.options.verifyClient(
    { origin: "https://game.example" },
    (ok, status) => { result = { ok, status }; },
  );
  assert.equal(result.ok, true);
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


test("does not return a persistent server until startup recovery has completed", async () => {
  let recoveryLoaded = false;
  const leaseCalls = [];
  const persistentEnv = {
    ...env,
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SECRET_KEY: "sb_secret_test",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  };
  const app = await createMagicalAthleteServer({
    env: persistentEnv,
    WebSocketServerImpl: FakeWebSocketServer,
    loadAuthModule: async () => ({ verifyAccessToken: async () => null }),
    createPersistence: () => ({
      persistRoomState: async () => ({ ok: true }),
      startMatchRecord: async () => "match",
      setMatchPendingPrompt: async () => true,
      commitMatchCheckpoint: async () => ({ ok: true, sequence: 1 }),
      finishMatchRecord: async () => ({ ok: true }),
      acquireHostLease: async () => { leaseCalls.push("acquire"); return { ok: true, leaseGeneration: 1 }; },
      renewHostLease: async () => true,
      releaseHostLease: async () => { leaseCalls.push("release"); return true; },
      loadRecoverableMatches: async () => {
        await new Promise(resolve => setImmediate(resolve));
        recoveryLoaded = true;
        return [];
      },
      abortMatchRecovery: async () => ({ ok: true }),
    }),
    logger: { error() {} },
  });
  assert.equal(recoveryLoaded, true);
  assert.deepEqual(app.recovery, { loaded: 0, aborted: 0, skipped: 0 });
  await app.close();
  assert.deepEqual(leaseCalls, ["acquire", "release"]);
});

test("fails server startup when durable recovery state cannot be loaded", async () => {
  const persistentEnv = {
    ...env,
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SECRET_KEY: "sb_secret_test",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  };
  await assert.rejects(createMagicalAthleteServer({
    env: persistentEnv,
    WebSocketServerImpl: FakeWebSocketServer,
    loadAuthModule: async () => ({ verifyAccessToken: async () => null }),
    createPersistence: () => ({
      persistRoomState: async () => ({ ok: true }),
      startMatchRecord: async () => "match",
      setMatchPendingPrompt: async () => true,
      commitMatchCheckpoint: async () => ({ ok: true, sequence: 1 }),
      finishMatchRecord: async () => ({ ok: true }),
      loadRecoverableMatches: async () => { throw new Error("database unavailable"); },
      abortMatchRecovery: async () => ({ ok: true }),
    }),
    logger: { error() {} },
  }), /database unavailable/);
});


test("refuses to start a second host while another process owns an active match", async () => {
  const persistentEnv = {
    ...env,
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SECRET_KEY: "sb_secret_test",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  };
  await assert.rejects(createMagicalAthleteServer({
    env: persistentEnv,
    WebSocketServerImpl: FakeWebSocketServer,
    loadAuthModule: async () => ({ verifyAccessToken: async () => null }),
    createPersistence: () => ({
      persistRoomState: async () => ({ ok: true }),
      startMatchRecord: async () => "match",
      setMatchPendingPrompt: async () => true,
      commitMatchCheckpoint: async () => ({ ok: true, sequence: 1 }),
      finishMatchRecord: async () => ({ ok: true }),
      loadRecoverableMatches: async () => [{ matchId: "owned-by-other-host", status: "running" }],
      abortMatchRecovery: async () => ({ ok: true }),
      acquireMatchLease: async () => ({ ok: false, code: "LEASE_HELD" }),
      renewMatchLease: async () => true,
      releaseMatchLease: async () => true,
    }),
    logger: { error() {} },
  }), /leased by another host/);
});


test("refuses to start when the singleton host lease is already held", async () => {
  let recoveryLoaded = false;
  const persistentEnv = {
    ...env,
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SECRET_KEY: "sb_secret_test",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
  };
  await assert.rejects(createMagicalAthleteServer({
    env: persistentEnv,
    WebSocketServerImpl: FakeWebSocketServer,
    loadAuthModule: async () => ({ verifyAccessToken: async () => null }),
    createPersistence: () => ({
      persistRoomState: async () => ({ ok: true }),
      startMatchRecord: async () => "match",
      setMatchPendingPrompt: async () => true,
      commitMatchCheckpoint: async () => ({ ok: true, sequence: 1 }),
      finishMatchRecord: async () => ({ ok: true }),
      loadRecoverableMatches: async () => { recoveryLoaded = true; return []; },
      abortMatchRecovery: async () => ({ ok: true }),
      acquireHostLease: async () => ({ ok: false, code: "HOST_LEASE_HELD" }),
      renewHostLease: async () => true,
      releaseHostLease: async () => true,
    }),
    logger: { error() {} },
  }), /singleton host lease/);
  assert.equal(recoveryLoaded, false);
});
