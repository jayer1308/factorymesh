import { randomUUID } from "node:crypto";
import { Queue, Worker } from "bullmq";
import { createClient } from "redis";
import { RedisConnection, createNodeRedisClient } from "bullmq";
import { EventEnvelopeSchema } from "@factorymesh/contracts";
import {
  OrderConfirmedPayloadSchema,
  ReservationReleasedPayloadSchema,
  SagaCompensatePayloadSchema,
} from "@factorymesh/contracts";
import type { InventoryService, ReserveForOrderResult } from "./inventory.service";
import { EVENTS_QUEUE } from "./outbox-relay.service";

/**
 * BullMQ consumer for the `factorymesh-events` queue (inventory side).
 *
 * Handles: orders.order.confirmed (reserve every line, all-or-nothing),
 * orders.saga.compensate (release named reservations) and
 * inventory.reservation.released when it arrives as an inbound job —
 * that is the orders service's compensation trigger per the coordinator
 * notes (the release is announced by that very event, so it is applied
 * silently and NOT re-published).
 *
 * Safety rules (CHK-4 pattern, M1 BFF consumer):
 *  - dedup via Redis SET `processed-events` (eventId, 24h TTL);
 *  - an event whose payload tenant differs from the envelope tenant,
 *    whose eventVersion is unsupported, or whose type is unknown is
 *    logged and THROWN (BullMQ moves it to the failed set) with NO
 *    state change and WITHOUT being marked processed.
 *
 * Competing consumers: every M2 service runs a Worker on the SAME
 * queue, and BullMQ delivers each job to exactly ONE worker. An event
 * meant for the orders service can therefore land on THIS worker, and
 * vice versa. Throwing it (the M1 rule) would silently lose the event
 * and stall the saga. So a KNOWN event type this service does not
 * handle is FORWARDED, not failed: it is re-queued as a fresh job
 * (new jobId, same envelope/eventId, hop counter bumped, 2s delay)
 * until it lands on the worker that handles it. Truly unknown types
 * still go to the failed set. Every other M2 consumer MUST adopt the
 * same forward rule — a worker that throws foreign events breaks the
 * saga for everyone. (Coordinator reconciliation point.)
 */

export const PROCESSED_EVENTS_KEY = "processed-events";
export const PROCESSED_EVENTS_TTL_SECONDS = 24 * 60 * 60;

export const SUPPORTED_EVENT_TYPES = [
  "orders.order.confirmed",
  "orders.saga.compensate",
  "inventory.reservation.released",
] as const;

/** Every event type any M2 service may publish (forward, never fail). */
export const KNOWN_EVENT_TYPES = [
  "orders.order.confirmed",
  "orders.saga.compensate",
  "inventory.reservation.created",
  "inventory.reservation.failed",
  "inventory.reservation.released",
  "inventory.stock.shipped",
  "finance.payment.requested",
  "finance.payment.paid",
  "finance.payment.failed",
  "platform.member.revoked",
  "platform.member.role_changed",
] as const;

export const SUPPORTED_EVENT_VERSIONS = [1];
export const MAX_FORWARD_HOPS = 50;
export const FORWARD_DELAY_MS = 2000;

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

/** The inventory operations the event processor needs (service satisfies this). */
export interface InventoryEventHandler {
  reserveForOrder(
    tenantId: string,
    orderId: string,
    lines: Parameters<InventoryService["reserveForOrder"]>[2],
    correlationId: string,
  ): Promise<ReserveForOrderResult>;
  releaseReservationsForOrder(
    tenantId: string,
    orderId: string,
    reservationIds: string[] | undefined,
    correlationId: string,
    reason: string,
  ): Promise<string[]>;
  releaseReservationSilent(
    tenantId: string,
    reservationId: string,
    expectedOrderId?: string,
  ): Promise<boolean>;
  recordInboxEvent(eventId: string, eventType: string, aggregateId: string): Promise<void>;
}

export interface EventProcessorDeps {
  redis: ConsumerRedis;
  inventory: InventoryEventHandler;
  /** Re-queue a foreign known event for another worker. */
  requeue: (jobName: string, jobData: unknown, hops: number) => Promise<void>;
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
 * unit-testable with a stubbed Redis/inventory. Throws on any invalid
 * or forged event (caller = BullMQ Worker moves it to the failed set).
 */
export async function processInventoryEvent(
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
    logger.info(
      `[events] forwarding ${jobName} ${envelope.eventId} (hop ${forwardHops + 1}) to another worker`,
    );
    await deps.requeue(jobName, jobData, forwardHops + 1);
    return "forwarded";
  }

  if (jobName === "orders.order.confirmed") {
    const confirmed = OrderConfirmedPayloadSchema.safeParse(payload);
    if (!confirmed.success) {
      logger.error(`[events] malformed orders.order.confirmed ${envelope.eventId}`);
      throw new Error("Malformed orders.order.confirmed payload");
    }
    const result = await deps.inventory.reserveForOrder(
      confirmed.data.tenantId,
      confirmed.data.orderId,
      confirmed.data.lines,
      confirmed.data.correlationId,
    );
    logger.info(
      `[events] orders.order.confirmed ${envelope.eventId} (order ${confirmed.data.orderId}): ` +
        (result.ok
          ? `reserved ${result.reservations.length} line(s)`
          : `short: ${result.reason}`),
    );
  } else if (jobName === "orders.saga.compensate") {
    const compensate = SagaCompensatePayloadSchema.safeParse(payload);
    if (!compensate.success) {
      logger.error(`[events] malformed orders.saga.compensate ${envelope.eventId}`);
      throw new Error("Malformed orders.saga.compensate payload");
    }
    const released = await deps.inventory.releaseReservationsForOrder(
      compensate.data.tenantId,
      compensate.data.orderId,
      compensate.data.reservationIds ??
        (compensate.data.reservationId ? [compensate.data.reservationId] : undefined),
      compensate.data.correlationId,
      compensate.data.reason ?? "saga_compensate",
    );
    logger.info(
      `[events] orders.saga.compensate ${envelope.eventId} (order ${compensate.data.orderId}): released ${released.length} reservation(s)`,
    );
  } else {
    // inventory.reservation.released as an inbound job: the orders
    // service's compensation trigger. Apply the release silently —
    // the event itself IS the announcement, so publishing another
    // released event would echo it back through the relay.
    const released = ReservationReleasedPayloadSchema.safeParse(payload);
    if (!released.success) {
      logger.error(`[events] malformed inventory.reservation.released ${envelope.eventId}`);
      throw new Error("Malformed inventory.reservation.released payload");
    }
    const done = await deps.inventory.releaseReservationSilent(
      released.data.tenantId,
      released.data.reservationId,
      released.data.orderId,
    );
    logger.info(
      `[events] inventory.reservation.released ${envelope.eventId} (reservation ${released.data.reservationId}): ${done ? "released" : "already settled, no-op"}`,
    );
  }

  await deps.redis.sAdd(PROCESSED_EVENTS_KEY, envelope.eventId);
  await deps.redis.expire(PROCESSED_EVENTS_KEY, PROCESSED_EVENTS_TTL_SECONDS);
  await deps.inventory
    .recordInboxEvent(envelope.eventId, jobName, envelope.aggregateId)
    .catch((err: unknown) => {
      logger.warn(
        `[events] inbox audit insert failed for ${envelope.eventId}: ${err instanceof Error ? err.message : err}`,
      );
    });
  return "processed";
}

export interface StartConsumerOptions {
  redisUrl: string;
  inventory: InventoryEventHandler;
  logger?: ConsumerLogger;
}

let clientFactoryInstalled = false;

/**
 * Start the BullMQ Worker. Returns null (with a warning) when Redis
 * cannot be reached, so a local boot without Redis still serves the
 * service. BullMQ needs a node-redis client: `createNodeRedisClient`
 * adapts it to BullMQ's IRedisClient.
 */
export async function startEventsConsumer(options: StartConsumerOptions): Promise<Worker | null> {
  const logger = options.logger ?? console;
  let client: ReturnType<typeof createClient>;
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
  const queue = new Queue(EVENTS_QUEUE, { connection: createNodeRedisClient(client) });
  const worker = new Worker(
    EVENTS_QUEUE,
    async (job) => {
      await processInventoryEvent(job.name, job.data, {
        redis: client as unknown as ConsumerRedis,
        inventory: options.inventory,
        requeue: async (jobName, jobData, hops) => {
          const data =
            typeof jobData === "object" && jobData !== null
              ? { ...(jobData as Record<string, unknown>), _forwardHops: hops }
              : jobData;
          await queue.add(jobName, data, { jobId: randomUUID(), delay: FORWARD_DELAY_MS });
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
