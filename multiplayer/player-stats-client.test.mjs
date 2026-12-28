import test from "node:test";
import assert from "node:assert/strict";
import { createPlayerStatsClient } from "./player-stats-client.mjs";

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test("loads an authenticated leaderboard with publishable credentials and stable tie ranks", async () => {
  const requests = [];
  const client = createPlayerStatsClient({
    supabaseUrl: "https://example.supabase.co/",
    publishableKey: "sb_publishable_public",
    getAccessToken: async () => "user-access-token",
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return response([
        { display_name: "Alice", matches_played: 5, wins: 3, total_points: 24, average_rank: "1.4" },
        { display_name: "Bob", matches_played: 5, wins: 3, total_points: 24, average_rank: "1.6" },
        { display_name: "Chili", matches_played: 4, wins: 2, total_points: 17, average_rank: "2.0" },
      ]);
    },
  });
  const rows = await client.getLeaderboard();
  assert.deepEqual(rows.map(row => row.rank), [1, 1, 3]);
  assert.equal(rows[0].displayName, "Alice");
  assert.match(requests[0].url, /leaderboard_entries\?/);
  assert.match(requests[0].url, /limit=100$/);
  assert.equal(requests[0].init.headers.apikey, "sb_publishable_public");
  assert.equal(requests[0].init.headers.Authorization, "Bearer user-access-token");
  assert.equal(requests[0].init.headers.authorization, undefined);
});

test("loads only the signed-in player's aggregate statistics", async () => {
  let request;
  const client = createPlayerStatsClient({
    supabaseUrl: "https://example.supabase.co",
    publishableKey: "sb_publishable_public",
    getAccessToken: async () => "user-access-token",
    fetchImpl: async (url, init) => {
      request = { url, init };
      return response([{ matches_played: 8, wins: 4, total_points: 29, average_rank: "1.75" }]);
    },
  });
  assert.deepEqual(await client.getMyStats(), {
    matchesPlayed: 8, wins: 4, totalPoints: 29, averageRank: 1.75,
  });
  assert.match(request.url, /rpc\/get_my_player_stats$/);
  assert.equal(request.init.method, "POST");
  assert.equal(request.init.body, "{}");
});

test("rejects missing auth, unsafe keys, malformed rows, and failed requests", async () => {
  const client = createPlayerStatsClient({
    supabaseUrl: "https://example.supabase.co",
    publishableKey: "sb_publishable_public",
    getAccessToken: async () => null,
    fetchImpl: async () => response([]),
  });
  await assert.rejects(client.getLeaderboard(), /Sign in/);
  const malformed = createPlayerStatsClient({
    supabaseUrl: "https://example.supabase.co",
    publishableKey: "sb_publishable_public",
    getAccessToken: async () => "token",
    fetchImpl: async () => response([{ display_name: "Bad", wins: -1 }]),
  });
  await assert.rejects(malformed.getLeaderboard(), /invalid row/);
  const unavailable = createPlayerStatsClient({
    supabaseUrl: "https://example.supabase.co",
    publishableKey: "sb_publishable_public",
    getAccessToken: async () => "token",
    fetchImpl: async () => response({}, 503),
  });
  await assert.rejects(unavailable.getMyStats(), /failed \(503\)/);
  assert.throws(() => createPlayerStatsClient({
    supabaseUrl: "https://example.supabase.co",
    publishableKey: "sb_secret_do_not_use",
    getAccessToken: async () => "token",
  }), /publishable key/);
  assert.throws(() => createPlayerStatsClient({
    supabaseUrl: "http://example.supabase.co",
    publishableKey: "public",
    getAccessToken: async () => "token",
  }), /HTTPS/);
});
