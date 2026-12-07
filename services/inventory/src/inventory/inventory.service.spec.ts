import { HttpException } from "@nestjs/common";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { InventoryService } from "./inventory.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const ITEM = "00000000-0000-4000-8000-000000000101";
const WH = "00000000-0000-4000-8000-000000000201";
const WH2 = "00000000-0000-4000-8000-000000000202";
const ORDER = "00000000-0000-4000-8000-000000000301";
const LINE1 = "00000000-0000-4000-8000-000000000401";
const LINE2 = "00000000-0000-4000-8000-000000000402";
const RES = "00000000-0000-4000-8000-000000000501";

function stockRow(overrides: Record<string, unknown> = {}) {
  return {
    tenant_id: T1,
    item_id: ITEM,
    warehouse_id: WH,
    on_hand: 10,
    reserved: 0,
    qc_hold: 0,
    ...overrides,
  };
}

const RECEIPT_LINE = "00000000-0000-4000-8000-000000000601";

function qcHoldRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "00000000-0000-4000-8000-000000000701",
    tenant_id: T1,
    receipt_line_id: RECEIPT_LINE,
    item_id: ITEM,
    warehouse_id: WH,
    qty_received: 10,
    qty_released: 0,
    qty_returned: 0,
    qty_scrapped: 0,
    status: "held",
    created_at: new Date("2026-12-07T09:00:00.000Z"),
    updated_at: new Date("2026-12-07T09:00:00.000Z"),
    ...overrides,
  };
}

function reservationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: RES,
    tenant_id: T1,
    item_id: ITEM,
    warehouse_id: WH,
    order_id: ORDER,
    order_line_id: LINE1,
    qty: 10,
    consumed_qty: 0,
    status: "active",
    expires_at: new Date(Date.now() + 3600_000),
    correlation_id: "corr-1",
    created_at: new Date("2026-12-04T09:00:00.000Z"),
    ...overrides,
  };
}

type QueryResult = { rows: Record<string, unknown>[]; rowCount: number };
type Handler = (sql: string, params?: unknown[]) => QueryResult;

/**
 * Pool stub with connect() for transactions. Every query (pool-level or
 * client-level) is recorded and answered by `impl`; tests assert on the
 * SQL text and on BEGIN/COMMIT/ROLLBACK.
 */
function stubPool(impl: Handler) {
  const calls: { sql: string; params?: unknown[] }[] = [];
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });
    return impl(sql, params);
  });
  const client = { query, release: vi.fn() };
  const pool = {
    query,
    connect: vi.fn(async () => client),
  } as unknown as Pool;
  return { pool, calls };
}

function errorBody(err: unknown): { code: string; message: string } {
  expect(err).toBeInstanceOf(HttpException);
  return (err as HttpException).getResponse() as { code: string; message: string };
}

function expectStatus(err: unknown, status: number): void {
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
}

/** Default handler: TX verbs + inserts succeed, selects return empty. */
function baseHandler(overrides: Partial<Record<string, Handler>> = {}): Handler {
  return (sql: string, params?: unknown[]) => {
    for (const [needle, handler] of Object.entries(overrides)) {
      if (handler && sql.includes(needle)) return handler(sql, params);
    }
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith("INSERT INTO stock_movements") || sql.startsWith("INSERT INTO outbox")) {
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };
}

describe("InventoryService reserve (conditional UPDATE)", () => {
  it("reserves with ONE conditional UPDATE and writes reservation + movement in the same TX", async () => {
    const { pool, calls } = stubPool(
      baseHandler({
        "UPDATE stock SET reserved": () => ({ rows: [stockRow({ reserved: 5 })], rowCount: 1 }),
        "INSERT INTO reservations": (_sql, params) => ({
          rows: [
            reservationRow({
              qty: params?.[5],
              order_line_id: params?.[4],
              warehouse_id: params?.[2],
            }),
          ],
          rowCount: 1,
        }),
      }),
    );
    const service = new InventoryService(pool);
    const reservation = await service.createReservation(T1, {
      orderId: ORDER,
      lineId: LINE1,
      itemId: ITEM,
      warehouseId: WH,
      qty: 5,
    });
    expect(reservation.status).toBe("active");
    expect(reservation.qty).toBe(5);
    expect(reservation.orderLineId).toBe(LINE1);
    expect(calls.map((c) => c.sql)).toContain("BEGIN");
    expect(calls.map((c) => c.sql)).toContain("COMMIT");
    expect(calls.some((c) => c.sql === "ROLLBACK")).toBe(false);
    // The reserve guard is a single conditional UPDATE, never read-then-write.
    const updates = calls.filter((c) => c.sql.includes("UPDATE stock SET reserved"));
    expect(updates).toHaveLength(1);
    expect(updates[0].sql).toContain("(on_hand - reserved) >= $4");
    expect(updates[0].params).toEqual([T1, ITEM, WH, 5]);
    // Reservation + reserve movement in the same TX, no event published
    // for a direct REST reserve (created belongs to the saga path).
    expect(calls.some((c) => c.sql.includes("INSERT INTO reservations"))).toBe(true);
    const movement = calls.find((c) => c.sql.includes("INSERT INTO stock_movements"));
    expect(movement?.params?.[3]).toBe("reserve");
    expect(movement?.params?.[4]).toBe(5);
    expect(calls.some((c) => c.sql.includes("INSERT INTO outbox"))).toBe(false);
  });

  it("returns 409 INSUFFICIENT_STOCK with no rows written when stock is short", async () => {
    const { pool, calls } = stubPool(
      baseHandler({
        "UPDATE stock SET reserved": () => ({ rows: [], rowCount: 0 }),
        "SELECT COALESCE(SUM(on_hand - reserved)": () => ({
          rows: [{ available: 3 }],
          rowCount: 1,
        }),
      }),
    );
    const service = new InventoryService(pool);
    try {
      await service.createReservation(T1, {
        orderId: ORDER,
        lineId: LINE1,
        itemId: ITEM,
        warehouseId: WH,
        qty: 5,
      });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("INSUFFICIENT_STOCK");
      expect(errorBody(err).message).toContain("3");
    }
    expect(calls.map((c) => c.sql)).toContain("ROLLBACK");
    expect(calls.some((c) => c.sql.includes("INSERT INTO reservations"))).toBe(false);
    expect(calls.some((c) => c.sql.includes("INSERT INTO stock_movements"))).toBe(false);
    expect(calls.some((c) => c.sql.includes("INSERT INTO outbox"))).toBe(false);
  });

  it("rejects a bad reservation body with 400", async () => {
    const { pool } = stubPool(baseHandler());
    const service = new InventoryService(pool);
    try {
      await service.createReservation(T1, { orderId: ORDER, qty: 0 });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 400);
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
  });
});

describe("InventoryService consume / release", () => {
  function consumePool(reservation: Record<string, unknown>) {
    return stubPool(
      baseHandler({
        "FROM reservations": () => ({ rows: [reservation], rowCount: 1 }),
        "UPDATE stock SET reserved = reserved -": () => ({ rows: [stockRow()], rowCount: 1 }),
        "UPDATE reservations SET consumed_qty": (_sql, params) => ({
          rows: [reservationRow({ consumed_qty: params?.[1], status: params?.[2] })],
          rowCount: 1,
        }),
        "UPDATE reservations SET status = 'released'": () => ({
          rows: [reservationRow({ status: "released" })],
          rowCount: 1,
        }),
        "UPDATE reservations SET status = 'expired'": () => ({
          rows: [reservationRow({ status: "expired" })],
          rowCount: 1,
        }),
      }),
    );
  }

  it("consumes partially: reserved/on_hand move, reservation stays active", async () => {
    const { pool, calls } = consumePool(reservationRow());
    const service = new InventoryService(pool);
    const result = await service.consumeReservation(T1, RES, { qty: 4 });
    expect(result.status).toBe("active");
    expect(result.consumedQty).toBe(4);
    const stockUpdate = calls.find((c) => c.sql.includes("UPDATE stock SET reserved = reserved -"));
    expect(stockUpdate?.params).toEqual([T1, ITEM, WH, 4]);
    expect(stockUpdate?.sql).toContain("on_hand = on_hand - $4");
    const movement = calls.find((c) => c.sql.includes("INSERT INTO stock_movements"));
    expect(movement?.params?.[3]).toBe("ship");
    expect(movement?.params?.[4]).toBe(-4);
    const outbox = calls.find((c) => c.sql.includes("INSERT INTO outbox"));
    expect(outbox).toBeDefined();
    expect(outbox?.params?.[3]).toBe("inventory.stock.shipped");
    const envelope = JSON.parse(String(outbox?.params?.[4])) as {
      payload: { qty: number; lineId: string };
    };
    expect(envelope.payload.qty).toBe(4);
    expect(envelope.payload.lineId).toBe(LINE1);
  });

  it("consumes fully: the remainder marks the reservation consumed", async () => {
    const { pool } = consumePool(reservationRow({ consumed_qty: 6 }));
    const service = new InventoryService(pool);
    const result = await service.consumeReservation(T1, RES, { qty: 4 });
    expect(result.status).toBe("consumed");
    expect(result.consumedQty).toBe(10);
  });

  it("over-consume returns 409 and touches no stock", async () => {
    const { pool, calls } = consumePool(reservationRow({ consumed_qty: 8 }));
    const service = new InventoryService(pool);
    try {
      await service.consumeReservation(T1, RES, { qty: 5 });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("INSUFFICIENT_STOCK");
    }
    expect(calls.some((c) => c.sql.includes("UPDATE stock SET reserved = reserved -"))).toBe(false);
    expect(calls.some((c) => c.sql.includes("INSERT INTO stock_movements"))).toBe(false);
  });

  it("consume on an expired reservation returns 409 RESERVATION_EXPIRED", async () => {
    const { pool } = consumePool(reservationRow({ status: "expired" }));
    const service = new InventoryService(pool);
    try {
      await service.consumeReservation(T1, RES, { qty: 1 });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("RESERVATION_EXPIRED");
    }
  });

  it("consume on a past-due active reservation expires it inline, then 409s", async () => {
    const { pool, calls } = consumePool(
      reservationRow({ expires_at: new Date(Date.now() - 1000) }),
    );
    const service = new InventoryService(pool);
    try {
      await service.consumeReservation(T1, RES, { qty: 1 });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("RESERVATION_EXPIRED");
    }
    const movement = calls.find((c) => c.sql.includes("INSERT INTO stock_movements"));
    expect(movement?.params?.[3]).toBe("expire");
    const outbox = calls.find((c) => c.sql.includes("INSERT INTO outbox"));
    expect(outbox?.params?.[3]).toBe("inventory.reservation.released");
  });

  it("release returns the held remainder and publishes released", async () => {
    const { pool, calls } = consumePool(reservationRow({ consumed_qty: 2 }));
    const service = new InventoryService(pool);
    const result = await service.releaseReservation(T1, RES);
    expect(result.status).toBe("released");
    const movement = calls.find((c) => c.sql.includes("INSERT INTO stock_movements"));
    expect(movement?.params?.[3]).toBe("release");
    expect(movement?.params?.[4]).toBe(-8);
    const outbox = calls.find((c) => c.sql.includes("INSERT INTO outbox"));
    expect(outbox?.params?.[3]).toBe("inventory.reservation.released");
    const envelope = JSON.parse(String(outbox?.params?.[4])) as {
      payload: { reason: string };
    };
    expect(envelope.payload.reason).toBe("released");
  });

  it("release of a consumed reservation returns 409 RESERVATION_NOT_ACTIVE", async () => {
    const { pool } = consumePool(reservationRow({ status: "consumed", consumed_qty: 10 }));
    const service = new InventoryService(pool);
    try {
      await service.releaseReservation(T1, RES);
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("RESERVATION_NOT_ACTIVE");
    }
  });

  it("get on a missing reservation returns 404", async () => {
    const { pool } = stubPool(baseHandler());
    const service = new InventoryService(pool);
    try {
      await service.getReservation(T1, RES);
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 404);
      expect(errorBody(err).code).toBe("NOT_FOUND");
    }
  });
});

describe("InventoryService reserveForOrder (saga)", () => {
  it("reserves all lines and publishes ONE created event per order", async () => {
    let insertCount = 0;
    const { pool, calls } = stubPool(
      baseHandler({
        "UPDATE stock SET reserved": () => ({ rows: [stockRow()], rowCount: 1 }),
        "INSERT INTO reservations": (_sql, params) => {
          insertCount += 1;
          return {
            rows: [
              reservationRow({
                id: `00000000-0000-4000-8000-00000000050${insertCount}`,
                order_line_id: params?.[4],
                qty: params?.[5],
                warehouse_id: params?.[2],
              }),
            ],
            rowCount: 1,
          };
        },
      }),
    );
    const service = new InventoryService(pool);
    const result = await service.reserveForOrder(
      T1,
      ORDER,
      [
        { lineId: LINE1, itemId: ITEM, qty: 5, unitPrice: 1000, warehouseId: WH },
        { lineId: LINE2, itemId: ITEM, qty: 3, unitPrice: 1000, warehouseId: WH2 },
      ],
      "corr-1",
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reservations).toHaveLength(2);
    expect(calls.some((c) => c.sql === "ROLLBACK")).toBe(false);
    const outbox = calls.filter((c) => c.sql.includes("INSERT INTO outbox"));
    expect(outbox).toHaveLength(1);
    expect(outbox[0].params?.[3]).toBe("inventory.reservation.created");
    const envelope = JSON.parse(String(outbox[0].params?.[4])) as {
      payload: { reservationIds: string[]; lines: unknown[]; orderId: string };
    };
    expect(envelope.payload.orderId).toBe(ORDER);
    expect(envelope.payload.reservationIds).toHaveLength(2);
    expect(envelope.payload.lines).toHaveLength(2);
  });

  it("on ANY line short: rolls back, publishes failed, creates NO reservation rows", async () => {
    const { pool, calls } = stubPool(
      baseHandler({
        "UPDATE stock SET reserved": (_sql, params) =>
          params?.[2] === WH2 ? { rows: [], rowCount: 0 } : { rows: [stockRow()], rowCount: 1 },
        "INSERT INTO reservations": (_sql, params) => ({
          rows: [reservationRow({ order_line_id: params?.[4], qty: params?.[5] })],
          rowCount: 1,
        }),
        "SELECT on_hand, reserved FROM stock": () => ({
          rows: [{ on_hand: 3, reserved: 0 }],
          rowCount: 1,
        }),
      }),
    );
    const service = new InventoryService(pool);
    const result = await service.reserveForOrder(
      T1,
      ORDER,
      [
        { lineId: LINE1, itemId: ITEM, qty: 5, unitPrice: 1000, warehouseId: WH },
        { lineId: LINE2, itemId: ITEM, qty: 5, unitPrice: 1000, warehouseId: WH2 },
      ],
      "corr-1",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("insufficient_stock");
    expect(result.shortfall).toEqual([{ itemId: ITEM, requested: 5, available: 3 }]);
    // The whole TX rolled back: the first line's reservation insert did
    // not survive (no rows remain), stock is unchanged.
    expect(calls.map((c) => c.sql)).toContain("ROLLBACK");
    expect(calls.some((c) => c.sql === "COMMIT")).toBe(false);
    // No created event; exactly one failed event, written after rollback.
    const outbox = calls.filter((c) => c.sql.includes("INSERT INTO outbox"));
    expect(outbox).toHaveLength(1);
    expect(outbox[0].params?.[3]).toBe("inventory.reservation.failed");
    const envelope = JSON.parse(String(outbox[0].params?.[4])) as {
      payload: { shortfall: { available: number }[] };
    };
    expect(envelope.payload.shortfall).toEqual([{ itemId: ITEM, requested: 5, available: 3 }]);
  });

  it("uses the tenant default warehouse when the line has none", async () => {
    const { pool, calls } = stubPool(
      baseHandler({
        "SELECT warehouse_id FROM stock": () => ({
          rows: [{ warehouse_id: WH }],
          rowCount: 1,
        }),
        "UPDATE stock SET reserved": () => ({ rows: [stockRow()], rowCount: 1 }),
        "INSERT INTO reservations": (_sql, params) => ({
          rows: [reservationRow({ warehouse_id: params?.[2] })],
          rowCount: 1,
        }),
      }),
    );
    const service = new InventoryService(pool);
    const result = await service.reserveForOrder(
      T1,
      ORDER,
      [{ lineId: LINE1, itemId: ITEM, qty: 2, unitPrice: 1000 }],
      "corr-1",
    );
    expect(result.ok).toBe(true);
    const update = calls.find((c) => c.sql.includes("UPDATE stock SET reserved"));
    expect(update?.params?.[2]).toBe(WH);
  });

  it("default warehouse is per-item: a warehouse stocking only another item is not chosen", async () => {
    const ITEM2 = "00000000-0000-4000-8000-000000000102";
    // WH stocks ITEM only; WH2 stocks ITEM2 only. The lookup must be
    // scoped to the requested item, otherwise reserving ITEM2 resolves
    // WH (which has no ITEM2 stock) and reads as a false shortage.
    const { pool, calls } = stubPool(
      baseHandler({
        "SELECT warehouse_id FROM stock": (_sql, params) => ({
          rows: [{ warehouse_id: params?.[1] === ITEM2 ? WH2 : WH }],
          rowCount: 1,
        }),
        "UPDATE stock SET reserved": () => ({ rows: [stockRow()], rowCount: 1 }),
        "INSERT INTO reservations": (_sql, params) => ({
          rows: [reservationRow({ warehouse_id: params?.[2] })],
          rowCount: 1,
        }),
      }),
    );
    const service = new InventoryService(pool);
    const result = await service.reserveForOrder(
      T1,
      ORDER,
      [{ lineId: LINE2, itemId: ITEM2, qty: 2, unitPrice: 1000 }],
      "corr-1",
    );
    expect(result.ok).toBe(true);
    const lookup = calls.find((c) => c.sql.includes("SELECT warehouse_id FROM stock"));
    expect(lookup?.params?.[1]).toBe(ITEM2);
    const update = calls.find((c) => c.sql.includes("UPDATE stock SET reserved"));
    expect(update?.params?.[2]).toBe(WH2);
  });
});

describe("InventoryService expireDue (sweeper)", () => {
  it("expires past-due reservations, releases stock, publishes released", async () => {
    const past = reservationRow({ expires_at: new Date(Date.now() - 60_000) });
    const { pool, calls } = stubPool(
      baseHandler({
        "FROM reservations": () => ({ rows: [past], rowCount: 1 }),
        "UPDATE reservations SET status = 'expired'": () => ({
          rows: [reservationRow({ status: "expired" })],
          rowCount: 1,
        }),
      }),
    );
    const service = new InventoryService(pool);
    const expired = await service.expireDue();
    expect(expired).toHaveLength(1);
    expect(expired[0].status).toBe("expired");
    const movement = calls.find((c) => c.sql.includes("INSERT INTO stock_movements"));
    expect(movement?.params?.[3]).toBe("expire");
    expect(movement?.params?.[4]).toBe(-10);
    const outbox = calls.find((c) => c.sql.includes("INSERT INTO outbox"));
    expect(outbox?.params?.[3]).toBe("inventory.reservation.released");
    const envelope = JSON.parse(String(outbox?.params?.[4])) as {
      payload: { reason: string; reservationId: string };
    };
    expect(envelope.payload.reason).toBe("expired");
    expect(envelope.payload.reservationId).toBe(RES);
  });

  it("expires nothing when no reservation is past due", async () => {
    const { pool } = stubPool(baseHandler());
    const service = new InventoryService(pool);
    expect(await service.expireDue()).toHaveLength(0);
  });
});

describe("InventoryService stock reads", () => {
  it("lists stock with available = onHand - reserved", async () => {
    const { pool } = stubPool(
      baseHandler({
        "FROM stock WHERE": () => ({
          rows: [stockRow({ on_hand: 120, reserved: 20 })],
          rowCount: 1,
        }),
      }),
    );
    const service = new InventoryService(pool);
    const levels = await service.listStock(T1, {});
    expect(levels).toHaveLength(1);
    expect(levels[0]).toEqual({
      tenantId: T1,
      itemId: ITEM,
      warehouseId: WH,
      onHand: 120,
      reserved: 20,
      qcHold: 0,
      available: 100,
    });
  });

  it("rejects a non-uuid stock filter with 400", async () => {
    const { pool } = stubPool(baseHandler());
    const service = new InventoryService(pool);
    try {
      await service.listStock(T1, { itemId: "not-a-uuid" });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 400);
    }
  });

  it("rejects an unknown movement kind with 400", async () => {
    const { pool } = stubPool(baseHandler());
    const service = new InventoryService(pool);
    try {
      await service.listMovements(T1, { kind: "shipped" });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 400);
    }
  });
});

describe("InventoryService QC-hold (M3, AC-3)", () => {
  const holdBody = { receiptLineId: RECEIPT_LINE, itemId: ITEM, warehouseId: WH, qty: 10 };

  function holdPool(existing: Record<string, unknown>[] | null) {
    return stubPool(
      baseHandler({
        "FROM qc_hold_receipts": () => ({ rows: existing ?? [], rowCount: existing?.length ?? 0 }),
        "INSERT INTO stock": () => ({ rows: [stockRow({ qc_hold: 10 })], rowCount: 1 }),
        "INSERT INTO qc_hold_receipts": () => ({ rows: [qcHoldRow()], rowCount: 1 }),
      }),
    );
  }

  it("receipt in hold leaves usable stock untouched and writes a qc_hold movement", async () => {
    const { pool, calls } = holdPool(null);
    const service = new InventoryService(pool);
    const receipt = await service.qcHoldReceipt(T1, holdBody);
    expect(receipt.status).toBe("held");
    expect(receipt.qtyReceived).toBe(10);
    expect(receipt.receiptLineId).toBe(RECEIPT_LINE);
    // The stock upsert grows qc_hold only: no UPDATE ever touches on_hand.
    expect(calls.some((c) => c.sql.includes("UPDATE stock SET"))).toBe(false);
    expect(calls.some((c) => c.sql.includes("on_hand = on_hand +"))).toBe(false);
    const upsert = calls.find((c) => c.sql.includes("INSERT INTO stock"));
    expect(upsert?.sql).toContain("qc_hold");
    expect(upsert?.params).toEqual([T1, ITEM, WH, 10]);
    const movement = calls.find((c) => c.sql.includes("INSERT INTO stock_movements"));
    expect(movement?.params?.[3]).toBe("qc_hold");
    expect(movement?.params?.[4]).toBe(10);
    expect(movement?.params?.[5]).toBe("receipt_line");
    expect(movement?.params?.[6]).toBe(RECEIPT_LINE);
  });

  it("allocation from QC-hold is refused and usable stock is unchanged (REST reserve)", async () => {
    // Stock row holds 10 units in QC-hold and 0 usable units.
    const { pool, calls } = stubPool(
      baseHandler({
        "UPDATE stock SET reserved": () => ({ rows: [], rowCount: 0 }),
        "SELECT COALESCE(SUM(on_hand - reserved)": () => ({
          rows: [{ available: 0 }],
          rowCount: 1,
        }),
      }),
    );
    const service = new InventoryService(pool);
    try {
      await service.createReservation(T1, {
        orderId: ORDER,
        lineId: LINE1,
        itemId: ITEM,
        warehouseId: WH,
        qty: 5,
      });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("INSUFFICIENT_STOCK");
      expect(errorBody(err).message).toContain("0");
    }
    // The reserve guard draws only on usable on_hand: the UPDATE matched
    // no row, so no reservation and no movement were written.
    expect(calls.map((c) => c.sql)).toContain("ROLLBACK");
    expect(calls.some((c) => c.sql.includes("INSERT INTO reservations"))).toBe(false);
    expect(calls.some((c) => c.sql.includes("INSERT INTO stock_movements"))).toBe(false);
  });

  it("allocation from QC-hold is refused on the saga path too (reserveForOrder)", async () => {
    const { pool, calls } = stubPool(
      baseHandler({
        "UPDATE stock SET reserved": () => ({ rows: [], rowCount: 0 }),
      }),
    );
    const service = new InventoryService(pool);
    const result = await service.reserveForOrder(
      T1,
      ORDER,
      [{ lineId: LINE1, itemId: ITEM, qty: 5, unitPrice: 1000, warehouseId: WH }],
      "corr-1",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.shortfall).toEqual([{ itemId: ITEM, requested: 5, available: 0 }]);
    expect(calls.map((c) => c.sql)).toContain("ROLLBACK");
    expect(calls.some((c) => c.sql.includes("INSERT INTO reservations"))).toBe(false);
    const outbox = calls.filter((c) => c.sql.includes("INSERT INTO outbox"));
    expect(outbox).toHaveLength(1);
    expect(outbox[0].params?.[3]).toBe("inventory.reservation.failed");
  });

  it("a replay of the same receipt line is idempotent: no double-count, no second movement", async () => {
    const { pool, calls } = holdPool([qcHoldRow()]);
    const service = new InventoryService(pool);
    const receipt = await service.qcHoldReceipt(T1, holdBody);
    expect(receipt.qtyReceived).toBe(10);
    expect(receipt.status).toBe("held");
    expect(calls.some((c) => c.sql.includes("INSERT INTO stock"))).toBe(false);
    expect(calls.some((c) => c.sql.includes("INSERT INTO qc_hold_receipts"))).toBe(false);
    expect(calls.some((c) => c.sql.includes("INSERT INTO stock_movements"))).toBe(false);
  });

  it("a replay with different values is 409 QC_HOLD_CONFLICT", async () => {
    const { pool } = holdPool([qcHoldRow()]);
    const service = new InventoryService(pool);
    try {
      await service.qcHoldReceipt(T1, { ...holdBody, qty: 5 });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("QC_HOLD_CONFLICT");
    }
  });

  it("qc-release moves hold to usable stock and writes a qc_release movement", async () => {
    const { pool, calls } = stubPool(
      baseHandler({
        "FROM qc_hold_receipts": () => ({ rows: [qcHoldRow()], rowCount: 1 }),
        "UPDATE stock SET qc_hold": () => ({
          rows: [stockRow({ on_hand: 6, qc_hold: 4 })],
          rowCount: 1,
        }),
        "UPDATE qc_hold_receipts SET qty_released": (_sql, params) => ({
          rows: [qcHoldRow({ qty_released: params?.[1], status: params?.[2] })],
          rowCount: 1,
        }),
      }),
    );
    const service = new InventoryService(pool);
    const receipt = await service.qcReleaseReceipt(T1, { receiptLineId: RECEIPT_LINE, qty: 6 });
    expect(receipt.qtyReleased).toBe(6);
    expect(receipt.status).toBe("partial");
    const stockUpdate = calls.find((c) => c.sql.includes("UPDATE stock SET qc_hold"));
    expect(stockUpdate?.params).toEqual([T1, ITEM, WH, 6]);
    expect(stockUpdate?.sql).toContain("qc_hold = qc_hold - $4");
    expect(stockUpdate?.sql).toContain("on_hand = on_hand + $4");
    const movement = calls.find((c) => c.sql.includes("INSERT INTO stock_movements"));
    expect(movement?.params?.[3]).toBe("qc_release");
    expect(movement?.params?.[4]).toBe(6);
    expect(movement?.params?.[6]).toBe(RECEIPT_LINE);
  });

  it("qc-release above the remaining hold is 409 and touches no stock", async () => {
    const { pool, calls } = stubPool(
      baseHandler({
        "FROM qc_hold_receipts": () => ({ rows: [qcHoldRow()], rowCount: 1 }),
      }),
    );
    const service = new InventoryService(pool);
    try {
      await service.qcReleaseReceipt(T1, { receiptLineId: RECEIPT_LINE, qty: 11 });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("QC_HOLD_INSUFFICIENT");
    }
    expect(calls.some((c) => c.sql.includes("UPDATE stock SET qc_hold"))).toBe(false);
    expect(calls.some((c) => c.sql.includes("INSERT INTO stock_movements"))).toBe(false);
  });

  it("qc-release on an unknown receipt line is 404", async () => {
    const { pool } = stubPool(baseHandler());
    const service = new InventoryService(pool);
    try {
      await service.qcReleaseReceipt(T1, { receiptLineId: RECEIPT_LINE, qty: 1 });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 404);
      expect(errorBody(err).code).toBe("QC_HOLD_NOT_FOUND");
    }
  });

  it("qc-dispose moves hold out of stock (return) without touching usable stock", async () => {
    const { pool, calls } = stubPool(
      baseHandler({
        "FROM qc_hold_receipts": () => ({ rows: [qcHoldRow()], rowCount: 1 }),
        "UPDATE stock SET qc_hold": () => ({
          rows: [stockRow({ on_hand: 0, qc_hold: 6 })],
          rowCount: 1,
        }),
        "UPDATE qc_hold_receipts SET qty_returned": (_sql, params) => ({
          rows: [qcHoldRow({ qty_returned: params?.[1], status: params?.[2] })],
          rowCount: 1,
        }),
      }),
    );
    const service = new InventoryService(pool);
    const receipt = await service.qcDisposeReceipt(T1, {
      receiptLineId: RECEIPT_LINE,
      qty: 4,
      disposition: "return",
    });
    expect(receipt.qtyReturned).toBe(4);
    expect(receipt.status).toBe("partial");
    const stockUpdate = calls.find((c) => c.sql.includes("UPDATE stock SET qc_hold"));
    expect(stockUpdate?.sql).toContain("qc_hold = qc_hold - $4");
    expect(stockUpdate?.sql).not.toContain("on_hand = on_hand +");
    const movement = calls.find((c) => c.sql.includes("INSERT INTO stock_movements"));
    expect(movement?.params?.[3]).toBe("qc_dispose");
    expect(movement?.params?.[4]).toBe(-4);
  });

  it("disposed stock never re-enters usable or QC-hold stock", async () => {
    // The whole line was scrapped: the hold is closed, remaining 0.
    const { pool, calls } = stubPool(
      baseHandler({
        "FROM qc_hold_receipts": () => ({
          rows: [qcHoldRow({ qty_scrapped: 10, status: "closed" })],
          rowCount: 1,
        }),
      }),
    );
    const service = new InventoryService(pool);
    try {
      await service.qcReleaseReceipt(T1, { receiptLineId: RECEIPT_LINE, qty: 1 });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("QC_HOLD_INSUFFICIENT");
    }
    expect(calls.some((c) => c.sql.includes("UPDATE stock SET qc_hold"))).toBe(false);
    expect(calls.some((c) => c.sql.includes("INSERT INTO stock_movements"))).toBe(false);
  });

  it("rejects a bad QC-hold body with 400", async () => {
    const { pool } = stubPool(baseHandler());
    const service = new InventoryService(pool);
    try {
      await service.qcHoldReceipt(T1, { receiptLineId: RECEIPT_LINE, qty: 0 });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 400);
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
    try {
      await service.qcDisposeReceipt(T1, {
        receiptLineId: RECEIPT_LINE,
        qty: 1,
        disposition: "keep",
      });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 400);
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
  });

  it("lists QC-hold receipts newest first", async () => {
    const { pool } = stubPool(
      baseHandler({
        "FROM qc_hold_receipts": () => ({ rows: [qcHoldRow()], rowCount: 1 }),
      }),
    );
    const service = new InventoryService(pool);
    const holds = await service.listQcHolds(T1, {});
    expect(holds).toHaveLength(1);
    expect(holds[0].receiptLineId).toBe(RECEIPT_LINE);
    expect(holds[0].status).toBe("held");
  });
});
