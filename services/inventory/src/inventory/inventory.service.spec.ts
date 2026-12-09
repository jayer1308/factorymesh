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

const LOT1 = "00000000-0000-4000-8000-000000000801";
const LOT2 = "00000000-0000-4000-8000-000000000802";
const WO = "00000000-0000-4000-8000-000000000901";

function lotRow(overrides: Record<string, unknown> = {}) {
  return {
    id: LOT1,
    tenant_id: T1,
    item_id: ITEM,
    warehouse_id: WH,
    lot_code: "LOT-00000000",
    source_type: "receipt",
    source_id: RECEIPT_LINE,
    qty_on_hand: 0,
    qty_allocated: 0,
    qty_qc_hold: 0,
    faulty_at: null,
    faulty_reason: null,
    recall_id: null,
    faulty_quarantined_qty: 0,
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
        "FROM stock_lots": () => ({
          rows: [lotRow({ qty_qc_hold: 10 })],
          rowCount: 1,
        }),
        "UPDATE stock_lots": () => ({
          rows: [lotRow({ qty_qc_hold: 4, qty_on_hand: 6 })],
          rowCount: 1,
        }),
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
        "FROM stock_lots": () => ({
          rows: [lotRow({ qty_qc_hold: 10 })],
          rowCount: 1,
        }),
        "UPDATE stock_lots": () => ({ rows: [lotRow({ qty_qc_hold: 6 })], rowCount: 1 }),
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

describe("InventoryService stock lots (M4)", () => {
  /**
   * Stateful in-memory fake for the lot tables: interprets the service's
   * SQL by shape and mutates rows, with BEGIN snapshot / ROLLBACK
   * restore, so allocation / settle / output semantics (not just SQL
   * text) are asserted.
   */
  function lotDb() {
    const state = {
      stock: { on_hand: 0, reserved: 0, qc_hold: 0, quarantine: 0 },
      lots: new Map<string, Record<string, unknown>>(),
      allocations: new Map<string, Record<string, unknown>>(),
      settlements: [] as Record<string, unknown>[],
      outputs: [] as Record<string, unknown>[],
      movements: [] as { kind: string; qty: number }[],
      qcReceipt: null as Record<string, unknown> | null,
      reservation: null as Record<string, unknown> | null,
      seq: 0,
    };
    let snapshot: typeof state | null = null;
    const stock = () => stockRow({ ...state.stock });
    const withLotCode = (row: Record<string, unknown>) => ({
      ...row,
      lot_code: state.lots.get(row["lot_id"] as string)?.["lot_code"],
      lot_faulty_at: state.lots.get(row["lot_id"] as string)?.["faulty_at"] ?? null,
    });
    const handler: Handler = (sql, params = []) => {
      if (sql === "BEGIN") {
        snapshot = structuredClone(state);
        return { rows: [], rowCount: 0 };
      }
      if (sql === "COMMIT") {
        snapshot = null;
        return { rows: [], rowCount: 0 };
      }
      if (sql === "ROLLBACK") {
        if (snapshot) Object.assign(state, snapshot);
        snapshot = null;
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("pg_advisory_xact_lock")) return { rows: [], rowCount: 1 };
      if (sql.startsWith("INSERT INTO stock_movements")) {
        state.movements.push({ kind: params[3] as string, qty: params[4] as number });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("INSERT INTO outbox")) return { rows: [], rowCount: 1 };
      // Allocations / settlements / outputs.
      if (sql.includes("FROM stock_lot_allocations")) {
        let rows = [...state.allocations.values()];
        if (sql.includes("a.idempotency_key = $2")) {
          rows = rows.filter((r) => r["idempotency_key"] === params[1]);
        } else {
          rows = rows.filter((r) => r["id"] === params[1] && r["work_order_id"] === params[2]);
        }
        return { rows: rows.map(withLotCode), rowCount: rows.length };
      }
      if (sql.startsWith("INSERT INTO stock_lot_allocations")) {
        state.seq += 1;
        const row = {
          id: `00000000-0000-4000-8000-0000000009${String(state.seq).padStart(2, "0")}`,
          tenant_id: params[0],
          work_order_id: params[1],
          lot_id: params[2],
          item_id: params[3],
          warehouse_id: params[4],
          qty_allocated: params[5],
          qty_consumed: 0,
          qty_returned: 0,
          qty_scrapped: 0,
          idempotency_key: params[6],
          created_at: new Date(),
          updated_at: new Date(),
        };
        state.allocations.set(row.id, row);
        return { rows: [row], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE stock_lot_allocations")) {
        const row = state.allocations.get(params[0] as string) as Record<string, unknown>;
        const column = /SET (qty_\w+) =/.exec(sql)?.[1] as string;
        row[column] = (row[column] as number) + (params[1] as number);
        return { rows: [row], rowCount: 1 };
      }
      if (sql.includes("FROM stock_lot_settlements")) {
        const rows = state.settlements.filter(
          (r) =>
            r["idempotency_key"] === params[1] &&
            r["allocation_id"] === params[2] &&
            r["kind"] === params[3],
        );
        return { rows, rowCount: rows.length };
      }
      if (sql.startsWith("INSERT INTO stock_lot_settlements")) {
        state.settlements.push({
          id: `settlement-${state.settlements.length + 1}`,
          tenant_id: params[0],
          idempotency_key: params[1],
          allocation_id: params[2],
          kind: params[3],
          qty: params[4],
          reason: params[5],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("FROM production_outputs")) {
        const rows = state.outputs.filter((r) => r["idempotency_key"] === params[1]);
        return { rows, rowCount: rows.length };
      }
      if (sql.startsWith("INSERT INTO production_outputs")) {
        state.outputs.push({
          tenant_id: params[0],
          work_order_id: params[1],
          item_id: params[2],
          warehouse_id: params[3],
          lot_id: params[4],
          qty: params[5],
          idempotency_key: params[6],
        });
        return { rows: [], rowCount: 1 };
      }
      // Aggregate stock.
      if (sql.includes("UPDATE stock SET on_hand = on_hand -")) {
        const qty = params[3] as number;
        if (state.stock.on_hand - state.stock.reserved < qty) return { rows: [], rowCount: 0 };
        state.stock.on_hand -= qty;
        if (sql.includes("quarantine")) state.stock.quarantine += qty;
        return { rows: [stock()], rowCount: 1 };
      }
      if (sql.includes("UPDATE stock SET reserved = reserved -")) {
        const qty = params[3] as number;
        state.stock.reserved -= qty;
        state.stock.on_hand -= qty;
        return { rows: [stock()], rowCount: 1 };
      }
      if (sql.includes("UPDATE stock SET qc_hold")) {
        const qty = params[3] as number;
        if (state.stock.qc_hold < qty) return { rows: [], rowCount: 0 };
        state.stock.qc_hold -= qty;
        if (sql.includes("on_hand = on_hand +")) state.stock.on_hand += qty;
        return { rows: [stock()], rowCount: 1 };
      }
      if (sql.startsWith("INSERT INTO stock (")) {
        const qty = params[3] as number;
        if (sql.includes("quarantine = COALESCE")) state.stock.quarantine += qty;
        else if (sql.includes("qc_hold = stock.qc_hold")) state.stock.qc_hold += qty;
        else state.stock.on_hand += qty;
        return { rows: [stock()], rowCount: 1 };
      }
      if (sql.includes("FROM stock\n") && sql.includes("FOR UPDATE")) {
        return { rows: [stock()], rowCount: 1 };
      }
      if (sql.includes("FROM stock WHERE") || sql.includes("FROM stock\n")) {
        return { rows: [stock()], rowCount: 1 };
      }
      // QC-hold ledger.
      if (sql.includes("FROM qc_hold_receipts")) {
        return state.qcReceipt
          ? { rows: [state.qcReceipt], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      if (sql.startsWith("INSERT INTO qc_hold_receipts")) {
        state.qcReceipt = qcHoldRow({
          receipt_line_id: params[1],
          item_id: params[2],
          warehouse_id: params[3],
          qty_received: params[4],
        });
        return { rows: [state.qcReceipt], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE qc_hold_receipts")) {
        const column = /SET (qty_\w+) =/.exec(sql)?.[1] as string;
        const row = state.qcReceipt as Record<string, unknown>;
        row[column] = params[1];
        row["status"] = params[2];
        return { rows: [row], rowCount: 1 };
      }
      // Reservation (ship FIFO test).
      if (sql.includes("FROM reservations")) {
        return state.reservation
          ? { rows: [state.reservation], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      if (sql.startsWith("UPDATE reservations SET consumed_qty")) {
        const row = state.reservation as Record<string, unknown>;
        row["consumed_qty"] = params[1];
        row["status"] = params[2];
        return { rows: [row], rowCount: 1 };
      }
      // Lots.
      if (sql.startsWith("INSERT INTO stock_lots")) {
        const lotCode = params[3] as string;
        const existing = [...state.lots.values()].find((r) => r["lot_code"] === lotCode);
        if (existing) {
          if (sql.includes("GREATEST")) {
            existing["qty_qc_hold"] = Math.max(
              existing["qty_qc_hold"] as number,
              params[5] as number,
            );
          } else if (sql.includes("qty_qc_hold = stock_lots.qty_qc_hold +")) {
            existing["qty_qc_hold"] = (existing["qty_qc_hold"] as number) + (params[5] as number);
          }
          return { rows: [existing], rowCount: 1 };
        }
        state.seq += 1;
        const isReceipt = sql.includes("'receipt'");
        const row = lotRow({
          id: `00000000-0000-4000-8000-0000000008${String(state.seq).padStart(2, "0")}`,
          item_id: params[1],
          warehouse_id: params[2],
          lot_code: lotCode,
          source_type: isReceipt ? "receipt" : "work_order",
          source_id: params[4],
          qty_on_hand: isReceipt ? 0 : params[5],
          qty_qc_hold: isReceipt ? params[5] : 0,
          created_at: new Date(Date.now() + state.seq * 1000),
        });
        state.lots.set(row["id"] as string, row);
        return { rows: [row], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE stock_lots")) {
        const row = state.lots.get(params[0] as string);
        if (!row) return { rows: [], rowCount: 0 };
        const qty = params[1] as number;
        const num = (key: string) => row[key] as number;
        if (sql.includes("faulty_at = COALESCE")) {
          if (num("qty_on_hand") < qty) return { rows: [], rowCount: 0 };
          row["qty_on_hand"] = num("qty_on_hand") - qty;
          row["faulty_at"] = row["faulty_at"] ?? new Date();
          row["faulty_reason"] = row["faulty_reason"] ?? params[2];
          row["recall_id"] = row["recall_id"] ?? params[3];
          row["faulty_quarantined_qty"] = num("faulty_quarantined_qty") + qty;
        } else if (sql.includes("qty_qc_hold = $2")) {
          row["qty_qc_hold"] = qty;
        } else if (
          sql.includes("qty_on_hand = qty_on_hand -") &&
          sql.includes("qty_allocated = qty_allocated +")
        ) {
          if (num("qty_on_hand") < qty) return { rows: [], rowCount: 0 };
          row["qty_on_hand"] = num("qty_on_hand") - qty;
          row["qty_allocated"] = num("qty_allocated") + qty;
        } else if (
          sql.includes("qty_allocated = qty_allocated -") &&
          sql.includes("qty_on_hand = qty_on_hand +")
        ) {
          if (num("qty_allocated") < qty) return { rows: [], rowCount: 0 };
          row["qty_allocated"] = num("qty_allocated") - qty;
          row["qty_on_hand"] = num("qty_on_hand") + qty;
        } else if (sql.includes("qty_allocated = qty_allocated -")) {
          if (num("qty_allocated") < qty) return { rows: [], rowCount: 0 };
          row["qty_allocated"] = num("qty_allocated") - qty;
          if (sql.includes("faulty_quarantined_qty")) {
            row["faulty_quarantined_qty"] = num("faulty_quarantined_qty") + qty;
          }
        } else if (
          sql.includes("qty_qc_hold = qty_qc_hold -") &&
          sql.includes("qty_on_hand = qty_on_hand +")
        ) {
          if (num("qty_qc_hold") < qty) return { rows: [], rowCount: 0 };
          row["qty_qc_hold"] = num("qty_qc_hold") - qty;
          row["qty_on_hand"] = num("qty_on_hand") + qty;
        } else if (sql.includes("qty_qc_hold = qty_qc_hold -")) {
          if (num("qty_qc_hold") < qty) return { rows: [], rowCount: 0 };
          row["qty_qc_hold"] = num("qty_qc_hold") - qty;
        } else if (sql.includes("qty_on_hand = qty_on_hand +")) {
          row["qty_on_hand"] = num("qty_on_hand") + qty;
        } else if (sql.includes("qty_on_hand = qty_on_hand -")) {
          if (num("qty_on_hand") < qty) return { rows: [], rowCount: 0 };
          row["qty_on_hand"] = num("qty_on_hand") - qty;
        }
        return { rows: [row], rowCount: 1 };
      }
      if (sql.includes("FROM stock_lots")) {
        let rows = [...state.lots.values()].sort(
          (a, b) =>
            (a["created_at"] as Date).getTime() - (b["created_at"] as Date).getTime() ||
            String(a["id"]).localeCompare(String(b["id"])),
        );
        if (sql.includes("source_type = 'receipt'")) {
          rows = rows.filter((r) => r["source_type"] === "receipt" && r["source_id"] === params[1]);
        } else if (sql.includes("lot_code = $2")) {
          rows = rows.filter((r) => r["lot_code"] === params[1]);
        } else if (sql.includes("AND id = $2")) {
          rows = rows.filter((r) => r["id"] === params[1]);
        } else if (sql.includes("item_id = $2")) {
          rows = rows.filter((r) => r["item_id"] === params[1] && r["warehouse_id"] === params[2]);
          if (sql.includes("qty_on_hand > 0"))
            rows = rows.filter((r) => (r["qty_on_hand"] as number) > 0);
        } else if (sql.includes("item_id = $")) {
          rows = rows.filter((r) => r["item_id"] === params[1]);
        }
        if (sql.includes("faulty_at IS NULL")) rows = rows.filter((r) => !r["faulty_at"]);
        return { rows, rowCount: rows.length };
      }
      return { rows: [], rowCount: 0 };
    };
    const { pool, calls } = stubPool(handler);
    const addLot = (overrides: Record<string, unknown>) => {
      const row = lotRow(overrides);
      state.lots.set(row["id"] as string, row);
      return row;
    };
    return { state, pool, calls, addLot, service: new InventoryService(pool) };
  }

  const allocateBody = (qty: number, key = "alloc-1") => ({
    workOrderId: WO,
    idempotencyKey: key,
    lines: [{ itemId: ITEM, warehouseId: WH, qty }],
  });

  it("allocates FIFO across lots, drops aggregate on_hand, and replays idempotently", async () => {
    const db = lotDb();
    db.state.stock.on_hand = 12;
    db.addLot({
      id: LOT1,
      lot_code: "LOT-A",
      qty_on_hand: 5,
      created_at: new Date("2026-12-01T00:00:00Z"),
    });
    db.addLot({
      id: LOT2,
      lot_code: "LOT-B",
      qty_on_hand: 7,
      created_at: new Date("2026-12-02T00:00:00Z"),
    });
    const result = await db.service.allocateLots(T1, allocateBody(8));
    expect(result.allocations.map((a) => [a.lotCode, a.qtyAllocated])).toEqual([
      ["LOT-A", 5],
      ["LOT-B", 3],
    ]);
    expect(db.state.stock.on_hand).toBe(4);
    expect(db.state.lots.get(LOT1)).toMatchObject({ qty_on_hand: 0, qty_allocated: 5 });
    expect(db.state.lots.get(LOT2)).toMatchObject({ qty_on_hand: 4, qty_allocated: 3 });
    expect(db.state.movements).toEqual([{ kind: "production_allocate", qty: -8 }]);
    // Replay: same allocations, nothing moves again.
    const replay = await db.service.allocateLots(T1, allocateBody(8));
    expect(replay.allocations.map((a) => a.id)).toEqual(result.allocations.map((a) => a.id));
    expect(db.state.stock.on_hand).toBe(4);
    expect(db.state.allocations.size).toBe(2);
    expect(db.state.movements).toHaveLength(1);
    // Lot list is oldest first.
    const lots = await db.service.listStockLots(T1, { itemId: ITEM, warehouseId: WH });
    expect(lots.map((l) => l.lotCode)).toEqual(["LOT-A", "LOT-B"]);
  });

  it("explicit lotId draws only that lot; QC-hold quantity never counts", async () => {
    const db = lotDb();
    db.state.stock.on_hand = 5;
    db.state.stock.qc_hold = 10;
    db.addLot({ id: LOT1, lot_code: "LOT-A", qty_on_hand: 5 });
    db.addLot({ id: LOT2, lot_code: "LOT-QC", qty_on_hand: 0, qty_qc_hold: 10 });
    const result = await db.service.allocateLots(T1, {
      workOrderId: WO,
      idempotencyKey: "alloc-explicit",
      lines: [{ itemId: ITEM, warehouseId: WH, qty: 5, lotId: LOT1 }],
    });
    expect(result.allocations).toHaveLength(1);
    expect(result.allocations[0].lotCode).toBe("LOT-A");
    // The QC-hold lot cannot cover an explicit allocation...
    db.state.stock.on_hand = 5;
    try {
      await db.service.allocateLots(T1, {
        workOrderId: WO,
        idempotencyKey: "alloc-qc",
        lines: [{ itemId: ITEM, warehouseId: WH, qty: 1, lotId: LOT2 }],
      });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("INSUFFICIENT_STOCK");
    }
    // ...nor a FIFO one beyond usable lot stock; rollback restores stock.
    try {
      await db.service.allocateLots(T1, allocateBody(1, "alloc-fifo-qc"));
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
    }
    expect(db.state.stock.on_hand).toBe(5);
    expect(db.state.lots.get(LOT2)).toMatchObject({
      qty_on_hand: 0,
      qty_qc_hold: 10,
      qty_allocated: 0,
    });
  });

  it("reserved stock is never allocated (aggregate available guard)", async () => {
    const db = lotDb();
    db.state.stock.on_hand = 10;
    db.state.stock.reserved = 8;
    db.addLot({ id: LOT1, lot_code: "LOT-A", qty_on_hand: 10 });
    try {
      await db.service.allocateLots(T1, allocateBody(3));
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("INSUFFICIENT_STOCK");
    }
    expect(db.state.stock.on_hand).toBe(10);
    const ok = await db.service.allocateLots(T1, allocateBody(2, "alloc-2"));
    expect(ok.allocations[0].qtyAllocated).toBe(2);
    expect(db.state.stock).toMatchObject({ on_hand: 8, reserved: 8 });
  });

  it("settles consume/scrap/return, replays idempotently, refuses over-settle", async () => {
    const db = lotDb();
    db.state.stock.on_hand = 10;
    db.addLot({ id: LOT1, lot_code: "LOT-A", qty_on_hand: 10 });
    const { allocations } = await db.service.allocateLots(T1, allocateBody(10));
    const allocationId = allocations[0].id;
    expect(db.state.stock.on_hand).toBe(0);

    const settleBody = {
      workOrderId: WO,
      idempotencyKey: "settle-1",
      lines: [
        { allocationId, kind: "consume", qty: 6 },
        { allocationId, kind: "scrap", qty: 1, reason: "damaged" },
        { allocationId, kind: "return", qty: 2 },
      ],
    };
    const settled = await db.service.settleLots(T1, settleBody);
    expect(settled.allocations[0]).toMatchObject({
      qtyAllocated: 10,
      qtyConsumed: 6,
      qtyScrapped: 1,
      qtyReturned: 2,
    });
    // Consume/scrap leave the aggregate alone; return puts 2 back.
    expect(db.state.stock.on_hand).toBe(2);
    expect(db.state.lots.get(LOT1)).toMatchObject({ qty_on_hand: 2, qty_allocated: 1 });
    expect(db.state.movements.slice(1)).toEqual([
      { kind: "production_consume", qty: -6 },
      { kind: "production_scrap", qty: -1 },
      { kind: "production_return", qty: 2 },
    ]);
    expect(db.state.settlements.find((s) => s["kind"] === "scrap")?.["reason"]).toBe("damaged");

    // Replay: no double-apply.
    const replay = await db.service.settleLots(T1, settleBody);
    expect(replay.allocations[0]).toMatchObject({ qtyConsumed: 6, qtyReturned: 2 });
    expect(db.state.stock.on_hand).toBe(2);
    expect(db.state.settlements).toHaveLength(3);

    // Only 1 unsettled unit remains: settling 2 more is refused.
    try {
      await db.service.settleLots(T1, {
        workOrderId: WO,
        idempotencyKey: "settle-2",
        lines: [{ allocationId, kind: "consume", qty: 2 }],
      });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("ALLOCATION_OVER_SETTLED");
    }
    expect(db.state.lots.get(LOT1)).toMatchObject({ qty_allocated: 1 });
  });

  it("production output increments stock + FG lot once per idempotency key", async () => {
    const db = lotDb();
    const body = {
      workOrderId: WO,
      itemId: ITEM,
      warehouseId: WH,
      qty: 40,
      idempotencyKey: "out-1",
    };
    const first = await db.service.productionOutput(T1, body);
    expect(first.lot.lotCode).toBe(`FG-${WO.slice(0, 8).toUpperCase()}`);
    expect(first.lot).toMatchObject({ sourceType: "work_order", sourceId: WO, qtyOnHand: 40 });
    expect(first.stock).toMatchObject({ onHand: 40, available: 40 });
    const replay = await db.service.productionOutput(T1, body);
    expect(replay.lot.id).toBe(first.lot.id);
    expect(replay.lot.qtyOnHand).toBe(40);
    expect(db.state.stock.on_hand).toBe(40);
    expect(db.state.movements).toEqual([{ kind: "production_output", qty: 40 }]);
    // A second output for the same work order increments the same lot.
    const second = await db.service.productionOutput(T1, {
      ...body,
      qty: 10,
      idempotencyKey: "out-2",
    });
    expect(second.lot.id).toBe(first.lot.id);
    expect(second.lot.qtyOnHand).toBe(50);
    expect(second.stock.onHand).toBe(50);
  });

  it("QC lot lifecycle: hold creates the lot, release/dispose move it, replay does not double", async () => {
    const db = lotDb();
    const holdBody = { receiptLineId: RECEIPT_LINE, itemId: ITEM, warehouseId: WH, qty: 10 };
    await db.service.qcHoldReceipt(T1, holdBody);
    const lots = [...db.state.lots.values()];
    expect(lots).toHaveLength(1);
    expect(lots[0]).toMatchObject({
      lot_code: `LOT-${RECEIPT_LINE.slice(0, 8).toUpperCase()}`,
      source_type: "receipt",
      source_id: RECEIPT_LINE,
      qty_qc_hold: 10,
      qty_on_hand: 0,
    });
    await db.service.qcHoldReceipt(T1, holdBody);
    expect([...db.state.lots.values()][0]["qty_qc_hold"]).toBe(10);

    await db.service.qcReleaseReceipt(T1, { receiptLineId: RECEIPT_LINE, qty: 6 });
    expect([...db.state.lots.values()][0]).toMatchObject({ qty_qc_hold: 4, qty_on_hand: 6 });
    expect(db.state.stock).toMatchObject({ on_hand: 6, qc_hold: 4 });

    await db.service.qcDisposeReceipt(T1, {
      receiptLineId: RECEIPT_LINE,
      qty: 4,
      disposition: "scrap",
    });
    expect([...db.state.lots.values()][0]).toMatchObject({ qty_qc_hold: 0, qty_on_hand: 6 });
    expect(db.state.stock).toMatchObject({ on_hand: 6, qc_hold: 0 });
  });

  it("legacy pre-M4 hold gets its lot created on release with the remaining qty", async () => {
    const db = lotDb();
    db.state.qcReceipt = qcHoldRow({ qty_released: 3, status: "partial" });
    db.state.stock.qc_hold = 7;
    await db.service.qcReleaseReceipt(T1, { receiptLineId: RECEIPT_LINE, qty: 7 });
    const lots = [...db.state.lots.values()];
    expect(lots).toHaveLength(1);
    expect(lots[0]).toMatchObject({ qty_qc_hold: 0, qty_on_hand: 7 });
    expect(db.state.stock).toMatchObject({ on_hand: 7, qc_hold: 0 });
  });

  it("shipping (reservation consume) decrements lots FIFO", async () => {
    const db = lotDb();
    db.state.stock.on_hand = 10;
    db.state.stock.reserved = 10;
    db.state.reservation = reservationRow();
    db.addLot({
      id: LOT1,
      lot_code: "LOT-A",
      qty_on_hand: 5,
      created_at: new Date("2026-12-01T00:00:00Z"),
    });
    db.addLot({
      id: LOT2,
      lot_code: "LOT-B",
      qty_on_hand: 5,
      created_at: new Date("2026-12-02T00:00:00Z"),
    });
    const result = await db.service.consumeReservation(T1, RES, { qty: 7 });
    expect(result.consumedQty).toBe(7);
    expect(db.state.lots.get(LOT1)?.["qty_on_hand"]).toBe(0);
    expect(db.state.lots.get(LOT2)?.["qty_on_hand"]).toBe(3);
  });

  it("shipping still succeeds when lots cover less than the shipped qty (legacy stock)", async () => {
    const db = lotDb();
    db.state.stock.on_hand = 10;
    db.state.stock.reserved = 10;
    db.state.reservation = reservationRow();
    db.addLot({ id: LOT1, lot_code: "LOT-A", qty_on_hand: 2 });
    const result = await db.service.consumeReservation(T1, RES, { qty: 4 });
    expect(result.consumedQty).toBe(4);
    expect(db.state.lots.get(LOT1)?.["qty_on_hand"]).toBe(0);
    expect(db.state.stock).toMatchObject({ on_hand: 6, reserved: 6 });
  });

  it("rejects malformed lot requests with 400", async () => {
    const db = lotDb();
    for (const call of [
      () => db.service.allocateLots(T1, { workOrderId: WO, lines: [] }),
      () =>
        db.service.settleLots(T1, {
          workOrderId: WO,
          idempotencyKey: "k",
          lines: [{ allocationId: LOT1, kind: "keep", qty: 1 }],
        }),
      // Scrap without a reason is refused by the contract schema.
      () =>
        db.service.settleLots(T1, {
          workOrderId: WO,
          idempotencyKey: "k",
          lines: [{ allocationId: LOT1, kind: "scrap", qty: 1 }],
        }),
      () =>
        db.service.productionOutput(T1, {
          workOrderId: WO,
          itemId: ITEM,
          warehouseId: WH,
          qty: 0,
          idempotencyKey: "k",
        }),
    ]) {
      try {
        await call();
        expect.unreachable();
      } catch (err: unknown) {
        expectStatus(err, 400);
        expect(errorBody(err).code).toBe("VALIDATION_FAILED");
      }
    }
  });

  // -- M7 faulty lots (GOAL-011) --------------------------------------

  const RECALL = "00000000-0000-4000-8000-000000000a01";
  const faultyAt = new Date("2026-12-09T07:00:00.000Z");

  it("quarantine-faulty moves exact usable qty, keeps QC-hold, idempotent total", async () => {
    const db = lotDb();
    db.state.stock.on_hand = 10;
    db.addLot({ id: LOT1, lot_code: "LOT-BAD", qty_on_hand: 6, qty_qc_hold: 2 });
    db.addLot({ id: LOT2, lot_code: "LOT-OK", qty_on_hand: 4 });
    const result = await db.service.quarantineFaultyLot(T1, LOT1, {
      recallId: RECALL,
      reason: "faulty sensor batch",
    });
    expect(result).toEqual({
      lotId: LOT1,
      lotCode: "LOT-BAD",
      itemId: ITEM,
      warehouseId: WH,
      quarantinedQty: 6,
      qtyOnHand: 0,
    });
    expect(db.state.stock).toMatchObject({ on_hand: 4, quarantine: 6 });
    expect(db.state.lots.get(LOT1)).toMatchObject({
      qty_on_hand: 0,
      qty_qc_hold: 2,
      faulty_reason: "faulty sensor batch",
      recall_id: RECALL,
      faulty_quarantined_qty: 6,
    });
    expect(db.state.movements).toEqual([{ kind: "faulty_lot_quarantine", qty: 6 }]);
    const lots = await db.service.listStockLots(T1, { itemId: ITEM, warehouseId: WH });
    expect(lots[0]).toMatchObject({ lotCode: "LOT-BAD", faultyReason: "faulty sensor batch" });
    expect(lots[0]?.faultyAt).toBeTruthy();
    expect(lots[1]?.faultyAt).toBeUndefined();

    // Replay: same total, nothing moves twice.
    const replay = await db.service.quarantineFaultyLot(T1, LOT1, {
      recallId: RECALL,
      reason: "faulty sensor batch",
    });
    expect(replay.quarantinedQty).toBe(6);
    expect(db.state.stock).toMatchObject({ on_hand: 4, quarantine: 6 });
    expect(db.state.movements).toHaveLength(1);

    // Unknown lot 404s; missing reason 400s.
    try {
      await db.service.quarantineFaultyLot(T1, LOT2.replace("802", "899"), { reason: "x" });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 404);
      expect(errorBody(err).code).toBe("LOT_NOT_FOUND");
    }
    try {
      await db.service.quarantineFaultyLot(T1, LOT2, {});
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 400);
    }
  });

  it("explicit allocate of a faulty lot is refused; FIFO skips faulty lots", async () => {
    const db = lotDb();
    db.state.stock.on_hand = 10;
    db.addLot({
      id: LOT1,
      lot_code: "LOT-BAD",
      qty_on_hand: 5,
      faulty_at: faultyAt,
      created_at: new Date("2026-12-01T00:00:00Z"),
    });
    db.addLot({
      id: LOT2,
      lot_code: "LOT-OK",
      qty_on_hand: 5,
      created_at: new Date("2026-12-02T00:00:00Z"),
    });
    try {
      await db.service.allocateLots(T1, {
        workOrderId: WO,
        idempotencyKey: "alloc-faulty",
        lines: [{ itemId: ITEM, warehouseId: WH, qty: 1, lotId: LOT1 }],
      });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("FAULTY_LOT_BLOCKED");
    }
    expect(db.state.stock.on_hand).toBe(10);
    // FIFO draws only the healthy lot, oldest-faulty notwithstanding.
    const result = await db.service.allocateLots(T1, allocateBody(5, "alloc-fifo-faulty"));
    expect(result.allocations.map((a) => [a.lotCode, a.qtyAllocated])).toEqual([["LOT-OK", 5]]);
    expect(db.state.lots.get(LOT1)).toMatchObject({ qty_on_hand: 5, qty_allocated: 0 });
    // Only faulty lot stock remains: insufficient, never allocated.
    db.state.stock.on_hand = 5;
    try {
      await db.service.allocateLots(T1, allocateBody(1, "alloc-only-faulty"));
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("INSUFFICIENT_STOCK");
    }
    expect(db.state.lots.get(LOT1)).toMatchObject({ qty_on_hand: 5, qty_allocated: 0 });
  });

  it("shipping draw-down skips faulty lots", async () => {
    const db = lotDb();
    db.state.stock.on_hand = 10;
    db.state.stock.reserved = 10;
    db.state.reservation = reservationRow();
    db.addLot({
      id: LOT1,
      lot_code: "LOT-BAD",
      qty_on_hand: 5,
      faulty_at: faultyAt,
      created_at: new Date("2026-12-01T00:00:00Z"),
    });
    db.addLot({
      id: LOT2,
      lot_code: "LOT-OK",
      qty_on_hand: 5,
      created_at: new Date("2026-12-02T00:00:00Z"),
    });
    const result = await db.service.consumeReservation(T1, RES, { qty: 3 });
    expect(result.consumedQty).toBe(3);
    expect(db.state.lots.get(LOT1)?.["qty_on_hand"]).toBe(5);
    expect(db.state.lots.get(LOT2)?.["qty_on_hand"]).toBe(2);
  });

  it("QC release of a faulty lot is blocked; dispose stays allowed", async () => {
    const db = lotDb();
    db.state.stock.qc_hold = 10;
    db.state.qcReceipt = qcHoldRow();
    db.addLot({
      id: LOT1,
      lot_code: "LOT-BAD",
      source_type: "receipt",
      source_id: RECEIPT_LINE,
      qty_qc_hold: 10,
      faulty_at: faultyAt,
    });
    try {
      await db.service.qcReleaseReceipt(T1, { receiptLineId: RECEIPT_LINE, qty: 4 });
      expect.unreachable();
    } catch (err: unknown) {
      expectStatus(err, 409);
      expect(errorBody(err).code).toBe("FAULTY_LOT_BLOCKED");
    }
    // Rollback: aggregate and lot unchanged.
    expect(db.state.stock).toMatchObject({ on_hand: 0, qc_hold: 10 });
    expect(db.state.lots.get(LOT1)).toMatchObject({ qty_qc_hold: 10, qty_on_hand: 0 });
    const disposed = await db.service.qcDisposeReceipt(T1, {
      receiptLineId: RECEIPT_LINE,
      qty: 4,
      disposition: "scrap",
    });
    expect(disposed.qtyScrapped).toBe(4);
    expect(db.state.lots.get(LOT1)).toMatchObject({ qty_qc_hold: 6 });
  });

  it("settle-return from a faulty lot lands in quarantine, not usable stock", async () => {
    const db = lotDb();
    db.state.stock.on_hand = 4;
    db.addLot({ id: LOT1, lot_code: "LOT-BAD", qty_on_hand: 4 });
    const { allocations } = await db.service.allocateLots(T1, allocateBody(4, "alloc-settle"));
    await db.service.quarantineFaultyLot(T1, LOT1, { recallId: RECALL, reason: "faulty" });
    expect(db.state.stock).toMatchObject({ on_hand: 0, quarantine: 0 });
    await db.service.settleLots(T1, {
      workOrderId: WO,
      idempotencyKey: "settle-faulty",
      lines: [{ allocationId: allocations[0].id, kind: "return", qty: 3 }],
    });
    expect(db.state.stock).toMatchObject({ on_hand: 0, quarantine: 3 });
    expect(db.state.lots.get(LOT1)).toMatchObject({
      qty_on_hand: 0,
      qty_allocated: 1,
      faulty_quarantined_qty: 3,
    });
    expect(db.state.movements.at(-1)).toEqual({ kind: "faulty_lot_quarantine", qty: 3 });
  });
});
