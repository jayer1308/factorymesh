import { z } from "zod";
import { QcDispositionSchema } from "./inventory.js";
import { DocumentLineUomSchema, lineConversionFields } from "./catalog.js";

/**
 * Purchasing contracts (M3, FactoryMesh brief R-1..R-5).
 *
 * Ownership: the Purchasing service owns purchase requisitions (PRs),
 * purchase orders (POs) and receipts. Manufacturing & Quality owns the
 * incoming QC inspection (it calls the receipt QC/disposition endpoints
 * below); Inventory owns stock movements and usable stock — a receipt
 * lands in QC-hold there (see QcHoldRequestSchema in inventory.ts) and
 * only becomes usable stock on a QC pass.
 *
 * Every record carries its tenant; PO codes are unique per tenant.
 * Money amounts are numbers (NUMERIC in the DB, mapped to JS numbers
 * on read); quantities are integers >= 0.
 */

// --- purchase requisitions ----------------------------------------------

/** PR statuses (M3 state machine). */
export const PrStatusSchema = z.enum(["draft", "approved", "converted"]);
export type PrStatus = z.infer<typeof PrStatusSchema>;

/**
 * Allowed PR transitions. `approve` is draft -> approved; creating a PO
 * moves approved -> converted. Anything else -> 400 PR_STATE_INVALID.
 */
export const PR_TRANSITIONS: Record<PrStatus, readonly PrStatus[]> = {
  draft: ["approved"],
  approved: ["converted"],
  converted: [],
};

/** True when `to` is a legal transition from `from`. */
export function isLegalPrTransition(from: PrStatus, to: PrStatus): boolean {
  return (PR_TRANSITIONS[from] ?? []).includes(to);
}

export const PrLineSchema = z.object({
  id: z.string().uuid(),
  prId: z.string().uuid(),
  itemId: z.string().uuid(),
  itemCode: z.string().min(1).optional(),
  /** Quantity in the item's base unit (boxes x 10 on a box-of-10 line). */
  qty: z.number().int().positive(),
  unitPrice: z.number().nonnegative(),
  lineTotal: z.number().nonnegative(),
  ...lineConversionFields,
});
export type PrLine = z.infer<typeof PrLineSchema>;

export const PurchaseRequisitionSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  supplierId: z.string().uuid(),
  code: z.string().min(1),
  status: PrStatusSchema,
  requestedBy: z.string().min(1),
  approvedBy: z.string().min(1).nullable(),
  totalAmount: z.number().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  lines: z.array(PrLineSchema),
});
export type PurchaseRequisition = z.infer<typeof PurchaseRequisitionSchema>;

export const CreatePrLineSchema = z.object({
  itemId: z.string().uuid(),
  itemCode: z.string().min(1).optional(),
  qty: z.number().int().positive(),
  /** Omit for base unit; "box-of-10" = qty is boxes, unitPrice is per box. */
  uom: DocumentLineUomSchema.optional(),
  unitPrice: z.number().nonnegative(),
});
export type CreatePrLine = z.infer<typeof CreatePrLineSchema>;

export const CreatePrSchema = z.object({
  supplierId: z.string().uuid(),
  requestedBy: z.string().min(1),
  lines: z.array(CreatePrLineSchema).min(1),
});
export type CreatePr = z.infer<typeof CreatePrSchema>;

export const ApprovePrSchema = z.object({
  approvedBy: z.string().min(1),
});
export type ApprovePr = z.infer<typeof ApprovePrSchema>;

// --- purchase orders -----------------------------------------------------

/** PO statuses (M3 state machine). */
export const PoStatusSchema = z.enum(["open", "partially_received", "fully_received", "cancelled"]);
export type PoStatus = z.infer<typeof PoStatusSchema>;

/**
 * One PO line. qtyReceived/qtyQcPassed/qcFailed/qtyCancelled are
 * maintained by the Purchasing service from its receipts; the stock
 * itself lives in Inventory (QC-hold until a pass).
 */
export const PoLineSchema = z
  .object({
    id: z.string().uuid(),
    poId: z.string().uuid(),
    prLineId: z.string().uuid().nullable(),
    itemId: z.string().uuid(),
    itemCode: z.string().min(1).optional(),
    /** Quantity in the item's base unit (boxes x 10 on a box-of-10 line). */
    qtyOrdered: z.number().int().positive(),
    qtyReceived: z.number().int().nonnegative(),
    qtyQcPassed: z.number().int().nonnegative(),
    qtyQcFailed: z.number().int().nonnegative(),
    qtyCancelled: z.number().int().nonnegative(),
    unitPrice: z.number().nonnegative(),
    lineTotal: z.number().nonnegative(),
    ...lineConversionFields,
  })
  // No received+cancelled <= ordered refine: over-receipt within the
  // tenant's tolerance policy (GOAL-006) legitimately makes
  // qtyReceived exceed qtyOrdered. The Purchasing service enforces
  // the tolerance bound at receive time.
  .refine((v) => v.qtyQcPassed + v.qtyQcFailed <= v.qtyReceived, {
    message: "QC-passed + QC-failed must not exceed received",
  });
export type PoLine = z.infer<typeof PoLineSchema>;

/** Remaining quantity that may still be received for a line. */
export function remainingToReceive(line: {
  qtyOrdered: number;
  qtyReceived: number;
  qtyCancelled: number;
}): number {
  return line.qtyOrdered - line.qtyReceived - line.qtyCancelled;
}

export const PurchaseOrderSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  prId: z.string().uuid(),
  supplierId: z.string().uuid(),
  code: z.string().min(1),
  status: PoStatusSchema,
  totalAmount: z.number().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  lines: z.array(PoLineSchema),
});
export type PurchaseOrder = z.infer<typeof PurchaseOrderSchema>;

export const CreatePoSchema = z.object({
  prId: z.string().uuid(),
});
export type CreatePo = z.infer<typeof CreatePoSchema>;

export const ReceivePoLineSchema = z.object({
  itemId: z.string().uuid(),
  qty: z.number().int().positive(),
  /** Omit for base unit; "box-of-10" = qty is boxes received. */
  uom: DocumentLineUomSchema.optional(),
  warehouseId: z.string().uuid(),
});
export type ReceivePoLine = z.infer<typeof ReceivePoLineSchema>;

export const ReceivePoSchema = z.object({
  lines: z.array(ReceivePoLineSchema).min(1),
  /**
   * Why goods beyond the ordered quantity are being accepted.
   * Required iff any line over-receives (portion beyond remaining
   * ordered-cancelled, in base units after box-of-10 conversion);
   * the service refuses with OVER_RECEIPT_REASON_REQUIRED when an
   * over-receipt within tolerance arrives without it.
   */
  overReceiptReason: z.string().min(1).max(500).optional(),
});
export type ReceivePo = z.infer<typeof ReceivePoSchema>;

// --- over-receipt tolerance policy (GOAL-006) ----------------------------

/**
 * Tenant-scoped over-receipt tolerance. Allowed cumulative
 * over-received quantity per PO line =
 * min(floor(qtyOrdered * tolerancePercent / 100), maxOverQty if set).
 * No policy configured = zero tolerance (exact M3 refusal).
 * Version starts at 1 and increments on every change; receipt lines
 * snapshot the version/percent they were accepted under.
 */
export const OverReceiptPolicySchema = z.object({
  tenantId: z.string().uuid(),
  tolerancePercent: z.number().min(0).max(100),
  maxOverQty: z.number().int().positive().nullable(),
  version: z.number().int().positive(),
  updatedBy: z.string().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type OverReceiptPolicy = z.infer<typeof OverReceiptPolicySchema>;

/** PUT over-receipt-policy body (full replacement of the policy). */
export const UpsertOverReceiptPolicySchema = z.object({
  tolerancePercent: z.number().min(0).max(100),
  maxOverQty: z.number().int().positive().nullable().optional(),
});
export type UpsertOverReceiptPolicy = z.infer<typeof UpsertOverReceiptPolicySchema>;

/**
 * Allowed cumulative over-received quantity (base units) for a PO
 * line ordered at `qtyOrdered` under `policy`. No policy = 0.
 */
export function overReceiptAllowance(
  qtyOrdered: number,
  policy: Pick<OverReceiptPolicy, "tolerancePercent" | "maxOverQty"> | null | undefined,
): number {
  if (!policy) return 0;
  const byPercent = Math.floor((qtyOrdered * policy.tolerancePercent) / 100);
  return policy.maxOverQty == null ? byPercent : Math.min(byPercent, policy.maxOverQty);
}

export const CancelPoLineSchema = z.object({
  itemId: z.string().uuid(),
  qty: z.number().int().positive(),
});
export type CancelPoLine = z.infer<typeof CancelPoLineSchema>;

export const CancelPoSchema = z.object({
  lines: z.array(CancelPoLineSchema).min(1),
});
export type CancelPo = z.infer<typeof CancelPoSchema>;

// --- receipts + incoming QC ----------------------------------------------

/** Receipt statuses (M3). */
export const ReceiptStatusSchema = z.enum(["pending_qc", "partially_inspected", "inspected"]);
export type ReceiptStatus = z.infer<typeof ReceiptStatusSchema>;

/** QC outcome of one receipt line. */
export const ReceiptLineQcResultSchema = z.enum(["pending", "pass", "fail"]);
export type ReceiptLineQcResult = z.infer<typeof ReceiptLineQcResultSchema>;

/** One received line, in QC-hold until its QC outcome is decided. */
export const ReceiptLineSchema = z.object({
  id: z.string().uuid(),
  receiptId: z.string().uuid(),
  poLineId: z.string().uuid(),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  /** Quantity in the item's base unit (boxes x 10 on a box-of-10 receipt). */
  qtyReceived: z.number().int().positive(),
  qtyQcPassed: z.number().int().nonnegative(),
  qtyQcFailed: z.number().int().nonnegative(),
  qtyDisposed: z.number().int().nonnegative(),
  qcResult: ReceiptLineQcResultSchema,
  /** return-to-supplier or scrap; set only after a fail + disposition. */
  disposition: QcDispositionSchema.nullable(),
  /** Who decided the QC outcome / disposition (from the request body). */
  decidedBy: z.string().min(1).nullable(),
  reason: z.string().min(1).nullable(),
  /**
   * Over-receipt record (GOAL-006), present only on lines that
   * over-received: the PO line's ordered quantity snapshot, the
   * portion of THIS receipt beyond remaining ordered-cancelled
   * (base units), the reason given, and the tolerance policy
   * version/percent in force. Absent on every other line, so
   * pre-GOAL-006 documents stay byte-identical.
   */
  qtyOrdered: z.number().int().positive().optional(),
  qtyOverReceived: z.number().int().positive().optional(),
  overReceiptReason: z.string().min(1).max(500).optional(),
  tolerancePolicyVersion: z.number().int().positive().optional(),
  tolerancePercent: z.number().min(0).max(100).optional(),
  ...lineConversionFields,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ReceiptLine = z.infer<typeof ReceiptLineSchema>;

export const ReceiptSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  poId: z.string().uuid(),
  code: z.string().min(1),
  status: ReceiptStatusSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  lines: z.array(ReceiptLineSchema),
});
export type Receipt = z.infer<typeof ReceiptSchema>;

export const QcReceiptLineSchema = z.object({
  receiptLineId: z.string().uuid(),
  result: z.enum(["pass", "fail"]),
  reason: z.string().min(1).max(500).optional(),
});
export type QcReceiptLine = z.infer<typeof QcReceiptLineSchema>;

/**
 * POST /receipts/:id/qc body. Applies to the whole received quantity
 * of each named line (one QC decision per receipt line; split a
 * receipt into two lines to decide part return / part scrap).
 */
export const QcReceiptSchema = z.object({
  lines: z.array(QcReceiptLineSchema).min(1),
  decidedBy: z.string().min(1),
});
export type QcReceipt = z.infer<typeof QcReceiptSchema>;

export const DispositionReceiptLineSchema = z.object({
  receiptLineId: z.string().uuid(),
  disposition: QcDispositionSchema,
  reason: z.string().min(1).max(500),
});
export type DispositionReceiptLine = z.infer<typeof DispositionReceiptLineSchema>;

/**
 * POST /receipts/:id/disposition body. Applies to the whole failed
 * quantity of each named line; the line must have failed QC first.
 */
export const DispositionReceiptSchema = z.object({
  lines: z.array(DispositionReceiptLineSchema).min(1),
  decidedBy: z.string().min(1),
});
export type DispositionReceipt = z.infer<typeof DispositionReceiptSchema>;

// --- event payloads (envelope = contracts EventEnvelopeSchema) ----------

/** purchasing.receipt.created v1 (published by the Purchasing service). */
export const ReceiptCreatedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  poId: z.string().uuid(),
  receiptId: z.string().uuid(),
  correlationId: z.string().min(1),
  lines: z
    .array(
      z.object({
        receiptLineId: z.string().uuid(),
        itemId: z.string().uuid(),
        warehouseId: z.string().uuid(),
        qty: z.number().int().positive(),
      }),
    )
    .min(1),
});
export type ReceiptCreatedPayload = z.infer<typeof ReceiptCreatedPayloadSchema>;

/** purchasing.receipt.qc_passed v1 (one event per QC call with a pass). */
export const ReceiptQcPassedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  poId: z.string().uuid(),
  receiptId: z.string().uuid(),
  correlationId: z.string().min(1),
  decidedBy: z.string().min(1),
  lines: z
    .array(
      z.object({
        receiptLineId: z.string().uuid(),
        itemId: z.string().uuid(),
        qty: z.number().int().positive(),
      }),
    )
    .min(1),
});
export type ReceiptQcPassedPayload = z.infer<typeof ReceiptQcPassedPayloadSchema>;

/** purchasing.receipt.disposed v1 (return / scrap decision applied). */
export const ReceiptDisposedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  poId: z.string().uuid(),
  receiptId: z.string().uuid(),
  correlationId: z.string().min(1),
  decidedBy: z.string().min(1),
  lines: z
    .array(
      z.object({
        receiptLineId: z.string().uuid(),
        itemId: z.string().uuid(),
        qty: z.number().int().positive(),
        disposition: QcDispositionSchema,
        reason: z.string().min(1),
      }),
    )
    .min(1),
});
export type ReceiptDisposedPayload = z.infer<typeof ReceiptDisposedPayloadSchema>;
