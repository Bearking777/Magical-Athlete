import test from "node:test";
import assert from "node:assert/strict";
import { createSupabasePersistence, hashPlayerAction } from "./supabase-persistence.mjs";

const action = {
  version: 1,
  actionId: "action-001",
  type: "draft.pick",
  playerId: "8c61c7f0-7a58-4a9d-a2c4-cd50cbe2f1a0",
  turnId: "prompt-1",
  value: "banana",
};
const response = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => body === null ? "" : JSON.stringify(body),
});

test("requires HTTPS and a server credential", () => {
  assert.throws(() => createSupabasePersistence({
    projectUrl: "http://localhost", serviceRoleKey: "secret",
  }), /HTTPS/);
  assert.throws(() => createSupabasePersistence({
    projectUrl: "https://example.supabase.co", serviceRoleKey: " ",
  }), /serviceRoleKey/);
});

test("hashes only canonical action fields", () => {
  const hash = hashPlayerAction(action);
  assert.equal(hashPlayerAction({ ...action, ignored: "untrusted" }), hash);
  assert.notEqual(hashPlayerAction({ ...action, value: "coach" }), hash);
  assert.match(hash, /^[a-f0-9]{64}$/);
});

test("commits checkpoint through server-only RPC with action receipt", async () => {
  const calls = [];
  const persistence = createSupabasePersistence({
    projectUrl: "https://example.supabase.co/",
    serviceRoleKey: "server-only-test-secret",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return response(200, { ok: true, sequence: 7 });
    },
  });
  const result = await persistence.commitMatchCheckpoint({
    matchId: "bfaef0b4-3e8b-4dd9-8f4c-9bda8b24e47a",
    expectedSequence: 6,
    event: { type: "draftPick", data: { player: 0, pick: "banana" } },
    engineSnapshot: { version: 1 },
    action,
    leaseOwner: "host-1",
    leaseGeneration: 2,
  });
  assert.deepEqual(result, { ok: true, sequence: 7 });
  assert.equal(calls[0].url, "https://example.supabase.co/rest/v1/rpc/commit_match_checkpoint");
  assert.equal(calls[0].init.headers.apikey, "server-only-test-secret");
  assert.equal(calls[0].init.headers.authorization, "Bearer server-only-test-secret");
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.p_expected_sequence, 6);
  assert.equal(body.p_lease_owner, "host-1");
  assert.equal(body.p_lease_generation, 2);
  assert.equal(body.p_action_id, action.actionId);
  assert.deepEqual(body.p_action_payload, action);
  assert.equal(body.p_request_hash, hashPlayerAction(action));
});

test("sends modern secret keys only as API keys, not as bearer JWTs", async () => {
  let headers;
  const persistence = createSupabasePersistence({
    projectUrl: "https://example.supabase.co",
    serviceRoleKey: "sb_secret_test-key",
    fetchImpl: async (_url, init) => {
      headers = init.headers;
      return response(200, true);
    },
  });
  await persistence.setMatchPendingPrompt("match-id", null, "host-1", 1);
  assert.equal(headers.apikey, "sb_secret_test-key");
  assert.equal("authorization" in headers, false);
});

test("maps room membership into the private persistence RPC", async () => {
  let body;
  const persistence = createSupabasePersistence({
    projectUrl: "https://example.supabase.co",
    serviceRoleKey: "secret",
    fetchImpl: async (_url, init) => {
      body = JSON.parse(init.body);
      return response(200, { ok: true, member_count: 1 });
    },
  });
  await persistence.persistRoomState({
    roomId: "bfaef0b4-3e8b-4dd9-8f4c-9bda8b24e47a",
    code: "ABC234",
    hostPlayerId: "8c61c7f0-7a58-4a9d-a2c4-cd50cbe2f1a0",
    status: "waiting",
    players: [{
      playerId: "8c61c7f0-7a58-4a9d-a2c4-cd50cbe2f1a0",
      displayName: "Player", seat: 0, ready: true, connected: true,
      joinedAt: 1760000000000,
    }],
  });
  assert.equal(body.p_members.length, 1);
  assert.equal(body.p_members[0].seat, 0);
  assert.equal(body.p_state_version, 1);
});

test("surfaces RPC errors without exposing configured credentials", async () => {
  const persistence = createSupabasePersistence({
    projectUrl: "https://example.supabase.co",
    serviceRoleKey: "do-not-leak-this",
    fetchImpl: async () => response(409, { message: "sequence conflict", code: "23505" }),
  });
  await assert.rejects(
    persistence.commitMatchCheckpoint({
      matchId: "match", expectedSequence: 0,
      event: { type: "draftReveal", data: {} }, engineSnapshot: { version: 1 },
      leaseOwner: "host-1", leaseGeneration: 1,
    }),
    error => error.name === "SupabasePersistenceError" &&
      error.status === 409 && error.code === "23505" &&
      !error.message.includes("do-not-leak-this")
  );
});

test("rejects malformed payloads before network access", async () => {
  let called = false;
  const persistence = createSupabasePersistence({
    projectUrl: "https://example.supabase.co", serviceRoleKey: "secret",
    fetchImpl: async () => { called = true; return response(200, {}); },
  });
  assert.throws(() => persistence.commitMatchCheckpoint({
    matchId: "match", expectedSequence: 0, event: null, engineSnapshot: {},
  }), /event with a valid type/);
  assert.equal(called, false);
});
test("creates a match atomically with its playing room state", async () => {
  let request;
  const persistence = createSupabasePersistence({
    projectUrl: "https://example.supabase.co",
    serviceRoleKey: "sb_secret_test",
    fetchImpl: async (url, init) => {
      request = { url, body: JSON.parse(init.body) };
      return response(200, "bfaef0b4-3e8b-4dd9-8f4c-9bda8b24e47a");
    },
  });
  const room = {
    roomId: "bfaef0b4-3e8b-4dd9-8f4c-9bda8b24e47a",
    code: "K7M4Q9",
    hostPlayerId: action.playerId,
    status: "playing",
    stateVersion: 2,
    players: [{ playerId: action.playerId, displayName: "Player", seat: 0,
      ready: true, connected: true, disconnectedAt: null, reconnectExpiresAt: null }],
  };
  const matchId = await persistence.startMatchRecord(room, 1, "host-1");
  assert.equal(matchId, "bfaef0b4-3e8b-4dd9-8f4c-9bda8b24e47a");
  assert.match(request.url, /start_match_record_atomic$/);
  assert.equal(request.body.p_status, undefined);
  assert.equal(request.body.p_state_version, 2);
  assert.equal(request.body.p_engine_state_version, 1);
  assert.equal(request.body.p_lease_owner, "host-1");
});

test("finishes a match and persists player standings through the atomic lifecycle RPC", async () => {
  let request;
  const persistence = createSupabasePersistence({
    projectUrl: "https://example.supabase.co",
    serviceRoleKey: "sb_secret_test",
    fetchImpl: async (url, init) => {
      request = { url, body: JSON.parse(init.body) };
      return response(200, { ok: true, result_count: 1 });
    },
  });
  const standings = [{ player: 0, name: "Hunter", score: 12 }];
  await persistence.finishMatchRecord({
    matchId: "bfaef0b4-3e8b-4dd9-8f4c-9bda8b24e47a",
    room: { status: "finished", stateVersion: 5, finishedAt: 1760000000000 },
    standings,
    leaseOwner: "host-1",
    leaseGeneration: 3,
  });
  assert.match(request.url, /finish_match_record_atomic$/);
  assert.equal(request.body.p_state_version, 5);
  assert.deepEqual(request.body.p_standings, standings);
  assert.equal(request.body.p_lease_owner, "host-1");
  assert.equal(request.body.p_lease_generation, 3);
});


test("loads server-only recoverable match state through the recovery RPC", async () => {
  let request;
  const payload = [{ matchId: "match-1", sequence: 9, historyComplete: true }];
  const persistence = createSupabasePersistence({
    projectUrl: "https://example.supabase.co",
    serviceRoleKey: "sb_secret_test",
    fetchImpl: async (url, init) => {
      request = { url, body: JSON.parse(init.body), headers: init.headers };
      return response(200, payload);
    },
  });
  const result = await persistence.loadRecoverableMatches();
  assert.deepEqual(result, payload);
  assert.match(request.url, /load_recoverable_matches$/);
  assert.deepEqual(request.body, {});
  assert.equal(request.headers.apikey, "sb_secret_test");
  assert.equal("authorization" in request.headers, false);
});


test("aborts unrecoverable matches through the server-only lifecycle RPC", async () => {
  let request;
  const persistence = createSupabasePersistence({
    projectUrl: "https://example.supabase.co",
    serviceRoleKey: "sb_secret_test",
    fetchImpl: async (url, init) => {
      request = { url, body: JSON.parse(init.body), headers: init.headers };
      return response(200, { ok: true, match_id: "match-1" });
    },
  });
  const result = await persistence.abortMatchRecovery("match-1", "unresolved-player-prompt", "host-1", 4);
  assert.deepEqual(result, { ok: true, match_id: "match-1" });
  assert.match(request.url, /abort_unrecoverable_match$/);
  assert.deepEqual(request.body, { p_match_id: "match-1", p_reason: "unresolved-player-prompt", p_lease_owner: "host-1", p_lease_generation: 4 });
  assert.equal(request.headers.apikey, "sb_secret_test");
  assert.equal("authorization" in request.headers, false);
});


test("upserts authenticated player profiles with server-only credentials", async () => {
  let request;
  const persistence = createSupabasePersistence({
    projectUrl: "https://example.supabase.co",
    serviceRoleKey: "sb_secret_server_key",
    fetchImpl: async (url, init) => {
      request = { url, init };
      return response(204, null);
    },
  });
  assert.equal(await persistence.upsertPlayerProfile(
    "8c61c7f0-7a58-4a9d-a2c4-cd50cbe2f1a0",
    "  Magical Athlete Player With Long Name  "
  ), true);
  assert.match(request.url, /player_profiles\?on_conflict=user_id$/);
  assert.equal(request.init.method, "POST");
  assert.equal(request.init.headers.apikey, "sb_secret_server_key");
  assert.equal("authorization" in request.init.headers, false);
  assert.equal(request.init.headers.prefer, "resolution=merge-duplicates,return=minimal");
  assert.deepEqual(JSON.parse(request.init.body), {
    user_id: "8c61c7f0-7a58-4a9d-a2c4-cd50cbe2f1a0",
    display_name: "Magical Athlete Player W",
  });
});


test("acquires, renews, and releases fenced match leases", async () => {
  const calls = [];
  const persistence = createSupabasePersistence({
    projectUrl: "https://example.supabase.co",
    serviceRoleKey: "sb_secret_test",
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith("/acquire_match_lease")) {
        return response(200, { ok: true, leaseGeneration: 7 });
      }
      return response(200, true);
    },
  });
  const acquired = await persistence.acquireMatchLease("match-1", "host-1", 30);
  assert.deepEqual(acquired, { ok: true, leaseGeneration: 7 });
  assert.equal(await persistence.renewMatchLease("match-1", "host-1", 7, 30), true);
  assert.equal(await persistence.releaseMatchLease("match-1", "host-1", 7), true);
  assert.deepEqual(calls.map(call => call.url.split("/").at(-1)), [
    "acquire_match_lease", "renew_match_lease", "release_match_lease",
  ]);
  assert.deepEqual(calls[1].body, {
    p_match_id: "match-1", p_lease_owner: "host-1", p_lease_generation: 7, p_ttl_seconds: 30,
  });
});


test("acquires, renews, and releases the singleton host lease", async () => {
  const calls = [];
  const persistence = createSupabasePersistence({
    projectUrl: "https://example.supabase.co",
    serviceRoleKey: "sb_secret_test",
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith("/acquire_host_lease")) {
        return response(200, { ok: true, leaseGeneration: 12 });
      }
      return response(200, true);
    },
  });
  const acquired = await persistence.acquireHostLease("host-instance-1", 30);
  assert.deepEqual(acquired, { ok: true, leaseGeneration: 12 });
  assert.equal(await persistence.renewHostLease("host-instance-1", 12, 30), true);
  assert.equal(await persistence.releaseHostLease("host-instance-1", 12), true);
  assert.deepEqual(calls.map(call => call.url.split("/").at(-1)), [
    "acquire_host_lease", "renew_host_lease", "release_host_lease",
  ]);
  assert.deepEqual(calls[1].body, {
    p_lease_owner: "host-instance-1", p_lease_generation: 12, p_ttl_seconds: 30,
  });
});
