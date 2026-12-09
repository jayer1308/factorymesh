import { describe, expect, it } from "vitest";
import {
  ConsumeReservationSchema,
  CreateReservationSchema,
  OrderConfirmedPayloadSchema,
  QcDisposeRequestSchema,
  QcHoldReceiptSchema,
  QcHoldRequestSchema,
  QcReleaseRequestSchema,
  ReservationCreatedPayloadSchema,
  ReservationFailedPayloadSchema,
  ReservationReleasedPayloadSchema,
  ReservationSchema,
  StockLevelSchema,
  StockMovementSchema,
  AllocateStockLotsResultSchema,
  AllocateStockLotsSchema,
  ProductionOutputResultSchema,
  ProductionOutputSchema,
  SettleStockLotsSchema,
  StockLotSchema,
  StockMovementKindSchema,
} from "./inventory.js";

const T1 = "10000000-0000-4000-8000-000000000001";
const ITEM = "00000000-0000-4000-8000-000000000101";
const WH = "00000000-0000-4000-8000-000000000201";
const ORDER = "00000000-0000-4000-8000-000000000301";
const LINE = "00000000-0000-4000-8000-000000000401";
const RES = "00000000-0000-4000-8000-000000000501";

describe("inventory contracts", () => {
  it("accepts a valid reservation and maps its fields", () => {
    const parsed = ReservationSchema.parse({
      id: RES,
      tenantId: T1,
      itemId: ITEM,
      warehouseId: WH,
      orderId: ORDER,
      orderLineId: LINE,
      qty: 10,
      consumedQty: 4,
      status: "active",
      expiresAt: "2026-12-04T10:00:00.000Z",
      correlationId: "corr-1",
      createdAt: "2026-12-04T09:00:00.000Z",
    });
    expect(parsed.consumedQty).toBe(4);
    expect(parsed.status).toBe("active");
  });

  it("rejects a reservation with an unknown status or zero qty", () => {
    const good = {
      id: RES,
      tenantId: T1,
      itemId: ITEM,
      warehouseId: WH,
      orderId: ORDER,
      orderLineId: LINE,
      qty: 10,
      consumedQty: 0,
      status: "active",
      expiresAt: "2026-12-04T10:00:00.000Z",
      correlationId: "corr-1",
      createdAt: "2026-12-04T09:00:00.000Z",
    };
    expect(ReservationSchema.safeParse({ ...good, status: "held" }).success).toBe(false);
    expect(ReservationSchema.safeParse({ ...good, qty: 0 }).success).toBe(false);
    expect(ReservationSchema.safeParse({ ...good, consumedQty: 11 }).success).toBe(false);
  });

  it("bounds the reservation TTL to 10..86400 seconds", () => {
    const base = { orderId: ORDER, lineId: LINE, itemId: ITEM, warehouseId: WH, qty: 2 };
    expect(CreateReservationSchema.parse(base).expiresInSec).toBeUndefined();
    expect(CreateReservationSchema.parse({ ...base, expiresInSec: 10 }).expiresInSec).toBe(10);
    expect(CreateReservationSchema.parse({ ...base, expiresInSec: 86400 }).expiresInSec).toBe(
      86400,
    );
    expect(CreateReservationSchema.safeParse({ ...base, expiresInSec: 9 }).success).toBe(false);
    expect(CreateReservationSchema.safeParse({ ...base, expiresInSec: 86401 }).success).toBe(false);
    expect(CreateReservationSchema.safeParse({ ...base, qty: 0 }).success).toBe(false);
  });

  it("requires a positive consume qty", () => {
    expect(ConsumeReservationSchema.parse({ qty: 1 }).qty).toBe(1);
    expect(ConsumeReservationSchema.safeParse({ qty: 0 }).success).toBe(false);
    expect(ConsumeReservationSchema.safeParse({}).success).toBe(false);
  });

  it("derives available stock as onHand - reserved", () => {
    const parsed = StockLevelSchema.parse({
      tenantId: T1,
      itemId: ITEM,
      warehouseId: WH,
      onHand: 120,
      reserved: 20,
      qcHold: 15,
      available: 100,
    });
    expect(parsed.available).toBe(100);
    // QC-hold is not usable: available counts onHand only, never qcHold.
    expect(parsed.qcHold).toBe(15);
    expect(StockLevelSchema.safeParse({ ...parsed, available: -1 }).success).toBe(false);
  });

  it("accepts every movement kind and rejects an unknown one", () => {
    const base = {
      id: "00000000-0000-4000-8000-000000000601",
      tenantId: T1,
      itemId: ITEM,
      warehouseId: WH,
      qty: -3,
      refType: "reservation",
      refId: RES,
      correlationId: "corr-1",
      occurredAt: "2026-12-04T09:30:00.000Z",
    };
    for (const kind of [
      "receive",
      "reserve",
      "release",
      "ship",
      "adjust",
      "expire",
      "qc_hold",
      "qc_release",
      "qc_dispose",
    ]) {
      expect(StockMovementSchema.parse({ ...base, kind }).kind).toBe(kind);
    }
    expect(StockMovementSchema.safeParse({ ...base, kind: "shipped" }).success).toBe(false);
  });

  it("requires at least one line on orders.order.confirmed", () => {
    const good = {
      tenantId: T1,
      orderId: ORDER,
      correlationId: "corr-1",
      lines: [{ lineId: LINE, itemId: ITEM, qty: 5, unitPrice: 1000 }],
      totalAmount: 5000,
    };
    expect(OrderConfirmedPayloadSchema.parse(good).lines).toHaveLength(1);
    expect(OrderConfirmedPayloadSchema.safeParse({ ...good, lines: [] }).success).toBe(false);
    expect(
      OrderConfirmedPayloadSchema.safeParse({
        ...good,
        lines: [{ lineId: LINE, itemId: ITEM, qty: 0, unitPrice: 1000 }],
      }).success,
    ).toBe(false);
  });

  it("requires reservationIds on the created event, one event per order", () => {
    const good = {
      tenantId: T1,
      orderId: ORDER,
      reservationId: RES,
      reservationIds: [RES],
      itemId: ITEM,
      qty: 5,
      lines: [{ reservationId: RES, lineId: LINE, itemId: ITEM, qty: 5 }],
      correlationId: "corr-1",
    };
    expect(ReservationCreatedPayloadSchema.parse(good).reservationIds).toEqual([RES]);
    expect(ReservationCreatedPayloadSchema.safeParse({ ...good, reservationIds: [] }).success).toBe(
      false,
    );
  });

  it("accepts the failed and released payloads", () => {
    expect(
      ReservationFailedPayloadSchema.parse({
        tenantId: T1,
        orderId: ORDER,
        correlationId: "corr-1",
        reason: "insufficient_stock",
        shortfall: [{ itemId: ITEM, requested: 50, available: 3 }],
      }).shortfall[0].available,
    ).toBe(3);
    expect(
      ReservationReleasedPayloadSchema.parse({
        tenantId: T1,
        orderId: ORDER,
        reservationId: RES,
        correlationId: "corr-1",
        reason: "expired",
      }).reason,
    ).toBe("expired");
  });

  it("accepts QC-hold requests and rejects a bad disposition", () => {
    const hold = { receiptLineId: LINE, itemId: ITEM, warehouseId: WH, qty: 10 };
    expect(QcHoldRequestSchema.parse(hold).qty).toBe(10);
    expect(QcHoldRequestSchema.safeParse({ ...hold, qty: 0 }).success).toBe(false);
    expect(QcReleaseRequestSchema.parse({ receiptLineId: LINE, qty: 4 }).qty).toBe(4);
    expect(
      QcDisposeRequestSchema.parse({ receiptLineId: LINE, qty: 6, disposition: "scrap" })
        .disposition,
    ).toBe("scrap");
    expect(
      QcDisposeRequestSchema.safeParse({ receiptLineId: LINE, qty: 6, disposition: "keep" })
        .success,
    ).toBe(false);
  });

  it("rejects a QC-hold receipt whose outflows exceed the receipt", () => {
    const base = {
      id: RES,
      tenantId: T1,
      receiptLineId: LINE,
      itemId: ITEM,
      warehouseId: WH,
      qtyReceived: 10,
      qtyReleased: 0,
      qtyReturned: 0,
      qtyScrapped: 0,
      status: "held",
      createdAt: "2026-12-07T09:00:00.000Z",
      updatedAt: "2026-12-07T09:00:00.000Z",
    };
    expect(QcHoldReceiptSchema.parse(base).status).toBe("held");
    expect(QcHoldReceiptSchema.safeParse({ ...base, qtyReleased: 6, qtyScrapped: 5 }).success).toBe(
      false,
    );
  });
});

const NOW = "2026-12-07T06:00:00.000Z";
const LOT = "00000000-0000-4000-8000-000000000601";
const WO = "00000000-0000-4000-8000-000000000602";
const ALLOC = "00000000-0000-4000-8000-000000000603";

describe("inventory production lot contracts (M4)", () => {
  it("accepts a stock lot and the production movement kinds", () => {
    const lot = StockLotSchema.parse({
      id: LOT,
      tenantId: T1,
      itemId: ITEM,
      warehouseId: WH,
      lotCode: "LOT-1",
      sourceType: "receipt",
      sourceId: null,
      qtyOnHand: 90,
      qtyAllocated: 10,
      qtyQcHold: 0,
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(lot.lotCode).toBe("LOT-1");
    for (const kind of [
      "production_allocate",
      "production_consume",
      "production_return",
      "production_scrap",
      "production_output",
    ]) {
      expect(StockMovementKindSchema.parse(kind)).toBe(kind);
    }
  });

  it("validates allocate/settle/output requests and results", () => {
    expect(
      AllocateStockLotsSchema.parse({
        workOrderId: WO,
        idempotencyKey: "k1",
        lines: [{ itemId: ITEM, warehouseId: WH, qty: 10 }],
      }).lines,
    ).toHaveLength(1);
    expect(
      AllocateStockLotsResultSchema.parse({
        allocations: [
          {
            id: ALLOC,
            lotId: LOT,
            lotCode: "LOT-1",
            itemId: ITEM,
            warehouseId: WH,
            qtyAllocated: 10,
            qtyConsumed: 0,
            qtyReturned: 0,
            qtyScrapped: 0,
          },
        ],
      }).allocations[0]?.qtyAllocated,
    ).toBe(10);
    expect(
      SettleStockLotsSchema.parse({
        workOrderId: WO,
        idempotencyKey: "k2",
        lines: [{ allocationId: ALLOC, kind: "consume", qty: 4 }],
      }).lines,
    ).toHaveLength(1);
    expect(() =>
      SettleStockLotsSchema.parse({
        workOrderId: WO,
        idempotencyKey: "k2",
        lines: [{ allocationId: ALLOC, kind: "scrap", qty: 1 }],
      }),
    ).toThrow();
    expect(
      ProductionOutputSchema.parse({
        workOrderId: WO,
        itemId: ITEM,
        warehouseId: WH,
        qty: 5,
        idempotencyKey: "k3",
      }).qty,
    ).toBe(5);
    const result = ProductionOutputResultSchema.parse({
      lot: {
        id: LOT,
        tenantId: T1,
        itemId: ITEM,
        warehouseId: WH,
        lotCode: "WO-000001",
        sourceType: "production",
        sourceId: WO,
        qtyOnHand: 5,
        qtyAllocated: 0,
        qtyQcHold: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      stock: {
        tenantId: T1,
        itemId: ITEM,
        warehouseId: WH,
        onHand: 5,
        reserved: 0,
        qcHold: 0,
        available: 5,
      },
    });
    expect(result.stock.onHand).toBe(5);
  });
});
