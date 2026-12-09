import { HttpException } from "@nestjs/common";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createFakeDb, fakePool, type FakeDb, type Row } from "../test/fake-db";
import { DeliveryService, type DeliveryClient } from "./delivery.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const ORDER = "00000000-0000-4000-8000-000000000301";
const LINE1 = "00000000-0000-4000-8000-000000000401";
const LINE2 = "00000000-0000-4000-8000-000000000402";
const ITEM1 = "00000000-0000-4000-8000-000000000101";
const ITEM2 = "00000000-0000-4000-8000-000000000102";
const WH = "00000000-0000-4000-8000-000000000201";
const RES1 = "00000000-0000-4000-8000-000000000501";
const RES2 = "00000000-0000-4000-8000-000000000502";
const ACTOR = { userId: "user-1", role: "warehouse" };
const NOW = new Date("2026-12-09T06:00:00.000Z");

function seedOrder(db: FakeDb, lines: { qty: number }[] = [{ qty: 5 }, { qty: 3 }]): void {
  db.orders.push({
    id: ORDER,
    tenant_id: T1,
    partner_id: null,
    quote_id: null,
    code: "SO-1",
    status: "reserved",
    currency: "VND",
    total_amount: 100,
    current_revision: 1,
    shortage: false,
    created_at: NOW,
    updated_at: NOW,
  });
  const ids = [LINE1, LINE2];
  const items = [ITEM1, ITEM2];
  const reservations = [RES1, RES2];
  lines.forEach((line, index) => {
    db.orderLines.push({
      id: ids[index],
      order_id: ORDER,
      item_id: items[index],
      item_code: null,
      position: index,
      qty_ordered: line.qty,
      qty_reserved: line.qty,
      qty_shipped: 0,
      qty_returned: 0,
      qty_cancelled: 0,
      unit_price: 10,
      line_total: line.qty * 10,
      reservation_id: reservations[index],
    });
  });
}

function stubClient(overrides: Partial<DeliveryClient> = {}) {
  const client: DeliveryClient = {
    consume: vi.fn(async () => ({ ok: true, status: 200, warehouseId: WH })),
    shipmentRestore: vi.fn(async () => ({ ok: true, status: 200 })),
    quarantineReceive: vi.fn(async () => ({ ok: true, status: 201 })),
    quarantineRelease: vi.fn(async () => ({ ok: true, status: 200 })),
    quarantineDispose: vi.fn(async () => ({ ok: true, status: 200 })),
    getSerial: vi.fn(async (_tenantId: string, serial: string) => ({
      ok: true,
      status: 200,
      itemId: serial.startsWith("B-") ? ITEM2 : ITEM1,
      warehouseId: WH,
    })),
    registerWarrantyBatch: vi.fn(async () => ({ ok: true, status: 201 })),
    markRecallSerialDisposed: vi.fn(async () => ({ ok: true, status: 200 })),
    ...overrides,
  };
  return client;
}

function errorCode(err: unknown): string {
  expect(err).toBeInstanceOf(HttpException);
  return ((err as HttpException).getResponse() as { code: string }).code;
}

async function expectConflict(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
    expect.unreachable();
  } catch (err) {
    expect((err as HttpException).getStatus()).toBe(409);
    expect(errorCode(err)).toBe(code);
  }
}

describe("DeliveryService shipments (M5)", () => {
  it("ships multi-line partially with serial validation, idempotent replay, over-ship and double-ship refusal", async () => {
    const db = createFakeDb();
    seedOrder(db);
    const client = stubClient();
    const service = new DeliveryService(recallPool(db, { blocks: [], partners: [] }), client);
    const body = {
      lines: [
        { lineId: LINE1, qty: 2, serials: ["A-1", "A-2"] },
        { lineId: LINE2, qty: 1, serials: ["B-1"] },
      ],
      carrier: "SimCarrier",
      trackingCode: "TRK-1",
      idempotencyKey: "ship-1",
    };
    const shipment = await service.createShipment(T1, ORDER, body, ACTOR, "token");
    expect(shipment.code).toBe("GH-000001");
    expect(shipment.status).toBe("in_transit");
    expect(shipment.carrier).toBe("SimCarrier");
    expect(shipment.lines.map((l) => [l.lineId, l.qty, l.serials])).toEqual([
      [LINE1, 2, ["A-1", "A-2"]],
      [LINE2, 1, ["B-1"]],
    ]);
    expect(client.getSerial).toHaveBeenCalledTimes(3);
    expect(client.consume).toHaveBeenCalledTimes(2);
    expect(db.orders[0]?.["status"]).toBe("partially_shipped");
    expect(db.orderLines.map((l) => [l["qty_shipped"], l["qty_reserved"]])).toEqual([
      [2, 3],
      [1, 2],
    ]);
    expect(db.auditLog.map((a) => a["action"])).toContain("shipment.created");

    // Replay (serial order differs) returns the original, consumes nothing.
    const replay = await service.createShipment(
      T1,
      ORDER,
      {
        ...body,
        lines: [
          { lineId: LINE1, qty: 2, serials: ["A-2", "A-1"] },
          { lineId: LINE2, qty: 1, serials: ["B-1"] },
        ],
      },
      ACTOR,
      "token",
    );
    expect(replay.id).toBe(shipment.id);
    expect(client.consume).toHaveBeenCalledTimes(2);

    // Same key, different payload -> conflict.
    await expectConflict(
      service.createShipment(
        T1,
        ORDER,
        { lines: [{ lineId: LINE1, qty: 1 }], idempotencyKey: "ship-1" },
        ACTOR,
        "token",
      ),
      "IDEMPOTENCY_CONFLICT",
    );
    // Over-ship the remaining 3 of line 1.
    await expectConflict(
      service.createShipment(
        T1,
        ORDER,
        { lines: [{ lineId: LINE1, qty: 4 }], idempotencyKey: "ship-2" },
        ACTOR,
        "token",
      ),
      "SHIP_CONFLICT",
    );
    // A serial already on a shipment cannot ship again.
    await expectConflict(
      service.createShipment(
        T1,
        ORDER,
        { lines: [{ lineId: LINE1, qty: 1, serials: ["A-1"] }], idempotencyKey: "ship-3" },
        ACTOR,
        "token",
      ),
      "SERIAL_ALREADY_SHIPPED",
    );
    expect(client.consume).toHaveBeenCalledTimes(2);
    expect(await service.listShipments(T1, ORDER)).toHaveLength(1);
  });

  it("skips shipment codes that already exist (seed trap)", async () => {
    const db = createFakeDb();
    seedOrder(db, [{ qty: 2 }]);
    db.shipments.push({
      id: "00000000-0000-4000-8000-000000000601",
      tenant_id: T1,
      order_id: ORDER,
      code: "GH-000001",
      status: "delivered",
      carrier: null,
      tracking_code: null,
      idempotency_key: null,
      request_payload: null,
      pod_receiver_name: "Seed",
      pod_delivered_at: NOW,
      pod_evidence_ref: "seed-pod",
      failure_reason: null,
      attempts: 0,
      created_at: NOW,
      updated_at: NOW,
    });
    const service = new DeliveryService(recallPool(db, { blocks: [], partners: [] }), stubClient());
    const shipment = await service.createShipment(
      T1,
      ORDER,
      { lines: [{ lineId: LINE1, qty: 1 }], idempotencyKey: "ship-seed" },
      ACTOR,
      "token",
    );
    expect(shipment.code).toBe("GH-000002");
  });

  it("rejects a serial of the wrong item without consuming", async () => {
    const db = createFakeDb();
    seedOrder(db, [{ qty: 2 }]);
    const client = stubClient();
    const service = new DeliveryService(recallPool(db, { blocks: [], partners: [] }), client);
    await expectConflict(
      service.createShipment(
        T1,
        ORDER,
        { lines: [{ lineId: LINE1, qty: 1, serials: ["B-9"] }], idempotencyKey: "ship-x" },
        ACTOR,
        "token",
      ),
      "SERIAL_INVALID",
    );
    expect(client.consume).not.toHaveBeenCalled();
  });

  it("fail waits with stock untouched, reship then proof of delivery", async () => {
    const db = createFakeDb();
    seedOrder(db, [{ qty: 2 }]);
    const client = stubClient();
    const service = new DeliveryService(recallPool(db, { blocks: [], partners: [] }), client);
    const shipment = await service.createShipment(
      T1,
      ORDER,
      { lines: [{ lineId: LINE1, qty: 2, serials: ["A-1", "A-2"] }], idempotencyKey: "ship-1" },
      ACTOR,
      "token",
    );
    expect(db.orders[0]?.["status"]).toBe("shipped");
    const waiting = await service.failShipment(T1, shipment.id, { reason: "no receiver" }, ACTOR);
    expect(waiting.status).toBe("waiting");
    expect(waiting.failureReason).toBe("no receiver");
    expect(waiting.attempts).toBe(1);
    // No stock auto-restore on failure.
    expect(client.shipmentRestore).not.toHaveBeenCalled();
    expect(db.orderLines[0]?.["qty_shipped"]).toBe(2);
    expect(db.orderLines[0]?.["qty_reserved"]).toBe(0);

    const reshipped = await service.decideShipment(
      T1,
      shipment.id,
      { decision: "reship", reason: "receiver back" },
      ACTOR,
      "token",
    );
    expect(reshipped.status).toBe("in_transit");
    expect(reshipped.failureReason).toBeUndefined();
    expect(client.shipmentRestore).not.toHaveBeenCalled();

    const pod = {
      receiverName: "An",
      deliveredAt: "2026-12-09T08:00:00.000Z",
      evidenceRef: "pod-1",
    };
    const delivered = await service.recordProofOfDelivery(T1, shipment.id, pod, ACTOR);
    expect(delivered.status).toBe("delivered");
    expect(delivered.proofOfDelivery).toEqual(pod);
    const repeat = await service.recordProofOfDelivery(T1, shipment.id, pod, ACTOR);
    expect(repeat.id).toBe(shipment.id);
    await expectConflict(
      service.recordProofOfDelivery(T1, shipment.id, { ...pod, receiverName: "Binh" }, ACTOR),
      "SHIPMENT_STATE_INVALID",
    );
    expect(db.auditLog.map((a) => a["action"])).toEqual(
      expect.arrayContaining([
        "shipment.failed",
        "shipment.reshipped",
        "shipment.proof_of_delivery",
      ]),
    );
  });

  it("return_to_stock restores inventory and order quantities; serial can ship again", async () => {
    const db = createFakeDb();
    seedOrder(db, [{ qty: 2 }]);
    const client = stubClient();
    const service = new DeliveryService(recallPool(db, { blocks: [], partners: [] }), client);
    const shipment = await service.createShipment(
      T1,
      ORDER,
      { lines: [{ lineId: LINE1, qty: 2, serials: ["A-1", "A-2"] }], idempotencyKey: "ship-1" },
      ACTOR,
      "token",
    );
    await service.failShipment(T1, shipment.id, { reason: "refused" }, ACTOR);
    const returned = await service.decideShipment(
      T1,
      shipment.id,
      { decision: "return_to_stock", reason: "customer refused" },
      ACTOR,
      "token",
    );
    expect(returned.status).toBe("returned_to_stock");
    expect(client.shipmentRestore).toHaveBeenCalledWith(
      T1,
      RES1,
      2,
      `shipment-restore:${shipment.id}:${LINE1}`,
      "token",
    );
    expect(db.orderLines[0]?.["qty_shipped"]).toBe(0);
    expect(db.orderLines[0]?.["qty_reserved"]).toBe(2);
    expect(db.orders[0]?.["status"]).toBe("reserved");
    expect(db.shipmentSerials.every((s) => s["active"] === false)).toBe(true);

    const again = await service.createShipment(
      T1,
      ORDER,
      { lines: [{ lineId: LINE1, qty: 1, serials: ["A-1"] }], idempotencyKey: "ship-2" },
      ACTOR,
      "token",
    );
    expect(again.code).toBe("GH-000002");
    expect(db.auditLog.map((a) => a["action"])).toContain("shipment.returned_to_stock");
  });
});

describe("DeliveryService returns (M5)", () => {
  async function deliveredService() {
    const db = createFakeDb();
    seedOrder(db, [{ qty: 2 }]);
    const client = stubClient();
    const service = new DeliveryService(recallPool(db, { blocks: [], partners: [] }), client);
    const shipment = await service.createShipment(
      T1,
      ORDER,
      { lines: [{ lineId: LINE1, qty: 2, serials: ["A-1", "A-2"] }], idempotencyKey: "ship-1" },
      ACTOR,
      "token",
    );
    await service.recordProofOfDelivery(
      T1,
      shipment.id,
      { receiverName: "An", evidenceRef: "pod-1" },
      ACTOR,
    );
    return { db, client, service, shipment };
  }

  it("receives a return into quarantine and QC pass releases it", async () => {
    const { db, client, service, shipment } = await deliveredService();
    const ret = await service.createReturn(
      T1,
      ORDER,
      { serial: "A-1", reason: "faulty sensor" },
      ACTOR,
      "token",
    );
    expect(ret.code).toBe("RT-000001");
    expect(ret.status).toBe("quarantine");
    expect(ret.shipmentId).toBe(shipment.id);
    expect(ret.lineId).toBe(LINE1);
    expect(ret.warehouseId).toBe(WH);
    expect(client.quarantineReceive).toHaveBeenCalledWith(
      T1,
      expect.objectContaining({ serial: "A-1", itemId: ITEM1, warehouseId: WH, qty: 1 }),
      "token",
    );
    await expectConflict(
      service.createReturn(T1, ORDER, { serial: "A-1", reason: "again" }, ACTOR, "token"),
      "RETURN_CONFLICT",
    );
    await expectConflict(
      service.createReturn(T1, ORDER, { serial: "A-99", reason: "unknown" }, ACTOR, "token"),
      "RETURN_SERIAL_NOT_DELIVERED",
    );

    const passed = await service.qcReturn(
      T1,
      ret.id,
      { outcome: "pass" },
      { userId: "qc-1", role: "quality" },
      "token",
    );
    expect(passed.status).toBe("qc_passed");
    expect(passed.qcOutcome).toBe("pass");
    expect(client.quarantineRelease).toHaveBeenCalledWith(
      T1,
      expect.objectContaining({ serial: "A-1", idempotencyKey: `return-release:${ret.id}` }),
      "token",
    );
    const repeat = await service.qcReturn(T1, ret.id, { outcome: "pass" }, ACTOR, "token");
    expect(repeat.status).toBe("qc_passed");
    await expectConflict(
      service.qcReturn(T1, ret.id, { outcome: "fail" }, ACTOR, "token"),
      "RETURN_CONFLICT",
    );
    expect(db.auditLog.map((a) => a["action"])).toEqual(
      expect.arrayContaining(["return.received", "return.qc_passed"]),
    );
    expect(await service.listReturns(T1, ORDER)).toHaveLength(1);
  });

  it("QC fail disposes with scrap by default and keeps the serial out", async () => {
    const { client, service } = await deliveredService();
    const ret = await service.createReturn(
      T1,
      ORDER,
      { serial: "A-2", reason: "burnt board" },
      ACTOR,
      "token",
    );
    const failed = await service.qcReturn(
      T1,
      ret.id,
      { outcome: "fail" },
      { userId: "qc-1", role: "quality" },
      "token",
    );
    expect(failed.status).toBe("qc_failed");
    expect(failed.disposition).toBe("scrap");
    expect(client.quarantineDispose).toHaveBeenCalledWith(
      T1,
      expect.objectContaining({
        serial: "A-2",
        disposition: "scrap",
        idempotencyKey: `return-dispose:${ret.id}`,
      }),
      "token",
    );
    expect(client.quarantineRelease).not.toHaveBeenCalled();
  });
});

// -- M7 recall + resale guard (GOAL-011) -------------------------------
//
// src/test/fake-db.ts predates M7 (no recall_blocked_serials / partners
// / placement join / order_returns.recall_id), so these tests wrap its
// pool and answer the M7 SQL from local state, delegating everything
// else. The join itself is exercised against real Postgres by the
// integration suite; here the wrapper mirrors its row shape.

const RECALL = "00000000-0000-4000-8000-000000000a01";
const CUSTOMER = "00000000-0000-4000-8000-000000000c01";

interface RecallState {
  blocks: Row[];
  partners: Row[];
}

function recallPool(db: FakeDb, state: RecallState): Pool {
  const base = fakePool(db) as unknown as {
    query: (sql: string, params?: unknown[]) => Promise<{ rows: Row[]; rowCount: number }>;
  };
  const query = async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    if (normalized.startsWith("INSERT INTO recall_blocked_serials")) {
      const [tenantId, serial, recallId, reason] = params as string[];
      let row = state.blocks.find((b) => b["tenant_id"] === tenantId && b["serial"] === serial);
      if (!row) {
        row = { tenant_id: tenantId, serial, created_at: NOW };
        state.blocks.push(row);
      }
      row["recall_id"] = recallId;
      row["reason"] = reason;
      row["active"] = true;
      row["updated_at"] = NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (
      normalized.startsWith("SELECT serial FROM recall_blocked_serials") ||
      normalized.startsWith("SELECT serial, recall_id FROM recall_blocked_serials")
    ) {
      const serials = Array.isArray(params[1]) ? (params[1] as string[]) : [params[1] as string];
      const rows = state.blocks.filter(
        (b) =>
          b["tenant_id"] === params[0] &&
          b["active"] === true &&
          serials.includes(b["serial"] as string),
      );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT serial FROM order_returns")) {
      const serials = params[1] as string[];
      const rows = db.orderReturns.filter(
        (r) =>
          r["tenant_id"] === params[0] &&
          r["status"] === "quarantine" &&
          serials.includes(r["serial"] as string),
      );
      return { rows, rowCount: rows.length };
    }
    if (normalized.includes("FROM shipment_serials ss")) {
      const serials = params[1] as string[];
      const rows: Row[] = [];
      for (const ss of db.shipmentSerials) {
        if (ss["tenant_id"] !== params[0] || !serials.includes(ss["serial"] as string)) continue;
        const shipment = db.shipments.find((s) => s["id"] === ss["shipment_id"]);
        const line = db.shipmentLines.find((l) => l["id"] === ss["shipment_line_id"]);
        const order = db.orders.find((o) => o["id"] === shipment?.["order_id"]);
        if (!shipment || !line || !order) continue;
        const partner = state.partners.find((p) => p["id"] === order["partner_id"]);
        rows.push({
          serial: ss["serial"],
          active: ss["active"],
          serial_created_at: ss["created_at"],
          shipment_id: shipment["id"],
          shipment_code: shipment["code"],
          shipment_status: shipment["status"],
          pod_delivered_at: shipment["pod_delivered_at"],
          order_id: order["id"],
          order_code: order["code"],
          customer_id: order["partner_id"],
          customer_name: partner?.["name"] ?? null,
          item_id: line["item_id"],
        });
      }
      rows.sort(
        (a, b) =>
          Number(b["active"]) - Number(a["active"]) ||
          new Date(b["serial_created_at"] as Date).getTime() -
            new Date(a["serial_created_at"] as Date).getTime(),
      );
      return { rows, rowCount: rows.length };
    }
    const result = await base.query(sql, params);
    if (normalized.startsWith("INSERT INTO order_returns") && result.rows[0]) {
      // fake-db maps the M5 columns only; recall_id is param $12.
      result.rows[0]["recall_id"] = params[11] ?? null;
    }
    return result;
  };
  const client = { query, release: () => undefined };
  return { query, connect: async () => client } as unknown as Pool;
}

describe("DeliveryService recall (M7)", () => {
  async function deliveredRecallService() {
    const db = createFakeDb();
    seedOrder(db, [{ qty: 3 }]);
    db.orders[0]!["partner_id"] = CUSTOMER;
    const state: RecallState = {
      blocks: [],
      partners: [{ id: CUSTOMER, tenant_id: T1, name: "Khach Hang A" }],
    };
    const client = stubClient();
    const service = new DeliveryService(recallPool(db, state), client);
    const shipment = await service.createShipment(
      T1,
      ORDER,
      { lines: [{ lineId: LINE1, qty: 2, serials: ["A-1", "A-2"] }], idempotencyKey: "ship-1" },
      ACTOR,
      "token",
    );
    await service.recordProofOfDelivery(
      T1,
      shipment.id,
      { receiverName: "An", deliveredAt: "2026-12-09T08:00:00.000Z", evidenceRef: "pod-1" },
      ACTOR,
      "token",
    );
    return { db, state, client, service, shipment };
  }

  it("POD registers warranties for the shipment serials, replay included; failure keeps POD", async () => {
    const { client, service, shipment } = await deliveredRecallService();
    expect(client.registerWarrantyBatch).toHaveBeenCalledWith(
      T1,
      {
        serials: ["A-1", "A-2"],
        deliveredAt: "2026-12-09T08:00:00.000Z",
        orderId: ORDER,
        shipmentId: shipment.id,
        customerId: CUSTOMER,
      },
      "token",
    );
    // Repeat-same POD re-registers (heals a lost first registration).
    await service.recordProofOfDelivery(
      T1,
      shipment.id,
      { receiverName: "An", deliveredAt: "2026-12-09T08:00:00.000Z", evidenceRef: "pod-1" },
      ACTOR,
      "token",
    );
    expect(client.registerWarrantyBatch).toHaveBeenCalledTimes(2);

    // Manufacturing down: POD still succeeds.
    const db = createFakeDb();
    seedOrder(db, [{ qty: 1 }]);
    const failing = stubClient({
      registerWarrantyBatch: vi.fn(async () => ({ ok: false, status: 502, message: "down" })),
    });
    const service2 = new DeliveryService(recallPool(db, { blocks: [], partners: [] }), failing);
    const shipment2 = await service2.createShipment(
      T1,
      ORDER,
      { lines: [{ lineId: LINE1, qty: 1, serials: ["A-1"] }], idempotencyKey: "ship-1" },
      ACTOR,
      "token",
    );
    const delivered = await service2.recordProofOfDelivery(
      T1,
      shipment2.id,
      { receiverName: "An", evidenceRef: "pod-1" },
      ACTOR,
      "token",
    );
    expect(delivered.status).toBe("delivered");
    expect(failing.registerWarrantyBatch).toHaveBeenCalledTimes(1);
  });

  it("serial placements group by order/shipment/customer; unknown omitted; active wins", async () => {
    const { db, service, shipment } = await deliveredRecallService();
    // An older, inactive placement of A-1 (returned + reshipped) and
    // two inactive placements of OLD-1: active/latest must win.
    const oldOrder = "00000000-0000-4000-8000-000000000302";
    const oldShipment = "00000000-0000-4000-8000-000000000602";
    const oldLine = "00000000-0000-4000-8000-000000000702";
    db.orders.push({
      id: oldOrder,
      tenant_id: T1,
      partner_id: null,
      code: "SO-OLD",
      status: "shipped",
      created_at: NOW,
      updated_at: NOW,
    });
    db.shipments.push({
      id: oldShipment,
      tenant_id: T1,
      order_id: oldOrder,
      code: "GH-OLD",
      status: "delivered",
      pod_delivered_at: new Date("2026-11-01T08:00:00.000Z"),
      created_at: NOW,
      updated_at: NOW,
    });
    db.shipmentLines.push({
      id: oldLine,
      tenant_id: T1,
      shipment_id: oldShipment,
      order_line_id: LINE1,
      item_id: ITEM1,
      position: 0,
      qty: 1,
      created_at: NOW,
    });
    db.shipmentSerials.push(
      {
        id: "00000000-0000-4000-8000-000000000802",
        tenant_id: T1,
        shipment_id: oldShipment,
        shipment_line_id: oldLine,
        serial: "A-1",
        active: false,
        created_at: new Date("2026-11-01T00:00:00.000Z"),
      },
      {
        id: "00000000-0000-4000-8000-000000000803",
        tenant_id: T1,
        shipment_id: oldShipment,
        shipment_line_id: oldLine,
        serial: "OLD-1",
        active: false,
        created_at: new Date("2026-11-01T00:00:00.000Z"),
      },
      {
        id: "00000000-0000-4000-8000-000000000804",
        tenant_id: T1,
        shipment_id: shipment.id,
        shipment_line_id: db.shipmentLines[0]!["id"],
        serial: "OLD-1",
        active: false,
        created_at: new Date("2026-12-01T00:00:00.000Z"),
      },
    );
    const placements = await service.serialPlacements(T1, {
      serials: ["A-1", "UNKNOWN-9", "OLD-1"],
    });
    expect(placements).toEqual([
      {
        serial: "A-1",
        orderId: ORDER,
        orderCode: "SO-1",
        customerId: CUSTOMER,
        customerName: "Khach Hang A",
        shipmentId: shipment.id,
        shipmentCode: shipment.code,
        shipmentStatus: "delivered",
        deliveredAt: "2026-12-09T08:00:00.000Z",
        itemId: ITEM1,
        active: true,
      },
      expect.objectContaining({
        serial: "OLD-1",
        shipmentId: shipment.id,
        active: false,
      }),
    ]);
  });

  it("recall block refuses shipping, return against recall is allowed, QC pass refused, scrap ok", async () => {
    const { db, client, service } = await deliveredRecallService();
    const blocked = await service.recallBlocks(
      T1,
      { recallId: RECALL, serials: ["A-1", "A-2"], reason: "faulty sensor batch" },
      { userId: "qc-1", role: "quality" },
    );
    expect(blocked).toEqual({ blocked: 2 });
    // Idempotent replay.
    expect(
      await service.recallBlocks(T1, {
        recallId: RECALL,
        serials: ["A-2", "A-1", "A-1"],
        reason: "faulty sensor batch",
      }),
    ).toEqual({ blocked: 2 });
    expect(db.auditLog.map((a) => a["action"])).toContain("recall.serials_blocked");

    const consumeCalls = (client.consume as ReturnType<typeof vi.fn>).mock.calls.length;
    await expectConflict(
      service.createShipment(
        T1,
        ORDER,
        { lines: [{ lineId: LINE1, qty: 1, serials: ["A-2"] }], idempotencyKey: "ship-2" },
        ACTOR,
        "token",
      ),
      "SERIAL_RECALLED",
    );
    expect((client.consume as ReturnType<typeof vi.fn>).mock.calls.length).toBe(consumeCalls);

    // The recalled unit comes back into quarantine against the recall.
    const ret = await service.createReturn(
      T1,
      ORDER,
      { serial: "A-1", reason: "recall return", recallId: RECALL },
      ACTOR,
      "token",
    );
    expect(ret.status).toBe("quarantine");
    expect((ret as typeof ret & { recallId?: string }).recallId).toBe(RECALL);
    expect(db.orderReturns[0]?.["recall_id"]).toBe(RECALL);

    // QC pass can never return it to usable stock...
    await expectConflict(
      service.qcReturn(
        T1,
        ret.id,
        { outcome: "pass" },
        { userId: "qc-1", role: "quality" },
        "token",
      ),
      "RECALL_DISPOSITION_REQUIRED",
    );
    expect(client.quarantineRelease).not.toHaveBeenCalled();
    // ...but fail + scrap disposition proceeds.
    const failed = await service.qcReturn(
      T1,
      ret.id,
      { outcome: "fail", disposition: "scrap" },
      { userId: "qc-1", role: "quality" },
      "token",
    );
    expect(failed.status).toBe("qc_failed");
    expect(client.quarantineDispose).toHaveBeenCalledWith(
      T1,
      expect.objectContaining({ serial: "A-1", disposition: "scrap" }),
      "token",
    );
    // The recall case is marked disposed synchronously (M7 R-4);
    // a replay re-asserts the marking without re-disposing stock.
    expect(client.markRecallSerialDisposed).toHaveBeenCalledWith(
      T1,
      expect.objectContaining({ serial: "A-1", returnId: ret.id, disposition: "scrap" }),
      "token",
    );
    const replay = await service.qcReturn(
      T1,
      ret.id,
      { outcome: "fail", disposition: "scrap" },
      { userId: "qc-1", role: "quality" },
      "token",
    );
    expect(replay.status).toBe("qc_failed");
    expect(client.markRecallSerialDisposed).toHaveBeenCalledTimes(2);
    expect(client.quarantineDispose).toHaveBeenCalledTimes(1);
  });

  it("QC pass is also refused when only the serial block exists (no recall_id on return)", async () => {
    const { client, service } = await deliveredRecallService();
    const ret = await service.createReturn(
      T1,
      ORDER,
      { serial: "A-1", reason: "customer return" },
      ACTOR,
      "token",
    );
    await service.recallBlocks(T1, { recallId: RECALL, serials: ["A-1"], reason: "faulty" });
    await expectConflict(
      service.qcReturn(T1, ret.id, { outcome: "pass" }, ACTOR, "token"),
      "RECALL_DISPOSITION_REQUIRED",
    );
    expect(client.quarantineRelease).not.toHaveBeenCalled();
    const repaired = await service.qcReturn(
      T1,
      ret.id,
      { outcome: "fail", disposition: "repair" },
      ACTOR,
      "token",
    );
    expect(repaired.disposition).toBe("repair");
    // Block-only linkage (no recall_id on the return) still marks
    // the recall case disposed.
    expect(client.markRecallSerialDisposed).toHaveBeenCalledWith(
      T1,
      expect.objectContaining({ serial: "A-1", disposition: "repair" }),
      "token",
    );
  });

  it("a serial in return quarantine cannot ship again before QC (not resalable)", async () => {
    const { client, service } = await deliveredRecallService();
    await service.createReturn(T1, ORDER, { serial: "A-1", reason: "faulty" }, ACTOR, "token");
    const consumeCalls = (client.consume as ReturnType<typeof vi.fn>).mock.calls.length;
    await expectConflict(
      service.createShipment(
        T1,
        ORDER,
        { lines: [{ lineId: LINE1, qty: 1, serials: ["A-1"] }], idempotencyKey: "ship-2" },
        ACTOR,
        "token",
      ),
      "SERIAL_NOT_RESALABLE",
    );
    expect((client.consume as ReturnType<typeof vi.fn>).mock.calls.length).toBe(consumeCalls);
  });
});
