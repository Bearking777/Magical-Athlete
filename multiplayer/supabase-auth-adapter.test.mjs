import test from "node:test";
import assert from "node:assert/strict";
import { createSupabaseAuthAdapter } from "./supabase-auth-adapter.mjs";

const config = {
  url: "https://project-ref.supabase.co",
  publishableKey: "sb_publishable_test_key",
};

test("verifies tokens through Supabase Auth and returns stable cosmetic identity", async () => {
  let request;
  const adapter = createSupabaseAuthAdapter({
    ...config,
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return {
        ok: true,
        json: async () => ({
          id: "user-123",
          email: "player@example.com",
          user_metadata: { display_name: "Player One", is_admin: true },
        }),
      };
    },
  });
  const identity = await adapter.verifyAccessToken("a-valid-token-that-is-long-enough");
  assert.equal(identity.id, "user-123");
  assert.equal(identity.displayName, "Player One");
  assert.equal(request.url, "https://project-ref.supabase.co/auth/v1/user");
  assert.equal(request.options.headers.apikey, config.publishableKey);
  assert.equal(request.options.headers.authorization, "Bearer a-valid-token-that-is-long-enough");
  assert.equal("is_admin" in identity, false);
});

test("rejects invalid tokens without making a network request", async () => {
  let called = false;
  const adapter = createSupabaseAuthAdapter({
    ...config,
    fetchImpl: async () => { called = true; throw new Error("should not be called"); },
  });
  assert.equal(await adapter.verifyAccessToken("short"), null);
  assert.equal(called, false);
});

test("returns null when Supabase Auth rejects or returns malformed user data", async () => {
  const rejected = createSupabaseAuthAdapter({
    ...config,
    fetchImpl: async () => ({ ok: false, status: 401 }),
  });
  assert.equal(await rejected.verifyAccessToken("a-valid-token-that-is-long-enough"), null);

  const malformed = createSupabaseAuthAdapter({
    ...config,
    fetchImpl: async () => ({ ok: true, json: async () => ({ id: 42 }) }),
  });
  assert.equal(await malformed.verifyAccessToken("a-valid-token-that-is-long-enough"), null);
});

test("validates project URL and publishable key configuration", () => {
  assert.throws(() => createSupabaseAuthAdapter({ ...config, url: "http://remote.example" }), /HTTPS/);
  assert.throws(() => createSupabaseAuthAdapter({ ...config, url: "https://user:pass@project.example" }), /credentials/);
  assert.throws(() => createSupabaseAuthAdapter({ ...config, publishableKey: "" }), /PUBLISHABLE_KEY/);
  assert.doesNotThrow(() => createSupabaseAuthAdapter({
    ...config, url: "http://localhost:54321",
  }));
});

test("uses a safe display-name fallback and truncates long names", async () => {
  const adapter = createSupabaseAuthAdapter({
    ...config,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ id: "user-456", user_metadata: { display_name: "x".repeat(40) } }),
    }),
  });
  assert.equal((await adapter.verifyAccessToken("a-valid-token-that-is-long-enough")).displayName, "x".repeat(24));
});
