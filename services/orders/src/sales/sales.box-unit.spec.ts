import { beforeEach, describe, expect, it } from "vitest";
import { SalesService } from "./sales.service";
import { createFakeDb, fakePool, type FakeDb } from "../test/fake-db";

/**
 * Intervention 1 (GOAL-005): box-of-10 lines in Orders.
 * qty/qtyOrdered are BASE quantities; unitPrice is per stated unit
 * (per box on box lines); conversion fields ride only on box lines;
 * every conversion writes a unit_conversion.recorded audit row.
 */

const T1 = "10000000-0000-4000-8000-000000000001";
const ITEM_A = "00000000-0000-4000-8000-000000000001";
const ITEM_B = "00000000-0000-4000-8000-000000000002";
const ACTOR = { userId: "user-1", role: "sales" };

describe("SalesService — box-of-10 unit (GOAL-005)", () => {
  let db: FakeDb;
  let service: SalesService;

  beforeEach(() => {
    db = createFakeDb();
    service = new SalesService(fakePool(db), async () => ({ ok: true }));
  });

  it("quote box line: base qty stored, line total per box, audit written", async () => {
    const quote = await service.createQuote(
      T1,
      {
        lines: [
          { itemId: ITEM_A, qty: 2, uom: "box-of-10", unitPrice: 1000 },
          { itemId: ITEM_B, qty: 7, unitPrice: 50 },
        ],
      },
      ACTOR,
    );
    expect(quote.totalAmount).toBe(2350);
    const [box, base] = quote.lines;
    expect(box).toMatchObject({
      qty: 20,
      unitPrice: 1000,
      lineTotal: 2000,
      uom: "box-of-10",
      conversionFactor: 10,
      uomQty: 2,
      baseQty: 20,
    });
    // Base line carries none of the four conversion fields.
    expect(base?.qty).toBe(7);
    expect(base).not.toHaveProperty("uom");
    expect(base).not.toHaveProperty("conversionFactor");
    expect(base).not.toHaveProperty("uomQty");
    expect(base).not.toHaveProperty("baseQty");
    // Stored rows: conversion columns set on the box line, NULL on base.
    expect(db.quoteLines[0]).toMatchObject({
      qty: 20,
      uom: "box-of-10",
      conversion_factor: 10,
      uom_qty: 2,
      base_qty: 20,
    });
    expect(db.quoteLines[1]).toMatchObject({
      qty: 7,
      uom: null,
      conversion_factor: null,
      uom_qty: null,
      base_qty: null,
    });
    // Exactly one audit row, for the box line only.
    expect(db.auditLog).toHaveLength(1);
    expect(db.auditLog[0]).toMatchObject({
      tenant_id: T1,
      actor_user_id: "user-1",
      actor_role: "sales",
      action: "unit_conversion.recorded",
      resource_type: "quote",
      resource_id: quote.id,
      details: {
        itemId: ITEM_A,
        lineId: box?.id,
        uom: "box-of-10",
        conversionFactor: 10,
        uomQty: 2,
        baseQty: 20,
      },
    });
    const audit = await service.listAudit(T1, quote.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.details).toMatchObject({ uomQty: 2, baseQty: 20 });
  });

  it("order box line: qtyOrdered is base, confirm payload carries base qty", async () => {
    const order = await service.createOrder(
      T1,
      { lines: [{ itemId: ITEM_A, qty: 3, uom: "box-of-10", unitPrice: 500 }] },
      ACTOR,
    );
    expect(order.totalAmount).toBe(1500);
    expect(order.lines[0]).toMatchObject({
      qtyOrdered: 30,
      lineTotal: 1500,
      uom: "box-of-10",
      conversionFactor: 10,
      uomQty: 3,
      baseQty: 30,
    });
    expect(db.orderLines[0]).toMatchObject({ qty_ordered: 30, base_qty: 30, uom_qty: 3 });
    expect(db.auditLog).toHaveLength(1);
    expect(db.auditLog[0]).toMatchObject({
      action: "unit_conversion.recorded",
      resource_type: "sales_order",
      resource_id: order.id,
    });
    // Revision 1 snapshot carries the conversion fields.
    const revisions = await service.listRevisions(T1, order.id);
    expect(revisions[0]?.lines[0]).toMatchObject({
      qtyOrdered: 30,
      uom: "box-of-10",
      conversionFactor: 10,
      uomQty: 3,
      baseQty: 30,
    });
    // Confirm/saga payload: reserve quantity is the base quantity.
    await service.confirmOrder(T1, order.id);
    const envelope = db.outbox[0]?.["payload"] as {
      payload: { lines: { qty: number }[]; totalAmount: number };
    };
    expect(envelope.payload.lines[0]?.qty).toBe(30);
    expect(envelope.payload.totalAmount).toBe(1500);
  });

  it("base-only order: no conversion fields anywhere, no audit row", async () => {
    const order = await service.createOrder(T1, {
      lines: [{ itemId: ITEM_A, qty: 10, unitPrice: 100 }],
    });
    expect(order.lines[0]?.qtyOrdered).toBe(10);
    expect(order.lines[0]).not.toHaveProperty("uom");
    expect(order.lines[0]).not.toHaveProperty("baseQty");
    expect(db.orderLines[0]).toMatchObject({
      uom: null,
      conversion_factor: null,
      uom_qty: null,
      base_qty: null,
    });
    expect(db.auditLog).toHaveLength(0);
    expect(await service.listAudit(T1)).toHaveLength(0);
  });

  it("order from quote copies conversion fields verbatim (no re-conversion)", async () => {
    const quote = await service.createQuote(
      T1,
      {
        partnerId: "00000000-0000-4000-8000-0000000000aa",
        lines: [
          { itemId: ITEM_A, qty: 2, uom: "box-of-10", unitPrice: 1000 },
          { itemId: ITEM_B, qty: 5, unitPrice: 50 },
        ],
      },
      ACTOR,
    );
    await service.confirmQuote(T1, quote.id);
    const order = await service.createOrder(T1, { quoteId: quote.id }, ACTOR);
    expect(order.quoteId).toBe(quote.id);
    expect(order.partnerId).toBe("00000000-0000-4000-8000-0000000000aa");
    expect(order.totalAmount).toBe(2250);
    expect(order.lines[0]).toMatchObject({
      qtyOrdered: 20,
      unitPrice: 1000,
      lineTotal: 2000,
      uom: "box-of-10",
      conversionFactor: 10,
      uomQty: 2,
      baseQty: 20,
    });
    expect(order.lines[1]?.qtyOrdered).toBe(5);
    expect(order.lines[1]).not.toHaveProperty("uom");
    // One audit row for the quote conversion, one for the order's.
    expect(db.auditLog).toHaveLength(2);
    expect(db.auditLog[1]).toMatchObject({
      resource_type: "sales_order",
      resource_id: order.id,
      details: { itemId: ITEM_A, uomQty: 2, baseQty: 20 },
    });
  });

  it("revise to a box line: base qty, per-box total, audit; revise back clears fields", async () => {
    const order = await service.createOrder(T1, {
      lines: [{ itemId: ITEM_A, qty: 10, unitPrice: 100 }],
    });
    const lineId = order.lines[0]?.id as string;
    const revised = await service.reviseOrder(
      T1,
      order.id,
      { lines: [{ lineId, itemId: ITEM_A, qty: 4, uom: "box-of-10", unitPrice: 900 }] },
      ACTOR,
    );
    expect(revised.totalAmount).toBe(3600);
    expect(revised.lines[0]).toMatchObject({
      qtyOrdered: 40,
      lineTotal: 3600,
      uom: "box-of-10",
      conversionFactor: 10,
      uomQty: 4,
      baseQty: 40,
    });
    expect(db.auditLog).toHaveLength(1);
    expect(db.auditLog[0]).toMatchObject({
      resource_type: "sales_order",
      resource_id: order.id,
      details: { lineId, uomQty: 4, baseQty: 40 },
    });
    // New revision snapshot carries the fields; revision 1 does not.
    const revisions = await service.listRevisions(T1, order.id);
    expect(revisions).toHaveLength(2);
    expect(revisions[0]?.lines[0]).not.toHaveProperty("uom");
    expect(revisions[1]?.lines[0]).toMatchObject({ uom: "box-of-10", baseQty: 40 });

    const back = await service.reviseOrder(T1, order.id, {
      lines: [{ lineId, itemId: ITEM_A, qty: 12, unitPrice: 100 }],
    });
    expect(back.lines[0]?.qtyOrdered).toBe(12);
    expect(back.lines[0]).not.toHaveProperty("uom");
    expect(back.lines[0]).not.toHaveProperty("baseQty");
    expect(db.orderLines[0]).toMatchObject({
      uom: null,
      conversion_factor: null,
      uom_qty: null,
      base_qty: null,
    });
    // No new audit row for the base-unit revision.
    expect(db.auditLog).toHaveLength(1);
  });

  it("revise adding a new box line audits it; unknown unit is refused", async () => {
    const order = await service.createOrder(T1, {
      lines: [{ itemId: ITEM_A, qty: 10, unitPrice: 100 }],
    });
    const lineId = order.lines[0]?.id as string;
    const revised = await service.reviseOrder(
      T1,
      order.id,
      {
        lines: [
          { lineId, itemId: ITEM_A, qty: 10, unitPrice: 100 },
          { itemId: ITEM_B, qty: 1, uom: "box-of-10", unitPrice: 700 },
        ],
      },
      ACTOR,
    );
    expect(revised.totalAmount).toBe(1700);
    expect(revised.lines[1]).toMatchObject({ qtyOrdered: 10, uomQty: 1, baseQty: 10 });
    expect(db.auditLog).toHaveLength(1);
    expect(db.auditLog[0]?.["details"]).toMatchObject({ itemId: ITEM_B, uomQty: 1 });

    await expect(
      service.createOrder(T1, {
        lines: [{ itemId: ITEM_A, qty: 1, uom: "crate", unitPrice: 100 }],
      }),
    ).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
  });

  it("quote -> order keeps entered line order even when line ids sort backwards", async () => {
    // Regression (CI run 48092498378): quote_lines had no position and
    // reads ordered by the random UUID id, so an order derived from a
    // quote could list its lines scrambled. Simulate the unlucky UUID
    // draw by reversing the stored ids after creation.
    const quote = await service.createQuote(
      T1,
      {
        lines: [
          { itemId: ITEM_A, qty: 6, unitPrice: 100 },
          { itemId: ITEM_B, qty: 2, unitPrice: 50 },
        ],
      },
      ACTOR,
    );
    expect(db.quoteLines.map((r) => r["position"])).toEqual([0, 1]);
    const ids = db.quoteLines.map((r) => r["id"]).reverse();
    db.quoteLines.forEach((r, i) => {
      r["id"] = ids[i];
    });
    const fetched = await service.getQuote(T1, quote.id);
    expect(fetched.lines.map((l) => [l.itemId, l.qty])).toEqual([
      [ITEM_A, 6],
      [ITEM_B, 2],
    ]);
    const order = await service.createOrder(T1, { quoteId: quote.id }, ACTOR);
    expect(order.lines.map((l) => [l.itemId, l.qtyOrdered])).toEqual([
      [ITEM_A, 6],
      [ITEM_B, 2],
    ]);
    const fetchedOrder = await service.getOrder(T1, order.id);
    expect(fetchedOrder.lines.map((l) => l.itemId)).toEqual([ITEM_A, ITEM_B]);
  });
});
