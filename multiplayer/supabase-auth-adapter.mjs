/**
 * Supabase Auth adapter for the multiplayer host.
 *
 * Validates access tokens against the Supabase Auth user endpoint. This makes
 * a server-side request for each new WebSocket session and never trusts
 * decoded client claims or user-supplied player IDs.
 */
export function createSupabaseAuthAdapter({
  url = process.env.SUPABASE_URL,
  publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (typeof url !== "string" || !url.trim()) {
    throw new Error("SUPABASE_URL is required by the Supabase auth adapter.");
  }
  let projectUrl;
  try {
    projectUrl = new URL(url);
  } catch {
    throw new Error("SUPABASE_URL must be a valid absolute URL.");
  }
  const localHttp = projectUrl.protocol === "http:" &&
    ["localhost", "127.0.0.1", "::1"].includes(projectUrl.hostname);
  if (projectUrl.protocol !== "https:" && !localHttp) {
    throw new Error("SUPABASE_URL must use HTTPS outside localhost development.");
  }
  if (projectUrl.username || projectUrl.password || projectUrl.search || projectUrl.hash) {
    throw new Error("SUPABASE_URL must not contain credentials, query parameters, or a fragment.");
  }
  if (typeof publishableKey !== "string" || !publishableKey.trim()) {
    throw new Error("SUPABASE_PUBLISHABLE_KEY is required by the Supabase auth adapter.");
  }
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function.");

  const userEndpoint = new URL("/auth/v1/user", projectUrl);
  return Object.freeze({
    async verifyAccessToken(token) {
      if (typeof token !== "string" || token.length < 20 || token.length > 8192) return null;
      const response = await fetchImpl(userEndpoint, {
        method: "GET",
        headers: {
          apikey: publishableKey,
          authorization: `Bearer ${token}`,
          accept: "application/json",
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return null;
      let user;
      try {
        user = await response.json();
      } catch {
        return null;
      }
      if (!user || typeof user.id !== "string" || !user.id.trim()) return null;

      // User metadata is used only for cosmetic display text, never permissions.
      const metadata = user.user_metadata && typeof user.user_metadata === "object"
        ? user.user_metadata
        : {};
      const candidate = metadata.display_name ?? metadata.full_name ??
        metadata.name ?? (typeof user.email === "string" ? user.email.split("@")[0] : null);
      const displayName = typeof candidate === "string" && candidate.trim()
        ? candidate.trim().slice(0, 24)
        : "Player";
      return { id: user.id, displayName };
    },
  });
}

let configuredAdapter;
export async function verifyAccessToken(token) {
  configuredAdapter ??= createSupabaseAuthAdapter();
  return configuredAdapter.verifyAccessToken(token);
}
export default Object.freeze({ verifyAccessToken });
