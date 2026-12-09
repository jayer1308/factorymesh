import { z } from "zod";

/**
 * Recall + warranty contracts (M7, GOAL-011).
 *
 * Ownership: recall cases and warranty records live in the
 * Manufacturing service (it owns serial -> consumed-lot traceability).
 * Declaring a material lot faulty snapshots exactly the serials that
 * consumed it, grouped by sales order / shipment / customer (placement
 * resolved from the Orders service at declare time); the faulty lot's
 * remaining stock is quarantined in Inventory and the affected serials
 * are blocked from shipping in Orders, both immediately. Recalled
 * units return into quarantine through the M5 order-return flow and
 * refunds go through the Finance approved-refund flow. Warranty is
 * managed by serial: eligibility from delivery time + term, claims
 * resolve as repair or replace with a parts history.
 */

// --- Recall cases ---

export const RecallStatusSchema = z.enum(["open", "closed"]);
export type RecallStatus = z.infer<typeof RecallStatusSchema>;

export const RecallSerialStatusSchema = z.enum(["affected", "returned_quarantine", "disposed"]);
export type RecallSerialStatus = z.infer<typeof RecallSerialStatusSchema>;

/** One affected serial, snapshotted at declare time. Order/shipment/
 * customer fields are absent when the unit was never shipped. */
export const RecallSerialSchema = z.object({
  serial: z.string().min(1),
  serialId: z.string().uuid(),
  itemId: z.string().uuid(),
  workOrderId: z.string().uuid(),
  workOrderCode: z.string().min(1),
  orderId: z.string().uuid().optional(),
  orderCode: z.string().min(1).optional(),
  customerId: z.string().uuid().optional(),
  customerName: z.string().min(1).optional(),
  shipmentId: z.string().uuid().optional(),
  shipmentCode: z.string().min(1).optional(),
  shipmentStatus: z.string().min(1).optional(),
  deliveredAt: z.string().datetime().optional(),
  status: RecallSerialStatusSchema,
  returnId: z.string().uuid().optional(),
  returnCode: z.string().min(1).optional(),
});
export type RecallSerial = z.infer<typeof RecallSerialSchema>;

/** Affected serials grouped by order + shipment; serials that were
 * never shipped form one group with no order/shipment/customer. */
export const RecallGroupSchema = z.object({
  orderId: z.string().uuid().optional(),
  orderCode: z.string().min(1).optional(),
  customerId: z.string().uuid().optional(),
  customerName: z.string().min(1).optional(),
  shipmentId: z.string().uuid().optional(),
  shipmentCode: z.string().min(1).optional(),
  serials: z.array(z.string().min(1)),
});
export type RecallGroup = z.infer<typeof RecallGroupSchema>;

export const RecallCaseSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  /** TH-###### per-tenant code. */
  code: z.string().min(1),
  lotId: z.string().uuid(),
  lotCode: z.string().min(1),
  /** Item the faulty lot belongs to, when known. */
  itemId: z.string().uuid().optional(),
  reason: z.string().min(1),
  status: RecallStatusSchema,
  declaredBy: z.string().min(1),
  declaredAt: z.string().datetime(),
  serials: z.array(RecallSerialSchema),
  groups: z.array(RecallGroupSchema),
  affectedCount: z.number().int().nonnegative(),
  /** Remaining lot stock moved to quarantine at declare time. */
  quarantinedLotQty: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type RecallCase = z.infer<typeof RecallCaseSchema>;

/** POST /recalls body: declare a material lot faulty (reason required). */
export const DeclareRecallSchema = z.object({
  lotId: z.string().uuid(),
  reason: z.string().min(1).max(1000),
  idempotencyKey: z.string().min(1).max(200).optional(),
});
export type DeclareRecall = z.infer<typeof DeclareRecallSchema>;

/** POST /recalls/:id/returns body: one affected serial back into
 * quarantine through the order-return flow. */
export const RecallReturnRequestSchema = z.object({
  serial: z.string().min(1).max(200),
  warehouseId: z.string().uuid().optional(),
  reason: z.string().min(1).max(500).optional(),
});
export type RecallReturnRequest = z.infer<typeof RecallReturnRequestSchema>;

export const RecallReturnResultSchema = z.object({
  recallId: z.string().uuid(),
  serial: z.string().min(1),
  returnId: z.string().uuid(),
  returnCode: z.string().min(1).optional(),
  status: RecallSerialStatusSchema,
});
export type RecallReturnResult = z.infer<typeof RecallReturnResultSchema>;

/** POST /recalls/dispositions body: Orders reports the audited QC
 * disposition (scrap/repair) of a returned recalled serial, so the
 * recall case marks it disposed synchronously. Idempotent. */
export const RecallDispositionRequestSchema = z.object({
  serial: z.string().min(1).max(200),
  returnId: z.string().uuid().optional(),
  disposition: z.enum(["scrap", "repair"]),
  reason: z.string().min(1).max(500).optional(),
});
export type RecallDispositionRequest = z.infer<typeof RecallDispositionRequestSchema>;

export const RecallDispositionResultSchema = z.object({
  serial: z.string().min(1),
  status: z.literal("disposed"),
  recallIds: z.array(z.string().uuid()),
});
export type RecallDispositionResult = z.infer<typeof RecallDispositionResultSchema>;

/** POST /recalls/:id/refunds body: refund an affected order through
 * the Finance approved-refund flow (amount in whole VND). */
export const RecallRefundRequestSchema = z.object({
  orderId: z.string().uuid(),
  amount: z.number().int().positive(),
  reason: z.string().min(1).max(1000),
  idempotencyKey: z.string().min(1).max(200),
});
export type RecallRefundRequest = z.infer<typeof RecallRefundRequestSchema>;

export const RecallRefundResultSchema = z.object({
  recallId: z.string().uuid(),
  refundId: z.string().uuid(),
  orderId: z.string().uuid(),
  amount: z.number().int().positive(),
  status: z.string().min(1),
});
export type RecallRefundResult = z.infer<typeof RecallRefundResultSchema>;

// --- Warranty by serial ---

export const WarrantyStatusSchema = z.enum(["active", "voided", "replaced"]);
export type WarrantyStatus = z.infer<typeof WarrantyStatusSchema>;

export const WarrantyClaimStatusSchema = z.enum(["open", "repaired", "replaced", "rejected"]);
export type WarrantyClaimStatus = z.infer<typeof WarrantyClaimStatusSchema>;

export const WarrantyClaimOutcomeSchema = z.enum(["repair", "replace"]);
export type WarrantyClaimOutcome = z.infer<typeof WarrantyClaimOutcomeSchema>;

/** One part consumed by a warranty repair/replacement. */
export const WarrantyPartSchema = z.object({
  id: z.string().uuid().optional(),
  itemId: z.string().uuid(),
  itemCode: z.string().min(1).optional(),
  lotId: z.string().uuid().optional(),
  lotCode: z.string().min(1).optional(),
  qty: z.number().int().positive(),
  recordedBy: z.string().min(1),
  recordedAt: z.string().datetime(),
});
export type WarrantyPart = z.infer<typeof WarrantyPartSchema>;

export const WarrantyClaimSchema = z.object({
  id: z.string().uuid(),
  warrantyId: z.string().uuid(),
  serial: z.string().min(1),
  issue: z.string().min(1),
  status: WarrantyClaimStatusSchema,
  claimedAt: z.string().datetime(),
  resolvedAt: z.string().datetime().optional(),
  outcome: WarrantyClaimOutcomeSchema.optional(),
  resolutionNote: z.string().min(1).optional(),
  replacementSerial: z.string().min(1).optional(),
  parts: z.array(WarrantyPartSchema),
});
export type WarrantyClaim = z.infer<typeof WarrantyClaimSchema>;

export const WarrantyRecordSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  serial: z.string().min(1),
  itemId: z.string().uuid(),
  orderId: z.string().uuid().optional(),
  shipmentId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
  /** Warranty start: delivery / proof-of-delivery time. */
  deliveredAt: z.string().datetime(),
  termMonths: z.number().int().positive(),
  expiresAt: z.string().datetime(),
  status: WarrantyStatusSchema,
  eligible: z.boolean(),
  eligibilityReason: z.string().min(1).optional(),
  /** Set on the old unit when a claim replaced it. */
  replacedBySerial: z.string().min(1).optional(),
  /** Set on the replacement unit, pointing back at the old serial. */
  replacesSerial: z.string().min(1).optional(),
  claims: z.array(WarrantyClaimSchema),
});
export type WarrantyRecord = z.infer<typeof WarrantyRecordSchema>;

/** POST /warranties body: register one serial (placement/delivery
 * resolved from Orders when deliveredAt is omitted). */
export const RegisterWarrantySchema = z.object({
  serial: z.string().min(1).max(200),
  termMonths: z.number().int().min(1).max(120).optional(),
  deliveredAt: z.string().datetime().optional(),
});
export type RegisterWarranty = z.infer<typeof RegisterWarrantySchema>;

/** Batch registration (e.g. one delivered shipment's serials). */
export const RegisterWarrantyBatchSchema = z.object({
  serials: z.array(z.string().min(1).max(200)).min(1),
  deliveredAt: z.string().datetime(),
  termMonths: z.number().int().min(1).max(120).optional(),
  orderId: z.string().uuid().optional(),
  shipmentId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
});
export type RegisterWarrantyBatch = z.infer<typeof RegisterWarrantyBatchSchema>;

/** POST /warranties/:serial/claims body. */
export const CreateWarrantyClaimSchema = z.object({
  issue: z.string().min(1).max(1000),
  claimedAt: z.string().datetime().optional(),
});
export type CreateWarrantyClaim = z.infer<typeof CreateWarrantyClaimSchema>;

/** POST /warranties/:serial/claims/:claimId/resolve body. */
export const ResolveWarrantyClaimSchema = z.object({
  outcome: WarrantyClaimOutcomeSchema,
  note: z.string().min(1).max(1000).optional(),
  replacementSerial: z.string().min(1).max(200).optional(),
  parts: z
    .array(
      z.object({
        itemId: z.string().uuid(),
        itemCode: z.string().min(1).optional(),
        lotId: z.string().uuid().optional(),
        lotCode: z.string().min(1).optional(),
        qty: z.number().int().positive(),
      }),
    )
    .optional(),
});
export type ResolveWarrantyClaim = z.infer<typeof ResolveWarrantyClaimSchema>;

/** POST /warranties/:serial/void body. */
export const VoidWarrantySchema = z.object({
  reason: z.string().min(1).max(1000),
});
export type VoidWarranty = z.infer<typeof VoidWarrantySchema>;

// --- Cross-service recall plumbing (Orders / Inventory) ---

/** Where one serial ended up (Orders delivery placement lookup).
 * Only shipped serials have a placement; `active` is false once the
 * unit came back (returned / recalled) and must not ship again. */
export const SerialPlacementSchema = z.object({
  serial: z.string().min(1),
  orderId: z.string().uuid(),
  orderCode: z.string().min(1),
  customerId: z.string().uuid().optional(),
  customerName: z.string().min(1).optional(),
  shipmentId: z.string().uuid(),
  shipmentCode: z.string().min(1),
  shipmentStatus: z.string().min(1),
  deliveredAt: z.string().datetime().optional(),
  itemId: z.string().uuid(),
  active: z.boolean(),
});
export type SerialPlacement = z.infer<typeof SerialPlacementSchema>;

/** POST {ORDERS}/delivery/recall-blocks body: block affected serials
 * from shipping/allocation immediately (idempotent). */
export const RecallBlockRequestSchema = z.object({
  recallId: z.string().uuid(),
  serials: z.array(z.string().min(1).max(200)),
  reason: z.string().min(1).max(1000),
});
export type RecallBlockRequest = z.infer<typeof RecallBlockRequestSchema>;

export const RecallBlockResultSchema = z.object({
  blocked: z.number().int().nonnegative(),
});
export type RecallBlockResult = z.infer<typeof RecallBlockResultSchema>;

/** POST {INVENTORY}/stock/lots/:lotId/quarantine-faulty body: mark a
 * lot faulty and quarantine its remaining stock (idempotent). */
export const FaultyLotRequestSchema = z.object({
  recallId: z.string().uuid().optional(),
  reason: z.string().min(1).max(1000),
});
export type FaultyLotRequest = z.infer<typeof FaultyLotRequestSchema>;

export const FaultyLotResultSchema = z.object({
  lotId: z.string().uuid(),
  lotCode: z.string().min(1),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  quarantinedQty: z.number().int().nonnegative(),
  qtyOnHand: z.number().int().nonnegative(),
});
export type FaultyLotResult = z.infer<typeof FaultyLotResultSchema>;
