import { createHash } from "node:crypto";

const RPC = Object.freeze({
  room: "persist_room_state",
  createMatch: "create_match_record",
  prompt: "set_match_pending_prompt",
  checkpoint: "commit_match_checkpoint",
  startMatch: "start_match_record_atomic",
  finishMatch: "finish_match_record_atomic",
  recoverable: "load_recoverable_matches",
  abortRecovery: "abort_unrecoverable_match",
  acquireLease: "acquire_match_lease",
  renewLease: "renew_match_lease",
  releaseLease: "release_match_lease",
  acquireHostLease: "acquire_host_lease",
  renewHostLease: "renew_host_lease",
  releaseHostLease: "release_host_lease",
});

function positiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(name + " must be a positive safe integer.");
  return value;
}

function leaseOwnerValue(value) {
  const owner = required(value, "leaseOwner");
  if (owner.length > 128) throw new TypeError("leaseOwner must be at most 128 characters.");
  return owner;
}

function leaseTtl(value) {
  if (!Number.isSafeInteger(value) || value < 10 || value > 120) {
    throw new TypeError("ttlSeconds must be between 10 and 120.");
  }
  return value;
}

function required(value, name) {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError(name + " must be a non-empty string.");
  }
  return value.trim();
}

function canonicalAction(action) {
  if (!action || typeof action !== "object" || Array.isArray(action)) {
    throw new TypeError("action must be an object.");
  }
  if (!Number.isSafeInteger(action.version) || action.version < 1 ||
      (typeof action.value !== "string" && typeof action.value !== "boolean" &&
       !(typeof action.value === "number" && Number.isFinite(action.value)))) {
    throw new TypeError("action version or value is invalid.");
  }
  return {
    version: action.version,
    actionId: required(action.actionId, "action.actionId"),
    type: required(action.type, "action.type"),
    playerId: required(action.playerId, "action.playerId"),
    turnId: required(action.turnId, "action.turnId"),
    value: action.value,
  };
}

export function hashPlayerAction(action) {
  return createHash("sha256").update(JSON.stringify(canonicalAction(action))).digest("hex");
}

export function createSupabasePersistence({
  projectUrl,
  serviceRoleKey,
  fetchImpl = globalThis.fetch,
}) {
  const base = required(projectUrl, "projectUrl").replace(/\/+$/, "");
  const key = required(serviceRoleKey, "serviceRoleKey");
  if (!/^https:\/\//i.test(base)) throw new TypeError("projectUrl must use HTTPS.");
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function.");

  async function rpc(name, args) {
    const headers = {
      apikey: key,
      "content-type": "application/json",
      accept: "application/json",
    };
    // Modern sb_secret keys are opaque API keys, not JWTs. Legacy
    // service_role keys are JWTs and also need the Authorization header.
    if (!key.startsWith("sb_secret_")) headers.authorization = "Bearer " + key;
    const response = await fetchImpl(base + "/rest/v1/rpc/" + name, {
      method: "POST",
      headers,
      body: JSON.stringify(args),
      redirect: "error",
      cache: "no-store",
    });
    const raw = await response.text();
    let data = null;
    if (raw) {
      try { data = JSON.parse(raw); } catch { data = raw; }
    }
    if (!response.ok) {
      const error = new Error(
        data && typeof data === "object" && typeof data.message === "string"
          ? data.message
          : "Supabase RPC " + name + " failed with HTTP " + response.status + "."
      );
      error.name = "SupabasePersistenceError";
      error.status = response.status;
      error.code = data && typeof data === "object" ? data.code ?? null : null;
      throw error;
    }
    return data;
  }

  async function upsertPlayerProfile(userId, displayName) {
    const id = required(userId, "userId");
    const name = required(displayName, "displayName").slice(0, 24);
    const headers = {
      apikey: key,
      "content-type": "application/json",
      accept: "application/json",
      prefer: "resolution=merge-duplicates,return=minimal",
    };
    if (!key.startsWith("sb_secret_")) headers.authorization = "Bearer " + key;
    const response = await fetchImpl(base + "/rest/v1/player_profiles?on_conflict=user_id", {
      method: "POST",
      headers,
      body: JSON.stringify({ user_id: id, display_name: name }),
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok) {
      const error = new Error("Supabase player profile upsert failed with HTTP " + response.status + ".");
      error.name = "SupabasePersistenceError";
      error.status = response.status;
      throw error;
    }
    return true;
  }

  function roomArgs(room, status = room?.status) {
    if (!room || typeof room !== "object") throw new TypeError("room is required.");
    const members = Array.isArray(room.players) ? room.players.map(player => ({
      user_id: player.playerId,
      display_name: player.displayName,
      seat: player.seat,
      ready: !!player.ready,
      connected: !!player.connected,
      disconnected_at: player.disconnectedAt == null
        ? null : new Date(player.disconnectedAt).toISOString(),
      reconnect_expires_at: player.reconnectExpiresAt == null
        ? null : new Date(player.reconnectExpiresAt).toISOString(),
      joined_at: player.joinedAt == null ? null : new Date(player.joinedAt).toISOString(),
    })) : [];
    return {
      p_room_id: room.roomId,
      p_room_code: room.code,
      p_host_user_id: room.hostPlayerId,
      p_status: status,
      p_room_state: room,
      p_state_version: Number.isSafeInteger(room.stateVersion) && room.stateVersion > 0
        ? room.stateVersion : 1,
      p_members: members,
    };
  }

  return Object.freeze({
    upsertPlayerProfile,

    persistRoomState(room) {
      return rpc(RPC.room, roomArgs(room));
    },

    startMatchRecord(room, engineStateVersion = 1, leaseOwner) {
      if (!Number.isSafeInteger(engineStateVersion) || engineStateVersion < 1) {
        throw new TypeError("engineStateVersion must be a positive safe integer.");
      }
      const args = roomArgs(room, "playing");
      if (args.p_state_version < 2) {
        throw new TypeError("A started room must have a state version of at least 2.");
      }
      return rpc(RPC.startMatch, {
        p_room_id: args.p_room_id,
        p_room_code: args.p_room_code,
        p_host_user_id: args.p_host_user_id,
        p_room_state: args.p_room_state,
        p_state_version: args.p_state_version,
        p_members: args.p_members,
        p_engine_state_version: engineStateVersion,
        p_lease_owner: leaseOwnerValue(leaseOwner),
      });
    },

    finishMatchRecord({ matchId, room, standings, leaseOwner, leaseGeneration }) {
      if (!room || room.status !== "finished" || !Number.isSafeInteger(room.stateVersion)) {
        throw new TypeError("A finished room with a valid state version is required.");
      }
      return rpc(RPC.finishMatch, {
        p_match_id: required(matchId, "matchId"),
        p_room_state: room,
        p_state_version: room.stateVersion,
        p_standings: standings,
        p_lease_owner: leaseOwnerValue(leaseOwner),
        p_lease_generation: positiveInteger(leaseGeneration, "leaseGeneration"),
      });
    },

    createMatchRecord(roomId, engineStateVersion = 1) {
      if (!Number.isSafeInteger(engineStateVersion) || engineStateVersion < 1) {
        throw new TypeError("engineStateVersion must be a positive safe integer.");
      }
      return rpc(RPC.createMatch, {
        p_room_id: required(roomId, "roomId"),
        p_engine_state_version: engineStateVersion,
      });
    },

    setMatchPendingPrompt(matchId, prompt, leaseOwner, leaseGeneration) {
      return rpc(RPC.prompt, {
        p_match_id: required(matchId, "matchId"),
        p_pending_prompt: prompt ?? null,
        p_lease_owner: leaseOwnerValue(leaseOwner),
        p_lease_generation: positiveInteger(leaseGeneration, "leaseGeneration"),
      });
    },

    loadRecoverableMatches() {
      return rpc(RPC.recoverable, {});
    },

    abortMatchRecovery(matchId, reason, leaseOwner, leaseGeneration) {
      return rpc(RPC.abortRecovery, {
        p_match_id: required(matchId, "matchId"),
        p_reason: required(reason, "reason").slice(0, 160),
        p_lease_owner: leaseOwnerValue(leaseOwner),
        p_lease_generation: positiveInteger(leaseGeneration, "leaseGeneration"),
      });
    },

    acquireHostLease(leaseOwner, ttlSeconds = 30) {
      return rpc(RPC.acquireHostLease, {
        p_lease_owner: leaseOwnerValue(leaseOwner),
        p_ttl_seconds: leaseTtl(ttlSeconds),
      });
    },

    renewHostLease(leaseOwner, leaseGeneration, ttlSeconds = 30) {
      return rpc(RPC.renewHostLease, {
        p_lease_owner: leaseOwnerValue(leaseOwner),
        p_lease_generation: positiveInteger(leaseGeneration, "leaseGeneration"),
        p_ttl_seconds: leaseTtl(ttlSeconds),
      });
    },

    releaseHostLease(leaseOwner, leaseGeneration) {
      return rpc(RPC.releaseHostLease, {
        p_lease_owner: leaseOwnerValue(leaseOwner),
        p_lease_generation: positiveInteger(leaseGeneration, "leaseGeneration"),
      });
    },

    acquireMatchLease(matchId, leaseOwner, ttlSeconds = 30) {
      return rpc(RPC.acquireLease, {
        p_match_id: required(matchId, "matchId"),
        p_lease_owner: leaseOwnerValue(leaseOwner),
        p_ttl_seconds: leaseTtl(ttlSeconds),
      });
    },

    renewMatchLease(matchId, leaseOwner, leaseGeneration, ttlSeconds = 30) {
      return rpc(RPC.renewLease, {
        p_match_id: required(matchId, "matchId"),
        p_lease_owner: leaseOwnerValue(leaseOwner),
        p_lease_generation: positiveInteger(leaseGeneration, "leaseGeneration"),
        p_ttl_seconds: leaseTtl(ttlSeconds),
      });
    },

    releaseMatchLease(matchId, leaseOwner, leaseGeneration) {
      return rpc(RPC.releaseLease, {
        p_match_id: required(matchId, "matchId"),
        p_lease_owner: leaseOwnerValue(leaseOwner),
        p_lease_generation: positiveInteger(leaseGeneration, "leaseGeneration"),
      });
    },

    commitMatchCheckpoint({
      matchId,
      expectedSequence,
      event,
      engineSnapshot,
      pendingPrompt = null,
      action = null,
      actionOutcome = null,
      leaseOwner,
      leaseGeneration,
    }) {
      if (!Number.isSafeInteger(expectedSequence) || expectedSequence < 0) {
        throw new TypeError("expectedSequence must be a non-negative safe integer.");
      }
      if (!event || typeof event !== "object" || typeof event.type !== "string" ||
          !event.type.trim() || event.type.length > 64) {
        throw new TypeError("event with a valid type is required.");
      }
      if (!engineSnapshot || typeof engineSnapshot !== "object" || Array.isArray(engineSnapshot)) {
        throw new TypeError("engineSnapshot must be an object.");
      }
      const receipt = action ? canonicalAction(action) : null;
      return rpc(RPC.checkpoint, {
        p_match_id: required(matchId, "matchId"),
        p_expected_sequence: expectedSequence,
        p_event_type: event.type,
        p_event_data: event.data ?? {},
        p_engine_snapshot: engineSnapshot,
        p_pending_prompt: pendingPrompt,
        p_action_id: receipt?.actionId ?? null,
        p_action_user_id: receipt?.playerId ?? null,
        p_request_hash: receipt ? hashPlayerAction(receipt) : null,
        p_action_outcome: receipt ? (actionOutcome ?? { accepted: true }) : null,
        p_action_payload: receipt,
        p_lease_owner: leaseOwnerValue(leaseOwner),
        p_lease_generation: positiveInteger(leaseGeneration, "leaseGeneration"),
      });
    },
  });
}
