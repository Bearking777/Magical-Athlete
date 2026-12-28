import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { createWebSocketGateway } from "./websocket-gateway.mjs";
import { readServerConfig } from "./server-config.mjs";
import { createSupabasePersistence } from "./supabase-persistence.mjs";

/**
 * Build the runnable, single-process multiplayer host.
 *
 * The auth adapter must export verifyAccessToken(token) and return
 * { id, displayName } only after cryptographic token verification.
 * This host intentionally fails closed when configuration is incomplete.
 */
export async function createMagicalAthleteServer({
  env = process.env,
  WebSocketServerImpl = WebSocketServer,
  loadAuthModule = specifier => import(specifier),
  createPersistence = createSupabasePersistence,
  logger = console,
} = {}) {
  const config = readServerConfig(env);
  const authModule = await loadAuthModule(config.authModule);
  const verifyAccessToken = authModule.verifyAccessToken ??
    authModule.default?.verifyAccessToken;
  if (typeof verifyAccessToken !== "function") {
    throw new TypeError("The auth module must export verifyAccessToken(token).");
  }

  const persistence = config.persistenceEnabled
    ? createPersistence({
      projectUrl: env.SUPABASE_URL,
      serviceRoleKey: env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
    })
    : null;

  const server = createServer((request, response) => {
    if (request.method === "GET" && request.url === "/healthz") {
      response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify({ status: "ok", service: "magical-athlete-multiplayer" }));
      return;
    }
    response.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify({ error: "not_found" }));
  });

  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;
  server.keepAliveTimeout = 5_000;

  const gateway = createWebSocketGateway({
    server,
    WebSocketServer: WebSocketServerImpl,
    authenticateAccessToken: token => verifyAccessToken(token),
    coordinatorOptions: { persistence },
    allowedOrigins: config.allowedOrigins,
    path: config.webSocketPath,
    maxMessagesPerWindow: config.maxMessagesPerWindow,
    rateLimitWindowMs: config.rateLimitWindowMs,
    onGatewayError: ({ error, operation, roomId }) => {
      const entry = {
        level: "error",
        service: "magical-athlete-multiplayer",
        operation,
        roomId: roomId ?? null,
        errorName: error instanceof Error ? error.name : "UnknownError",
      };
      if (typeof logger.error === "function") logger.error(JSON.stringify(entry));
    },
  });

  const hostLeaseOwner = randomUUID();
  const hostLeaseEnabled = !!persistence &&
    typeof persistence.acquireHostLease === "function" &&
    typeof persistence.renewHostLease === "function" &&
    typeof persistence.releaseHostLease === "function";
  let hostLeaseGeneration = null;
  if (hostLeaseEnabled) {
    const lease = await persistence.acquireHostLease(hostLeaseOwner, 30);
    if (!lease || lease.ok !== true || !Number.isSafeInteger(lease.leaseGeneration) || lease.leaseGeneration < 1) {
      gateway.close();
      throw new Error("Another multiplayer host process already holds the singleton host lease.");
    }
    hostLeaseGeneration = lease.leaseGeneration;
  }

  let hostLeaseTimer = null;
  let closePromise = null;
  let hostLeaseLost = false;
  let startupComplete = false;

  if (hostLeaseGeneration !== null) {
    hostLeaseTimer = setInterval(async () => {
      if (closePromise) return;
      try {
        const renewed = await persistence.renewHostLease(hostLeaseOwner, hostLeaseGeneration, 30);
        if (renewed !== true) throw new Error("Singleton host ownership lease was lost.");
      } catch (error) {
        hostLeaseLost = true;
        if (typeof logger.error === "function") logger.error(JSON.stringify({
          level: "error", service: "magical-athlete-multiplayer",
          operation: "renewHostLease", errorName: error instanceof Error ? error.name : "UnknownError",
        }));
        if (startupComplete) void closeServer().catch(() => {});
      }
    }, 10000);
    hostLeaseTimer.unref?.();
  }

  let recovery;
  try {
    recovery = await gateway.coordinator.recoverMatches();
    if (recovery.skipped > 0) {
      throw new Error("An active match is leased by another host. Multi-host room routing is not enabled.");
    }
    if (hostLeaseLost) throw new Error("Singleton host ownership lease was lost during startup recovery.");
  } catch (error) {
    if (hostLeaseTimer !== null) clearInterval(hostLeaseTimer);
    try { await gateway.coordinator.stopLeaseRenewals(); } catch { /* startup already failed */ }
    if (hostLeaseGeneration !== null) {
      try { await persistence.releaseHostLease(hostLeaseOwner, hostLeaseGeneration); } catch { /* startup already failed */ }
    }
    gateway.close();
    throw error;
  }
  startupComplete = true;

  function closeServer() {
    if (closePromise) return closePromise;
    closePromise = new Promise((resolve, reject) => {
      if (hostLeaseTimer !== null) clearInterval(hostLeaseTimer);
      gateway.close(() => {
        gateway.coordinator.stopLeaseRenewals().then(async () => {
          if (hostLeaseGeneration !== null) {
            try { await persistence.releaseHostLease(hostLeaseOwner, hostLeaseGeneration); } catch (error) {
              if (typeof logger.error === "function") logger.error(JSON.stringify({
                level: "error", service: "magical-athlete-multiplayer",
                operation: "releaseHostLease", errorName: error instanceof Error ? error.name : "UnknownError",
              }));
            }
            hostLeaseGeneration = null;
          }
          if (!server.listening) return resolve();
          server.close(error => error ? reject(error) : resolve());
        }).catch(reject);
      });
    });
    return closePromise;
  }

  return Object.freeze({
    server,
    gateway,
    config,
    recovery,
    listen() {
      if (server.listening) return Promise.resolve(server.address());
      return new Promise((resolve, reject) => {
        const onError = error => { server.off("listening", onListening); reject(error); };
        const onListening = () => { server.off("error", onError); resolve(server.address()); };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(config.port);
      });
    },
    close: closeServer,
  });
}

async function main() {
  const app = await createMagicalAthleteServer();
  const address = await app.listen();
  process.stdout.write(JSON.stringify({
    level: "info",
    service: "magical-athlete-multiplayer",
    status: "listening",
    address,
    websocketPath: app.config.webSocketPath,
    allowedOrigins: app.config.allowedOrigins,
    persistence: app.config.persistenceEnabled ? "supabase-checkpointed-single-process-fenced" : "in-memory-single-process",
    recovery: app.recovery,
  }) + "\n");

  let stopping = false;
  const shutdown = signal => {
    if (stopping) return;
    stopping = true;
    process.stdout.write(JSON.stringify({ level: "info", signal, status: "shutting_down" }) + "\n");
    app.close().then(() => { process.exitCode = 0; }).catch(error => {
      process.stderr.write(`Shutdown failed: ${error.message}\n`);
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : "";
if (entry && import.meta.url === entry) {
  main().catch(error => {
    process.stderr.write(`Magical Athlete multiplayer host failed to start: ${error.message}\n`);
    process.exitCode = 1;
  });
}
