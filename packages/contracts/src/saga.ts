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
 * Every event type any FactoryMesh service may publish. Consumers
 * FORWARD a known type they do not handle (never fail it): BullMQ
 * delivers each job to exactly one worker on the shared
 * `factorymesh-events` queue, so an event for another service can land
 * on this worker — throwing it would silently lose the event and stall
 * the saga. Truly unknown types still go to the failed set.
 * Exactly one service handles each type (see the per-service
 * SUPPORTED_EVENT_TYPES): orders.order.confirmed -> inventory,
 * inventory.reservation.* -> orders (stock.shipped is a no-op there),
 * finance.payment.requested -> finance, finance.payment.* -> orders,
 * orders.saga.compensate -> inventory, platform.* -> BFF.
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
] as const;

/** Give up forwarding after this many hops (no handling worker found). */
export const MAX_FORWARD_HOPS = 50;

/**
 * Delay before a forwarded job is re-delivered (another worker may take it).
 *
 * Kept SHORT (200ms) on purpose: the queue is shared by every service, so
 * a foreign event bounces between workers until the handling worker gets
 * it. At 2000ms a 28-hop bounce cost ~60s and outran the 30s saga step
 * timeout (observed live 04/12: the reservation landed after the sweeper
 * had already failed the saga). At 200ms even a 50-hop worst case costs
 * ~10s, well inside the timeout, and the delay is still long enough to
 * avoid a hot loop (BullMQ's own processing overhead dominates).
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
