import { z } from "zod";

/**
 * Delivery contracts (M5, GOAL-009 R-1/R-2/R-3).
 *
 * Ownership: shipments and order returns live in the Orders service;
 * Inventory owns the stock side (shipment-restore + quarantine).
 * A shipment records its lines, quantities and the exact serials
 * shipped; proof of delivery is recorded per shipment. A failed
 * delivery waits for an explicit reship / return-to-stock decision.
 * A returned unit is received into quarantine and only re-enters
 * usable stock after a QC pass.
 */

export const ShipmentStatusSchema = z.enum([
  "in_transit",
  "delivered",
  "waiting",
  "returned_to_stock",
]);
export type ShipmentStatus = z.infer<typeof ShipmentStatusSchema>;

export const ShipmentLineSchema = z.object({
  id: z.string().uuid(),
  lineId: z.string().uuid(),
  itemId: z.string().uuid(),
  qty: z.number().int().positive(),
  serials: z.array(z.string().min(1)),
});
export type ShipmentLine = z.infer<typeof ShipmentLineSchema>;

export const ProofOfDeliverySchema = z.object({
  receiverName: z.string().min(1),
  deliveredAt: z.string().datetime(),
  evidenceRef: z.string().min(1),
});
export type ProofOfDelivery = z.infer<typeof ProofOfDeliverySchema>;

export const ShipmentSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  code: z.string().min(1),
  status: ShipmentStatusSchema,
  carrier: z.string().min(1).optional(),
  trackingCode: z.string().min(1).optional(),
  lines: z.array(ShipmentLineSchema),
  proofOfDelivery: ProofOfDeliverySchema.optional(),
  failureReason: z.string().min(1).optional(),
  attempts: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Shipment = z.infer<typeof ShipmentSchema>;

/** POST /orders/:orderId/shipments body. Serials, when present, name
 * every unit of the line (count must equal qty). */
export const CreateShipmentLineSchema = z.object({
  lineId: z.string().uuid(),
  qty: z.number().int().positive(),
  serials: z.array(z.string().min(1)).optional(),
});
export type CreateShipmentLine = z.infer<typeof CreateShipmentLineSchema>;

export const CreateShipmentSchema = z.object({
  lines: z.array(CreateShipmentLineSchema).min(1),
  carrier: z.string().min(1).max(200).optional(),
  trackingCode: z.string().min(1).max(200).optional(),
  idempotencyKey: z.string().min(1).max(200),
});
export type CreateShipment = z.infer<typeof CreateShipmentSchema>;

/** POST /shipments/:id/proof-of-delivery body. */
export const RecordProofOfDeliverySchema = z.object({
  receiverName: z.string().min(1).max(200),
  deliveredAt: z.string().datetime().optional(),
  evidenceRef: z.string().min(1).max(500),
});
export type RecordProofOfDelivery = z.infer<typeof RecordProofOfDeliverySchema>;

/** POST /shipments/:id/fail body. */
export const FailShipmentSchema = z.object({
  reason: z.string().min(1).max(500),
});
export type FailShipment = z.infer<typeof FailShipmentSchema>;

/** POST /shipments/:id/decision body (only from waiting). */
export const ShipmentDecisionSchema = z.object({
  decision: z.enum(["reship", "return_to_stock"]),
  reason: z.string().min(1).max(500),
});
export type ShipmentDecision = z.infer<typeof ShipmentDecisionSchema>;

export const OrderReturnStatusSchema = z.enum(["quarantine", "qc_passed", "qc_failed"]);
export type OrderReturnStatus = z.infer<typeof OrderReturnStatusSchema>;

export const ReturnDispositionSchema = z.enum(["scrap", "repair"]);
export type ReturnDisposition = z.infer<typeof ReturnDispositionSchema>;

export const OrderReturnSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  shipmentId: z.string().uuid(),
  lineId: z.string().uuid(),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  /** RT-###### per-tenant code (absent on seeded/legacy rows). */
  code: z.string().min(1).optional(),
  serial: z.string().min(1),
  reason: z.string().min(1),
  status: OrderReturnStatusSchema,
  qcOutcome: z.enum(["pass", "fail"]).optional(),
  disposition: ReturnDispositionSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type OrderReturn = z.infer<typeof OrderReturnSchema>;

/** POST /orders/:orderId/returns body (one serial per return). */
export const CreateOrderReturnSchema = z.object({
  serial: z.string().min(1).max(200),
  reason: z.string().min(1).max(500),
  warehouseId: z.string().uuid().optional(),
});
export type CreateOrderReturn = z.infer<typeof CreateOrderReturnSchema>;

/** POST /returns/:id/qc body. Fail defaults to scrap disposition. */
export const ReturnQcSchema = z.object({
  outcome: z.enum(["pass", "fail"]),
  disposition: ReturnDispositionSchema.optional(),
  reason: z.string().min(1).max(500).optional(),
});
export type ReturnQc = z.infer<typeof ReturnQcSchema>;

// --- Inventory side: shipment-restore + quarantine (M5) ---

/** POST /stock/shipment-restore body: reverses one consume, once per key. */
export const ShipmentRestoreRequestSchema = z.object({
  reservationId: z.string().uuid(),
  qty: z.number().int().positive(),
  idempotencyKey: z.string().min(1).max(200),
});
export type ShipmentRestoreRequest = z.infer<typeof ShipmentRestoreRequestSchema>;

/** POST /stock/quarantine body: a returned unit into quarantine. */
export const QuarantineReceiveRequestSchema = z.object({
  serial: z.string().min(1).max(200),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  qty: z.number().int().positive(),
  idempotencyKey: z.string().min(1).max(200),
});
export type QuarantineReceiveRequest = z.infer<typeof QuarantineReceiveRequestSchema>;

/** POST /stock/quarantine/release body: QC pass, quarantine -> usable. */
export const QuarantineReleaseRequestSchema = z.object({
  serial: z.string().min(1).max(200),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  qty: z.number().int().positive(),
  idempotencyKey: z.string().min(1).max(200),
});
export type QuarantineReleaseRequest = z.infer<typeof QuarantineReleaseRequestSchema>;

/** POST /stock/quarantine/dispose body: QC fail, quarantine -> out. */
export const QuarantineDisposeRequestSchema = z.object({
  serial: z.string().min(1).max(200),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  qty: z.number().int().positive(),
  disposition: ReturnDispositionSchema,
  idempotencyKey: z.string().min(1).max(200),
});
export type QuarantineDisposeRequest = z.infer<typeof QuarantineDisposeRequestSchema>;

/** One quarantine level row (GET /stock/quarantine, qty > 0 only). */
export const QuarantineLevelSchema = z.object({
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  qty: z.number().int().positive(),
});
export type QuarantineLevel = z.infer<typeof QuarantineLevelSchema>;

/** Result of a quarantine receive/release/dispose. qty is the record
 * quantity; quarantine is the stock row's quarantine level after. */
export const QuarantineRecordResultSchema = z.object({
  serial: z.string().min(1),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  qty: z.number().int().positive(),
  quarantine: z.number().int().nonnegative(),
  status: z.enum(["quarantine", "released", "disposed"]),
  disposition: ReturnDispositionSchema.optional(),
});
export type QuarantineRecordResult = z.infer<typeof QuarantineRecordResultSchema>;
