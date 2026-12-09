import { HttpException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { createFakeDb, fakePool, type FakeDb } from "../test/fake-db";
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
    const service = new DeliveryService(fakePool(db), client);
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
    const service = new DeliveryService(fakePool(db), stubClient());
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
    const service = new DeliveryService(fakePool(db), client);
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
    const service = new DeliveryService(fakePool(db), client);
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
    const service = new DeliveryService(fakePool(db), client);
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
    const service = new DeliveryService(fakePool(db), client);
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
