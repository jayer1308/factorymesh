import { createClient } from "redis";
import { RedisConnection, Worker, createNodeRedisClient } from "bullmq";
import {
  EventEnvelopeSchema,
  FinancePaymentFailedPayloadSchema,
  FinancePaymentPaidPayloadSchema,
  InventoryReservationCreatedPayloadSchema,
  InventoryReservationFailedPayloadSchema,
  InventoryReservationReleasedPayloadSchema,
  type FinancePaymentFailedPayload,
  type FinancePaymentPaidPayload,
  type InventoryReservationCreatedPayload,
  type InventoryReservationFailedPayload,
  type InventoryReservationReleasedPayload,
} from "@factorymesh/contracts";
import type { Pool } from "pg";
import type { SalesService } from "../sales/sales.service";

/**
 * BullMQ consumer for the orders service (queue `factorymesh-events`).
 *
 * Handles the saga steps driven by other services' events:
 *  - inventory.reservation.created -> attach reservation, then publish
 *    finance.payment.requested when every line is reserved;
 *  - inventory.reservation.failed -> create demand(s), saga -> shortage;
 *  - inventory.reservation.released -> reconcile the line (hold is gone);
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
 */

export const EVENTS_QUEUE = "factorymesh-events";
export const PROCESSED_EVENTS_KEY = "processed-events";
export const PROCESSED_EVENTS_TTL_SECONDS = 24 * 60 * 60;

export const SUPPORTED_EVENT_TYPES = [
  "inventory.reservation.created",
  "inventory.reservation.failed",
  "inventory.reservation.released",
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
  logger?: ConsumerLogger;
}

export type EventProcessResult = "processed" | "duplicate";

function payloadRecord(payload: unknown): Record<string, unknown> | null {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : null;
}

/** Parse + validate the typed payload for one supported event type. */
function parsePayload(
  jobName: string,
  payload: unknown,
): InventoryReservationCreatedPayload | InventoryReservationFailedPayload | InventoryReservationReleasedPayload | FinancePaymentPaidPayload | FinancePaymentFailedPayload {
  switch (jobName) {
    case "inventory.reservation.created":
      return InventoryReservationCreatedPayloadSchema.parse(payload);
    case "inventory.reservation.failed":
      return InventoryReservationFailedPayloadSchema.parse(payload);
    case "inventory.reservation.released":
      return InventoryReservationReleasedPayloadSchema.parse(payload);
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
  if (!(SUPPORTED_EVENT_TYPES as readonly string[]).includes(jobName)) {
    logger.error(`[orders-events] unknown event type ${jobName} for ${envelope.eventId}`);
    throw new Error(`Unknown event type ${jobName}`);
  }
  if (typeof payload.type === "string" && payload.type !== jobName) {
    logger.error(
      `[orders-events] forged ${envelope.eventId}: payload type ${payload.type} != job ${jobName}`,
    );
    throw new Error("Event payload type does not match job name");
  }

  const typed = parsePayload(jobName, envelope.payload);
  switch (jobName) {
    case "inventory.reservation.created":
      await deps.sales.applyReservationCreated(
        envelope.tenantId,
        typed as InventoryReservationCreatedPayload,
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
    case "finance.payment.paid":
      await deps.sales.applyPaymentPaid(envelope.tenantId, typed as FinancePaymentPaidPayload);
      break;
    case "finance.payment.failed":
      await deps.sales.applyPaymentFailed(
        envelope.tenantId,
        typed as FinancePaymentFailedPayload,
      );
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
  const worker = new Worker(
    EVENTS_QUEUE,
    async (job) => {
      await processOrdersEvent(job.name, job.data, {
        redis: client as unknown as ConsumerRedis,
        sales: options.sales,
        pool: options.pool,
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
