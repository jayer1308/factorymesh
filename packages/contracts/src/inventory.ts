import { z } from "zod";
import { QcDispositionSchema } from "./manufacturing.js";

/** Re-exported so Purchasing (which reads the disposition from here) and
 * Manufacturing share one definition; the index re-exports the same
 * symbol from both modules, which is unambiguous. */
export { QcDispositionSchema };
export type { QcDisposition } from "./manufacturing.js";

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

/** One stock row: on-hand and reserved units of an item in a warehouse.
 * onHand counts USABLE units only (M3): units received into QC-hold live
 * in qcHold, never in onHand, so (onHand - reserved) is exactly what a
 * new reservation may take and QC-hold stock can never be reserved. */
export const StockLevelSchema = z.object({
  tenantId: z.string().uuid(),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  onHand: z.number().int().nonnegative(),
  reserved: z.number().int().nonnegative(),
  /** Units of this stock row held in QC-hold: received, not yet passed. */
  qcHold: z.number().int().nonnegative(),
  /** onHand - reserved: what a new reservation may still take. */
  available: z.number().int().nonnegative(),
});
export type StockLevel = z.infer<typeof StockLevelSchema>;

/** Stock movement kind (DB CHECK in 0003_m2.sql, extended in 0004_m3.sql). */
export const StockMovementKindSchema = z.enum([
  "receive",
  "reserve",
  "release",
  "ship",
  "adjust",
  "expire",
  /** M3 QC-hold: receipt lands in hold (+qty), release moves hold -> usable (+qty), dispose moves hold -> out (-qty). */
  "qc_hold",
  "qc_release",
  "qc_dispose",
  /** M4 production: lot allocation / consumption / return / scrap / output. */
  "production_allocate",
  "production_consume",
  "production_return",
  "production_scrap",
  "production_output",
  /** M5 delivery: shipment-restore (+qty back to usable/reserved),
   * return into quarantine (+qty), QC-pass release (+qty usable),
   * QC-fail scrap/repair (-qty out of quarantine). */
  "shipment_restore",
  "return_quarantine",
  "return_release",
  "return_scrap",
  "return_repair",
]);
export type StockMovementKind = z.infer<typeof StockMovementKindSchema>;

/**
 * One append-only ledger entry. qty is signed: positive when stock is
 * taken or held (receive, reserve), negative when the hold or the stock
 * leaves (release, expire, ship); adjust may be either sign. QC-hold
 * kinds (M3): qc_hold +qty (receipt into hold), qc_release +qty (hold
 * -> usable stock), qc_dispose -qty (hold -> returned/scrapped, out).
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

// --- QC-hold (M3, R-2/R-3) ---

/**
 * Status of one receipt line's QC-hold: held (nothing moved yet),
 * partial (some released/disposed, some still held), closed (the whole
 * received quantity has left the hold).
 */
export const QcHoldStatusSchema = z.enum(["held", "partial", "closed"]);
export type QcHoldStatus = z.infer<typeof QcHoldStatusSchema>;

/**
 * One receipt line's QC-hold ledger row. A receipt lands in hold, not
 * usable stock; qtyReleased moves hold -> usable, qtyReturned /
 * qtyScrapped move hold -> out. Returned/scrapped units never re-enter
 * usable or QC-hold stock: the ledger only ever decreases the hold.
 * receiptLineId is unique per tenant (the idempotency key for replays).
 */
export const QcHoldReceiptSchema = z
  .object({
    id: z.string().uuid(),
    tenantId: z.string().uuid(),
    receiptLineId: z.string().uuid(),
    itemId: z.string().uuid(),
    warehouseId: z.string().uuid(),
    qtyReceived: z.number().int().positive(),
    qtyReleased: z.number().int().nonnegative(),
    qtyReturned: z.number().int().nonnegative(),
    qtyScrapped: z.number().int().nonnegative(),
    status: QcHoldStatusSchema,
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .refine((v) => v.qtyReleased + v.qtyReturned + v.qtyScrapped <= v.qtyReceived, {
    message: "released + returned + scrapped must not exceed received",
  });
export type QcHoldReceipt = z.infer<typeof QcHoldReceiptSchema>;

/** POST /stock/qc-hold: record a receipt into QC-hold (Purchasing on receive). */
export const QcHoldRequestSchema = z.object({
  receiptLineId: z.string().uuid(),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  qty: z.number().int().positive(),
  correlationId: z.string().min(1).max(200).optional(),
});
export type QcHoldRequest = z.infer<typeof QcHoldRequestSchema>;

/** POST /stock/qc-release: move hold -> usable stock (QC pass). */
export const QcReleaseRequestSchema = z.object({
  receiptLineId: z.string().uuid(),
  qty: z.number().int().positive(),
  correlationId: z.string().min(1).max(200).optional(),
});
export type QcReleaseRequest = z.infer<typeof QcReleaseRequestSchema>;

/** POST /stock/qc-dispose: move hold -> out (return/scrap decision).
 * The disposition values are Manufacturing & Quality's QcDisposition
 * (return | scrap) — reused here, not redefined, so the two services
 * can never drift apart on what a disposition means. */
export const QcDisposeRequestSchema = z.object({
  receiptLineId: z.string().uuid(),
  qty: z.number().int().positive(),
  disposition: QcDispositionSchema,
  correlationId: z.string().min(1).max(200).optional(),
});
export type QcDisposeRequest = z.infer<typeof QcDisposeRequestSchema>;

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

// --- Stock lots & production (M4) ---

/** One physical lot of an item in a warehouse. qtyQcHold is never allocatable. */
export const StockLotSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  lotCode: z.string().min(1),
  sourceType: z.string().min(1),
  sourceId: z.string().min(1).nullable(),
  qtyOnHand: z.number().int().nonnegative(),
  qtyAllocated: z.number().int().nonnegative(),
  qtyQcHold: z.number().int().nonnegative(),
  /** M7 recall: set when the lot is declared faulty; a faulty lot is
   * never allocatable and its remaining stock sits in quarantine. */
  faultyAt: z.string().datetime().optional(),
  faultyReason: z.string().min(1).optional(),
  recallId: z.string().uuid().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type StockLot = z.infer<typeof StockLotSchema>;

export const AllocateStockLotsLineSchema = z.object({
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  qty: z.number().int().positive(),
  lotId: z.string().uuid().optional(),
});
export type AllocateStockLotsLine = z.infer<typeof AllocateStockLotsLineSchema>;

/** POST /stock/lots/allocate (Manufacturing allocates for a work order). */
export const AllocateStockLotsSchema = z.object({
  workOrderId: z.string().uuid(),
  idempotencyKey: z.string().min(1).max(200),
  lines: z.array(AllocateStockLotsLineSchema).min(1),
});
export type AllocateStockLots = z.infer<typeof AllocateStockLotsSchema>;

export const StockLotAllocationSchema = z.object({
  id: z.string().uuid(),
  lotId: z.string().uuid(),
  lotCode: z.string().min(1),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  qtyAllocated: z.number().int().nonnegative(),
  qtyConsumed: z.number().int().nonnegative(),
  qtyReturned: z.number().int().nonnegative(),
  qtyScrapped: z.number().int().nonnegative(),
});
export type StockLotAllocation = z.infer<typeof StockLotAllocationSchema>;

export const AllocateStockLotsResultSchema = z.object({
  allocations: z.array(StockLotAllocationSchema),
});
export type AllocateStockLotsResult = z.infer<typeof AllocateStockLotsResultSchema>;

export const SettleStockLotsLineSchema = z
  .object({
    /** Inventory lot-allocation id. */
    allocationId: z.string().uuid(),
    kind: z.enum(["consume", "scrap", "return"]),
    qty: z.number().int().positive(),
    reason: z.string().min(1).max(500).optional(),
  })
  .refine((v) => v.kind !== "scrap" || (v.reason !== undefined && v.reason.length > 0), {
    message: "scrap requires a reason",
  });
export type SettleStockLotsLine = z.infer<typeof SettleStockLotsLineSchema>;

/** POST /stock/lots/settle — record consume/scrap/return against allocations. */
export const SettleStockLotsSchema = z.object({
  workOrderId: z.string().uuid(),
  idempotencyKey: z.string().min(1).max(200),
  lines: z.array(SettleStockLotsLineSchema).min(1),
});
export type SettleStockLots = z.infer<typeof SettleStockLotsSchema>;

/** POST /stock/production-output — finished goods enter usable stock as a lot. */
export const ProductionOutputSchema = z.object({
  workOrderId: z.string().uuid(),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  qty: z.number().int().positive(),
  idempotencyKey: z.string().min(1).max(200),
});
export type ProductionOutput = z.infer<typeof ProductionOutputSchema>;

export const ProductionOutputResultSchema = z.object({
  lot: StockLotSchema,
  stock: StockLevelSchema,
});
export type ProductionOutputResult = z.infer<typeof ProductionOutputResultSchema>;
