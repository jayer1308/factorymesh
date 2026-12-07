import { randomUUID } from "node:crypto";
import { Queue, Worker } from "bullmq";
import { createClient } from "redis";
import type { RedisClient } from "../session-store.js";
import { RedisConnection, createNodeRedisClient } from "bullmq";
import {
  BFF_EVENTS_QUEUE,
  BFF_EVENT_TYPES,
  EventEnvelopeSchema,
  FORWARD_DELAY_MS,
  KNOWN_EVENT_TYPES,
  MAX_FORWARD_HOPS,
  queueForEventType,
} from "@factorymesh/contracts";

/**
 * BullMQ consumer for the BFF's own queue (`factorymesh-bff-events`).
 *
 * The platform relay publishes one BullMQ job per event; the JOB NAME
 * is the event type (e.g. `platform.member.revoked`) and the job data
 * is the contracts EventEnvelope. On `platform.member.revoked` the
 * consumer destroys every session of that user (via the Redis
 * `user-sessions:<userId>` index) so the revocation bites immediately.
 *
 * The BFF listens on its OWN queue, not the shared `factorymesh-events`
 * queue: it handles just two rare event types, so its worker is idle
 * ~always, and on the shared queue an idle worker wins the race for
 * every re-queued (forwarded) job — it grabs the job, forwards it, and
 * grabs it again, starving the handling worker (observed 07/12: an
 * `orders.order.confirmed` event bounced 50 times, the BFF forwarded
 * 38 of them, hit the hop cap and was lost, stalling the order saga).
 * A foreign event that ever lands here is forwarded directly to its
 * handler's queue (queueForEventType) — never to the shared queue,
 * which no longer has any consumer.
 *
 * Safety rules (CHK-4):
 *  - dedup via Redis SET `processed-events` (eventId, 24h TTL);
 *  - an event whose payload tenant differs from the envelope tenant,
 *    whose eventVersion is unsupported, or whose type is unknown is
 *    logged and THROWN (BullMQ moves it to the failed set) with NO
 *    state change and WITHOUT being marked processed.
 *  - a KNOWN event type this service does not handle is FORWARDED
 *    directly to its handling service's queue (queueForEventType),
 *    never failed: a foreign event landing here must reach its
 *    handler. Truly unknown types still go to the failed set.
 */

/** Queue this consumer listens on: only the BFF's own events. */
export const EVENTS_QUEUE = BFF_EVENTS_QUEUE;
/** Shared queue a foreign event is forwarded to (its handler lives there). */
export const SHARED_EVENTS_QUEUE = "factorymesh-events";
export const PROCESSED_EVENTS_KEY = "processed-events";
export const PROCESSED_EVENTS_TTL_SECONDS = 24 * 60 * 60;

export const SUPPORTED_EVENT_TYPES = BFF_EVENT_TYPES;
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
  /**
   * Re-queue a foreign known event for another worker. Optional so
   * existing callers/tests that only handle platform events need not
   * pass one; forwarding without it throws (the job fails and is
   * retried) instead of silently dropping the event. The running
   * consumer always passes a real requeue.
   */
  requeue?: (jobName: string, jobData: unknown, hops: number) => Promise<void>;
  logger?: ConsumerLogger;
}

export type EventProcessResult = "processed" | "duplicate" | "forwarded";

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
  const hops =
    typeof jobData === "object" && jobData !== null
      ? ((jobData as { _forwardHops?: unknown })._forwardHops ?? 0)
      : 0;
  const forwardHops = typeof hops === "number" && Number.isFinite(hops) ? hops : 0;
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
  if (typeof payload.type === "string" && payload.type !== jobName) {
    logger.error(
      `[events] forged ${envelope.eventId}: payload type ${payload.type} != job ${jobName}`,
    );
    throw new Error("Event payload type does not match job name");
  }
  if (
    !(SUPPORTED_EVENT_TYPES as readonly string[]).includes(jobName) &&
    !(KNOWN_EVENT_TYPES as readonly string[]).includes(jobName)
  ) {
    logger.error(`[events] unknown event type ${jobName} for ${envelope.eventId}`);
    throw new Error(`Unknown event type ${jobName}`);
  }

  // A known event for another service: forward it, do not fail it and
  // do not mark it processed (the handling worker marks it).
  if (!(SUPPORTED_EVENT_TYPES as readonly string[]).includes(jobName)) {
    if (forwardHops >= MAX_FORWARD_HOPS) {
      logger.error(
        `[events] ${envelope.eventId} (${jobName}) forwarded ${forwardHops} times, giving up`,
      );
      throw new Error(`Event ${jobName} found no handling worker after ${forwardHops} forwards`);
    }
    if (!deps.requeue) {
      throw new Error(`No requeue configured to forward ${jobName}`);
    }
    logger.info(
      `[events] forwarding ${jobName} ${envelope.eventId} (hop ${forwardHops + 1}) to another worker`,
    );
    await deps.requeue(jobName, jobData, forwardHops + 1);
    return "forwarded";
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
export async function startEventsConsumer(options: StartConsumerOptions): Promise<Worker | null> {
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
  // Foreign events are forwarded directly to their handler's queue
  // (queueForEventType) — never back onto this queue (they would loop
  // here forever with no handler to claim them) and never onto the
  // shared queue, which has no consumer anymore.
  const queues = new Map<string, Queue>();
  const getQueue = (queueName: string): Queue => {
    let queue = queues.get(queueName);
    if (!queue) {
      queue = new Queue(queueName, { connection: createNodeRedisClient(client) });
      queues.set(queueName, queue);
    }
    return queue;
  };
  const worker = new Worker(
    EVENTS_QUEUE,
    async (job) => {
      await processFactoryMeshEvent(job.name, job.data, {
        redis: client as unknown as ConsumerRedis,
        revokeUserSessions: options.revokeUserSessions,
        requeue: async (jobName, jobData, hops) => {
          const data =
            typeof jobData === "object" && jobData !== null
              ? { ...(jobData as Record<string, unknown>), _forwardHops: hops }
              : jobData;
          await getQueue(queueForEventType(jobName)).add(jobName, data, {
            jobId: randomUUID(),
            delay: FORWARD_DELAY_MS,
          });
        },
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
