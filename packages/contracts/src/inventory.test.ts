import { describe, expect, it } from "vitest";
import {
  ConsumeReservationSchema,
  CreateReservationSchema,
  OrderConfirmedPayloadSchema,
  ReservationCreatedPayloadSchema,
  ReservationFailedPayloadSchema,
  ReservationReleasedPayloadSchema,
  ReservationSchema,
  StockLevelSchema,
  StockMovementSchema,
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
      available: 100,
    });
    expect(parsed.available).toBe(100);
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
    for (const kind of ["receive", "reserve", "release", "ship", "adjust", "expire"]) {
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
});
