import { describe, expect, it } from "vitest";
import {
  CreateInspectionSchema,
  DecideInspectionSchema,
  DispositionInspectionSchema,
  InspectionSchema,
  QcDecidedEventPayloadSchema,
  QcDispositionedEventPayloadSchema,
  QcNotifyDispositionSchema,
  QcNotifyPurchasingSchema,
  AllocateMaterialsSchema,
  CancelWorkOrderSchema,
  CreateMachineSchema,
  CreateWorkOrderSchema,
  MachineFailureSchema,
  MachineSchema,
  MaterialEventsSchema,
  MoveWorkOrderSchema,
  PlanProductionSchema,
  ProduceResultSchema,
  ProduceSchema,
  ProductionPlanResultSchema,
  ScheduleWorkOrderSchema,
  SerialSchema,
  StartWorkOrderSchema,
  WorkOrderSchema,
} from "./manufacturing.js";

const T1 = "10000000-0000-4000-8000-000000000001";
const RECEIPT = "00000000-0000-4000-8000-000000000601";
const LINE1 = "00000000-0000-4000-8000-000000000701";
const LINE2 = "00000000-0000-4000-8000-000000000702";
const INSPECTION = "00000000-0000-4000-8000-000000000801";
const NOW = "2026-12-07T06:00:00.000Z";

describe("manufacturing QC contracts", () => {
  it("accepts a create-inspection request", () => {
    const parsed = CreateInspectionSchema.parse({ receiptId: RECEIPT, inspectorId: "user-qc-1" });
    expect(parsed.receiptId).toBe(RECEIPT);
  });

  it("rejects a non-UUID receipt id", () => {
    expect(() =>
      CreateInspectionSchema.parse({ receiptId: "not-a-uuid", inspectorId: "user-qc-1" }),
    ).toThrow();
  });

  it("accepts a decide request with pass and fail lines", () => {
    const parsed = DecideInspectionSchema.parse({
      lines: [
        { receiptLineId: LINE1, result: "pass" },
        { receiptLineId: LINE2, result: "fail", reason: "sensor out of tolerance" },
      ],
      decidedBy: "user-qc-1",
    });
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[1]?.reason).toBe("sensor out of tolerance");
  });

  it("rejects a decide with a repeated receipt line or an empty list", () => {
    const line = { receiptLineId: LINE1, result: "pass" as const };
    expect(() => DecideInspectionSchema.parse({ lines: [line, line], decidedBy: "u" })).toThrow();
    expect(() => DecideInspectionSchema.parse({ lines: [], decidedBy: "u" })).toThrow();
    expect(() =>
      DecideInspectionSchema.parse({
        lines: [{ receiptLineId: LINE1, result: "maybe" }],
        decidedBy: "u",
      }),
    ).toThrow();
  });

  it("requires a reason on every disposition line", () => {
    const parsed = DispositionInspectionSchema.parse({
      lines: [{ receiptLineId: LINE2, disposition: "return", reason: "supplier fault" }],
      decidedBy: "user-qc-1",
    });
    expect(parsed.lines[0]?.disposition).toBe("return");
    expect(() =>
      DispositionInspectionSchema.parse({
        lines: [{ receiptLineId: LINE2, disposition: "scrap" }],
        decidedBy: "user-qc-1",
      }),
    ).toThrow();
  });

  it("accepts a full inspection response shape", () => {
    const parsed = InspectionSchema.parse({
      id: INSPECTION,
      tenantId: T1,
      receiptId: RECEIPT,
      inspectorId: "user-qc-1",
      status: "decided",
      decidedBy: "user-qc-1",
      decidedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
      lines: [
        {
          id: "00000000-0000-4000-8000-000000000901",
          inspectionId: INSPECTION,
          receiptLineId: LINE2,
          result: "fail",
          reason: "sensor out of tolerance",
          disposition: "return",
          dispositionReason: "supplier fault",
          dispositionDecidedBy: "user-qc-1",
          dispositionDecidedAt: NOW,
          decidedAt: NOW,
          createdAt: NOW,
        },
      ],
    });
    expect(parsed.lines[0]?.disposition).toBe("return");
  });

  it("builds the fixed Purchasing notification bodies", () => {
    const qc = QcNotifyPurchasingSchema.parse({
      tenantId: T1,
      decidedBy: "user-qc-1",
      lines: [{ receiptLineId: LINE1, result: "pass" }],
    });
    expect(qc.lines[0]?.result).toBe("pass");
    const disp = QcNotifyDispositionSchema.parse({
      tenantId: T1,
      decidedBy: "user-qc-1",
      lines: [{ receiptLineId: LINE2, disposition: "scrap", reason: "beyond repair" }],
    });
    expect(disp.lines[0]?.disposition).toBe("scrap");
  });

  it("accepts the QC outbox event payloads", () => {
    const decided = QcDecidedEventPayloadSchema.parse({
      tenantId: T1,
      inspectionId: INSPECTION,
      receiptId: RECEIPT,
      decidedBy: "user-qc-1",
      actorUserId: "user-qc-1",
      actorRole: "quality",
      lines: [{ receiptLineId: LINE1, result: "pass", reason: null }],
      occurredAt: NOW,
    });
    expect(decided.lines).toHaveLength(1);
    const dispositioned = QcDispositionedEventPayloadSchema.parse({
      tenantId: T1,
      inspectionId: INSPECTION,
      receiptId: RECEIPT,
      decidedBy: "user-qc-1",
      actorUserId: "user-qc-1",
      actorRole: "quality",
      lines: [{ receiptLineId: LINE2, disposition: "return", reason: "supplier fault" }],
      occurredAt: NOW,
    });
    expect(dispositioned.lines[0]?.disposition).toBe("return");
  });
});

const ITEM = "00000000-0000-4000-8000-000000000a01";
const COMP = "00000000-0000-4000-8000-000000000a02";
const WH = "00000000-0000-4000-8000-000000000a03";
const MACHINE = "00000000-0000-4000-8000-000000000a04";
const WO = "00000000-0000-4000-8000-000000000a05";
const ALLOC = "00000000-0000-4000-8000-000000000a06";

const workOrder = {
  id: WO,
  tenantId: T1,
  code: "WO-000001",
  itemId: ITEM,
  warehouseId: WH,
  bomId: "00000000-0000-4000-8000-000000000a07",
  bomVersionId: "00000000-0000-4000-8000-000000000a08",
  bomVersion: 2,
  qtyPlanned: 10,
  qtyProduced: 0,
  qtyCancelled: 0,
  status: "planned" as const,
  machineId: null,
  scheduledStart: null,
  scheduledEnd: null,
  sourceOrderId: null,
  sourceOrderLineId: null,
  pauseReason: null,
  cancelReason: null,
  materials: [
    {
      id: "00000000-0000-4000-8000-000000000a09",
      componentItemId: COMP,
      qtyPerUnit: 1,
      qtyRequired: 10,
      uom: "pcs",
    },
  ],
  allocations: [],
  createdAt: NOW,
  updatedAt: NOW,
  startedAt: null,
  completedAt: null,
};

describe("manufacturing production contracts (M4)", () => {
  it("accepts machine create/failure and the machine shape", () => {
    expect(CreateMachineSchema.parse({ code: "M-1", name: "Line 1" }).code).toBe("M-1");
    expect(MachineFailureSchema.parse({ reason: "motor burnt" }).reason).toBe("motor burnt");
    expect(() => MachineFailureSchema.parse({ reason: "" })).toThrow();
    const m = MachineSchema.parse({
      id: MACHINE,
      tenantId: T1,
      code: "M-1",
      name: "Line 1",
      status: "failed",
      currentWorkOrderId: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(m.status).toBe("failed");
    expect(() => MachineSchema.parse({ ...m, status: "broken" })).toThrow();
  });

  it("accepts a work order with material snapshot and allocations", () => {
    expect(WorkOrderSchema.parse(workOrder).materials[0]?.qtyRequired).toBe(10);
    expect(() => WorkOrderSchema.parse({ ...workOrder, status: "done" })).toThrow();
  });

  it("validates create/plan/schedule/start/move/cancel requests", () => {
    expect(
      CreateWorkOrderSchema.parse({ itemId: ITEM, qtyPlanned: 5, warehouseId: WH }).qtyPlanned,
    ).toBe(5);
    expect(() =>
      CreateWorkOrderSchema.parse({ itemId: ITEM, qtyPlanned: 0, warehouseId: WH }),
    ).toThrow();
    expect(() =>
      CreateWorkOrderSchema.parse({
        itemId: ITEM,
        qtyPlanned: 5,
        warehouseId: WH,
        scheduledStart: NOW,
      }),
    ).toThrow();
    expect(
      PlanProductionSchema.parse({ warehouseId: WH, maxWorkOrderQty: 100 }).maxWorkOrderQty,
    ).toBe(100);
    expect(
      ScheduleWorkOrderSchema.parse({
        machineId: MACHINE,
        scheduledStart: NOW,
        scheduledEnd: "2026-12-07T08:00:00.000Z",
      }).machineId,
    ).toBe(MACHINE);
    expect(() =>
      ScheduleWorkOrderSchema.parse({ machineId: MACHINE, scheduledStart: NOW, scheduledEnd: NOW }),
    ).toThrow();
    expect(StartWorkOrderSchema.parse({}).machineId).toBeUndefined();
    expect(MoveWorkOrderSchema.parse({ machineId: MACHINE, reason: "failure" }).reason).toBe(
      "failure",
    );
    expect(CancelWorkOrderSchema.parse({ reason: "order cancelled" }).reason).toBeTruthy();
    expect(() => CancelWorkOrderSchema.parse({})).toThrow();
  });

  it("validates allocate/material-events/produce; scrap needs a reason", () => {
    expect(AllocateMaterialsSchema.parse({ idempotencyKey: "k1" }).lines).toBeUndefined();
    expect(
      AllocateMaterialsSchema.parse({ idempotencyKey: "k1", lines: [{ itemId: COMP, qty: 3 }] })
        .lines,
    ).toHaveLength(1);
    expect(
      MaterialEventsSchema.parse({
        idempotencyKey: "k2",
        lines: [{ allocationId: ALLOC, kind: "consume", qty: 2 }],
      }).lines,
    ).toHaveLength(1);
    expect(() =>
      MaterialEventsSchema.parse({
        idempotencyKey: "k2",
        lines: [{ allocationId: ALLOC, kind: "scrap", qty: 1 }],
      }),
    ).toThrow();
    expect(ProduceSchema.parse({ qty: 4, idempotencyKey: "k3" }).qty).toBe(4);
    expect(() => ProduceSchema.parse({ qty: 0, idempotencyKey: "k3" })).toThrow();
  });

  it("accepts plan result, serial and produce result shapes", () => {
    const plan = ProductionPlanResultSchema.parse({
      created: [workOrder],
      skipped: [{ orderId: RECEIPT, orderLineId: LINE1, itemId: ITEM, qty: 3, reason: "no_bom" }],
    });
    expect(plan.skipped[0]?.reason).toBe("no_bom");
    const serial = SerialSchema.parse({
      id: "00000000-0000-4000-8000-000000000a10",
      tenantId: T1,
      serial: "WO-000001-000001",
      workOrderId: WO,
      workOrderCode: "WO-000001",
      itemId: ITEM,
      warehouseId: WH,
      producedAt: NOW,
      consumedLots: [
        { itemId: COMP, lotId: "00000000-0000-4000-8000-000000000a11", lotCode: "LOT-1", qty: 1 },
      ],
    });
    expect(serial.consumedLots[0]?.lotCode).toBe("LOT-1");
    expect(ProduceResultSchema.parse({ workOrder, serials: [serial] }).serials).toHaveLength(1);
  });
});
