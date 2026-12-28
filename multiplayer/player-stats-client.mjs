const MAX_LEADERBOARD_SIZE = 100;

function isSafeCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validateLeaderboardRow(row) {
  if (!row || typeof row.display_name !== "string" || !row.display_name.trim() ||
      !isSafeCount(row.matches_played) || !isSafeCount(row.wins) ||
      !isSafeCount(row.total_points) || !Number.isFinite(Number(row.average_rank)) ||
      Number(row.average_rank) < 0 || Number(row.average_rank) > 4 ||
      row.wins > row.matches_played) {
    throw new TypeError("Leaderboard response contains an invalid row.");
  }
  return {
    displayName: row.display_name,
    matchesPlayed: row.matches_played,
    wins: row.wins,
    totalPoints: row.total_points,
    averageRank: Number(row.average_rank),
  };
}

function rankRows(rows) {
  let previous = null;
  let rank = 0;
  return rows.map((row, index) => {
    const key = [row.wins, row.totalPoints, row.matchesPlayed].join(":");
    if (key !== previous) rank = index + 1;
    previous = key;
    return { rank, ...row };
  });
}

/** Browser-side, publishable-key-only access to the authenticated stats API. */
export function createPlayerStatsClient({
  supabaseUrl,
  publishableKey,
  getAccessToken,
  fetchImpl = globalThis.fetch,
}) {
  if (typeof supabaseUrl !== "string" || !/^https:\/\//.test(supabaseUrl)) {
    throw new TypeError("An HTTPS Supabase project URL is required.");
  }
  if (typeof publishableKey !== "string" || !publishableKey.trim() || publishableKey.startsWith("sb_secret_")) {
    throw new TypeError("A Supabase publishable key is required.");
  }
  if (typeof getAccessToken !== "function") {
    throw new TypeError("getAccessToken must be a function.");
  }
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function.");

  const baseUrl = supabaseUrl.replace(/\/+$/, "");

  async function request(path, init = {}) {
    const token = await getAccessToken();
    if (typeof token !== "string" || !token.trim()) {
      throw new Error("Sign in before loading player statistics.");
    }
    const response = await fetchImpl(`${baseUrl}/rest/v1/${path}`, {
      cache: "no-store",
      redirect: "error",
      ...init,
      headers: {
        apikey: publishableKey,
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        ...(init.headers || {}),
      },
    });
    if (!response || response.ok !== true) {
      throw new Error(`Player statistics request failed (${response?.status ?? "network"}).`);
    }
    return response.json();
  }

  return Object.freeze({
    async getLeaderboard() {
      const rows = await request(
        "leaderboard_entries?select=display_name,matches_played,wins,total_points,average_rank" +
        "&order=wins.desc,total_points.desc,matches_played.desc,display_name.asc&limit=100"
      );
      if (!Array.isArray(rows) || rows.length > MAX_LEADERBOARD_SIZE) {
        throw new TypeError("Leaderboard response is malformed.");
      }
      return rankRows(rows.map(validateLeaderboardRow));
    },

    async getMyStats() {
      const rows = await request("rpc/get_my_player_stats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!Array.isArray(rows) || rows.length !== 1) {
        throw new TypeError("Player statistics response is malformed.");
      }
      const stats = rows[0];
      if (!isSafeCount(stats?.matches_played) || !isSafeCount(stats?.wins) ||
          !isSafeCount(stats?.total_points) || !Number.isFinite(Number(stats?.average_rank)) ||
          Number(stats.average_rank) < 0 || Number(stats.average_rank) > 4 ||
          stats.wins > stats.matches_played) {
        throw new TypeError("Player statistics response contains invalid values.");
      }
      return {
        matchesPlayed: stats.matches_played,
        wins: stats.wins,
        totalPoints: stats.total_points,
        averageRank: Number(stats.average_rank),
      };
    },
  });
}
