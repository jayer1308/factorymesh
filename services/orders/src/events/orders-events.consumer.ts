import { randomUUID } from "node:crypto";
import { createClient } from "redis";
import { Queue, RedisConnection, Worker, createNodeRedisClient } from "bullmq";
import {
  EventEnvelopeSchema,
  FORWARD_DELAY_MS,
  FinancePaymentFailedPayloadSchema,
  FinancePaymentPaidPayloadSchema,
  InventoryReservationCreatedPayloadSchema,
  InventoryReservationFailedPayloadSchema,
  InventoryReservationReleasedPayloadSchema,
  InventoryStockShippedPayloadSchema,
  KNOWN_EVENT_TYPES,
  MAX_FORWARD_HOPS,
  ORDERS_EVENTS_QUEUE,
  ReservationCreatedPayloadSchema,
  queueForEventType,
  type FinancePaymentFailedPayload,
  type FinancePaymentPaidPayload,
  type InventoryReservationCreatedPayload,
  type InventoryReservationFailedPayload,
  type InventoryReservationReleasedPayload,
  type InventoryStockShippedPayload,
  type ReservationCreatedPayload,
} from "@factorymesh/contracts";
import type { Pool } from "pg";
import type { SalesService } from "../sales/sales.service";

/**
 * BullMQ consumer for the orders service (its own queue
 * `factorymesh-orders-events`).
 *
 * Handles the saga steps driven by other services' events:
 *  - inventory.reservation.created -> attach reservation, then publish
 *    finance.payment.requested when every line is reserved;
 *  - inventory.reservation.failed -> create demand(s), saga -> shortage;
 *  - inventory.reservation.released -> reconcile the line (hold is gone);
 *  - inventory.stock.shipped -> no-op (the ship is synchronous REST;
 *    the event is only marked processed so it does not bounce forever);
 *  - finance.payment.paid -> saga completed, order confirmed -> reserved;
 *  - finance.payment.failed -> saga failed.
 *
 * Safety rules (coordinator notes):
 *  - dedup via Redis SET `processed-events` (eventId, 24h TTL), plus an
 *    inbox row per event (best effort) for audit;
 *  - an event whose payload tenant differs from the envelope tenant,
 *    whose eventVersion is unsupported, or whose type is unknown is
 *    logged and THROWN (BullMQ moves it to the failed set) with NO
 *    state change and WITHOUT being marked processed.
 *  - a KNOWN event type this service does not handle is FORWARDED
 *    directly to its handling service's queue (queueForEventType),
 *    never failed and never back onto a shared queue: on a shared
 *    queue an idle worker can re-grab a forwarded job and starve the
 *    handler (observed 07/12: a saga event bounced 50 times and was
 *    lost). Truly unknown types still go to the failed set.
 */

export const EVENTS_QUEUE = ORDERS_EVENTS_QUEUE;
export const PROCESSED_EVENTS_KEY = "processed-events";
export const PROCESSED_EVENTS_TTL_SECONDS = 24 * 60 * 60;

export const SUPPORTED_EVENT_TYPES = [
  "inventory.reservation.created",
  "inventory.reservation.failed",
  "inventory.reservation.released",
  "inventory.stock.shipped",
  "finance.payment.paid",
  "finance.payment.failed",
] as const;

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

export interface OrdersEventProcessorDeps {
  redis: ConsumerRedis;
  sales: SalesService;
  /** Optional pool: processed events are also recorded in the inbox table. */
  pool?: Pool;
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

/** Parse + validate the typed payload for one supported event type. */
function parsePayload(
  jobName: string,
  payload: unknown,
):
  | ReservationCreatedPayload
  | InventoryReservationCreatedPayload
  | InventoryReservationFailedPayload
  | InventoryReservationReleasedPayload
  | InventoryStockShippedPayload
  | FinancePaymentPaidPayload
  | FinancePaymentFailedPayload {
  switch (jobName) {
    case "inventory.reservation.created": {
      // Canonical shape (inventory.ts): one event per order with
      // lines[] + reservationIds[]. Older/test publishers send the
      // singular shape (saga.ts): one reservation per event.
      const canonical = ReservationCreatedPayloadSchema.safeParse(payload);
      if (canonical.success) return canonical.data;
      return InventoryReservationCreatedPayloadSchema.parse(payload);
    }
    case "inventory.reservation.failed":
      return InventoryReservationFailedPayloadSchema.parse(payload);
    case "inventory.reservation.released":
      return InventoryReservationReleasedPayloadSchema.parse(payload);
    case "inventory.stock.shipped":
      return InventoryStockShippedPayloadSchema.parse(payload);
    case "finance.payment.paid":
      return FinancePaymentPaidPayloadSchema.parse(payload);
    case "finance.payment.failed":
      return FinancePaymentFailedPayloadSchema.parse(payload);
    default:
      throw new Error(`Unknown event type ${jobName}`);
  }
}

/**
 * Process one event job. Pure apart from the injected `deps`, so it is
 * unit-testable with a stubbed Redis/SalesService. Throws on any invalid
 * or forged event (caller = BullMQ Worker moves it to the failed set).
 */
export async function processOrdersEvent(
  jobName: string,
  jobData: unknown,
  deps: OrdersEventProcessorDeps,
): Promise<EventProcessResult> {
  const logger = deps.logger ?? console;
  const hops =
    typeof jobData === "object" && jobData !== null
      ? ((jobData as { _forwardHops?: unknown })._forwardHops ?? 0)
      : 0;
  const forwardHops = typeof hops === "number" && Number.isFinite(hops) ? hops : 0;
  const parsed = EventEnvelopeSchema.safeParse(jobData);
  if (!parsed.success) {
    logger.error("[orders-events] invalid envelope, moving to failed set:", parsed.error.message);
    throw new Error("Invalid event envelope");
  }
  const envelope = parsed.data;

  if (await deps.redis.sIsMember(PROCESSED_EVENTS_KEY, envelope.eventId)) {
    logger.info(`[orders-events] duplicate ${envelope.eventId}, skipping`);
    return "duplicate";
  }

  const payload = payloadRecord(envelope.payload);
  if (!payload) {
    logger.error(`[orders-events] forged ${envelope.eventId}: payload is not an object`);
    throw new Error("Event payload is not an object");
  }
  const payloadTenant = payload.tenantId;
  if (typeof payloadTenant !== "string" || payloadTenant !== envelope.tenantId) {
    logger.error(
      `[orders-events] forged ${envelope.eventId}: payload tenant ${String(payloadTenant)} != envelope tenant ${envelope.tenantId}`,
    );
    throw new Error("Event payload tenant does not match envelope tenant");
  }
  if (!SUPPORTED_EVENT_VERSIONS.includes(envelope.eventVersion)) {
    logger.error(
      `[orders-events] unsupported eventVersion ${envelope.eventVersion} for ${envelope.eventId}`,
    );
    throw new Error(`Unsupported eventVersion ${envelope.eventVersion}`);
  }
  if (typeof payload.type === "string" && payload.type !== jobName) {
    logger.error(
      `[orders-events] forged ${envelope.eventId}: payload type ${payload.type} != job ${jobName}`,
    );
    throw new Error("Event payload type does not match job name");
  }
  if (
    !(SUPPORTED_EVENT_TYPES as readonly string[]).includes(jobName) &&
    !(KNOWN_EVENT_TYPES as readonly string[]).includes(jobName)
  ) {
    logger.error(`[orders-events] unknown event type ${jobName} for ${envelope.eventId}`);
    throw new Error(`Unknown event type ${jobName}`);
  }

  // A known event for another service: forward it, do not fail it and
  // do not mark it processed (the handling worker marks it).
  if (!(SUPPORTED_EVENT_TYPES as readonly string[]).includes(jobName)) {
    if (forwardHops >= MAX_FORWARD_HOPS) {
      logger.error(
        `[orders-events] ${envelope.eventId} (${jobName}) forwarded ${forwardHops} times, giving up`,
      );
      throw new Error(`Event ${jobName} found no handling worker after ${forwardHops} forwards`);
    }
    logger.info(
      `[orders-events] forwarding ${jobName} ${envelope.eventId} (hop ${forwardHops + 1}) to another worker`,
    );
    await deps.requeue(jobName, jobData, forwardHops + 1);
    return "forwarded";
  }

  const typed = parsePayload(jobName, envelope.payload);
  switch (jobName) {
    case "inventory.reservation.created":
      await deps.sales.applyReservationCreated(
        envelope.tenantId,
        typed as ReservationCreatedPayload | InventoryReservationCreatedPayload,
      );
      break;
    case "inventory.reservation.failed":
      await deps.sales.applyReservationFailed(
        envelope.tenantId,
        typed as InventoryReservationFailedPayload,
      );
      break;
    case "inventory.reservation.released":
      await deps.sales.applyReservationReleased(
        envelope.tenantId,
        typed as InventoryReservationReleasedPayload,
      );
      break;
    case "inventory.stock.shipped":
      // No-op: the ship itself is synchronous REST (the orders service
      // already recorded it). Marking the event processed here stops it
      // bouncing between workers until the hop cap.
      logger.info(
        `[orders-events] stock.shipped ${envelope.eventId} (order ${(typed as InventoryStockShippedPayload).orderId}): no-op`,
      );
      break;
    case "finance.payment.paid":
      await deps.sales.applyPaymentPaid(envelope.tenantId, typed as FinancePaymentPaidPayload);
      break;
    case "finance.payment.failed":
      await deps.sales.applyPaymentFailed(envelope.tenantId, typed as FinancePaymentFailedPayload);
      break;
    default:
      throw new Error(`Unknown event type ${jobName}`);
  }

  await deps.redis.sAdd(PROCESSED_EVENTS_KEY, envelope.eventId);
  await deps.redis.expire(PROCESSED_EVENTS_KEY, PROCESSED_EVENTS_TTL_SECONDS);
  if (deps.pool) {
    await deps.pool
      .query(
        `INSERT INTO inbox (event_id, event_type, payload) VALUES ($1, $2, $3)
         ON CONFLICT (event_id) DO NOTHING`,
        [envelope.eventId, jobName, JSON.stringify(envelope)],
      )
      .catch((err: unknown) => {
        logger.warn(
          `[orders-events] inbox insert failed for ${envelope.eventId}: ${err instanceof Error ? err.message : err}`,
        );
      });
  }
  return "processed";
}

export interface StartConsumerOptions {
  redisUrl: string;
  sales: SalesService;
  pool: Pool;
  logger?: ConsumerLogger;
}

let clientFactoryInstalled = false;

/**
 * Start the BullMQ Worker. Returns null (with a warning) when Redis
 * cannot be reached, so a local boot without Redis still serves the
 * orders API. BullMQ needs a node-redis client: `createNodeRedisClient`
 * adapts it to BullMQ's IRedisClient.
 */
export async function startOrdersEventsConsumer(
  options: StartConsumerOptions,
): Promise<Worker | null> {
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
      "[orders-events] WARNING: Redis unreachable, events consumer NOT started:",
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
  // This service listens on its OWN queue; the relay routes each event
  // type to its handler's queue, so this worker only ever receives
  // events it handles. A foreign event (misrouted) is forwarded
  // directly to its handler's queue (queueForEventType) — never back
  // onto a shared queue, where an idle worker could re-grab it and
  // starve the handler (the 50-hop loss observed 07/12).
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
      await processOrdersEvent(job.name, job.data, {
        redis: client as unknown as ConsumerRedis,
        sales: options.sales,
        pool: options.pool,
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
    logger.error(`[orders-events] job ${job?.id} (${job?.name}) failed:`, error.message);
  });
  logger.info(`[orders-events] consumer started on queue ${EVENTS_QUEUE}`);
  return worker;
}
