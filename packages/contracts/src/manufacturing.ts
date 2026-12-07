import { z } from "zod";

/**
 * Manufacturing & Quality: incoming QC inspection (M3, FactoryMesh brief
 * R-1/R-3). The manufacturing service owns QC inspection; the purchasing
 * service owns receipts (services/purchasing, built by W1 in parallel).
 * A receipt is inspected once: an inspection is created (draft), then
 * decided (pass/fail per receipt line), then failed lines get a
 * disposition (return to supplier / scrap). Every decide/disposition is
 * audited (who decided, what per line, why) and notified to Purchasing
 * so the stock state can follow the decision.
 *
 * QC roles: the `quality` role (platform RoleSchema) is the inspector
 * role; `company_admin` may do everything. Enforced in the QC
 * controller from the membership the TenantAuthGuard attaches.
 */

/** Per-line QC result. */
export const QcResultSchema = z.enum(["pass", "fail"]);
export type QcResult = z.infer<typeof QcResultSchema>;

/** What happens to a failed line: back to the supplier, or scrapped. */
export const QcDispositionSchema = z.enum(["return", "scrap"]);
export type QcDisposition = z.infer<typeof QcDispositionSchema>;

/** Inspection lifecycle: draft until decided; a decided inspection is final. */
export const InspectionStatusSchema = z.enum(["draft", "decided"]);
export type InspectionStatus = z.infer<typeof InspectionStatusSchema>;

/**
 * POST /qc/inspections — open an inspection for a receipt. One
 * inspection per receipt (a second create for the same receipt -> 409).
 */
export const CreateInspectionSchema = z.object({
  receiptId: z.string().uuid(),
  /** Keycloak user id of the inspector opening the inspection. */
  inspectorId: z.string().min(1).max(200),
});
export type CreateInspection = z.infer<typeof CreateInspectionSchema>;

/** One decided receipt line inside a decide request. */
export const QcDecideLineSchema = z.object({
  receiptLineId: z.string().uuid(),
  result: QcResultSchema,
  /** Why the line failed (or any note for a pass). Optional. */
  reason: z.string().min(1).max(500).optional(),
});
export type QcDecideLine = z.infer<typeof QcDecideLineSchema>;

/**
 * POST /qc/inspections/:id/decide — record the QC decision per receipt
 * line. Only a draft inspection can be decided; deciding twice -> 409.
 * The same lines are forwarded to Purchasing
 * POST /receipts/:id/qc (see QcNotifyPurchasingSchema).
 */
export const DecideInspectionSchema = z
  .object({
    lines: z.array(QcDecideLineSchema).min(1),
    /** Who decided (Keycloak user id); the token subject is audited too. */
    decidedBy: z.string().min(1).max(200),
  })
  .refine((value) => new Set(value.lines.map((l) => l.receiptLineId)).size === value.lines.length, {
    message: "receiptLineId must not repeat within one decision",
  });
export type DecideInspection = z.infer<typeof DecideInspectionSchema>;

/** One dispositioned receipt line inside a disposition request. */
export const QcDispositionLineSchema = z.object({
  receiptLineId: z.string().uuid(),
  disposition: QcDispositionSchema,
  /** Why this disposition (required: the audit must record the why). */
  reason: z.string().min(1).max(500),
});
export type QcDispositionLine = z.infer<typeof QcDispositionLineSchema>;

/**
 * POST /qc/inspections/:id/disposition — decide return/scrap for lines
 * already failed. Only failed lines may be dispositioned; a line that
 * passed, was never decided, or already has a disposition -> 409.
 * The same lines are forwarded to Purchasing
 * POST /receipts/:id/disposition.
 */
export const DispositionInspectionSchema = z
  .object({
    lines: z.array(QcDispositionLineSchema).min(1),
    decidedBy: z.string().min(1).max(200),
  })
  .refine((value) => new Set(value.lines.map((l) => l.receiptLineId)).size === value.lines.length, {
    message: "receiptLineId must not repeat within one disposition",
  });
export type DispositionInspection = z.infer<typeof DispositionInspectionSchema>;

/** One receipt line as stored on an inspection. */
export const InspectionLineSchema = z.object({
  id: z.string().uuid(),
  inspectionId: z.string().uuid(),
  receiptLineId: z.string().uuid(),
  /** Null until the inspection is decided. */
  result: QcResultSchema.nullable(),
  reason: z.string().nullable(),
  /** Null until a disposition is recorded (failed lines only). */
  disposition: QcDispositionSchema.nullable(),
  dispositionReason: z.string().nullable(),
  dispositionDecidedBy: z.string().nullable(),
  dispositionDecidedAt: z.string().datetime().nullable(),
  decidedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type InspectionLine = z.infer<typeof InspectionLineSchema>;

/** An inspection with its decided lines (empty while draft). */
export const InspectionSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  receiptId: z.string().uuid(),
  inspectorId: z.string().min(1),
  status: InspectionStatusSchema,
  decidedBy: z.string().nullable(),
  decidedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  lines: z.array(InspectionLineSchema),
});
export type Inspection = z.infer<typeof InspectionSchema>;

/**
 * Body the manufacturing service sends to Purchasing when a QC decision
 * is recorded: POST {PURCHASING_URL}/receipts/:receiptId/qc.
 * `lines` is exactly the decide request's lines; tenantId/decidedBy are
 * included so Purchasing can audit the call on its side (Zod strips
 * unknown fields, so a stricter purchasing schema still accepts this).
 */
export const QcNotifyPurchasingSchema = z.object({
  tenantId: z.string().uuid(),
  decidedBy: z.string().min(1).max(200),
  lines: z.array(QcDecideLineSchema).min(1),
});
export type QcNotifyPurchasing = z.infer<typeof QcNotifyPurchasingSchema>;

/** Body sent to Purchasing POST {PURCHASING_URL}/receipts/:receiptId/disposition. */
export const QcNotifyDispositionSchema = z.object({
  tenantId: z.string().uuid(),
  decidedBy: z.string().min(1).max(200),
  lines: z.array(QcDispositionLineSchema).min(1),
});
export type QcNotifyDisposition = z.infer<typeof QcNotifyDispositionSchema>;

/**
 * Outbox event payloads (ADR-002: audit is written by every service via
 * its outbox, so the platform audit store can ingest these). The
 * manufacturing outbox table holds one row per event, written in the
 * same transaction as the state change.
 */
export const QcDecidedEventPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  inspectionId: z.string().uuid(),
  receiptId: z.string().uuid(),
  /** Who decided, as stated in the request body. */
  decidedBy: z.string().min(1),
  /** Real actor: token subject of the caller. */
  actorUserId: z.string().min(1),
  actorRole: z.string().min(1),
  lines: z.array(
    z.object({
      receiptLineId: z.string().uuid(),
      result: QcResultSchema,
      reason: z.string().nullable(),
    }),
  ),
  occurredAt: z.string().datetime(),
});
export type QcDecidedEventPayload = z.infer<typeof QcDecidedEventPayloadSchema>;

export const QcDispositionedEventPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  inspectionId: z.string().uuid(),
  receiptId: z.string().uuid(),
  decidedBy: z.string().min(1),
  actorUserId: z.string().min(1),
  actorRole: z.string().min(1),
  lines: z.array(
    z.object({
      receiptLineId: z.string().uuid(),
      disposition: QcDispositionSchema,
      reason: z.string().min(1),
    }),
  ),
  occurredAt: z.string().datetime(),
});
export type QcDispositionedEventPayload = z.infer<typeof QcDispositionedEventPayloadSchema>;
