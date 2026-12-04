import { beforeEach, describe, expect, it } from "vitest";
import { SalesService, type InventoryConsumeResult } from "./sales.service";
import { createFakeDb, fakePool, type FakeDb } from "../test/fake-db";
import { SagaSweeperService } from "../saga/saga-sweeper.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const ITEM_A = "00000000-0000-4000-8000-000000000001";
const ITEM_B = "00000000-0000-4000-8000-000000000002";

function errorOf(err: unknown): { code?: string; status?: number; message?: string } {
  const response = (err as { response?: unknown }).response;
  if (typeof response === "object" && response !== null) {
    return response as { code?: string; status?: number; message?: string };
  }
  return { message: err instanceof Error ? err.message : String(err) };
}

describe("SalesService — state machine", () => {
  let db: FakeDb;
  let service: SalesService;

  beforeEach(() => {
    db = createFakeDb();
    service = new SalesService(fakePool(db), async () => ({ ok: true }));
  });

  async function makeOrder() {
    return service.createOrder(T1, {
      lines: [
        { itemId: ITEM_A, qty: 10, unitPrice: 100 },
        { itemId: ITEM_B, qty: 5, unitPrice: 50 },
      ],
    });
  }

  it("creates an order in draft with revision 1 and a revision snapshot", async () => {
    const order = await makeOrder();
    expect(order.status).toBe("draft");
    expect(order.currentRevision).toBe(1);
    expect(order.totalAmount).toBe(1250);
    expect(order.lines).toHaveLength(2);
    expect(order.lines[0]?.qtyOrdered).toBe(10);
    const revisions = await service.listRevisions(T1, order.id);
    expect(revisions).toHaveLength(1);
    expect(revisions[0]?.revision).toBe(1);
    expect(revisions[0]?.totalAmount).toBe(1250);
  });

  it("rejects confirming twice and closing from draft (400 ORDER_STATE_INVALID)", async () => {
    const order = await makeOrder();
    const close = service.closeOrder(T1, order.id);
    await expect(close).rejects.toMatchObject({ response: { code: "ORDER_STATE_INVALID" } });
    await service.confirmOrder(T1, order.id);
    const again = service.confirmOrder(T1, order.id);
    await expect(again).rejects.toMatchObject({
      response: { code: "ORDER_STATE_INVALID" },
    });
    const confirmed = await service.getOrder(T1, order.id);
    expect(confirmed.status).toBe("confirmed");
    expect(confirmed.sagaStatus).toBe("in_progress");
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0]?.["event_type"]).toBe("orders.order.confirmed");
    const envelope = db.outbox[0]?.["payload"] as { payload: { lines: unknown[] } };
    expect(envelope.payload.lines).toHaveLength(2);
  });

  it("cancelling a partially shipped order cancels only the unshipped remainder", async () => {
    const order = await makeOrder();
    await service.confirmOrder(T1, order.id);
    const saga = db.sagas[0];
    if (!saga) throw new Error("no saga");
    await service.applyReservationCreated(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000101",
      itemId: ITEM_A,
      qty: 10,
      correlationId: String(saga["correlation_id"]),
    });
    await service.applyReservationCreated(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000102",
      itemId: ITEM_B,
      qty: 5,
      correlationId: String(saga["correlation_id"]),
    });
    await service.applyPaymentPaid(T1, {
      tenantId: T1,
      orderId: order.id,
      paymentId: "00000000-0000-4000-8000-000000000201",
      amount: 1250,
      correlationId: String(saga["correlation_id"]),
    });
    const reserved = await service.getOrder(T1, order.id);
    expect(reserved.status).toBe("reserved");
    const shipped = await service.shipOrder(
      T1,
      order.id,
      { lineId: reserved.lines[0]?.id, qty: 4 },
      "user-token",
      "key-1",
    );
    expect(shipped.status).toBe("partially_shipped");
    expect(shipped.lines[0]?.qtyShipped).toBe(4);
    const cancelled = await service.cancelOrder(T1, order.id);
    expect(cancelled.status).toBe("cancelled");
    // Line A: ordered 10, shipped 4, remaining 6 cancelled.
    expect(cancelled.lines[0]?.qtyOrdered).toBe(10);
    expect(cancelled.lines[0]?.qtyShipped).toBe(4);
    expect(cancelled.lines[0]?.qtyCancelled).toBe(6);
    expect(cancelled.lines[0]?.qtyReserved).toBe(0);
    // Line B: ordered 5, shipped 0, all 5 cancelled.
    expect(cancelled.lines[1]?.qtyOrdered).toBe(5);
    expect(cancelled.lines[1]?.qtyShipped).toBe(0);
    expect(cancelled.lines[1]?.qtyCancelled).toBe(5);
    expect(cancelled.lines[1]?.qtyReserved).toBe(0);
    // Cancelled is terminal: a further close is refused.
    await expect(service.closeOrder(T1, order.id)).rejects.toMatchObject({
      response: { code: "ORDER_STATE_INVALID" },
    });
  });

  it("cancelling a reserved order zeroes reservations and fails the saga", async () => {
    const order = await makeOrder();
    await service.confirmOrder(T1, order.id);
    const saga = db.sagas[0];
    if (!saga) throw new Error("no saga");
    const corr = String(saga["correlation_id"]);
    await service.applyReservationCreated(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000101",
      itemId: ITEM_A,
      qty: 10,
      correlationId: corr,
    });
    await service.applyReservationCreated(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000102",
      itemId: ITEM_B,
      qty: 5,
      correlationId: corr,
    });
    await service.applyPaymentPaid(T1, {
      tenantId: T1,
      orderId: order.id,
      paymentId: "00000000-0000-4000-8000-000000000201",
      amount: 1250,
      correlationId: corr,
    });
    const cancelled = await service.cancelOrder(T1, order.id);
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.lines[0]?.qtyCancelled).toBe(10);
    expect(cancelled.lines[0]?.qtyReserved).toBe(0);
    // Cancel publishes ONE orders.saga.compensate listing both held
    // reservations (Inventory is its only handler).
    const releases = db.outbox.filter((r) => r["event_type"] === "orders.saga.compensate");
    expect(releases).toHaveLength(1);
    const payload = releases[0]?.["payload"] as { payload: Record<string, unknown> };
    expect(payload.payload["reservationIds"]).toEqual([
      "00000000-0000-4000-8000-000000000101",
      "00000000-0000-4000-8000-000000000102",
    ]);
  });
});

describe("SalesService — revisions", () => {
  let db: FakeDb;
  let service: SalesService;

  beforeEach(() => {
    db = createFakeDb();
    service = new SalesService(fakePool(db), async () => ({ ok: true }));
  });

  it("PATCH creates a new revision, recomputes totals, old revision unchanged", async () => {
    const order = await service.createOrder(T1, {
      lines: [{ itemId: ITEM_A, qty: 10, unitPrice: 100 }],
    });
    await service.confirmOrder(T1, order.id);
    const lineId = order.lines[0]?.id ?? "";
    const revised = await service.reviseOrder(T1, order.id, {
      lines: [{ lineId, itemId: ITEM_A, qty: 12, unitPrice: 120 }],
    });
    expect(revised.currentRevision).toBe(2);
    expect(revised.totalAmount).toBe(1440);
    expect(revised.lines[0]?.qtyOrdered).toBe(12);
    // R-5: the reserved quantity is recomputed from the current revision.
    expect(revised.lines[0]?.qtyReserved).toBe(12);
    const old = await service.getRevision(T1, order.id, 1);
    expect(old.revision).toBe(1);
    expect(old.totalAmount).toBe(1000);
    expect(old.lines[0]?.qtyOrdered).toBe(10);
    expect(old.lines[0]?.unitPrice).toBe(100);
    const current = await service.getRevision(T1, order.id, 2);
    expect(current.totalAmount).toBe(1440);
    await expect(service.getRevision(T1, order.id, 3)).rejects.toMatchObject({
      response: { code: "NOT_FOUND" },
    });
  });

  it("refuses to revise below shipped+cancelled and to remove a reserved line", async () => {
    const order = await service.createOrder(T1, {
      lines: [
        { itemId: ITEM_A, qty: 10, unitPrice: 100 },
        { itemId: ITEM_B, qty: 5, unitPrice: 50 },
      ],
    });
    await service.confirmOrder(T1, order.id);
    const saga = db.sagas[0];
    const corr = String(saga?.["correlation_id"]);
    await service.applyReservationCreated(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000101",
      itemId: ITEM_A,
      qty: 10,
      correlationId: corr,
    });
    const lineA = order.lines[0]?.id ?? "";
    const lineB = order.lines[1]?.id ?? "";
    // Removing line A (reserved) is refused.
    await expect(
      service.reviseOrder(T1, order.id, {
        lines: [{ lineId: lineB, itemId: ITEM_B, qty: 5, unitPrice: 50 }],
      }),
    ).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
    // Shrinking line B below zero is a schema error; shrinking A below
    // its reserved quantity clamps reserved instead of failing.
    const revised = await service.reviseOrder(T1, order.id, {
      lines: [
        { lineId: lineA, itemId: ITEM_A, qty: 6, unitPrice: 100 },
        { lineId: lineB, itemId: ITEM_B, qty: 5, unitPrice: 50 },
      ],
    });
    expect(revised.lines[0]?.qtyOrdered).toBe(6);
    expect(revised.lines[0]?.qtyReserved).toBe(6);
    expect(revised.totalAmount).toBe(850);
  });

  it("refuses to revise a closed order", async () => {
    const order = await service.createOrder(T1, {
      lines: [{ itemId: ITEM_A, qty: 2, unitPrice: 10 }],
    });
    await service.cancelOrder(T1, order.id);
    await expect(
      service.reviseOrder(T1, order.id, {
        lines: [{ lineId: order.lines[0]?.id, itemId: ITEM_A, qty: 3, unitPrice: 10 }],
      }),
    ).rejects.toMatchObject({ response: { code: "ORDER_STATE_INVALID" } });
  });
});

describe("SalesService — ship idempotency", () => {
  let db: FakeDb;
  let consumeCalls: number;
  let consumeResult: InventoryConsumeResult;
  let service: SalesService;

  beforeEach(() => {
    db = createFakeDb();
    consumeCalls = 0;
    consumeResult = { ok: true };
    service = new SalesService(fakePool(db), async () => {
      consumeCalls += 1;
      return consumeResult;
    });
  });

  async function reservedOrder() {
    const order = await service.createOrder(T1, {
      lines: [{ itemId: ITEM_A, qty: 10, unitPrice: 100 }],
    });
    await service.confirmOrder(T1, order.id);
    const saga = db.sagas[0];
    const corr = String(saga?.["correlation_id"]);
    await service.applyReservationCreated(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000101",
      itemId: ITEM_A,
      qty: 10,
      correlationId: corr,
    });
    await service.applyPaymentPaid(T1, {
      tenantId: T1,
      orderId: order.id,
      paymentId: "00000000-0000-4000-8000-000000000201",
      amount: 1000,
      correlationId: corr,
    });
    return service.getOrder(T1, order.id);
  }

  it("same clientMutationId twice consumes inventory once and returns the original result", async () => {
    const order = await reservedOrder();
    const lineId = order.lines[0]?.id ?? "";
    const first = await service.shipOrder(
      T1,
      order.id,
      { lineId, qty: 4 },
      "user-token",
      "mutation-1",
    );
    expect(first.lines[0]?.qtyShipped).toBe(4);
    // Shipping consumes the reservation: reserved drops with shipped.
    expect(first.lines[0]?.qtyReserved).toBe(6);
    expect(consumeCalls).toBe(1);
    const second = await service.shipOrder(
      T1,
      order.id,
      { lineId, qty: 4 },
      "user-token",
      "mutation-1",
    );
    expect(second).toEqual(first);
    expect(consumeCalls).toBe(1);
    const after = await service.getOrder(T1, order.id);
    expect(after.lines[0]?.qtyShipped).toBe(4);
    // A different key ships again (remaining 6).
    const third = await service.shipOrder(
      T1,
      order.id,
      { lineId, qty: 6 },
      "user-token",
      "mutation-2",
    );
    expect(third.status).toBe("shipped");
    expect(consumeCalls).toBe(2);
  });

  it("requires an idempotency key and refuses a ship past the remaining qty", async () => {
    const order = await reservedOrder();
    const lineId = order.lines[0]?.id ?? "";
    await expect(
      service.shipOrder(T1, order.id, { lineId, qty: 1 }, "user-token"),
    ).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
    const err = await service
      .shipOrder(T1, order.id, { lineId, qty: 11 }, "user-token", "mutation-x")
      .catch((e: unknown) => errorOf(e));
    expect(err.code).toBe("SHIP_CONFLICT");
    expect(consumeCalls).toBe(0);
  });

  it("inventory unreachable -> 502 and the order is unchanged", async () => {
    const order = await reservedOrder();
    consumeResult = { ok: false, message: "inventory unreachable" };
    const lineId = order.lines[0]?.id ?? "";
    const err = await service
      .shipOrder(T1, order.id, { lineId, qty: 2 }, "user-token", "mutation-9")
      .catch((e: unknown) => errorOf(e));
    expect(err.code).toBe("INVENTORY_UNREACHABLE");
    const after = await service.getOrder(T1, order.id);
    expect(after.status).toBe("reserved");
    expect(after.lines[0]?.qtyShipped).toBe(0);
    expect(db.inbox).toHaveLength(0);
  });
});

describe("SalesService — saga event handlers", () => {
  let db: FakeDb;
  let service: SalesService;

  beforeEach(() => {
    db = createFakeDb();
    service = new SalesService(fakePool(db), async () => ({ ok: true }));
  });

  async function confirmedOrder() {
    const order = await service.createOrder(T1, {
      lines: [
        { itemId: ITEM_A, qty: 10, unitPrice: 100 },
        { itemId: ITEM_B, qty: 5, unitPrice: 50 },
      ],
    });
    await service.confirmOrder(T1, order.id);
    const saga = db.sagas[0];
    return { order, corr: String(saga?.["correlation_id"]) };
  }

  it("reservation.created for every line publishes finance.payment.requested once", async () => {
    const { order, corr } = await confirmedOrder();
    await service.applyReservationCreated(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000101",
      itemId: ITEM_A,
      qty: 10,
      correlationId: corr,
    });
    // Only one line reserved: no payment request yet.
    expect(db.outbox.filter((r) => r["event_type"] === "finance.payment.requested")).toHaveLength(
      0,
    );
    await service.applyReservationCreated(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000102",
      itemId: ITEM_B,
      qty: 5,
      correlationId: corr,
    });
    const requested = db.outbox.filter((r) => r["event_type"] === "finance.payment.requested");
    expect(requested).toHaveLength(1);
    const payload = requested[0]?.["payload"] as { payload: Record<string, unknown> };
    expect(payload.payload["amount"]).toBe(1250);
    expect(payload.payload["correlationId"]).toBe(corr);
    const after = await service.getOrder(T1, order.id);
    expect(after.lines[0]?.qtyReserved).toBe(10);
    expect(after.lines[0]?.reservationId).toBe("00000000-0000-4000-8000-000000000101");
    // Replaying the same reservation.created is a no-op (idempotent).
    await service.applyReservationCreated(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000101",
      itemId: ITEM_A,
      qty: 10,
      correlationId: corr,
    });
    expect(db.outbox.filter((r) => r["event_type"] === "finance.payment.requested")).toHaveLength(
      1,
    );
  });

  it("canonical reservation.created (one event, lines[]) reserves every line at once", async () => {
    const { order, corr } = await confirmedOrder();
    const lineA = order.lines[0]?.id ?? "";
    const lineB = order.lines[1]?.id ?? "";
    // This is the shape the real Inventory service publishes: one event
    // per order, lines[] carrying every reservation. Before the fix the
    // handler only attached the first line and the saga stalled.
    await service.applyReservationCreated(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000101",
      reservationIds: [
        "00000000-0000-4000-8000-000000000101",
        "00000000-0000-4000-8000-000000000102",
      ],
      itemId: ITEM_A,
      qty: 10,
      lines: [
        {
          reservationId: "00000000-0000-4000-8000-000000000101",
          lineId: lineA,
          itemId: ITEM_A,
          qty: 10,
        },
        {
          reservationId: "00000000-0000-4000-8000-000000000102",
          lineId: lineB,
          itemId: ITEM_B,
          qty: 5,
        },
      ],
      correlationId: corr,
    });
    const requested = db.outbox.filter((r) => r["event_type"] === "finance.payment.requested");
    expect(requested).toHaveLength(1);
    const after = await service.getOrder(T1, order.id);
    expect(after.lines[0]?.qtyReserved).toBe(10);
    expect(after.lines[0]?.reservationId).toBe("00000000-0000-4000-8000-000000000101");
    expect(after.lines[1]?.qtyReserved).toBe(5);
    expect(after.lines[1]?.reservationId).toBe("00000000-0000-4000-8000-000000000102");
    // Replaying the same canonical event is a no-op (idempotent).
    await service.applyReservationCreated(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000101",
      reservationIds: [
        "00000000-0000-4000-8000-000000000101",
        "00000000-0000-4000-8000-000000000102",
      ],
      itemId: ITEM_A,
      qty: 10,
      lines: [
        {
          reservationId: "00000000-0000-4000-8000-000000000101",
          lineId: lineA,
          itemId: ITEM_A,
          qty: 10,
        },
        {
          reservationId: "00000000-0000-4000-8000-000000000102",
          lineId: lineB,
          itemId: ITEM_B,
          qty: 5,
        },
      ],
      correlationId: corr,
    });
    expect(db.outbox.filter((r) => r["event_type"] === "finance.payment.requested")).toHaveLength(
      1,
    );
  });

  it("reservation.failed creates purchase demands, flags shortage, saga -> shortage", async () => {
    const { order, corr } = await confirmedOrder();
    await service.applyReservationFailed(T1, {
      tenantId: T1,
      orderId: order.id,
      correlationId: corr,
      reason: "insufficient stock",
      shortfall: [
        { itemId: ITEM_A, requested: 10, available: 4 },
        { itemId: ITEM_B, requested: 5, available: 5 },
      ],
    });
    const demands = await service.listDemands(T1, order.id);
    expect(demands).toHaveLength(1);
    expect(demands[0]?.itemId).toBe(ITEM_A);
    expect(demands[0]?.qty).toBe(6);
    expect(demands[0]?.kind).toBe("purchase");
    expect(demands[0]?.reason).toMatch(/defaulted to purchase/);
    const after = await service.getOrder(T1, order.id);
    expect(after.shortage).toBe(true);
    expect(after.sagaStatus).toBe("shortage");
    // Replaying the failure does not duplicate the demand.
    await service.applyReservationFailed(T1, {
      tenantId: T1,
      orderId: order.id,
      correlationId: corr,
      reason: "insufficient stock",
      shortfall: [{ itemId: ITEM_A, requested: 10, available: 4 }],
    });
    expect(await service.listDemands(T1, order.id)).toHaveLength(1);
  });

  it("refuses a reservation event whose order disagrees with its saga correlation", async () => {
    const { order, corr } = await confirmedOrder();
    const otherOrder = await service.createOrder(T1, {
      lines: [{ itemId: ITEM_A, qty: 1, unitPrice: 10 }],
    });
    await expect(
      service.applyReservationCreated(T1, {
        tenantId: T1,
        orderId: otherOrder.id,
        reservationId: "00000000-0000-4000-8000-000000000101",
        itemId: ITEM_A,
        qty: 1,
        correlationId: corr,
      }),
    ).rejects.toThrow(/belongs to order/);
    // Neither order was touched and no payment was requested.
    expect((await service.getOrder(T1, order.id)).lines[0]?.qtyReserved).toBe(0);
    expect((await service.getOrder(T1, otherOrder.id)).lines[0]?.qtyReserved).toBe(0);
    expect(db.outbox.filter((r) => r["event_type"] === "finance.payment.requested")).toHaveLength(
      0,
    );
  });

  it("payment.failed fails the saga and leaves the order confirmed", async () => {
    const { order, corr } = await confirmedOrder();
    await service.applyPaymentFailed(T1, {
      tenantId: T1,
      orderId: order.id,
      correlationId: corr,
      reason: "payment declined",
    });
    const after = await service.getOrder(T1, order.id);
    expect(after.status).toBe("confirmed");
    expect(after.sagaStatus).toBe("failed");
  });

  it("reservation.released reconciles the line (reserved -> 0)", async () => {
    const { order, corr } = await confirmedOrder();
    await service.applyReservationCreated(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000101",
      itemId: ITEM_A,
      qty: 10,
      correlationId: corr,
    });
    await service.applyReservationReleased(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000101",
      correlationId: corr,
      reason: "expired",
    });
    const after = await service.getOrder(T1, order.id);
    expect(after.lines[0]?.qtyReserved).toBe(0);
    expect(after.lines[0]?.reservationId).toBeNull();
  });
});

describe("SagaSweeperService — timeout + compensation", () => {
  it("fails a stale saga, reconciles the lines and publishes one compensate event", async () => {
    const db = createFakeDb();
    const service = new SalesService(fakePool(db), async () => ({ ok: true }));
    const order = await service.createOrder(T1, {
      lines: [{ itemId: ITEM_A, qty: 3, unitPrice: 10 }],
    });
    await service.confirmOrder(T1, order.id);
    const saga = db.sagas[0];
    const corr = String(saga?.["correlation_id"]);
    await service.applyReservationCreated(T1, {
      tenantId: T1,
      orderId: order.id,
      reservationId: "00000000-0000-4000-8000-000000000101",
      itemId: ITEM_A,
      qty: 3,
      correlationId: corr,
    });
    // Age the saga step past the timeout (default 30000ms).
    if (saga) saga["step_started_at"] = new Date(Date.now() - 60000);
    const sweeper = new SagaSweeperService(fakePool(db));
    const failed = await sweeper.checkTimeouts();
    expect(failed).toBe(1);
    expect(db.sagas[0]?.["status"]).toBe("failed");
    expect(String(db.sagas[0]?.["failure_reason"])).toMatch(/timed out/);
    const releases = db.outbox.filter((r) => r["event_type"] === "orders.saga.compensate");
    expect(releases).toHaveLength(1);
    const payload = releases[0]?.["payload"] as { payload: Record<string, unknown> };
    expect(payload.payload["reason"]).toBe("saga timeout compensation");
    expect(payload.payload["reservationIds"]).toEqual(["00000000-0000-4000-8000-000000000101"]);
    // A second sweep finds nothing to fail.
    expect(await sweeper.checkTimeouts()).toBe(0);
    const after = await service.getOrder(T1, order.id);
    expect(after.sagaStatus).toBe("failed");
    expect(after.status).toBe("confirmed");
    // The timed-out saga's line no longer counts the released hold.
    expect(after.lines[0]?.qtyReserved).toBe(0);
    expect(after.lines[0]?.reservationId).toBeNull();
  });

  it("does not fail a fresh saga", async () => {
    const db = createFakeDb();
    const service = new SalesService(fakePool(db), async () => ({ ok: true }));
    const order = await service.createOrder(T1, {
      lines: [{ itemId: ITEM_A, qty: 1, unitPrice: 10 }],
    });
    await service.confirmOrder(T1, order.id);
    const sweeper = new SagaSweeperService(fakePool(db));
    expect(await sweeper.checkTimeouts()).toBe(0);
    expect(db.sagas[0]?.["status"]).toBe("in_progress");
  });
});

describe("SalesService — quotes", () => {
  it("creates, confirms and rejects a second confirm", async () => {
    const db = createFakeDb();
    const service = new SalesService(fakePool(db), async () => ({ ok: true }));
    const quote = await service.createQuote(T1, {
      lines: [{ itemId: ITEM_A, qty: 2, unitPrice: 25 }],
    });
    expect(quote.status).toBe("draft");
    expect(quote.totalAmount).toBe(50);
    const confirmed = await service.confirmQuote(T1, quote.id);
    expect(confirmed.status).toBe("confirmed");
    await expect(service.confirmQuote(T1, quote.id)).rejects.toMatchObject({
      response: { code: "ORDER_STATE_INVALID" },
    });
    await expect(service.getQuote(T1, "no-such-id")).rejects.toMatchObject({
      response: { code: "NOT_FOUND" },
    });
  });
});
