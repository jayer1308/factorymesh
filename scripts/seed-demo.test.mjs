// Unit tests for the pure seed helpers in scripts/seed-demo.mjs.
// Run with: node --test scripts/seed-demo.test.mjs
// (Importing seed-demo.mjs must NOT run the seed — the module guards
// main() behind an invoked-as-script check.)
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  deliveryPlan,
  deterministicUuid,
  plan,
  purchasingPlan,
  recallPlan,
  salesPlan,
  telemetryPlan,
} from "./seed-demo.mjs";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("deterministicUuid", () => {
  it("is stable for the same key and distinct per key", () => {
    assert.equal(deterministicUuid("quote:T1:BG-001"), deterministicUuid("quote:T1:BG-001"));
    assert.notEqual(deterministicUuid("quote:T1:BG-001"), deterministicUuid("quote:T1:BG-002"));
    assert.notEqual(deterministicUuid("quote:T1:BG-001"), deterministicUuid("order:T1:BG-001"));
  });

  it("is v4-shaped", () => {
    assert.match(deterministicUuid("stock:T1:FM-01:KHO-01"), UUID_V4);
  });
});

describe("plan (M1 slice)", () => {
  it("plans 102 items with FM-01 in three tenants", () => {
    const planned = plan();
    assert.equal(planned.items.length, 102);
    const fm01 = planned.items.filter((i) => i.code === "FM-01");
    assert.equal(fm01.length, 3);
    assert.equal(planned.items.filter((i) => i.tenantId.endsWith("000000000001")).length, 100);
  });
});

describe("salesPlan (M2 slice)", () => {
  it("plans 5 quotes (3 T1, 1 T2, 1 T3) and 3 T1 orders", () => {
    const sales = salesPlan();
    assert.equal(sales.quotes.length, 5);
    assert.equal(sales.orders.length, 3);
    const t1 = "10000000-0000-4000-8000-000000000001";
    assert.deepEqual(
      sales.quotes.filter((q) => q.tenantId === t1).map((q) => q.code),
      ["BG-001", "BG-002", "BG-003"],
    );
    assert.deepEqual(
      sales.orders.map((o) => o.code),
      ["DH-001", "DH-002", "DH-003"],
    );
    assert.deepEqual(
      sales.orders.map((o) => o.status),
      ["reserved", "partially_shipped", "draft"],
    );
  });

  it("totals are qty * unit price per quote/order", () => {
    const sales = salesPlan();
    for (const quote of sales.quotes) {
      const expected = quote.lines.reduce((s, l) => s + l.qty * l.unitPrice, 0);
      assert.equal(quote.totalAmount, expected);
    }
    for (const order of sales.orders) {
      const expected = order.lines.reduce((s, l) => s + l.ordered * l.unitPrice, 0);
      assert.equal(order.totalAmount, expected);
    }
    assert.equal(sales.orders[0].totalAmount, 10 * 1500000);
    assert.equal(sales.orders[1].totalAmount, 20 * 1500000);
  });

  it("order-line quantities satisfy the contract invariants", () => {
    const sales = salesPlan();
    for (const order of sales.orders) {
      for (const line of order.lines) {
        assert.ok(
          line.shipped + line.returned + line.cancelled <= line.ordered,
          `${order.code}: shipped+returned+cancelled <= ordered`,
        );
        assert.ok(
          line.reserved <= line.ordered - line.shipped - line.cancelled,
          `${order.code}: reserved <= ordered - shipped - cancelled`,
        );
      }
    }
  });

  it("seeds FM-01 stock 120 on hand / 22 reserved and the FM-02 contention fixture", () => {
    const sales = salesPlan();
    assert.deepEqual(sales.stock, [
      {
        tenantId: "10000000-0000-4000-8000-000000000001",
        itemCode: "FM-01",
        warehouseCode: "KHO-01",
        onHand: 120,
        reserved: 22,
      },
      {
        tenantId: "10000000-0000-4000-8000-000000000001",
        itemCode: "FM-02",
        warehouseCode: "KHO-01",
        onHand: 10,
        reserved: 0,
      },
    ]);
    // Reserved stock equals the two live seeded reservations (10 + 12).
    const reservedTotal = sales.orders.reduce(
      (sum, o) => sum + o.lines.reduce((s, l) => s + l.reserved, 0),
      0,
    );
    assert.equal(reservedTotal, 22);
  });

  it("DH-001 is the confirmed+reserved order and DH-002 is partially shipped", () => {
    const sales = salesPlan();
    const dh001 = sales.orders.find((o) => o.code === "DH-001");
    assert.equal(dh001.lines[0].ordered, 10);
    assert.equal(dh001.lines[0].reserved, 10);
    assert.equal(dh001.lines[0].shipped, 0);
    const dh002 = sales.orders.find((o) => o.code === "DH-002");
    assert.equal(dh002.lines[0].ordered, 20);
    assert.equal(dh002.lines[0].reserved, 12);
    assert.equal(dh002.lines[0].shipped, 8);
  });
});

describe("purchasingPlan (M3 slice)", () => {
  it("plans 4 PRs (3 T1, 1 T2), 1 T1 PO and 1 T1 receipt", () => {
    const purchasing = purchasingPlan();
    assert.equal(purchasing.prs.length, 4);
    assert.equal(purchasing.pos.length, 1);
    assert.equal(purchasing.receipts.length, 1);
    const t1 = "10000000-0000-4000-8000-000000000001";
    assert.deepEqual(
      purchasing.prs.filter((p) => p.tenantId === t1).map((p) => p.code),
      ["PR-001", "PR-002", "PR-003"],
    );
    assert.deepEqual(
      purchasing.prs.map((p) => p.status),
      ["approved", "draft", "draft", "draft"],
    );
    assert.deepEqual(
      purchasing.pos.map((p) => p.code),
      ["PO-001"],
    );
    assert.deepEqual(
      purchasing.receipts.map((r) => r.code),
      ["RC-001"],
    );
  });

  it("PR-001 totals 50 x 1,400,000 and PO-001 is partially received 20/50 QC-passed", () => {
    const purchasing = purchasingPlan();
    const pr001 = purchasing.prs.find((p) => p.code === "PR-001");
    assert.equal(pr001.totalAmount, 50 * 1400000);
    assert.equal(pr001.supplierCode, "NCC-01");
    const po001 = purchasing.pos.find((p) => p.code === "PO-001");
    assert.equal(po001.prCode, "PR-001");
    assert.equal(po001.status, "partially_received");
    assert.equal(po001.totalAmount, 50 * 1400000);
    const line = po001.lines[0];
    assert.equal(line.itemCode, "FM-01");
    assert.equal(line.ordered, 50);
    assert.equal(line.received, 20);
    assert.equal(line.qcPassed, 20);
    assert.equal(line.qcFailed, 0);
    assert.equal(line.cancelled, 0);
    const rc001 = purchasing.receipts.find((r) => r.code === "RC-001");
    assert.equal(rc001.poCode, "PO-001");
    assert.equal(rc001.status, "inspected");
    assert.equal(rc001.lines[0].received, 20);
    assert.equal(rc001.lines[0].qcPassed, 20);
    assert.equal(rc001.lines[0].qcResult, "pass");
  });

  it("PR-003 is the box-of-10 draft: 2 boxes = 20 base, priced per box", () => {
    const purchasing = purchasingPlan();
    const pr003 = purchasing.prs.find((p) => p.code === "PR-003");
    assert.equal(pr003.status, "draft");
    assert.equal(pr003.totalAmount, 2 * 14000000);
    assert.deepEqual(pr003.lines[0], {
      itemCode: "FM-01",
      qty: 2,
      unitPrice: 14000000,
      uom: "box-of-10",
      conversionFactor: 10,
      uomQty: 2,
      baseQty: 20,
    });
    // Every other seeded PR line stays a plain base-unit line.
    for (const pr of purchasing.prs.filter((p) => p.code !== "PR-003")) {
      for (const line of pr.lines) assert.equal(line.uom, undefined);
    }
  });

  it("totals are qty * unit price per PR/PO", () => {
    const purchasing = purchasingPlan();
    for (const pr of purchasing.prs) {
      const expected = pr.lines.reduce((s, l) => s + l.qty * l.unitPrice, 0);
      assert.equal(pr.totalAmount, expected);
    }
    for (const po of purchasing.pos) {
      const expected = po.lines.reduce((s, l) => s + l.ordered * l.unitPrice, 0);
      assert.equal(po.totalAmount, expected);
    }
  });
});

describe("deliveryPlan (M5 slice)", () => {
  it("plans GH-000001 delivered for DH-002: qty 8, no serials, POD recorded", () => {
    const delivery = deliveryPlan();
    assert.equal(delivery.tenantId, "10000000-0000-4000-8000-000000000001");
    assert.deepEqual(delivery.shipment, {
      code: "GH-000001",
      orderCode: "DH-002",
      status: "delivered",
      qty: 8,
      serials: [],
      attempts: 0,
      podReceiverName: "Khách hàng KH-02",
      podDeliveredAt: "2026-12-09T09:00:00.000Z",
      podEvidenceRef: "POD-SEED-001",
    });
    // The shipped qty matches the M2 fixture (DH-002 qty_shipped=8).
    const dh002 = salesPlan().orders.find((o) => o.code === "DH-002");
    assert.equal(delivery.shipment.qty, dh002.lines[0].shipped);
  });

  it("plans RT-000001 in quarantine with FM-01/KHO-01 quarantine level 1", () => {
    const delivery = deliveryPlan();
    assert.deepEqual(delivery.orderReturn, {
      code: "RT-000001",
      orderCode: "DH-002",
      shipmentCode: "GH-000001",
      serial: "SEED-RETURN-001",
      reason: "Khách trả hàng mẫu",
      status: "quarantine",
      itemCode: "FM-01",
      warehouseCode: "KHO-01",
      quarantineQty: 1,
    });
  });

  it("plans the DH-001 deposit + ledger + pending refund in whole VND", () => {
    const delivery = deliveryPlan();
    assert.equal(delivery.collection.orderCode, "DH-001");
    assert.equal(delivery.collection.amount, 4500000);
    assert.equal(delivery.collection.currency, "VND");
    assert.equal(delivery.collection.kind, "deposit");
    assert.equal(delivery.collection.status, "paid");
    // Snapshot is the DH-001 total from the M2 fixture (10 x 1,500,000).
    const dh001 = salesPlan().orders.find((o) => o.code === "DH-001");
    assert.equal(delivery.collection.orderTotalSnapshot, dh001.totalAmount);
    assert.equal(delivery.collection.orderTotalSnapshot, 15000000);
    // Ledger entry is signed +deposit and references the collection.
    assert.equal(delivery.ledgerEntry.amount, 4500000);
    assert.equal(delivery.ledgerEntry.kind, "deposit");
    assert.equal(delivery.ledgerEntry.reference, delivery.collection.providerReference);
    assert.equal(delivery.ledgerEntry.orderTotalSnapshot, 15000000);
    // Pending refund moves no money yet and stays within the deposit.
    assert.equal(delivery.refund.amount, 500000);
    assert.equal(delivery.refund.reason, "Hoàn tiền mẫu");
    assert.equal(delivery.refund.status, "pending");
    assert.ok(delivery.refund.amount <= delivery.collection.amount);
    // Idempotency keys are distinct per money row (seed re-runs dedupe).
    const keys = [
      delivery.collection.idempotencyKey,
      delivery.ledgerEntry.idempotencyKey,
      delivery.refund.idempotencyKey,
    ];
    assert.equal(new Set(keys).size, 3);
  });
});

describe("telemetryPlan (M6 slice)", () => {
  it("plans device sim-may-01 on MAY-01 and rule TEMP-HIGH v1 (temperature > 80)", () => {
    const telemetry = telemetryPlan();
    assert.equal(telemetry.tenantId, "10000000-0000-4000-8000-000000000001");
    assert.equal(telemetry.device.deviceId, "sim-may-01");
    assert.equal(telemetry.device.machineCode, "MAY-01");
    assert.equal(telemetry.device.name, "Cảm biến máy MAY-01");
    assert.deepEqual(
      {
        code: telemetry.rule.code,
        metric: telemetry.rule.metric,
        operator: telemetry.rule.operator,
        threshold: telemetry.rule.threshold,
        version: telemetry.rule.version,
      },
      { code: "TEMP-HIGH", metric: "temperature", operator: ">", threshold: 80, version: 1 },
    );
    // Effective before every seeded reading, so evaluation picks v1.
    assert.ok(telemetry.rule.effectiveFrom < telemetry.readings[0].measuredAt);
  });

  it("plans readings seq 1..5 below threshold then one breach; state at seq 5", () => {
    const telemetry = telemetryPlan();
    assert.deepEqual(
      telemetry.readings.map((r) => r.seq),
      [1, 2, 3, 4, 5],
    );
    for (const reading of telemetry.readings.slice(0, 4)) {
      assert.ok(reading.temperature <= telemetry.rule.threshold);
    }
    const last = telemetry.readings[4];
    assert.ok(last.temperature > telemetry.rule.threshold);
    // Measured times increase; received is measured + 2s; counter monotonic.
    for (let i = 1; i < telemetry.readings.length; i++) {
      assert.ok(telemetry.readings[i].measuredAt > telemetry.readings[i - 1].measuredAt);
      assert.ok(telemetry.readings[i].counter >= telemetry.readings[i - 1].counter);
    }
    for (const reading of telemetry.readings) {
      assert.equal(Date.parse(reading.receivedAt) - Date.parse(reading.measuredAt), 2000);
      assert.equal(reading.status, "running");
    }
    assert.deepEqual(telemetry.deviceState, last);
    assert.equal(telemetry.duplicates, 0);
  });

  it("plans open ticket BT-000001 for the breach and counters past 1 / duplicates 0", () => {
    const telemetry = telemetryPlan();
    const last = telemetry.readings[telemetry.readings.length - 1];
    assert.equal(telemetry.ticket.code, "BT-000001");
    assert.equal(telemetry.ticket.status, "open");
    assert.equal(telemetry.ticket.deviceId, "sim-may-01");
    assert.equal(telemetry.ticket.machineCode, "MAY-01");
    assert.equal(telemetry.ticket.ruleCode, "TEMP-HIGH");
    assert.equal(telemetry.ticket.ruleVersion, 1);
    assert.equal(telemetry.ticket.threshold, 80);
    assert.equal(telemetry.ticket.firstBreachAt, last.measuredAt);
    assert.equal(telemetry.ticket.lastBreachAt, last.measuredAt);
    assert.equal(telemetry.ticket.breachCount, 1);
    assert.equal(telemetry.ticket.maxValue, last.temperature);
    const counters = Object.fromEntries(telemetry.counters.map((c) => [c.name, c.atLeast]));
    assert.equal(counters.ticket, 1);
    assert.equal(counters.duplicates, 0);
  });
});

describe("recallPlan (M7 slice)", () => {
  it("plans faulty lot LOT-SEED-TH fully consumed and completed WO-000002 with 3 serials", () => {
    const recall = recallPlan();
    assert.equal(recall.tenantId, "10000000-0000-4000-8000-000000000001");
    assert.deepEqual(recall.lot, {
      code: "LOT-SEED-TH",
      itemCode: "FM-02",
      warehouseCode: "KHO-01",
      qtyOnHand: 0,
      faultyQuarantinedQty: 0,
    });
    // Separate from WO-000001 (planned, qtyProduced 0 for m4-seed).
    assert.equal(recall.workOrder.code, "WO-000002");
    assert.equal(recall.workOrder.status, "completed");
    assert.equal(recall.workOrder.qtyPlanned, 3);
    assert.equal(recall.workOrder.qtyProduced, 3);
    assert.deepEqual(recall.serials, ["SEED-TH-001", "SEED-TH-002", "SEED-TH-003"]);
    assert.equal(recall.serials.length, recall.workOrder.qtyProduced);
  });

  it("plans open recall TH-000001 on DH-002/GH-000001/KH-02 and counters past the seeded codes", () => {
    const recall = recallPlan();
    assert.equal(recall.recall.code, "TH-000001");
    assert.equal(recall.recall.status, "open");
    assert.equal(recall.recall.affectedCount, 3);
    assert.equal(recall.recall.orderCode, "DH-002");
    assert.equal(recall.recall.shipmentCode, "GH-000001");
    assert.equal(recall.recall.customerCode, "KH-02");
    assert.ok(recall.recall.reason.length > 0);
    assert.ok(recall.recall.declaredAt > recall.recall.deliveredAt);
    const counters = Object.fromEntries(recall.counters.map((c) => [c.name, c.atLeast]));
    assert.equal(counters.recall, 1);
    assert.equal(counters.work_order, 2);
  });

  it("plans active 12-month warranty for SEED-TH-002 from POD", () => {
    const recall = recallPlan();
    assert.equal(recall.warranty.serial, "SEED-TH-002");
    assert.ok(recall.serials.includes(recall.warranty.serial));
    assert.equal(recall.warranty.status, "active");
    assert.equal(recall.warranty.termMonths, 12);
    assert.equal(recall.warranty.deliveredAt, recall.recall.deliveredAt);
    assert.equal(recall.warranty.expiresAt, "2027-12-09T09:00:00.000Z");
    assert.ok(recall.warranty.expiresAt > recall.warranty.deliveredAt);
  });
});
