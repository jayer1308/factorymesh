import { HttpException } from "@nestjs/common";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { InventoryService } from "./inventory.service";

/**
 * M5 delivery stock (GOAL-009): shipment-restore + quarantine.
 * Stateful in-memory fake interpreting the service's SQL for the
 * stock / reservations / lots / shipment_restores /
 * quarantine_records / stock_movements tables.
 */

const T1 = "10000000-0000-4000-8000-000000000001";
const ITEM = "00000000-0000-4000-8000-000000000101";
const WH = "00000000-0000-4000-8000-000000000201";
const ORDER = "00000000-0000-4000-8000-000000000301";
const LINE = "00000000-0000-4000-8000-000000000401";
const RES = "00000000-0000-4000-8000-000000000501";
const LOT = "00000000-0000-4000-8000-000000000801";

type Row = Record<string, unknown>;

interface FakeState {
  stock: Row;
  reservation: Row;
  lot: Row;
  movements: Row[];
  restores: Row[];
  quarantineRecords: Row[];
}

function makeState(overrides: Partial<FakeState> = {}): FakeState {
  return {
    stock: {
      tenant_id: T1,
      item_id: ITEM,
      warehouse_id: WH,
      on_hand: 4,
      reserved: 4,
      qc_hold: 0,
      quarantine: null,
    },
    reservation: {
      id: RES,
      tenant_id: T1,
      item_id: ITEM,
      warehouse_id: WH,
      order_id: ORDER,
      order_line_id: LINE,
      qty: 10,
      consumed_qty: 6,
      status: "active",
      expires_at: new Date(Date.now() + 3600_000),
      correlation_id: "corr-1",
      created_at: new Date("2026-12-09T06:00:00.000Z"),
    },
    lot: {
      id: LOT,
      tenant_id: T1,
      item_id: ITEM,
      warehouse_id: WH,
      qty_on_hand: 4,
      created_at: new Date("2026-12-09T06:00:00.000Z"),
    },
    movements: [],
    restores: [],
    quarantineRecords: [],
    ...overrides,
  };
}

function fakePool(state: FakeState): Pool {
  let seq = 0;
  const query = async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    const [p0, p1, p2, p3] = params as unknown[];
    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(normalized)) return { rows: [], rowCount: 0 };
    if (normalized.startsWith("SELECT pg_advisory_xact_lock")) {
      return { rows: [{}], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT * FROM shipment_restores")) {
      const rows = state.restores.filter(
        (r) => r["tenant_id"] === p0 && r["idempotency_key"] === p1,
      );
      return { rows, rowCount: rows.length };
    }
    if (normalized.includes("FROM reservations") && normalized.includes("FOR UPDATE")) {
      const rows =
        state.reservation["tenant_id"] === p0 && state.reservation["id"] === p1
          ? [state.reservation]
          : [];
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("UPDATE stock SET on_hand = on_hand +")) {
      state.stock["on_hand"] = Number(state.stock["on_hand"]) + Number(p3);
      state.stock["reserved"] = Number(state.stock["reserved"]) + Number(p3);
      return { rows: [state.stock], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT id, qty_on_hand FROM stock_lots")) {
      return { rows: [state.lot], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE stock_lots SET qty_on_hand = qty_on_hand +")) {
      state.lot["qty_on_hand"] = Number(state.lot["qty_on_hand"]) + Number(p1);
      return { rows: [state.lot], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE reservations SET consumed_qty")) {
      state.reservation["consumed_qty"] = p1;
      state.reservation["status"] = "active";
      return { rows: [state.reservation], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO shipment_restores")) {
      const row: Row = {
        id: `restore-${++seq}`,
        tenant_id: p0,
        reservation_id: p1,
        qty: p2,
        idempotency_key: p3,
        result: JSON.parse(params[4] as string) as unknown,
      };
      state.restores.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO stock_movements")) {
      state.movements.push({
        tenant_id: p0,
        item_id: p1,
        warehouse_id: p2,
        kind: p3,
        qty: params[4],
        ref_type: params[5],
        ref_id: params[6],
        correlation_id: params[7],
      });
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT * FROM quarantine_records")) {
      let rows = state.quarantineRecords.filter((r) => r["tenant_id"] === p0);
      if (normalized.includes("idempotency_key = $2")) {
        rows = rows.filter((r) => r["idempotency_key"] === p1);
      } else if (normalized.includes("release_key = $2")) {
        rows = rows.filter((r) => r["release_key"] === p1);
      } else if (normalized.includes("dispose_key = $2")) {
        rows = rows.filter((r) => r["dispose_key"] === p1);
      } else if (normalized.includes("serial = $2")) {
        rows = rows.filter((r) => r["serial"] === p1 && r["status"] === "quarantine");
      }
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("INSERT INTO stock (")) {
      state.stock["quarantine"] = Number(state.stock["quarantine"] ?? 0) + Number(p3);
      return { rows: [state.stock], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO quarantine_records")) {
      const row: Row = {
        id: `quarantine-${++seq}`,
        tenant_id: p0,
        serial: p1,
        item_id: p2,
        warehouse_id: p3,
        qty: params[4],
        status: "quarantine",
        disposition: null,
        idempotency_key: params[5],
        release_key: null,
        dispose_key: null,
      };
      state.quarantineRecords.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE stock SET quarantine")) {
      const level = Number(state.stock["quarantine"] ?? 0);
      if (level < Number(p3)) return { rows: [], rowCount: 0 };
      state.stock["quarantine"] = level - Number(p3);
      if (normalized.includes("on_hand = on_hand +")) {
        state.stock["on_hand"] = Number(state.stock["on_hand"]) + Number(p3);
      }
      return { rows: [state.stock], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE quarantine_records SET status = 'released'")) {
      const row = state.quarantineRecords.find((r) => r["id"] === p0) as Row;
      row["status"] = "released";
      row["release_key"] = p1;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE quarantine_records SET status = 'disposed'")) {
      const row = state.quarantineRecords.find((r) => r["id"] === p0) as Row;
      row["status"] = "disposed";
      row["disposition"] = p1;
      row["dispose_key"] = p2;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT COALESCE(quarantine, 0) AS quarantine FROM stock")) {
      return { rows: [{ quarantine: state.stock["quarantine"] ?? 0 }], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT item_id, warehouse_id")) {
      const qty = Number(state.stock["quarantine"] ?? 0);
      const rows = qty > 0 ? [{ item_id: ITEM, warehouse_id: WH, quarantine: qty }] : [];
      return { rows, rowCount: rows.length };
    }
    if (normalized.includes("FROM stock WHERE")) {
      return { rows: [state.stock], rowCount: 1 };
    }
    throw new Error(`fake pool: unhandled SQL: ${sql}`);
  };
  const client = { query, release: () => undefined };
  return { query, connect: async () => client } as unknown as Pool;
}

function errorCode(err: unknown): string {
  expect(err).toBeInstanceOf(HttpException);
  return ((err as HttpException).getResponse() as { code: string }).code;
}

describe("InventoryService shipment-restore (M5)", () => {
  it("reverses a consume exactly once per key and refuses over-restore", async () => {
    const state = makeState();
    const service = new InventoryService(fakePool(state));
    const result = await service.shipmentRestore(T1, {
      reservationId: RES,
      qty: 6,
      idempotencyKey: "shipment-restore:s1:l1",
    });
    expect(result.consumedQty).toBe(0);
    expect(result.status).toBe("active");
    expect(result.restoredQty).toBe(6);
    expect(result.onHand).toBe(10);
    expect(result.reserved).toBe(10);
    expect(state.lot["qty_on_hand"]).toBe(10);
    expect(state.movements.map((m) => [m["kind"], m["qty"]])).toEqual([["shipment_restore", 6]]);

    const replay = await service.shipmentRestore(T1, {
      reservationId: RES,
      qty: 6,
      idempotencyKey: "shipment-restore:s1:l1",
    });
    expect(replay).toEqual(result);
    expect(state.stock["on_hand"]).toBe(10);
    expect(state.movements).toHaveLength(1);

    await expect(
      service.shipmentRestore(T1, {
        reservationId: RES,
        qty: 5,
        idempotencyKey: "shipment-restore:s1:l1",
      }),
    ).rejects.toSatisfy((err: unknown) => errorCode(err) === "IDEMPOTENCY_CONFLICT");
    await expect(
      service.shipmentRestore(T1, {
        reservationId: RES,
        qty: 1,
        idempotencyKey: "shipment-restore:s2:l1",
      }),
    ).rejects.toSatisfy((err: unknown) => errorCode(err) === "SHIPMENT_RESTORE_CONFLICT");
    expect(state.stock["on_hand"]).toBe(10);
  });
});

describe("InventoryService quarantine (M5)", () => {
  it("quarantine never counts as usable; QC release returns it exactly once", async () => {
    const state = makeState();
    state.stock = { ...state.stock, on_hand: 5, reserved: 1, quarantine: null };
    const service = new InventoryService(fakePool(state));
    const received = await service.quarantineReceive(T1, {
      serial: "A-1",
      itemId: ITEM,
      warehouseId: WH,
      qty: 1,
      idempotencyKey: "return-quarantine:r1",
    });
    expect(received).toMatchObject({ serial: "A-1", quarantine: 1, status: "quarantine" });
    expect(state.stock["on_hand"]).toBe(5);
    expect(await service.listQuarantine(T1, {})).toEqual([
      { itemId: ITEM, warehouseId: WH, qty: 1 },
    ]);
    const levels = await service.listStock(T1, { itemId: ITEM, warehouseId: WH });
    expect(levels[0]).toMatchObject({ onHand: 5, reserved: 1, available: 4 });

    // Idempotent per key and per serial.
    await service.quarantineReceive(T1, {
      serial: "A-1",
      itemId: ITEM,
      warehouseId: WH,
      qty: 1,
      idempotencyKey: "return-quarantine:r1",
    });
    await service.quarantineReceive(T1, {
      serial: "A-1",
      itemId: ITEM,
      warehouseId: WH,
      qty: 1,
      idempotencyKey: "return-quarantine:other",
    });
    expect(state.stock["quarantine"]).toBe(1);
    expect(state.movements).toHaveLength(1);

    const released = await service.quarantineRelease(T1, {
      serial: "A-1",
      itemId: ITEM,
      warehouseId: WH,
      qty: 1,
      idempotencyKey: "return-release:r1",
    });
    expect(released).toMatchObject({ quarantine: 0, status: "released" });
    expect(state.stock["on_hand"]).toBe(6);
    expect(await service.listQuarantine(T1, {})).toEqual([]);
    const replay = await service.quarantineRelease(T1, {
      serial: "A-1",
      itemId: ITEM,
      warehouseId: WH,
      qty: 1,
      idempotencyKey: "return-release:r1",
    });
    expect(replay.status).toBe("released");
    expect(state.stock["on_hand"]).toBe(6);
    expect(state.movements.map((m) => [m["kind"], m["qty"]])).toEqual([
      ["return_quarantine", 1],
      ["return_release", 1],
    ]);
  });

  it("QC dispose moves quarantine out only, idempotently", async () => {
    const state = makeState();
    state.stock = { ...state.stock, on_hand: 5, reserved: 1, quarantine: 0 };
    const service = new InventoryService(fakePool(state));
    await service.quarantineReceive(T1, {
      serial: "A-2",
      itemId: ITEM,
      warehouseId: WH,
      qty: 1,
      idempotencyKey: "return-quarantine:r2",
    });
    const disposed = await service.quarantineDispose(T1, {
      serial: "A-2",
      itemId: ITEM,
      warehouseId: WH,
      qty: 1,
      disposition: "scrap",
      idempotencyKey: "return-dispose:r2",
    });
    expect(disposed).toMatchObject({ quarantine: 0, status: "disposed", disposition: "scrap" });
    expect(state.stock["on_hand"]).toBe(5);
    const replay = await service.quarantineDispose(T1, {
      serial: "A-2",
      itemId: ITEM,
      warehouseId: WH,
      qty: 1,
      disposition: "scrap",
      idempotencyKey: "return-dispose:r2",
    });
    expect(replay.status).toBe("disposed");
    expect(state.movements.map((m) => [m["kind"], m["qty"]])).toEqual([
      ["return_quarantine", 1],
      ["return_scrap", -1],
    ]);
    await expect(
      service.quarantineRelease(T1, {
        serial: "A-2",
        itemId: ITEM,
        warehouseId: WH,
        qty: 1,
        idempotencyKey: "return-release:r2",
      }),
    ).rejects.toSatisfy((err: unknown) => errorCode(err) === "QUARANTINE_INSUFFICIENT");
  });
});
