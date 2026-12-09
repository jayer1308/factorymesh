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

// --- Production (M4): machines, work orders, serials ---

export const MachineStatusSchema = z.enum(["active", "failed", "maintenance"]);
export type MachineStatus = z.infer<typeof MachineStatusSchema>;

export const MachineSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  code: z.string().min(1),
  name: z.string().min(1),
  status: MachineStatusSchema,
  /** The work order currently running on this machine, if any. */
  currentWorkOrderId: z.string().uuid().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Machine = z.infer<typeof MachineSchema>;

export const CreateMachineSchema = z.object({
  code: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
});
export type CreateMachine = z.infer<typeof CreateMachineSchema>;

/** POST /machines/:id/failure — pauses the running job with this reason. */
export const MachineFailureSchema = z.object({
  reason: z.string().min(1).max(500),
});
export type MachineFailure = z.infer<typeof MachineFailureSchema>;

export const WorkOrderStatusSchema = z.enum([
  "planned",
  "scheduled",
  "running",
  "paused",
  "completed",
  "cancelled",
]);
export type WorkOrderStatus = z.infer<typeof WorkOrderStatusSchema>;

/** Material snapshot pinned from the BOM version at work-order creation. */
export const WorkOrderMaterialSchema = z.object({
  id: z.string().uuid(),
  componentItemId: z.string().uuid(),
  qtyPerUnit: z.number().positive(),
  qtyRequired: z.number().int().nonnegative(),
  uom: z.string().min(1),
});
export type WorkOrderMaterial = z.infer<typeof WorkOrderMaterialSchema>;

/** Lot allocation held by a work order (mirrors the inventory allocation). */
export const WorkOrderAllocationSchema = z.object({
  id: z.string().uuid(),
  inventoryAllocationId: z.string().uuid(),
  workOrderId: z.string().uuid(),
  itemId: z.string().uuid(),
  lotId: z.string().uuid(),
  lotCode: z.string().min(1),
  warehouseId: z.string().uuid(),
  qtyAllocated: z.number().int().nonnegative(),
  qtyConsumed: z.number().int().nonnegative(),
  qtyReturned: z.number().int().nonnegative(),
  qtyScrapped: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
});
export type WorkOrderAllocation = z.infer<typeof WorkOrderAllocationSchema>;

export const WorkOrderSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  code: z.string().min(1),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  bomId: z.string().uuid(),
  bomVersionId: z.string().uuid(),
  bomVersion: z.number().int().positive(),
  qtyPlanned: z.number().int().positive(),
  qtyProduced: z.number().int().nonnegative(),
  qtyCancelled: z.number().int().nonnegative(),
  status: WorkOrderStatusSchema,
  machineId: z.string().uuid().nullable(),
  scheduledStart: z.string().datetime().nullable(),
  scheduledEnd: z.string().datetime().nullable(),
  sourceOrderId: z.string().uuid().nullable(),
  sourceOrderLineId: z.string().uuid().nullable(),
  pauseReason: z.string().nullable(),
  cancelReason: z.string().nullable(),
  materials: z.array(WorkOrderMaterialSchema),
  allocations: z.array(WorkOrderAllocationSchema),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  startedAt: z.string().datetime().nullable(),
  completedAt: z.string().datetime().nullable(),
});
export type WorkOrder = z.infer<typeof WorkOrderSchema>;

const windowRefine = (v: { scheduledStart?: string; scheduledEnd?: string }): boolean =>
  (v.scheduledStart === undefined) === (v.scheduledEnd === undefined) &&
  (v.scheduledStart === undefined ||
    v.scheduledEnd === undefined ||
    Date.parse(v.scheduledStart) < Date.parse(v.scheduledEnd));

export const CreateWorkOrderSchema = z
  .object({
    itemId: z.string().uuid(),
    qtyPlanned: z.number().int().positive(),
    warehouseId: z.string().uuid(),
    machineId: z.string().uuid().optional(),
    scheduledStart: z.string().datetime().optional(),
    scheduledEnd: z.string().datetime().optional(),
    sourceOrderId: z.string().uuid().optional(),
    sourceOrderLineId: z.string().uuid().optional(),
  })
  .refine(windowRefine, {
    message: "scheduledStart/scheduledEnd must come as a pair with start before end",
  });
export type CreateWorkOrder = z.infer<typeof CreateWorkOrderSchema>;

/** POST /production/plans — plan work orders from uncovered order demand. */
export const PlanProductionSchema = z.object({
  warehouseId: z.string().uuid(),
  maxWorkOrderQty: z.number().int().positive().optional(),
});
export type PlanProduction = z.infer<typeof PlanProductionSchema>;

export const ProductionPlanSkippedSchema = z.object({
  orderId: z.string().uuid(),
  orderLineId: z.string().uuid(),
  itemId: z.string().uuid(),
  qty: z.number().int().positive(),
  reason: z.string().min(1),
});
export type ProductionPlanSkipped = z.infer<typeof ProductionPlanSkippedSchema>;

export const ProductionPlanResultSchema = z.object({
  created: z.array(WorkOrderSchema),
  skipped: z.array(ProductionPlanSkippedSchema),
});
export type ProductionPlanResult = z.infer<typeof ProductionPlanResultSchema>;

export const ScheduleWorkOrderSchema = z
  .object({
    machineId: z.string().uuid(),
    scheduledStart: z.string().datetime(),
    scheduledEnd: z.string().datetime(),
  })
  .refine((v) => Date.parse(v.scheduledStart) < Date.parse(v.scheduledEnd), {
    message: "scheduledStart must be before scheduledEnd",
  });
export type ScheduleWorkOrder = z.infer<typeof ScheduleWorkOrderSchema>;

export const StartWorkOrderSchema = z.object({
  machineId: z.string().uuid().optional(),
});
export type StartWorkOrder = z.infer<typeof StartWorkOrderSchema>;

export const AllocateMaterialsLineSchema = z.object({
  itemId: z.string().uuid(),
  lotId: z.string().uuid().optional(),
  qty: z.number().int().positive(),
});
export type AllocateMaterialsLine = z.infer<typeof AllocateMaterialsLineSchema>;

/** POST /work-orders/:id/allocate — omitted lines = remaining BOM need. */
export const AllocateMaterialsSchema = z.object({
  idempotencyKey: z.string().min(1).max(200),
  lines: z.array(AllocateMaterialsLineSchema).min(1).optional(),
});
export type AllocateMaterials = z.infer<typeof AllocateMaterialsSchema>;

export const MaterialEventKindSchema = z.enum(["consume", "scrap", "return"]);
export type MaterialEventKind = z.infer<typeof MaterialEventKindSchema>;

export const MaterialEventLineSchema = z
  .object({
    /** Work-order allocation id (not the inventory allocation id). */
    allocationId: z.string().uuid(),
    kind: MaterialEventKindSchema,
    qty: z.number().int().positive(),
    reason: z.string().min(1).max(500).optional(),
  })
  .refine((v) => v.kind !== "scrap" || (v.reason !== undefined && v.reason.length > 0), {
    message: "scrap requires a reason",
  });
export type MaterialEventLine = z.infer<typeof MaterialEventLineSchema>;

export const MaterialEventsSchema = z.object({
  idempotencyKey: z.string().min(1).max(200),
  lines: z.array(MaterialEventLineSchema).min(1),
});
export type MaterialEvents = z.infer<typeof MaterialEventsSchema>;

export const ProduceSchema = z.object({
  qty: z.number().int().positive(),
  idempotencyKey: z.string().min(1).max(200),
});
export type Produce = z.infer<typeof ProduceSchema>;

export const MoveWorkOrderSchema = z
  .object({
    machineId: z.string().uuid(),
    scheduledStart: z.string().datetime().optional(),
    scheduledEnd: z.string().datetime().optional(),
    reason: z.string().min(1).max(500).optional(),
  })
  .refine(windowRefine, {
    message: "scheduledStart/scheduledEnd must come as a pair with start before end",
  });
export type MoveWorkOrder = z.infer<typeof MoveWorkOrderSchema>;

export const CancelWorkOrderSchema = z.object({
  reason: z.string().min(1).max(500),
});
export type CancelWorkOrder = z.infer<typeof CancelWorkOrderSchema>;

export const SerialConsumedLotSchema = z.object({
  itemId: z.string().uuid(),
  lotId: z.string().uuid(),
  lotCode: z.string().min(1),
  qty: z.number().positive(),
});
export type SerialConsumedLot = z.infer<typeof SerialConsumedLotSchema>;

/** One produced unit: unique serial, its work order, lots consumed into it. */
export const SerialSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  serial: z.string().min(1),
  workOrderId: z.string().uuid(),
  workOrderCode: z.string().min(1),
  itemId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  producedAt: z.string().datetime(),
  consumedLots: z.array(SerialConsumedLotSchema),
});
export type Serial = z.infer<typeof SerialSchema>;

export const ProduceResultSchema = z.object({
  workOrder: WorkOrderSchema,
  serials: z.array(SerialSchema),
});
export type ProduceResult = z.infer<typeof ProduceResultSchema>;
