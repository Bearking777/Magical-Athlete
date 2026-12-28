import test from "node:test";
import assert from "node:assert/strict";
import { createSupabaseAuthAdapter } from "./supabase-auth-adapter.mjs";

const base = {
  url: "https://project-ref.supabase.co",
  publishableKey: "sb_publishable_test_key",
};

function response(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

test("verifies a bearer token through Supabase Auth and returns a stable identity", async () => {
  let request;
  const adapter = createSupabaseAuthAdapter({
    ...base,
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return response(200, {
        id: "user-123",
        email: "player@example.com",
        user_metadata: { display_name: "Player One" },
      });
    },
  });

  assert.deepEqual(await adapter.verifyAccessToken("a".repeat(32)), {
    id: "user-123",
    displayName: "Player One",
  });
  assert.equal(request.url, "https://project-ref.supabase.co/auth/v1/user");
  assert.equal(request.options.headers.apikey, base.publishableKey);
  assert.equal(request.options.headers.authorization, `Bearer ${"a".repeat(32)}`);
  assert.equal(request.options.method, "GET");
});

test("rejects invalid tokens without making a network request", async () => {
  let called = false;
  const adapter = createSupabaseAuthAdapter({
    ...base,
    fetchImpl: async () => { called = true; return response(200, { id: "user" }); },
  });
  assert.equal(await adapter.verifyAccessToken("short"), null);
  assert.equal(await adapter.verifyAccessToken(null), null);
  assert.equal(called, false);
});

test("returns null when Supabase Auth rejects the token", async () => {
  const adapter = createSupabaseAuthAdapter({
    ...base,
    fetchImpl: async () => response(401, { message: "invalid" }),
  });
  assert.equal(await adapter.verifyAccessToken("a".repeat(32)), null);
});

test("fails closed when Auth returns no stable user ID", async () => {
  const adapter = createSupabaseAuthAdapter({
    ...base,
    fetchImpl: async () => response(200, { email: "missing-id@example.com" }),
  });
  assert.equal(await adapter.verifyAccessToken("a".repeat(32)), null);
});

test("uses a cosmetic fallback name and strips control characters", async () => {
  const adapter = createSupabaseAuthAdapter({
    ...base,
    fetchImpl: async () => response(200, {
      id: "user-456",
      email: "guest@example.com",
      user_metadata: { display_name: "  Guest\nPlayer  " },
    }),
  });
  assert.deepEqual(await adapter.verifyAccessToken("b".repeat(32)), {
    id: "user-456",
    displayName: "GuestPlayer",
  });
});

test("does not accept insecure or malformed project URLs", () => {
  assert.throws(() => createSupabaseAuthAdapter({
    ...base, url: "http://project.example",
  }), /HTTPS/);
  assert.throws(() => createSupabaseAuthAdapter({
    ...base, url: "https://project.example/path",
  }), /project origin/);
  assert.throws(() => createSupabaseAuthAdapter({
    ...base, url: "not-a-url",
  }), /valid absolute URL/);
});

test("allows loopback HTTP for local Supabase development", () => {
  assert.doesNotThrow(() => createSupabaseAuthAdapter({
    ...base, url: "http://127.0.0.1:54321",
  }));
});

test("requires a publishable key and a safe timeout", () => {
  assert.throws(() => createSupabaseAuthAdapter({
    ...base, publishableKey: "",
  }), /SUPABASE_PUBLISHABLE_KEY/);
  assert.throws(() => createSupabaseAuthAdapter({
    ...base, timeoutMs: 100,
  }), /timeoutMs/);
});

test("does not expose Supabase error response bodies", async () => {
  const adapter = createSupabaseAuthAdapter({
    ...base,
    fetchImpl: async () => response(503, { secret: "must-not-leak" }),
  });
  await assert.rejects(
    adapter.verifyAccessToken("c".repeat(32)),
    error => error.message.includes("503") && !error.message.includes("must-not-leak"),
  );
});
