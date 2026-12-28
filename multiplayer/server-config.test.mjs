import test from "node:test";
import assert from "node:assert/strict";
import { readServerConfig } from "./server-config.mjs";

const base = {
  NODE_ENV: "development",
  MAGICAL_ATHLETE_AUTH_MODULE: "file:///opt/game/auth-adapter.mjs",
  MAGICAL_ATHLETE_ALLOWED_ORIGINS: "http://localhost:5173",
};

test("loads safe local-development defaults", () => {
  const config = readServerConfig(base);
  assert.equal(config.port, 3000);
  assert.equal(config.webSocketPath, "/multiplayer");
  assert.deepEqual(config.allowedOrigins, ["http://localhost:5173"]);
  assert.equal(config.maxMessagesPerWindow, 60);
  assert.equal(config.rateLimitWindowMs, 10_000);
});

test("accepts exact HTTPS origins in production and deduplicates them", () => {
  const config = readServerConfig({
    ...base,
    NODE_ENV: "production",
    MAGICAL_ATHLETE_ALLOWED_ORIGINS: "https://game.example,https://game.example",
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_public",
    SUPABASE_SECRET_KEY: "sb_secret_server_only",
  });
  assert.deepEqual(config.allowedOrigins, ["https://game.example"]);
});

test("requires a server-side auth adapter", () => {
  assert.throws(() => readServerConfig({
    NODE_ENV: "development",
    MAGICAL_ATHLETE_ALLOWED_ORIGINS: "http://localhost:5173",
  }), /MAGICAL_ATHLETE_AUTH_MODULE/);
});

test("requires at least one explicit origin", () => {
  assert.throws(() => readServerConfig({
    ...base,
    MAGICAL_ATHLETE_ALLOWED_ORIGINS: "",
  }), /at least one exact browser origin/);
});

test("rejects wildcard origins", () => {
  assert.throws(() => readServerConfig({
    ...base,
    MAGICAL_ATHLETE_ALLOWED_ORIGINS: "*",
  }), /Wildcard/);
});

test("rejects insecure non-local production origins", () => {
  assert.throws(() => readServerConfig({
    ...base,
    NODE_ENV: "production",
    MAGICAL_ATHLETE_ALLOWED_ORIGINS: "http://game.example",
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_public",
    SUPABASE_SECRET_KEY: "sb_secret_server_only",
  }), /HTTPS/);
});

test("rejects origin paths and credentials", () => {
  assert.throws(() => readServerConfig({
    ...base,
    MAGICAL_ATHLETE_ALLOWED_ORIGINS: "https://game.example/app",
  }), /origin only/);
  assert.throws(() => readServerConfig({
    ...base,
    MAGICAL_ATHLETE_ALLOWED_ORIGINS: "https://user:pass@game.example",
  }), /origin only/);
});

test("rejects invalid ports and rate limits", () => {
  assert.throws(() => readServerConfig({ ...base, PORT: "0" }), /PORT/);
  assert.throws(() => readServerConfig({ ...base, MAGICAL_ATHLETE_MAX_MESSAGES: "-1" }), /MAGICAL_ATHLETE_MAX_MESSAGES/);
  assert.throws(() => readServerConfig({ ...base, MAGICAL_ATHLETE_RATE_WINDOW_MS: "50" }), /MAGICAL_ATHLETE_RATE_WINDOW_MS/);
});

test("enables persistence only when both server-side Supabase values are present", () => {
  const config = readServerConfig({
    ...base,
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_SECRET_KEY: "sb_secret_server_only",
    SUPABASE_PUBLISHABLE_KEY: "sb_publishable_public",
  });
  assert.equal(config.persistenceEnabled, true);
  assert.equal("SUPABASE_SECRET_KEY" in config, false);
  assert.equal(readServerConfig(base).persistenceEnabled, false);
});

test("rejects partial or insecure Supabase persistence configuration", () => {
  assert.throws(() => readServerConfig({
    ...base, SUPABASE_URL: "https://project.supabase.co", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_public",
  }), /must be configured together/);
  assert.throws(() => readServerConfig({
    ...base, SUPABASE_URL: "http://project.supabase.co", SUPABASE_SECRET_KEY: "secret", SUPABASE_PUBLISHABLE_KEY: "sb_publishable_public",
  }), /HTTPS/);
});


test("requires durable Supabase persistence and a publishable key in production", () => {
  assert.throws(() => readServerConfig({
    ...base,
    NODE_ENV: "production",
    MAGICAL_ATHLETE_ALLOWED_ORIGINS: "https://game.example",
  }), /Production mode requires durable Supabase persistence/);
  assert.throws(() => readServerConfig({
    ...base,
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_SECRET_KEY: "sb_secret_server_only",
  }), /SUPABASE_PUBLISHABLE_KEY/);
  assert.throws(() => readServerConfig({
    ...base,
    SUPABASE_URL: "https://project.supabase.co",
    SUPABASE_SECRET_KEY: "sb_secret_server_only",
    SUPABASE_PUBLISHABLE_KEY: "sb_secret_not_publishable",
  }), /SUPABASE_PUBLISHABLE_KEY/);
});
