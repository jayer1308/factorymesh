import { describe, expect, it } from "vitest";
import {
  ApprovePrSchema,
  CancelPoSchema,
  CreatePoSchema,
  CreatePrSchema,
  DispositionReceiptSchema,
  isLegalPrTransition,
  overReceiptAllowance,
  OverReceiptPolicySchema,
  PoLineSchema,
  PurchaseOrderSchema,
  PurchaseRequisitionSchema,
  QcReceiptSchema,
  ReceiptCreatedPayloadSchema,
  ReceiptDisposedPayloadSchema,
  ReceiptQcPassedPayloadSchema,
  ReceiptSchema,
  ReceivePoSchema,
  remainingToReceive,
  UpsertOverReceiptPolicySchema,
} from "./purchasing.js";

const T1 = "10000000-0000-4000-8000-000000000001";
const ITEM = "00000000-0000-4000-8000-000000000001";
const WH = "00000000-0000-4000-8000-000000000099";

describe("purchasing contracts", () => {
  it("accepts a valid PR create / approve and rejects an empty line set", () => {
    const parsed = CreatePrSchema.parse({
      supplierId: T1,
      requestedBy: "user-1",
      lines: [{ itemId: ITEM, qty: 10, unitPrice: 100 }],
    });
    expect(parsed.lines).toHaveLength(1);
    expect(ApprovePrSchema.parse({ approvedBy: "admin-1" }).approvedBy).toBe("admin-1");
    expect(CreatePrSchema.safeParse({ supplierId: T1, requestedBy: "u", lines: [] }).success).toBe(
      false,
    );
  });

  it("accepts a valid PR / PO / receipt and enforces the line invariants", () => {
    const pr = PurchaseRequisitionSchema.parse({
      id: ITEM,
      tenantId: T1,
      supplierId: T1,
      code: "PR-ABCDEFGH",
      status: "draft",
      requestedBy: "user-1",
      approvedBy: null,
      totalAmount: 1000,
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
      lines: [
        {
          id: ITEM,
          prId: ITEM,
          itemId: ITEM,
          qty: 10,
          unitPrice: 100,
          lineTotal: 1000,
        },
      ],
    });
    expect(pr.status).toBe("draft");
    const po = PurchaseOrderSchema.parse({
      id: ITEM,
      tenantId: T1,
      prId: ITEM,
      supplierId: T1,
      code: "PO-ABCDEFGH",
      status: "partially_received",
      totalAmount: 1000,
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
      lines: [
        {
          id: ITEM,
          poId: ITEM,
          prLineId: null,
          itemId: ITEM,
          qtyOrdered: 10,
          qtyReceived: 6,
          qtyQcPassed: 4,
          qtyQcFailed: 2,
          qtyCancelled: 1,
          unitPrice: 100,
          lineTotal: 1000,
        },
      ],
    });
    expect(remainingToReceive(po.lines[0]!)).toBe(3);
    // Over-receipt within tolerance is legitimate (GOAL-006):
    // received + cancelled may exceed ordered...
    expect(
      PoLineSchema.safeParse({ ...po.lines[0], qtyReceived: 11, qtyCancelled: 0 }).success,
    ).toBe(true);
    // ...but QC-passed + QC-failed must still not exceed received.
    expect(PoLineSchema.safeParse({ ...po.lines[0], qtyQcPassed: 5, qtyQcFailed: 2 }).success).toBe(
      false,
    );
    const receipt = ReceiptSchema.parse({
      id: ITEM,
      tenantId: T1,
      poId: ITEM,
      code: "RC-ABCDEFGH",
      status: "pending_qc",
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
      lines: [
        {
          id: ITEM,
          receiptId: ITEM,
          poLineId: ITEM,
          itemId: ITEM,
          warehouseId: WH,
          qtyReceived: 6,
          qtyQcPassed: 0,
          qtyQcFailed: 0,
          qtyDisposed: 0,
          qcResult: "pending",
          disposition: null,
          decidedBy: null,
          reason: null,
          createdAt: "2026-12-04T00:00:00.000Z",
          updatedAt: "2026-12-04T00:00:00.000Z",
        },
      ],
    });
    expect(receipt.status).toBe("pending_qc");
  });

  it("accepts receive / QC / disposition / cancel bodies and rejects bad ones", () => {
    expect(
      ReceivePoSchema.parse({ lines: [{ itemId: ITEM, qty: 3, warehouseId: WH }] }).lines,
    ).toHaveLength(1);
    expect(
      ReceivePoSchema.safeParse({ lines: [{ itemId: ITEM, qty: 0, warehouseId: WH }] }).success,
    ).toBe(false);
    expect(
      QcReceiptSchema.parse({
        lines: [{ receiptLineId: ITEM, result: "fail", reason: "dented" }],
        decidedBy: "qc-1",
      }).lines[0]?.result,
    ).toBe("fail");
    expect(
      QcReceiptSchema.safeParse({
        lines: [{ receiptLineId: ITEM, result: "maybe" }],
        decidedBy: "qc-1",
      }).success,
    ).toBe(false);
    expect(
      DispositionReceiptSchema.parse({
        lines: [{ receiptLineId: ITEM, disposition: "return", reason: "defective" }],
        decidedBy: "qc-1",
      }).lines[0]?.disposition,
    ).toBe("return");
    expect(CreatePoSchema.parse({ prId: ITEM }).prId).toBe(ITEM);
    expect(CancelPoSchema.parse({ lines: [{ itemId: ITEM, qty: 2 }] }).lines).toHaveLength(1);
  });

  it("allows only the defined PR transitions", () => {
    expect(isLegalPrTransition("draft", "approved")).toBe(true);
    expect(isLegalPrTransition("approved", "converted")).toBe(true);
    expect(isLegalPrTransition("draft", "converted")).toBe(false);
    expect(isLegalPrTransition("converted", "approved")).toBe(false);
  });

  it("accepts the receipt event payloads", () => {
    const base = {
      tenantId: T1,
      poId: ITEM,
      receiptId: ITEM,
      correlationId: "corr-1",
    };
    expect(
      ReceiptCreatedPayloadSchema.parse({
        ...base,
        lines: [{ receiptLineId: ITEM, itemId: ITEM, warehouseId: WH, qty: 6 }],
      }).lines,
    ).toHaveLength(1);
    expect(
      ReceiptQcPassedPayloadSchema.parse({
        ...base,
        decidedBy: "qc-1",
        lines: [{ receiptLineId: ITEM, itemId: ITEM, qty: 4 }],
      }).lines[0]?.qty,
    ).toBe(4);
    expect(
      ReceiptDisposedPayloadSchema.parse({
        ...base,
        decidedBy: "qc-1",
        lines: [
          { receiptLineId: ITEM, itemId: ITEM, qty: 2, disposition: "scrap", reason: "broken" },
        ],
      }).lines[0]?.disposition,
    ).toBe("scrap");
  });

  it("accepts the over-receipt policy, upsert body and allowance math (GOAL-006)", () => {
    const policy = OverReceiptPolicySchema.parse({
      tenantId: T1,
      tolerancePercent: 10,
      maxOverQty: null,
      version: 1,
      updatedBy: "u-admin",
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    });
    expect(policy.maxOverQty).toBeNull();
    expect(UpsertOverReceiptPolicySchema.parse({ tolerancePercent: 5 }).maxOverQty).toBeUndefined();
    expect(
      UpsertOverReceiptPolicySchema.parse({ tolerancePercent: 5, maxOverQty: null }).maxOverQty,
    ).toBeNull();
    expect(UpsertOverReceiptPolicySchema.safeParse({ tolerancePercent: 101 }).success).toBe(false);
    expect(UpsertOverReceiptPolicySchema.safeParse({ tolerancePercent: -1 }).success).toBe(false);
    expect(
      UpsertOverReceiptPolicySchema.safeParse({ tolerancePercent: 5, maxOverQty: 0 }).success,
    ).toBe(false);
    expect(
      UpsertOverReceiptPolicySchema.safeParse({ tolerancePercent: 5, maxOverQty: 1.5 }).success,
    ).toBe(false);
    // Allowance: floor of the percent, capped by maxOverQty when set.
    expect(overReceiptAllowance(10, { tolerancePercent: 10, maxOverQty: null })).toBe(1);
    expect(overReceiptAllowance(15, { tolerancePercent: 10, maxOverQty: null })).toBe(1);
    expect(overReceiptAllowance(10, { tolerancePercent: 50, maxOverQty: 2 })).toBe(2);
    expect(overReceiptAllowance(10, { tolerancePercent: 10, maxOverQty: 99 })).toBe(1);
    expect(overReceiptAllowance(10, { tolerancePercent: 0, maxOverQty: null })).toBe(0);
    expect(overReceiptAllowance(10, { tolerancePercent: 100, maxOverQty: null })).toBe(10);
    // No policy = zero tolerance.
    expect(overReceiptAllowance(10, null)).toBe(0);
    expect(overReceiptAllowance(10, undefined)).toBe(0);
  });

  it("accepts overReceiptReason on receive and the over-receipt record on receipt lines", () => {
    const receive = ReceivePoSchema.parse({
      lines: [{ itemId: ITEM, qty: 11, warehouseId: WH }],
      overReceiptReason: "supplier shipped one extra",
    });
    expect(receive.overReceiptReason).toBe("supplier shipped one extra");
    expect(
      ReceivePoSchema.safeParse({
        lines: [{ itemId: ITEM, qty: 11, warehouseId: WH }],
        overReceiptReason: "",
      }).success,
    ).toBe(false);
    expect(
      ReceivePoSchema.safeParse({
        lines: [{ itemId: ITEM, qty: 11, warehouseId: WH }],
        overReceiptReason: "x".repeat(501),
      }).success,
    ).toBe(false);
    const receipt = ReceiptSchema.parse({
      id: ITEM,
      tenantId: T1,
      poId: ITEM,
      code: "RC-ABCDEFGH",
      status: "pending_qc",
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
      lines: [
        {
          id: ITEM,
          receiptId: ITEM,
          poLineId: ITEM,
          itemId: ITEM,
          warehouseId: WH,
          qtyReceived: 11,
          qtyQcPassed: 0,
          qtyQcFailed: 0,
          qtyDisposed: 0,
          qcResult: "pending",
          disposition: null,
          decidedBy: null,
          reason: null,
          qtyOrdered: 10,
          qtyOverReceived: 1,
          overReceiptReason: "supplier shipped one extra",
          tolerancePolicyVersion: 3,
          tolerancePercent: 10,
          createdAt: "2026-12-04T00:00:00.000Z",
          updatedAt: "2026-12-04T00:00:00.000Z",
        },
      ],
    });
    expect(receipt.lines[0]?.qtyOverReceived).toBe(1);
    expect(receipt.lines[0]?.tolerancePolicyVersion).toBe(3);
  });
});
