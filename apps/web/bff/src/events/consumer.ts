import { Worker } from "bullmq";
import { createClient } from "redis";
import type { RedisClient } from "../session-store.js";
import { RedisConnection, createNodeRedisClient } from "bullmq";
import { EventEnvelopeSchema } from "@factorymesh/contracts";

/**
 * BullMQ consumer for the `factorymesh-events` queue.
 *
 * The platform relay publishes one BullMQ job per event; the JOB NAME
 * is the event type (e.g. `platform.member.revoked`) and the job data
 * is the contracts EventEnvelope. On `platform.member.revoked` the
 * consumer destroys every session of that user (via the Redis
 * `user-sessions:<userId>` index) so the revocation bites immediately.
 *
 * Safety rules (CHK-4):
 *  - dedup via Redis SET `processed-events` (eventId, 24h TTL);
 *  - an event whose payload tenant differs from the envelope tenant,
 *    whose eventVersion is unsupported, or whose type is unknown is
 *    logged and THROWN (BullMQ moves it to the failed set) with NO
 *    state change and WITHOUT being marked processed.
 */

export const EVENTS_QUEUE = "factorymesh-events";
export const PROCESSED_EVENTS_KEY = "processed-events";
export const PROCESSED_EVENTS_TTL_SECONDS = 24 * 60 * 60;

export const SUPPORTED_EVENT_TYPES = ["platform.member.revoked", "platform.member.role_changed"];
export const SUPPORTED_EVENT_VERSIONS = [1];

export interface ConsumerRedis {
  sIsMember(key: string, member: string): Promise<boolean>;
  sAdd(key: string, member: string): Promise<number>;
  expire(key: string, seconds: number): Promise<boolean>;
}

export interface ConsumerLogger {
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}

export interface EventProcessorDeps {
  redis: ConsumerRedis;
  /** Destroy all sessions of the user; returns the destroyed ids. */
  revokeUserSessions: (userId: string) => Promise<string[]>;
  logger?: ConsumerLogger;
}

export type EventProcessResult = "processed" | "duplicate";

function payloadRecord(payload: unknown): Record<string, unknown> | null {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : null;
}

/**
 * Process one event job. Pure apart from the injected `deps`, so it is
 * unit-testable with a stubbed Redis/registry. Throws on any invalid
 * or forged event (caller = BullMQ Worker moves it to the failed set).
 */
export async function processFactoryMeshEvent(
  jobName: string,
  jobData: unknown,
  deps: EventProcessorDeps,
): Promise<EventProcessResult> {
  const logger = deps.logger ?? console;
  const parsed = EventEnvelopeSchema.safeParse(jobData);
  if (!parsed.success) {
    logger.error("[events] invalid envelope, moving to failed set:", parsed.error.message);
    throw new Error("Invalid event envelope");
  }
  const envelope = parsed.data;

  // Dedup: an already-processed eventId is skipped, not re-applied.
  if (await deps.redis.sIsMember(PROCESSED_EVENTS_KEY, envelope.eventId)) {
    logger.info(`[events] duplicate ${envelope.eventId}, skipping`);
    return "duplicate";
  }

  // Forgery / mismatch checks — NO state change below this point on failure.
  const payload = payloadRecord(envelope.payload);
  if (!payload) {
    logger.error(`[events] forged ${envelope.eventId}: payload is not an object`);
    throw new Error("Event payload is not an object");
  }
  const payloadTenant = payload.tenantId;
  if (typeof payloadTenant !== "string" || payloadTenant !== envelope.tenantId) {
    logger.error(
      `[events] forged ${envelope.eventId}: payload tenant ${String(payloadTenant)} != envelope tenant ${envelope.tenantId}`,
    );
    throw new Error("Event payload tenant does not match envelope tenant");
  }
  if (!SUPPORTED_EVENT_VERSIONS.includes(envelope.eventVersion)) {
    logger.error(
      `[events] unsupported eventVersion ${envelope.eventVersion} for ${envelope.eventId}`,
    );
    throw new Error(`Unsupported eventVersion ${envelope.eventVersion}`);
  }
  if (!SUPPORTED_EVENT_TYPES.includes(jobName)) {
    logger.error(`[events] unknown event type ${jobName} for ${envelope.eventId}`);
    throw new Error(`Unknown event type ${jobName}`);
  }
  if (typeof payload.type === "string" && payload.type !== jobName) {
    logger.error(
      `[events] forged ${envelope.eventId}: payload type ${payload.type} != job ${jobName}`,
    );
    throw new Error("Event payload type does not match job name");
  }

  if (jobName === "platform.member.revoked") {
    const userId = payload.userId;
    if (typeof userId !== "string" || userId.length === 0) {
      logger.error(`[events] revoked event ${envelope.eventId} has no userId`);
      throw new Error("Revoked event has no userId");
    }
    const destroyed = await deps.revokeUserSessions(userId);
    logger.info(
      `[events] revoked user ${userId} (tenant ${envelope.tenantId}): destroyed ${destroyed.length} session(s)`,
    );
  } else {
    // platform.member.role_changed: roles are checked live on every
    // request (no membership caching), so no session action is needed.
    logger.info(`[events] role_changed for tenant ${envelope.tenantId}, no session action`);
  }

  await deps.redis.sAdd(PROCESSED_EVENTS_KEY, envelope.eventId);
  await deps.redis.expire(PROCESSED_EVENTS_KEY, PROCESSED_EVENTS_TTL_SECONDS);
  return "processed";
}

export interface StartConsumerOptions {
  redisUrl: string;
  revokeUserSessions: (userId: string) => Promise<string[]>;
  logger?: ConsumerLogger;
}

let clientFactoryInstalled = false;

/**
 * Start the BullMQ Worker. Returns null (with a warning) when Redis
 * cannot be reached, so a local boot without Redis still serves the
 * BFF. BullMQ needs a node-redis client: `createNodeRedisClient`
 * adapts it to BullMQ's IRedisClient.
 */
export async function startEventsConsumer(
  options: StartConsumerOptions,
): Promise<Worker | null> {
  const logger = options.logger ?? console;
  let client: RedisClient;
  try {
    client = createClient({ url: options.redisUrl });
    client.on("error", () => undefined);
    await Promise.race([
      client.connect(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Redis connect timed out")), 2000),
      ),
    ]);
  } catch (error) {
    logger.warn(
      "[events] WARNING: Redis unreachable, events consumer NOT started:",
      error instanceof Error ? error.message : String(error),
    );
    return null;
  }
  if (!clientFactoryInstalled) {
    RedisConnection.clientFactory = (opts) => {
      const raw = createClient({
        url: `redis://${opts.host ?? "127.0.0.1"}:${opts.port ?? 6379}`,
      });
      return createNodeRedisClient(raw);
    };
    clientFactoryInstalled = true;
  }
  const worker = new Worker(
    EVENTS_QUEUE,
    async (job) => {
      await processFactoryMeshEvent(job.name, job.data, {
        redis: client as unknown as ConsumerRedis,
        revokeUserSessions: options.revokeUserSessions,
        logger,
      });
    },
    { connection: createNodeRedisClient(client) },
  );
  worker.on("failed", (job, error) => {
    logger.error(`[events] job ${job?.id} (${job?.name}) failed:`, error.message);
  });
  logger.info(`[events] consumer started on queue ${EVENTS_QUEUE}`);
  return worker;
}
