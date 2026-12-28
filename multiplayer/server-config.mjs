const DEFAULT_PORT = 3000;
const DEFAULT_RATE_LIMIT = 60;
const DEFAULT_RATE_WINDOW_MS = 10_000;

function positiveInteger(value, fallback, name, { min = 1, max = 65_535 } = {}) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new RangeError(`${name} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

function parseOrigins(value, nodeEnv) {
  const origins = String(value ?? "")
    .split(",")
    .map(origin => origin.trim())
    .filter(Boolean);

  if (origins.length === 0) {
    throw new Error("MAGICAL_ATHLETE_ALLOWED_ORIGINS must contain at least one exact browser origin.");
  }

  for (const origin of origins) {
    if (origin === "*") throw new Error("Wildcard WebSocket origins are not allowed.");
    let parsed;
    try { parsed = new URL(origin); } catch {
      throw new Error(`Invalid allowed origin: ${origin}`);
    }
    if (parsed.origin !== origin || parsed.username || parsed.password ||
        parsed.pathname !== "/" || parsed.search || parsed.hash) {
      throw new Error(`Allowed origin must be an origin only, without a path or credentials: ${origin}`);
    }
    const secure = parsed.protocol === "https:";
    const localDevelopment = nodeEnv !== "production" &&
      parsed.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
    if (!secure && !localDevelopment) {
      throw new Error(`Allowed origin must use HTTPS (HTTP is permitted only for local development): ${origin}`);
    }
  }

  return [...new Set(origins)];
}

/**
 * Read and validate the minimal runtime configuration for the single-process
 * multiplayer host. Secrets remain in the server environment/auth module.
 */
export function readServerConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || "development";
  const authModule = typeof env.MAGICAL_ATHLETE_AUTH_MODULE === "string"
    ? env.MAGICAL_ATHLETE_AUTH_MODULE.trim()
    : "";
  if (!authModule) {
    throw new Error("MAGICAL_ATHLETE_AUTH_MODULE must point to a trusted server-side auth adapter.");
  }

  const supabaseUrl = typeof env.SUPABASE_URL === "string" ? env.SUPABASE_URL.trim() : "";
  const supabaseSecretKey = typeof env.SUPABASE_SECRET_KEY === "string" && env.SUPABASE_SECRET_KEY.trim()
    ? env.SUPABASE_SECRET_KEY.trim()
    : (typeof env.SUPABASE_SERVICE_ROLE_KEY === "string" ? env.SUPABASE_SERVICE_ROLE_KEY.trim() : "");
  if (Boolean(supabaseUrl) !== Boolean(supabaseSecretKey)) {
    throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY) must be configured together.");
  }
  const supabasePublishableKey = typeof env.SUPABASE_PUBLISHABLE_KEY === "string"
    ? env.SUPABASE_PUBLISHABLE_KEY.trim()
    : "";
  if (supabaseUrl && (!supabasePublishableKey || supabasePublishableKey.startsWith("sb_secret_"))) {
    throw new Error("SUPABASE_PUBLISHABLE_KEY is required when Supabase persistence is enabled.");
  }
  if (nodeEnv === "production" && !supabaseUrl) {
    throw new Error("Production mode requires durable Supabase persistence and a singleton host lease.");
  }
  if (supabaseUrl) {
    let parsed;
    try { parsed = new URL(supabaseUrl); } catch { throw new Error("SUPABASE_URL must be a valid HTTPS URL."); }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new Error("SUPABASE_URL must be an HTTPS project URL without credentials, query, or fragment.");
    }
  }

  return Object.freeze({
    nodeEnv,
    persistenceEnabled: Boolean(supabaseUrl && supabaseSecretKey),
    port: positiveInteger(env.PORT, DEFAULT_PORT, "PORT"),
    authModule,
    allowedOrigins: parseOrigins(env.MAGICAL_ATHLETE_ALLOWED_ORIGINS, nodeEnv),
    maxMessagesPerWindow: positiveInteger(
      env.MAGICAL_ATHLETE_MAX_MESSAGES,
      DEFAULT_RATE_LIMIT,
      "MAGICAL_ATHLETE_MAX_MESSAGES",
      { max: 10_000 },
    ),
    rateLimitWindowMs: positiveInteger(
      env.MAGICAL_ATHLETE_RATE_WINDOW_MS,
      DEFAULT_RATE_WINDOW_MS,
      "MAGICAL_ATHLETE_RATE_WINDOW_MS",
      { min: 1_000, max: 300_000 },
    ),
    webSocketPath: "/multiplayer",
  });
}
