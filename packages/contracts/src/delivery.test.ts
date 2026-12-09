import { describe, expect, it } from "vitest";
import {
  CreateOrderReturnSchema,
  CreateShipmentSchema,
  OrderReturnSchema,
  QuarantineDisposeRequestSchema,
  QuarantineLevelSchema,
  RecordProofOfDeliverySchema,
  ReturnQcSchema,
  ShipmentDecisionSchema,
  ShipmentRestoreRequestSchema,
  ShipmentSchema,
} from "./delivery.js";

const T1 = "10000000-0000-4000-8000-000000000001";
const ORDER = "00000000-0000-4000-8000-000000000301";
const LINE = "00000000-0000-4000-8000-000000000401";
const ITEM = "00000000-0000-4000-8000-000000000101";
const WH = "00000000-0000-4000-8000-000000000201";
const SHIP = "00000000-0000-4000-8000-000000000501";
const NOW = "2026-12-09T06:00:00.000Z";

describe("delivery contracts (M5)", () => {
  it("accepts a multi-line shipment create with serials", () => {
    const parsed = CreateShipmentSchema.parse({
      lines: [{ lineId: LINE, qty: 2, serials: ["WO-000001-000001", "WO-000001-000002"] }],
      carrier: "SimCarrier",
      idempotencyKey: "ship-1",
    });
    expect(parsed.lines[0]?.serials).toHaveLength(2);
  });

  it("rejects a shipment create without an idempotency key or lines", () => {
    expect(() => CreateShipmentSchema.parse({ lines: [{ lineId: LINE, qty: 1 }] })).toThrow();
    expect(() => CreateShipmentSchema.parse({ lines: [], idempotencyKey: "k" })).toThrow();
  });

  it("accepts a shipment with POD and waiting status values", () => {
    const shipment = ShipmentSchema.parse({
      id: SHIP,
      tenantId: T1,
      orderId: ORDER,
      code: "GH-000001",
      status: "delivered",
      lines: [{ id: LINE, lineId: LINE, itemId: ITEM, qty: 2, serials: ["S1", "S2"] }],
      proofOfDelivery: { receiverName: "An", deliveredAt: NOW, evidenceRef: "pod-1" },
      attempts: 1,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(shipment.proofOfDelivery?.receiverName).toBe("An");
    expect(() => ShipmentSchema.parse({ ...shipment, status: "lost" })).toThrow();
  });

  it("accepts POD, decision, return and QC bodies", () => {
    expect(
      RecordProofOfDeliverySchema.parse({ receiverName: "An", evidenceRef: "pod-1" }).evidenceRef,
    ).toBe("pod-1");
    expect(ShipmentDecisionSchema.parse({ decision: "reship", reason: "retry" }).decision).toBe(
      "reship",
    );
    expect(() => ShipmentDecisionSchema.parse({ decision: "drop", reason: "x" })).toThrow();
    expect(CreateOrderReturnSchema.parse({ serial: "S1", reason: "faulty" }).serial).toBe("S1");
    expect(ReturnQcSchema.parse({ outcome: "fail" }).outcome).toBe("fail");
    expect(ReturnQcSchema.parse({ outcome: "fail", disposition: "repair" }).disposition).toBe(
      "repair",
    );
  });

  it("accepts an order return in quarantine", () => {
    const ret = OrderReturnSchema.parse({
      id: SHIP,
      tenantId: T1,
      orderId: ORDER,
      shipmentId: SHIP,
      lineId: LINE,
      itemId: ITEM,
      warehouseId: WH,
      serial: "S1",
      reason: "faulty sensor",
      status: "quarantine",
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(ret.status).toBe("quarantine");
  });

  it("accepts inventory restore/quarantine bodies and levels", () => {
    expect(
      ShipmentRestoreRequestSchema.parse({
        reservationId: SHIP,
        qty: 2,
        idempotencyKey: "shipment-restore:x:y",
      }).qty,
    ).toBe(2);
    expect(
      QuarantineDisposeRequestSchema.parse({
        serial: "S1",
        itemId: ITEM,
        warehouseId: WH,
        qty: 1,
        disposition: "scrap",
        idempotencyKey: "k",
      }).disposition,
    ).toBe("scrap");
    expect(QuarantineLevelSchema.parse({ itemId: ITEM, warehouseId: WH, qty: 1 }).qty).toBe(1);
    expect(() => QuarantineLevelSchema.parse({ itemId: ITEM, warehouseId: WH, qty: 0 })).toThrow();
  });
});
