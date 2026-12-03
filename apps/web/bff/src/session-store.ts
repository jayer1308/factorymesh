import session from "express-session";
import { createClient } from "redis";
import { RedisStore } from "connect-redis";
import { SessionRegistry } from "./auth/session-registry.js";

/** Concrete node-redis client type (avoids duplicate @redis/client typings). */
export type RedisClient = ReturnType<typeof createClient>;

/**
 * Shared session infrastructure for the BFF process: the Redis client,
 * the express-session store, and the per-user session index used by the
 * events consumer to revoke sessions.
 *
 * Redis is optional at boot: when it cannot be reached within the
 * connect timeout the BFF falls back to an in-memory session store and
 * logs a warning, so `/health` and local development still work. In
 * that degraded mode sessions do not survive a restart and revocation
 * via the consumer cannot reach sessions (logged at startup).
 */

export interface SessionInfrastructure {
  store: session.Store;
  redis: RedisClient | null;
  sessionRegistry: SessionRegistry;
}

let infrastructure: SessionInfrastructure | null = null;

export function redisUrl(): string {
  return process.env.REDIS_URL ?? "redis://localhost:6379";
}

function connectTimeout(ms: number): Promise<never> {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new Error(`Redis connect timed out after ${ms}ms`)), ms);
  });
}

export async function initSessionInfrastructure(): Promise<SessionInfrastructure> {
  if (infrastructure) {
    return infrastructure;
  }
  let redis: RedisClient | null = null;
  let store: session.Store;
  try {
    const client = createClient({ url: redisUrl() });
    // Never let a failed Redis connection crash the process via an
    // unhandled 'error' event; the connect race below reports it.
    client.on("error", () => undefined);
    await Promise.race([client.connect(), connectTimeout(2000)]);
    redis = client;
    store = new RedisStore({ client });
    console.log("[web] session store: Redis");
  } catch (error) {
    console.warn(
      "[web] WARNING: Redis unreachable, falling back to in-memory sessions:",
      error instanceof Error ? error.message : String(error),
    );
    console.warn("[web] WARNING: sessions will not survive restart; revocation cannot reach them.");
    store = new session.MemoryStore();
  }
  const sessionRegistry = new SessionRegistry(redis, store);
  infrastructure = { store, redis, sessionRegistry };
  return infrastructure;
}

export function getSessionInfrastructure(): SessionInfrastructure {
  if (!infrastructure) {
    throw new Error(
      "Session infrastructure not initialised (call initSessionInfrastructure first)",
    );
  }
  return infrastructure;
}

/** Null-safe accessor for controllers that must also work in unit tests. */
export function getSessionRegistryOrNull(): SessionRegistry | null {
  return infrastructure?.sessionRegistry ?? null;
}
