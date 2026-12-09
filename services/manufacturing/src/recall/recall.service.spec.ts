import { HttpException } from "@nestjs/common";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import type { SerialPlacement } from "@factorymesh/contracts";
import { RecallClientError, type RecallClient } from "./recall-client";
import { RecallService, type RecallActor } from "./recall.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const ITEM = "00000000-0000-4000-8000-000000000101";
const COMP = "00000000-0000-4000-8000-000000000201";
const LOT_A = "00000000-0000-4000-8000-000000000601";
const LOT_B = "00000000-0000-4000-8000-000000000602";
const LOT_UNKNOWN = "00000000-0000-4000-8000-000000000603";
const WO1 = "00000000-0000-4000-8000-000000000401";
const WO2 = "00000000-0000-4000-8000-000000000402";
const ORDER1 = "00000000-0000-4000-8000-000000000501";
const ORDER2 = "00000000-0000-4000-8000-000000000502";
const ORDER_OTHER = "00000000-0000-4000-8000-000000000503";
const SHIP1 = "00000000-0000-4000-8000-000000000701";
const SHIP2 = "00000000-0000-4000-8000-000000000702";
const CUST1 = "00000000-0000-4000-8000-000000000801";
const CUST2 = "00000000-0000-4000-8000-000000000802";
const WH = "00000000-0000-4000-8000-000000000301";
const ACTOR: RecallActor = { userId: "user-quality-1", role: "quality" };
const TS = "2026-12-09T06:00:00.000Z";

type Row = Record<string, unknown>;

/** In-memory store answering the exact SQL shapes the service issues. */
function fakePool() {
  const tables: Record<string, Row[]> = {
    recall_cases: [],
    recall_serials: [],
    recall_refunds: [],
    serials: [],
    serial_consumed_lots: [],
    work_orders: [],
    production_audit_log: [],
    outbox: [],
    counters: [],
  };
  let seq = 0;

  const query = async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(normalized)) return { rows: [], rowCount: 0 };

    if (normalized.startsWith("INSERT INTO counters")) {
      const existing = tables["counters"]?.find(
        (r) => r["tenant_id"] === params[0] && r["name"] === params[1],
      );
      if (existing) {
        existing["value"] = Number(existing["value"]) + 1;
        return { rows: [{ value: existing["value"] }], rowCount: 1 };
      }
      tables["counters"]?.push({ tenant_id: params[0], name: params[1], value: 1 });
      return { rows: [{ value: 1 }], rowCount: 1 };
    }

    const insert = normalized.match(/^INSERT INTO (\w+) \(([^)]+)\) VALUES/);
    if (insert) {
      const table = insert[1] as string;
      const columns = (insert[2] as string).split(",").map((c) => c.trim());
      const row: Row = {};
      columns.forEach((col, i) => {
        row[col] =
          col === "details" && typeof params[i] === "string"
            ? (JSON.parse(params[i] as string) as unknown)
            : (params[i] ?? null);
      });
      if (row["id"] === undefined) row["id"] = `row-${++seq}`;
      tables[table]?.push(row);
      return { rows: [row], rowCount: 1 };
    }

    const update = normalized.match(/^UPDATE (\w+) SET (.+) WHERE tenant_id = \$1 AND id = \$2/);
    if (update) {
      const table = update[1] as string;
      const row = tables[table]?.find((r) => r["tenant_id"] === params[0] && r["id"] === params[1]);
      if (row) {
        for (const assignment of (update[2] as string).split(", ")) {
          const m = assignment.match(/^(\w+) = \$(\d+)$/);
          if (m) row[m[1] as string] = params[Number(m[2]) - 1] ?? null;
        }
      }
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }

    const select = normalized.match(/^SELECT \* FROM (\w+) WHERE tenant_id = \$1/);
    if (select) {
      const rows = (tables[select[1] as string] ?? []).filter((r) => r["tenant_id"] === params[0]);
      return { rows, rowCount: rows.length };
    }
    throw new Error(`fakePool: unhandled SQL: ${normalized}`);
  };

  const pool = {
    query,
    connect: async () => ({ query, release: () => undefined }),
  } as unknown as Pool;
  return { pool, tables };
}

function placement(
  serial: string,
  orderId: string,
  orderCode: string,
  shipmentId: string,
  shipmentCode: string,
  customerId: string,
  customerName: string,
): SerialPlacement {
  return {
    serial,
    orderId,
    orderCode,
    customerId,
    customerName,
    shipmentId,
    shipmentCode,
    shipmentStatus: "delivered",
    deliveredAt: TS,
    itemId: ITEM,
    active: true,
  };
}

/**
 * Fixture: LOT_A consumed by S1+S2 (order1/ship1), S3 (order2/ship2)
 * and S4 (never shipped); LOT_B consumed by S5. The expected recall
 * set for LOT_A is exactly {S1,S2,S3,S4}.
 */
function seed(tables: Record<string, Row[]>) {
  tables["work_orders"]?.push(
    { id: WO1, tenant_id: T1, code: "WO-000001", created_at: TS },
    { id: WO2, tenant_id: T1, code: "WO-000002", created_at: TS },
  );
  const serials: [string, string, string][] = [
    ["S1", WO1, "2026-12-01T00:00:00.000Z"],
    ["S2", WO1, "2026-12-01T01:00:00.000Z"],
    ["S3", WO2, "2026-12-02T00:00:00.000Z"],
    ["S4", WO2, "2026-12-02T01:00:00.000Z"],
    ["S5", WO2, "2026-12-02T02:00:00.000Z"],
  ];
  serials.forEach(([serial, wo, producedAt], i) => {
    tables["serials"]?.push({
      id: `00000000-0000-4000-8000-${String(900 + i).padStart(12, "0")}`,
      tenant_id: T1,
      serial,
      work_order_id: wo,
      item_id: ITEM,
      produced_at: producedAt,
    });
  });
  const consumed: [number, string, string][] = [
    [0, LOT_A, "LOT-A"],
    [0, LOT_A, "LOT-A"], // duplicate consumption row must not double-count S1
    [1, LOT_A, "LOT-A"],
    [2, LOT_A, "LOT-A"],
    [3, LOT_A, "LOT-A"],
    [4, LOT_B, "LOT-B"],
  ];
  consumed.forEach(([serialIdx, lotId, lotCode], i) => {
    tables["serial_consumed_lots"]?.push({
      id: `consumed-${i}`,
      tenant_id: T1,
      serial_id: tables["serials"]?.[serialIdx]?.["id"],
      item_id: COMP,
      lot_id: lotId,
      lot_code: lotCode,
      created_at: TS,
    });
  });
}

function fakeClient() {
  const placements = new Map<string, SerialPlacement>([
    ["S1", placement("S1", ORDER1, "DH-000001", SHIP1, "GH-000001", CUST1, "Khach A")],
    ["S2", placement("S2", ORDER1, "DH-000001", SHIP1, "GH-000001", CUST1, "Khach A")],
    ["S3", placement("S3", ORDER2, "DH-000002", SHIP2, "GH-000002", CUST2, "Khach B")],
  ]);
  const calls = {
    quarantine: [] as string[],
    blocks: [] as string[][],
    returns: [] as { orderId: string; serial: string; reason: string }[],
    refunds: [] as { orderId: string; amount: number; recallId?: string; key: string }[],
  };
  const refundsByKey = new Map<
    string,
    { id: string; orderId: string; amount: number; status: string }
  >();
  let refundSeq = 0;
  const client: RecallClient = {
    async serialPlacements(_tenantId, serials) {
      return serials
        .map((s) => placements.get(s))
        .filter((p): p is SerialPlacement => p !== undefined);
    },
    async recallBlocks(_tenantId, body) {
      calls.blocks.push(body.serials);
      return { blocked: body.serials.length };
    },
    async createOrderReturn(_tenantId, orderId, body) {
      calls.returns.push({ orderId, serial: body.serial, reason: body.reason });
      return {
        id: "00000000-0000-4000-8000-000000001001",
        code: "RT-000001",
        serial: body.serial,
        status: "quarantine",
      };
    },
    async quarantineFaultyLot(_tenantId, lotId) {
      calls.quarantine.push(lotId);
      if (lotId === LOT_UNKNOWN) {
        throw new RecallClientError(404, "NOT_FOUND", "lot not found");
      }
      return {
        lotId,
        lotCode: lotId === LOT_A ? "LOT-A" : "LOT-B",
        itemId: COMP,
        warehouseId: WH,
        quarantinedQty: 7,
        qtyOnHand: 7,
      };
    },
    async createRefund(_tenantId, body) {
      calls.refunds.push({
        orderId: body.orderId,
        amount: body.amount,
        recallId: body.recallId,
        key: body.idempotencyKey,
      });
      const existing = refundsByKey.get(body.idempotencyKey);
      if (existing) return existing;
      const refund = {
        id: `00000000-0000-4000-8000-${String(2000 + ++refundSeq).padStart(12, "0")}`,
        orderId: body.orderId,
        amount: body.amount,
        status: "pending",
      };
      refundsByKey.set(body.idempotencyKey, refund);
      return refund;
    },
  };
  return { client, calls };
}

function setup() {
  const { pool, tables } = fakePool();
  seed(tables);
  const { client, calls } = fakeClient();
  return { service: new RecallService(pool, client), tables, calls };
}

async function expectHttp(promise: Promise<unknown>, status: number, code: string) {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(HttpException);
    const httpErr = err as HttpException;
    expect(httpErr.getStatus()).toBe(status);
    expect((httpErr.getResponse() as { code: string }).code).toBe(code);
    return;
  }
  throw new Error(`expected HttpException ${status} ${code}`);
}

describe("RecallService declare (M7)", () => {
  it("finds exactly the serials that consumed the lot, grouped by order/shipment", async () => {
    const { service, tables, calls } = setup();
    const recallCase = await service.declareRecall(
      T1,
      { lotId: LOT_A, reason: "sensor batch faulty", idempotencyKey: "declare-1" },
      ACTOR,
      "token",
    );
    expect(recallCase.code).toBe("TH-000001");
    expect(recallCase.lotCode).toBe("LOT-A");
    expect(recallCase.itemId).toBe(COMP);
    expect(recallCase.status).toBe("open");
    expect(recallCase.affectedCount).toBe(4);
    expect(recallCase.quarantinedLotQty).toBe(7);
    expect(recallCase.serials.map((s) => s.serial)).toEqual(["S1", "S2", "S3", "S4"]);
    expect(recallCase.serials[0]).toMatchObject({
      orderId: ORDER1,
      orderCode: "DH-000001",
      customerId: CUST1,
      shipmentId: SHIP1,
      workOrderCode: "WO-000001",
      status: "affected",
    });
    expect(recallCase.serials[3]?.orderId).toBeUndefined();
    expect(recallCase.groups).toEqual([
      {
        orderId: ORDER1,
        orderCode: "DH-000001",
        customerId: CUST1,
        customerName: "Khach A",
        shipmentId: SHIP1,
        shipmentCode: "GH-000001",
        serials: ["S1", "S2"],
      },
      {
        orderId: ORDER2,
        orderCode: "DH-000002",
        customerId: CUST2,
        customerName: "Khach B",
        shipmentId: SHIP2,
        shipmentCode: "GH-000002",
        serials: ["S3"],
      },
      { serials: ["S4"] },
    ]);
    // Lot quarantined first, serials blocked after the case commits.
    expect(calls.quarantine).toEqual([LOT_A]);
    expect(calls.blocks).toEqual([["S1", "S2", "S3", "S4"]]);
    expect(tables["production_audit_log"]?.map((r) => r["action"])).toEqual(["recall.declared"]);
    expect(tables["outbox"]?.map((r) => r["event_type"])).toEqual([
      "manufacturing.recall_declared",
    ]);
  });

  it("replay by lot or idempotency key returns the same case and re-blocks", async () => {
    const { service, tables, calls } = setup();
    const first = await service.declareRecall(
      T1,
      { lotId: LOT_A, reason: "faulty", idempotencyKey: "declare-1" },
      ACTOR,
      "token",
    );
    const byKey = await service.declareRecall(
      T1,
      { lotId: LOT_A, reason: "faulty", idempotencyKey: "declare-1" },
      ACTOR,
      "token",
    );
    const byLot = await service.declareRecall(
      T1,
      { lotId: LOT_A, reason: "still faulty" },
      ACTOR,
      "token",
    );
    expect(byKey.id).toBe(first.id);
    expect(byLot.id).toBe(first.id);
    expect(tables["recall_cases"]).toHaveLength(1);
    expect(tables["recall_serials"]).toHaveLength(4);
    expect(calls.quarantine).toHaveLength(1);
    expect(calls.blocks).toHaveLength(3);
  });

  it("unknown lot surfaces 404 LOT_NOT_FOUND and opens no case", async () => {
    const { service, tables } = setup();
    await expectHttp(
      service.declareRecall(T1, { lotId: LOT_UNKNOWN, reason: "faulty" }, ACTOR, "token"),
      404,
      "LOT_NOT_FOUND",
    );
    expect(tables["recall_cases"]).toHaveLength(0);
  });

  it("reason is required", async () => {
    const { service } = setup();
    await expectHttp(
      service.declareRecall(T1, { lotId: LOT_A }, ACTOR, "token"),
      400,
      "VALIDATION_FAILED",
    );
    await expectHttp(
      service.declareRecall(T1, { lotId: LOT_A, reason: "" }, ACTOR, "token"),
      400,
      "VALIDATION_FAILED",
    );
  });

  it("list and get return the case with groups; unknown id 404s", async () => {
    const { service } = setup();
    const declared = await service.declareRecall(
      T1,
      { lotId: LOT_A, reason: "faulty" },
      ACTOR,
      "token",
    );
    const list = await service.listRecalls(T1);
    expect(list.map((c) => c.id)).toEqual([declared.id]);
    expect((await service.getRecall(T1, declared.id)).groups).toHaveLength(3);
    await expectHttp(service.getRecall(T1, LOT_A), 404, "NOT_FOUND");
  });
});

describe("RecallService returns (M7)", () => {
  it("receives an affected serial into quarantine and links the return, replay-safe", async () => {
    const { service, tables, calls } = setup();
    const declared = await service.declareRecall(
      T1,
      { lotId: LOT_A, reason: "sensor batch faulty" },
      ACTOR,
      "token",
    );
    const result = await service.createReturn(
      T1,
      declared.id,
      { serial: "S1", warehouseId: WH },
      ACTOR,
      "token",
    );
    expect(result).toMatchObject({
      recallId: declared.id,
      serial: "S1",
      returnCode: "RT-000001",
      status: "returned_quarantine",
    });
    expect(calls.returns).toEqual([
      { orderId: ORDER1, serial: "S1", reason: "Recall TH-000001: sensor batch faulty" },
    ]);
    const row = tables["recall_serials"]?.find((r) => r["serial"] === "S1");
    expect(row?.["status"]).toBe("returned_quarantine");
    expect(row?.["return_id"]).toBe(result.returnId);
    expect(tables["production_audit_log"]?.map((r) => r["action"])).toContain(
      "recall.return_received",
    );

    const replay = await service.createReturn(T1, declared.id, { serial: "S1" }, ACTOR, "token");
    expect(replay.returnId).toBe(result.returnId);
    expect(calls.returns).toHaveLength(1);
  });

  it("refuses unshipped and unknown serials", async () => {
    const { service } = setup();
    const declared = await service.declareRecall(
      T1,
      { lotId: LOT_A, reason: "faulty" },
      ACTOR,
      "token",
    );
    await expectHttp(
      service.createReturn(T1, declared.id, { serial: "S4" }, ACTOR, "token"),
      409,
      "RECALL_SERIAL_NOT_SHIPPED",
    );
    await expectHttp(
      service.createReturn(T1, declared.id, { serial: "S5" }, ACTOR, "token"),
      404,
      "RECALL_SERIAL_NOT_FOUND",
    );
  });
});

describe("RecallService refunds (M7)", () => {
  it("refunds an affected order through Finance and links it, replay-safe", async () => {
    const { service, tables, calls } = setup();
    const declared = await service.declareRecall(
      T1,
      { lotId: LOT_A, reason: "faulty" },
      ACTOR,
      "token",
    );
    const result = await service.createRefund(
      T1,
      declared.id,
      { orderId: ORDER1, amount: 2_000_000, reason: "recall refund", idempotencyKey: "rf-1" },
      ACTOR,
      "token",
    );
    expect(result).toMatchObject({
      recallId: declared.id,
      orderId: ORDER1,
      amount: 2_000_000,
      status: "pending",
    });
    expect(calls.refunds).toEqual([
      { orderId: ORDER1, amount: 2_000_000, recallId: declared.id, key: "rf-1" },
    ]);
    expect(tables["recall_refunds"]).toHaveLength(1);
    expect(tables["production_audit_log"]?.map((r) => r["action"])).toContain(
      "recall.refund_requested",
    );

    const replay = await service.createRefund(
      T1,
      declared.id,
      { orderId: ORDER1, amount: 2_000_000, reason: "recall refund", idempotencyKey: "rf-1" },
      ACTOR,
      "token",
    );
    expect(replay.refundId).toBe(result.refundId);
    expect(tables["recall_refunds"]).toHaveLength(1);
  });

  it("refuses a refund for an order with no affected serials", async () => {
    const { service, calls } = setup();
    const declared = await service.declareRecall(
      T1,
      { lotId: LOT_A, reason: "faulty" },
      ACTOR,
      "token",
    );
    await expectHttp(
      service.createRefund(
        T1,
        declared.id,
        { orderId: ORDER_OTHER, amount: 1000, reason: "x", idempotencyKey: "rf-2" },
        ACTOR,
        "token",
      ),
      409,
      "RECALL_ORDER_NOT_AFFECTED",
    );
    expect(calls.refunds).toHaveLength(0);
  });
});

describe("RecallService dispositions (M7)", () => {
  it("marks a returned serial disposed in the case, replay-safe with one audit row", async () => {
    const { service, tables } = setup();
    const declared = await service.declareRecall(
      T1,
      { lotId: LOT_A, reason: "sensor batch faulty" },
      ACTOR,
      "token",
    );
    const returned = await service.createReturn(T1, declared.id, { serial: "S1" }, ACTOR, "token");
    const result = await service.recordDisposition(
      T1,
      { serial: "S1", returnId: returned.returnId, disposition: "scrap", reason: "huy bo" },
      ACTOR,
    );
    expect(result).toEqual({ serial: "S1", status: "disposed", recallIds: [declared.id] });
    const row = tables["recall_serials"]?.find((r) => r["serial"] === "S1");
    expect(row?.["status"]).toBe("disposed");
    expect(row?.["return_id"]).toBe(returned.returnId);
    const view = await service.getRecall(T1, declared.id);
    expect(view.serials.find((s) => s.serial === "S1")?.status).toBe("disposed");
    expect(view.serials.find((s) => s.serial === "S2")?.status).toBe("affected");

    const replay = await service.recordDisposition(
      T1,
      { serial: "S1", returnId: returned.returnId, disposition: "scrap" },
      ACTOR,
    );
    expect(replay).toEqual(result);
    expect(
      tables["production_audit_log"]?.filter((r) => r["action"] === "recall.serial_disposed"),
    ).toHaveLength(1);
  });

  it("404s a serial in no recall case", async () => {
    const { service } = setup();
    await service.declareRecall(T1, { lotId: LOT_A, reason: "faulty" }, ACTOR, "token");
    await expectHttp(
      service.recordDisposition(T1, { serial: "S5", disposition: "repair" }, ACTOR),
      404,
      "RECALL_SERIAL_NOT_FOUND",
    );
  });
});
