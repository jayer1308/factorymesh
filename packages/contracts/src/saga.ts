import { z } from "zod";

/**
 * Saga contracts (M2, FactoryMesh brief R-7).
 *
 * The Orders service owns the confirm -> reserve -> pay -> ship saga.
 * State lives in the orders DB (`saga_instances`); steps are driven by
 * outbox events + inbox dedup with correlation IDs (ADR-004). A step
 * that produces no result within SAGA_STEP_TIMEOUT_MS (default 30000)
 * fails the saga and triggers compensation.
 */

export const SagaStatusSchema = z.enum(["in_progress", "completed", "failed", "shortage"]);
export type SagaStatus = z.infer<typeof SagaStatusSchema>;

/** Saga steps, in order. `done` is the terminal step after payment. */
export const SagaStepSchema = z.enum(["reserve", "pay", "done"]);
export type SagaStep = z.infer<typeof SagaStepSchema>;

export const SagaStateSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  correlationId: z.string().min(1),
  status: SagaStatusSchema,
  currentStep: SagaStepSchema,
  reservationId: z.string().uuid().nullable().optional(),
  paymentId: z.string().uuid().nullable().optional(),
  failureReason: z.string().min(1).nullable().optional(),
  stepStartedAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type SagaState = z.infer<typeof SagaStateSchema>;

/** Step timeout in ms; overridable via SAGA_STEP_TIMEOUT_MS. */
export const DEFAULT_SAGA_STEP_TIMEOUT_MS = 30000;

/**
 * Every event type any FactoryMesh service may publish. Each type has
 * exactly one handling service (see the per-service
 * SUPPORTED_EVENT_TYPES and EVENT_QUEUE_ROUTES): orders.order.confirmed
 * -> inventory, inventory.reservation.* -> orders (stock.shipped is a
 * no-op there), finance.payment.requested -> finance,
 * finance.payment.* -> orders, orders.saga.compensate -> inventory,
 * platform.* -> BFF. Delivery is by routing (the relay publishes each
 * type to its handler's queue), not by shared-queue forwarding:
 * a consumer that receives a KNOWN type it does not handle FORWARDS
 * it — directly to the handler's queue (queueForEventType), never back
 * onto a shared queue — so a misrouted event still arrives. Truly
 * unknown types still go to the failed set.
 */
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
  "telemetry.device_registered",
  "telemetry.rule_created",
  "telemetry.ticket_created",
  "telemetry.ticket_resolved",
  "telemetry.ticket_closed",
] as const;

/**
 * Queue carrying only the BFF's own events (`platform.member.*`).
 *
 * The BFF handles just two rare event types, so its worker is idle
 * ~always. On the shared `factorymesh-events` queue an idle worker
 * wins the race for every re-queued (forwarded) job: it grabs the job,
 * forwards it, and grabs it again, starving the handling worker.
 * Observed live 07/12 (CI run 47775801990): an `orders.order.confirmed`
 * event bounced 50 times — the BFF forwarded 38 of them — hit
 * MAX_FORWARD_HOPS and was LOST, stalling the order saga at the
 * reserve step (the order stayed "confirmed" past the 120s test poll).
 * Giving the BFF its own queue removes the idle worker from the shared
 * queue entirely, so forwarded saga events circulate only among the
 * services that handle them. The platform relay routes these types
 * here; the BFF listens here and forwards any foreign event it ever
 * sees to the shared queue.
 */
export const BFF_EVENTS_QUEUE = "factorymesh-bff-events";

/** Event types delivered to the BFF (subset of KNOWN_EVENT_TYPES). */
export const BFF_EVENT_TYPES = ["platform.member.revoked", "platform.member.role_changed"] as const;

/**
 * Shared queue — fallback for event types with no dedicated handler
 * queue (e.g. purchasing/manufacturing audit events, consumed by
 * nobody yet). Nothing listens on it for saga traffic anymore; a
 * type routed here sits unconsumed until a consumer subscribes (the
 * future platform consumer for `manufacturing.qc.*` /
 * `purchasing.receipt.*`), so keep the fallback list short and add a
 * handler queue instead of relying on it.
 */
export const SHARED_EVENTS_QUEUE = "factorymesh-events";

/** Queue carrying only the orders service's events. */
export const ORDERS_EVENTS_QUEUE = "factorymesh-orders-events";
/** Queue carrying only the inventory service's events. */
export const INVENTORY_EVENTS_QUEUE = "factorymesh-inventory-events";
/** Queue carrying only the finance service's events. */
export const FINANCE_EVENTS_QUEUE = "factorymesh-finance-events";
/**
 * Queue carrying only the telemetry service's events (`telemetry.*`, M6).
 * No service consumes them yet and telemetry runs no outbox relay, so the
 * rows sit in the telemetry outbox; the route exists so a future relay
 * delivers them here instead of onto the shared queue.
 */
export const TELEMETRY_EVENTS_QUEUE = "factorymesh-telemetry-events";

/**
 * Per-service event routing (replaces the shared-queue forwarding
 * livelock).
 *
 * The BFF queue (above) fixed one idle worker, but the livelock is
 * structural: ANY idle worker can starve the handler. During the
 * saga reserve step, finance has no payment event yet and orders has
 * no reservation/payment event yet, so both sit idle while
 * `orders.order.confirmed` bounces between them — the same 50-hop
 * loss re-appeared in CI run 47780013624 (m2-sales revision test
 * timed out waiting for "reserved"; the first two tests in the same
 * file passed, so the flow works and the loss is intermittent).
 * Routing each event type straight to its handling service's queue
 * removes the race entirely: a consumer only ever receives events it
 * handles, so forwarding never triggers in normal operation. The
 * forward path is kept as a safety net for a misrouted event, but it
 * now delivers directly to the handler's queue (via queueForEventType)
 * instead of back onto a shared queue, so it cannot be re-grabbed by
 * a non-handler. Event loss is fatal to a saga (the sweeper FAILS a
 * timed-out step, it never retries it), so delivery must not depend
 * on winning a race.
 */
export const EVENT_QUEUE_ROUTES: Readonly<Record<string, string>> = {
  "orders.order.confirmed": INVENTORY_EVENTS_QUEUE,
  "orders.saga.compensate": INVENTORY_EVENTS_QUEUE,
  "inventory.reservation.created": ORDERS_EVENTS_QUEUE,
  "inventory.reservation.failed": ORDERS_EVENTS_QUEUE,
  "inventory.reservation.released": ORDERS_EVENTS_QUEUE,
  "inventory.stock.shipped": ORDERS_EVENTS_QUEUE,
  "finance.payment.requested": FINANCE_EVENTS_QUEUE,
  "finance.payment.paid": ORDERS_EVENTS_QUEUE,
  "finance.payment.failed": ORDERS_EVENTS_QUEUE,
  "platform.member.revoked": BFF_EVENTS_QUEUE,
  "platform.member.role_changed": BFF_EVENTS_QUEUE,
  "telemetry.device_registered": TELEMETRY_EVENTS_QUEUE,
  "telemetry.rule_created": TELEMETRY_EVENTS_QUEUE,
  "telemetry.ticket_created": TELEMETRY_EVENTS_QUEUE,
  "telemetry.ticket_resolved": TELEMETRY_EVENTS_QUEUE,
  "telemetry.ticket_closed": TELEMETRY_EVENTS_QUEUE,
};

/**
 * Queue an event type is delivered on: its handling service's queue
 * (EVENT_QUEUE_ROUTES), or the shared queue when the type has no
 * handler yet. Every KNOWN_EVENT_TYPES entry must be in the table —
 * a known type falling back to the shared queue would have no
 * consumer and would sit unconsumed.
 */
export function queueForEventType(eventType: string): string {
  return EVENT_QUEUE_ROUTES[eventType] ?? SHARED_EVENTS_QUEUE;
}

/** Give up forwarding after this many hops (no handling worker found). */
export const MAX_FORWARD_HOPS = 50;

/**
 * Delay before a forwarded job is re-delivered (another worker may take it).
 *
 * Forwarding is now only a safety net for a misrouted event (normal
 * delivery is direct routing to the handler's queue — see
 * EVENT_QUEUE_ROUTES), so the delay is almost never paid. It is kept
 * short (200ms) so that even a misrouted event still lands well
 * inside the 30s saga step timeout, and long enough to avoid a hot
 * loop (BullMQ's own processing overhead dominates).
 *
 * NOTE: the delay alone does not bound delivery — under load on a
 * 2-core runner a hop also costs worker pickup + processing, so a
 * 50-hop bounce can take ~14s wall-clock, and the event is LOST at
 * the hop cap (observed 07/12, see BFF_EVENTS_QUEUE). Per-service
 * routing is what keeps the hop count at zero in normal operation;
 * the delay only spaces out the safety-net hops.
 */
export const FORWARD_DELAY_MS = 200;

/** Resolve the saga step timeout from the environment. */
export function sagaStepTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.SAGA_STEP_TIMEOUT_MS;
  if (raw === undefined) return DEFAULT_SAGA_STEP_TIMEOUT_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_SAGA_STEP_TIMEOUT_MS;
}

/** inventory.reservation.created v1 payload. */
export const InventoryReservationCreatedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  reservationId: z.string().uuid(),
  itemId: z.string().uuid(),
  qty: z.number().int().positive(),
  correlationId: z.string().min(1),
  /** Line the reservation belongs to, when the publisher knows it. */
  lineId: z.string().uuid().optional(),
});
export type InventoryReservationCreatedPayload = z.infer<
  typeof InventoryReservationCreatedPayloadSchema
>;

/** inventory.reservation.failed v1 payload. */
export const InventoryReservationFailedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  correlationId: z.string().min(1),
  reason: z.string().min(1),
  shortfall: z.array(
    z.object({
      itemId: z.string().uuid(),
      requested: z.number().int().nonnegative(),
      available: z.number().int().nonnegative(),
    }),
  ),
});
export type InventoryReservationFailedPayload = z.infer<
  typeof InventoryReservationFailedPayloadSchema
>;

/** inventory.reservation.released v1 payload (also the compensation event). */
export const InventoryReservationReleasedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  reservationId: z.string().uuid(),
  correlationId: z.string().min(1),
  reason: z.string().min(1),
});
export type InventoryReservationReleasedPayload = z.infer<
  typeof InventoryReservationReleasedPayloadSchema
>;

/** inventory.stock.shipped v1 payload. */
export const InventoryStockShippedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  lineId: z.string().uuid(),
  itemId: z.string().uuid(),
  qty: z.number().int().positive(),
  correlationId: z.string().min(1),
});
export type InventoryStockShippedPayload = z.infer<typeof InventoryStockShippedPayloadSchema>;
