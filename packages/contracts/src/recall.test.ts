import { describe, expect, it } from "vitest";
import {
  CreateWarrantyClaimSchema,
  DeclareRecallSchema,
  FaultyLotRequestSchema,
  FaultyLotResultSchema,
  RecallBlockRequestSchema,
  RecallCaseSchema,
  RecallRefundRequestSchema,
  RecallReturnRequestSchema,
  RegisterWarrantyBatchSchema,
  RegisterWarrantySchema,
  ResolveWarrantyClaimSchema,
  SerialPlacementSchema,
  VoidWarrantySchema,
  WarrantyRecordSchema,
} from "./recall.js";

const T1 = "10000000-0000-4000-8000-000000000001";
const ITEM = "00000000-0000-4000-8000-000000000101";
const LOT = "00000000-0000-4000-8000-000000000201";
const ORDER = "00000000-0000-4000-8000-000000000301";
const SHIP = "00000000-0000-4000-8000-000000000401";
const WO = "00000000-0000-4000-8000-000000000501";
const SERIAL_ID = "00000000-0000-4000-8000-000000000601";
const RECALL = "00000000-0000-4000-8000-000000000701";
const CUSTOMER = "00000000-0000-4000-8000-000000000801";
const WH = "00000000-0000-4000-8000-000000000901";
const NOW = "2026-12-09T06:00:00.000Z";

describe("recall contracts (M7)", () => {
  it("accepts a declare body and requires lot + reason", () => {
    expect(
      DeclareRecallSchema.parse({
        lotId: LOT,
        reason: "sensor batch faulty",
        idempotencyKey: "r-1",
      }).lotId,
    ).toBe(LOT);
    expect(() => DeclareRecallSchema.parse({ lotId: LOT })).toThrow();
    expect(() => DeclareRecallSchema.parse({ lotId: LOT, reason: "" })).toThrow();
    expect(() => DeclareRecallSchema.parse({ reason: "x" })).toThrow();
    expect(() => DeclareRecallSchema.parse({ lotId: "not-a-uuid", reason: "x" })).toThrow();
  });

  it("accepts a recall case with shipped + unshipped serials and groups", () => {
    const parsed = RecallCaseSchema.parse({
      id: RECALL,
      tenantId: T1,
      code: "TH-000001",
      lotId: LOT,
      lotCode: "LOT-A",
      itemId: ITEM,
      reason: "sensor batch faulty",
      status: "open",
      declaredBy: "user-1",
      declaredAt: NOW,
      serials: [
        {
          serial: "WO-000001-000001",
          serialId: SERIAL_ID,
          itemId: ITEM,
          workOrderId: WO,
          workOrderCode: "WO-000001",
          orderId: ORDER,
          orderCode: "DH-000001",
          customerId: CUSTOMER,
          customerName: "Khach A",
          shipmentId: SHIP,
          shipmentCode: "GH-000001",
          shipmentStatus: "delivered",
          deliveredAt: NOW,
          status: "affected",
        },
        {
          serial: "WO-000001-000002",
          serialId: SERIAL_ID,
          itemId: ITEM,
          workOrderId: WO,
          workOrderCode: "WO-000001",
          status: "returned_quarantine",
        },
      ],
      groups: [
        {
          orderId: ORDER,
          orderCode: "DH-000001",
          customerId: CUSTOMER,
          shipmentId: SHIP,
          shipmentCode: "GH-000001",
          serials: ["WO-000001-000001"],
        },
        { serials: ["WO-000001-000002"] },
      ],
      affectedCount: 2,
      quarantinedLotQty: 7,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(parsed.groups).toHaveLength(2);
    expect(parsed.serials[1]?.orderId).toBeUndefined();
    expect(() => RecallCaseSchema.parse({ ...parsed, status: "pending" })).toThrow();
    expect(() => RecallCaseSchema.parse({ ...parsed, affectedCount: -1 })).toThrow();
  });

  it("accepts return/refund request bodies and rejects bad amounts", () => {
    expect(RecallReturnRequestSchema.parse({ serial: "S1", warehouseId: WH }).serial).toBe("S1");
    expect(() => RecallReturnRequestSchema.parse({})).toThrow();
    expect(
      RecallRefundRequestSchema.parse({
        orderId: ORDER,
        amount: 1_000_000,
        reason: "recall refund",
        idempotencyKey: "rf-1",
      }).amount,
    ).toBe(1_000_000);
    expect(() =>
      RecallRefundRequestSchema.parse({
        orderId: ORDER,
        amount: 0,
        reason: "x",
        idempotencyKey: "rf-1",
      }),
    ).toThrow();
    expect(() =>
      RecallRefundRequestSchema.parse({
        orderId: ORDER,
        amount: 1.5,
        reason: "x",
        idempotencyKey: "k",
      }),
    ).toThrow();
    expect(() =>
      RecallRefundRequestSchema.parse({ orderId: ORDER, amount: 10, reason: "x" }),
    ).toThrow();
  });

  it("accepts placement, block and faulty-lot plumbing shapes", () => {
    expect(
      SerialPlacementSchema.parse({
        serial: "S1",
        orderId: ORDER,
        orderCode: "DH-000001",
        shipmentId: SHIP,
        shipmentCode: "GH-000001",
        shipmentStatus: "delivered",
        deliveredAt: NOW,
        itemId: ITEM,
        active: true,
      }).active,
    ).toBe(true);
    expect(
      RecallBlockRequestSchema.parse({ recallId: RECALL, serials: ["S1"], reason: "faulty" })
        .serials,
    ).toEqual(["S1"]);
    expect(FaultyLotRequestSchema.parse({ reason: "faulty" }).recallId).toBeUndefined();
    expect(
      FaultyLotResultSchema.parse({
        lotId: LOT,
        lotCode: "LOT-A",
        itemId: ITEM,
        warehouseId: WH,
        quarantinedQty: 3,
        qtyOnHand: 3,
      }).quarantinedQty,
    ).toBe(3);
    expect(() =>
      FaultyLotResultSchema.parse({
        lotId: LOT,
        lotCode: "LOT-A",
        itemId: ITEM,
        warehouseId: WH,
        quarantinedQty: -1,
        qtyOnHand: 0,
      }),
    ).toThrow();
  });
});

describe("warranty contracts (M7)", () => {
  it("accepts register bodies and bounds the term", () => {
    expect(RegisterWarrantySchema.parse({ serial: "S1" }).serial).toBe("S1");
    expect(RegisterWarrantySchema.parse({ serial: "S1", termMonths: 24 }).termMonths).toBe(24);
    expect(() => RegisterWarrantySchema.parse({ serial: "S1", termMonths: 0 })).toThrow();
    expect(() => RegisterWarrantySchema.parse({ serial: "S1", termMonths: 121 })).toThrow();
    expect(
      RegisterWarrantyBatchSchema.parse({ serials: ["S1", "S2"], deliveredAt: NOW }).serials,
    ).toHaveLength(2);
    expect(() => RegisterWarrantyBatchSchema.parse({ serials: [], deliveredAt: NOW })).toThrow();
    expect(() => RegisterWarrantyBatchSchema.parse({ serials: ["S1"] })).toThrow();
  });

  it("accepts a warranty record with claims and parts history", () => {
    const parsed = WarrantyRecordSchema.parse({
      id: RECALL,
      tenantId: T1,
      serial: "S1",
      itemId: ITEM,
      orderId: ORDER,
      shipmentId: SHIP,
      customerId: CUSTOMER,
      deliveredAt: NOW,
      termMonths: 12,
      expiresAt: "2027-12-09T06:00:00.000Z",
      status: "active",
      eligible: true,
      claims: [
        {
          id: SERIAL_ID,
          warrantyId: RECALL,
          serial: "S1",
          issue: "sensor dead",
          status: "repaired",
          claimedAt: NOW,
          resolvedAt: NOW,
          outcome: "repair",
          parts: [
            {
              itemId: ITEM,
              lotId: LOT,
              lotCode: "LOT-B",
              qty: 1,
              recordedBy: "tech-1",
              recordedAt: NOW,
            },
          ],
        },
      ],
    });
    expect(parsed.claims[0]?.parts[0]?.qty).toBe(1);
    expect(() => WarrantyRecordSchema.parse({ ...parsed, status: "expired" })).toThrow();
    expect(() => WarrantyRecordSchema.parse({ ...parsed, termMonths: 0 })).toThrow();
  });

  it("accepts claim create/resolve/void bodies", () => {
    expect(CreateWarrantyClaimSchema.parse({ issue: "dead" }).issue).toBe("dead");
    expect(() => CreateWarrantyClaimSchema.parse({ issue: "" })).toThrow();
    expect(
      ResolveWarrantyClaimSchema.parse({
        outcome: "replace",
        replacementSerial: "S2",
        parts: [{ itemId: ITEM, qty: 1 }],
      }).outcome,
    ).toBe("replace");
    expect(() => ResolveWarrantyClaimSchema.parse({ outcome: "refund" })).toThrow();
    expect(() =>
      ResolveWarrantyClaimSchema.parse({ outcome: "repair", parts: [{ itemId: ITEM, qty: 0 }] }),
    ).toThrow();
    expect(VoidWarrantySchema.parse({ reason: "tampered" }).reason).toBe("tampered");
    expect(() => VoidWarrantySchema.parse({})).toThrow();
  });
});
