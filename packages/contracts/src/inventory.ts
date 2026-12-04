import { z } from "zod";

/**
 * Inventory: stock, reservations, stock movements (M2, FactoryMesh brief
 * R-2/R-3/R-7). The inventory service owns reservations and the stock
 * ledger; the orders service owns quotes/orders and drives the saga.
 *
 * Reservation lifecycle: active -> consumed (fully shipped via consume),
 * active -> released (explicit release or saga compensation),
 * active -> expired (TTL sweeper). A partially consumed reservation stays
 * active with consumedQty < qty; only the remaining qty is released on
 * release/expire.
 */

/** Reservation status (DB CHECK in services/inventory/drizzle/0003_m2.sql). */
export const ReservationStatusSchema = z.enum(["active", "expired", "released", "consumed"]);
export type ReservationStatus = z.infer<typeof ReservationStatusSchema>;

/** One reservation: a bounded-time hold on qty units of a stock row. */
export const ReservationSchema = z
  .object({
    id: z.string().uuid(),
    tenantId: z.string().uuid(),
    itemId: z.string().uuid(),
    warehouseId: z.string().uuid(),
    orderId: z.string().uuid(),
    orderLineId: z.string().uuid(),
    qty: z.number().int().positive(),
    /** Units already moved reserved -> shipped by consume. */
    consumedQty: z.number().int().nonnegative(),
    status: ReservationStatusSchema,
    expiresAt: z.string().datetime(),
    correlationId: z.string().min(1),
    createdAt: z.string().datetime(),
  })
  .refine((value) => value.consumedQty <= value.qty, {
    message: "consumedQty must not exceed qty",
  });
export type Reservation = z.infer<typeof ReservationSchema>;

/**
 * Reservation TTL in seconds: 10..86400. The service default comes from
 * env RESERVATION_TTL_SECONDS (default 3600) when the field is omitted.
 */
export const CreateReservationSchema = z.object({
  orderId: z.string().uuid(),
  lineId: z.string().uuid(),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  qty: z.number().int().positive(),
  expiresInSec: z.number().int().min(10).max(86400).optional(),
  correlationId: z.string().min(1).max(200).optional(),
});
export type CreateReservation = z.infer<typeof CreateReservationSchema>;

/** Consume moves qty units reserved -> shipped (partial consume allowed). */
export const ConsumeReservationSchema = z.object({
  qty: z.number().int().positive(),
});
export type ConsumeReservation = z.infer<typeof ConsumeReservationSchema>;

/** One stock row: on-hand and reserved units of an item in a warehouse. */
export const StockLevelSchema = z.object({
  tenantId: z.string().uuid(),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  onHand: z.number().int().nonnegative(),
  reserved: z.number().int().nonnegative(),
  /** onHand - reserved: what a new reservation may still take. */
  available: z.number().int().nonnegative(),
});
export type StockLevel = z.infer<typeof StockLevelSchema>;

/** Stock movement kind (DB CHECK in 0003_m2.sql). */
export const StockMovementKindSchema = z.enum([
  "receive",
  "reserve",
  "release",
  "ship",
  "adjust",
  "expire",
]);
export type StockMovementKind = z.infer<typeof StockMovementKindSchema>;

/**
 * One append-only ledger entry. qty is signed: positive when stock is
 * taken or held (receive, reserve), negative when the hold or the stock
 * leaves (release, expire, ship); adjust may be either sign.
 */
export const StockMovementSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  kind: StockMovementKindSchema,
  qty: z.number().int(),
  refType: z.string().min(1),
  refId: z.string().min(1),
  correlationId: z.string().min(1),
  occurredAt: z.string().datetime(),
});
export type StockMovement = z.infer<typeof StockMovementSchema>;

// --- Event payloads (envelope = contracts EventEnvelopeSchema) ---

/** One line of an orders.order.confirmed event. */
export const OrderConfirmedLineSchema = z.object({
  lineId: z.string().uuid(),
  itemId: z.string().uuid(),
  qty: z.number().int().positive(),
  unitPrice: z.number().nonnegative(),
  /** Warehouse to reserve from; when absent the tenant default applies. */
  warehouseId: z.string().uuid().optional(),
});
export type OrderConfirmedLine = z.infer<typeof OrderConfirmedLineSchema>;

/** orders.order.confirmed v1 (published by the orders service). */
export const OrderConfirmedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  correlationId: z.string().min(1),
  lines: z.array(OrderConfirmedLineSchema).min(1),
  totalAmount: z.number().nonnegative(),
});
export type OrderConfirmedPayload = z.infer<typeof OrderConfirmedPayloadSchema>;

/**
 * inventory.reservation.created v1. One event per order: reservationIds
 * lists every reservation made for the order. The singular reservationId
 * / itemId / qty fields carry the FIRST line's reservation (coordinator
 * contract shape); lines carries the full per-line detail.
 */
export const ReservationCreatedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  reservationId: z.string().uuid(),
  reservationIds: z.array(z.string().uuid()).min(1),
  itemId: z.string().uuid(),
  qty: z.number().int().positive(),
  lines: z
    .array(
      z.object({
        reservationId: z.string().uuid(),
        lineId: z.string().uuid(),
        itemId: z.string().uuid(),
        qty: z.number().int().positive(),
      }),
    )
    .min(1),
  correlationId: z.string().min(1),
});
export type ReservationCreatedPayload = z.infer<typeof ReservationCreatedPayloadSchema>;

/** inventory.reservation.failed v1 (shortage: no reservation rows made). */
export const ReservationFailedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  correlationId: z.string().min(1),
  reason: z.string().min(1),
  shortfall: z.array(
    z.object({
      itemId: z.string().uuid(),
      requested: z.number().int().positive(),
      available: z.number().int().nonnegative(),
    }),
  ),
});
export type ReservationFailedPayload = z.infer<typeof ReservationFailedPayloadSchema>;

/** inventory.reservation.released v1 (release, expiry, or compensation). */
export const ReservationReleasedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  reservationId: z.string().uuid(),
  correlationId: z.string().min(1),
  reason: z.string().min(1),
});
export type ReservationReleasedPayload = z.infer<typeof ReservationReleasedPayloadSchema>;

/** inventory.stock.shipped v1 (published when consume ships stock). */
export const StockShippedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  lineId: z.string().uuid(),
  itemId: z.string().uuid(),
  qty: z.number().int().positive(),
  correlationId: z.string().min(1),
});
export type StockShippedPayload = z.infer<typeof StockShippedPayloadSchema>;

/**
 * orders.saga.compensate v1 (published by the orders service when a saga
 * step times out or fails): release the named reservation(s). Either the
 * singular id or the list may be given; when neither is given, every
 * active reservation of the order is released.
 */
export const SagaCompensatePayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  correlationId: z.string().min(1),
  reservationId: z.string().uuid().optional(),
  reservationIds: z.array(z.string().uuid()).optional(),
  reason: z.string().min(1).optional(),
});
export type SagaCompensatePayload = z.infer<typeof SagaCompensatePayloadSchema>;
