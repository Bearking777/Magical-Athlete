/**
 * Supabase Auth adapter for the Magical Athlete WebSocket host.
 *
 * This calls Supabase Auth's /user endpoint with the supplied bearer token.
 * Auth validates the token; this server never decodes or trusts client claims.
 * Display metadata is cosmetic only and must never drive authorization.
 */
export function createSupabaseAuthAdapter({
  url,
  publishableKey,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5_000,
} = {}) {
  if (typeof url !== "string" || !url.trim()) {
    throw new Error("SUPABASE_URL is required by the Supabase auth adapter.");
  }
  let projectUrl;
  try { projectUrl = new URL(url); } catch {
    throw new Error("SUPABASE_URL must be a valid absolute URL.");
  }
  const localHttp = projectUrl.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(projectUrl.hostname);
  if (projectUrl.protocol !== "https:" && !localHttp) {
    throw new Error("SUPABASE_URL must use HTTPS (HTTP is allowed only on loopback).");
  }
  if (projectUrl.username || projectUrl.password || projectUrl.search || projectUrl.hash ||
      projectUrl.pathname !== "/") {
    throw new Error("SUPABASE_URL must be the project origin without a path or credentials.");
  }
  if (typeof publishableKey !== "string" || !publishableKey.trim()) {
    throw new Error("SUPABASE_PUBLISHABLE_KEY is required by the Supabase auth adapter.");
  }
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function.");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30_000) {
    throw new RangeError("timeoutMs must be an integer between 250 and 30000.");
  }

  const userEndpoint = new URL("/auth/v1/user", projectUrl);

  return Object.freeze({
    async verifyAccessToken(token) {
      if (typeof token !== "string" || token.length < 20 || token.length > 8192) return null;

      let response;
      try {
        response = await fetchImpl(userEndpoint, {
          method: "GET",
          headers: {
            apikey: publishableKey,
            authorization: `Bearer ${token}`,
            accept: "application/json",
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new Error("Supabase Auth could not be reached to verify the access token.");
      }

      if (response.status === 401 || response.status === 403) return null;
      if (!response.ok) {
        throw new Error(`Supabase Auth token verification failed with status ${response.status}.`);
      }

      let user;
      try { user = await response.json(); } catch {
        throw new Error("Supabase Auth returned an invalid user response.");
      }
      if (!user || typeof user.id !== "string" || !user.id.trim()) return null;

      const metadata = user.user_metadata && typeof user.user_metadata === "object"
        ? user.user_metadata
        : {};
      const candidate = [metadata.display_name, metadata.full_name, metadata.name]
        .find(value => typeof value === "string" && value.trim());
      const emailPrefix = typeof user.email === "string" ? user.email.split("@")[0] : "";
      const displayName = String(candidate ?? emailPrefix ?? "Player")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .slice(0, 32) || "Player";

      return { id: user.id, displayName };
    },
  });
}

export async function verifyAccessToken(token) {
  const adapter = createSupabaseAuthAdapter({
    url: process.env.SUPABASE_URL,
    publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
  });
  return adapter.verifyAccessToken(token);
}
