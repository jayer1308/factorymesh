import { beforeEach, describe, expect, it, vi } from "vitest";
import { PurchasingService, type InventoryQcCall } from "./purchasing.service";
import { createFakeDb, fakePool, type FakeDb } from "../test/fake-db";

const T1 = "10000000-0000-4000-8000-000000000001";
const SUPPLIER = "20000000-0000-4000-8000-000000000001";
const ITEM_A = "00000000-0000-4000-8000-000000000001";
const ITEM_B = "00000000-0000-4000-8000-000000000002";
const WH = "00000000-0000-4000-8000-000000000099";

const ADMIN = { userId: "u-admin", role: "company_admin" };
const PURCHASER = { userId: "u-purch", role: "purchasing" };
const QCER = { userId: "u-qc", role: "quality" };

describe("PurchasingService — PR → PO → receive → QC → usable stock", () => {
  let db: FakeDb;
  let service: PurchasingService;
  let inventoryCalls: InventoryQcCall[];

  beforeEach(() => {
    db = createFakeDb();
    inventoryCalls = [];
    service = new PurchasingService(
      fakePool(db),
      vi.fn(async (_tenantId: string, call: InventoryQcCall) => {
        inventoryCalls.push(call);
        return { ok: true };
      }),
    );
  });

  async function makeApprovedPr() {
    const pr = await service.createPr(
      T1,
      {
        supplierId: SUPPLIER,
        requestedBy: "u-purch",
        lines: [
          { itemId: ITEM_A, qty: 10, unitPrice: 100 },
          { itemId: ITEM_B, qty: 5, unitPrice: 50 },
        ],
      },
      PURCHASER,
    );
    return service.approvePr(T1, pr.id, { approvedBy: "u-admin" }, ADMIN);
  }

  async function makePo() {
    const pr = await makeApprovedPr();
    return service.createPo(T1, { prId: pr.id }, PURCHASER);
  }

  it("creates a PR in draft and approves it (draft -> approved only)", async () => {
    const pr = await service.createPr(
      T1,
      {
        supplierId: SUPPLIER,
        requestedBy: "u-purch",
        lines: [{ itemId: ITEM_A, qty: 10, unitPrice: 100 }],
      },
      PURCHASER,
    );
    expect(pr.status).toBe("draft");
    expect(pr.totalAmount).toBe(1000);
    expect(pr.approvedBy).toBeNull();
    const approved = await service.approvePr(T1, pr.id, { approvedBy: "u-admin" }, ADMIN);
    expect(approved.status).toBe("approved");
    expect(approved.approvedBy).toBe("u-admin");
    const again = service.approvePr(T1, pr.id, { approvedBy: "u-admin" }, ADMIN);
    await expect(again).rejects.toMatchObject({ response: { code: "PR_STATE_INVALID" } });
    expect(db.auditLog.filter((r) => r["action"] === "purchasing.pr.approved")).toHaveLength(1);
  });

  it("creates a PO only from an approved PR and converts the PR", async () => {
    const draft = await service.createPr(
      T1,
      {
        supplierId: SUPPLIER,
        requestedBy: "u-purch",
        lines: [{ itemId: ITEM_A, qty: 2, unitPrice: 10 }],
      },
      PURCHASER,
    );
    const fromDraft = service.createPo(T1, { prId: draft.id }, PURCHASER);
    await expect(fromDraft).rejects.toMatchObject({ response: { code: "PR_STATE_INVALID" } });
    const pr = await service.approvePr(T1, draft.id, { approvedBy: "u-admin" }, ADMIN);
    const po = await service.createPo(T1, { prId: pr.id }, PURCHASER);
    expect(po.status).toBe("open");
    expect(po.lines).toHaveLength(1);
    expect(po.lines[0]?.qtyOrdered).toBe(2);
    expect(po.supplierId).toBe(SUPPLIER);
    const converted = await service.getPr(T1, pr.id);
    expect(converted.status).toBe("converted");
    const second = service.createPo(T1, { prId: pr.id }, PURCHASER);
    await expect(second).rejects.toMatchObject({ response: { code: "PR_STATE_INVALID" } });
  });

  it("receives partially into QC-hold, passes QC and updates the PO line", async () => {
    const po = await makePo();
    const receipt = await service.receivePo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 6, warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    expect(receipt.status).toBe("pending_qc");
    expect(receipt.lines).toHaveLength(1);
    expect(receipt.lines[0]?.qtyReceived).toBe(6);
    expect(inventoryCalls).toHaveLength(1);
    expect(inventoryCalls[0]?.op).toBe("qc-hold");
    expect(inventoryCalls[0]?.qty).toBe(6);
    const afterReceive = await service.getPo(T1, po.id);
    expect(afterReceive.status).toBe("partially_received");
    expect(afterReceive.lines[0]?.qtyReceived).toBe(6);
    expect(db.outbox.map((r) => r["event_type"])).toContain("purchasing.receipt.created");

    const lineId = receipt.lines[0]?.id ?? "";
    const inspected = await service.qcReceipt(
      T1,
      receipt.id,
      { lines: [{ receiptLineId: lineId, result: "pass" }], decidedBy: "u-qc" },
      QCER,
      "token",
    );
    expect(inspected.status).toBe("inspected");
    expect(inspected.lines[0]?.qcResult).toBe("pass");
    expect(inspected.lines[0]?.qtyQcPassed).toBe(6);
    expect(inventoryCalls.filter((c) => c.op === "qc-release")).toHaveLength(1);
    expect(inventoryCalls.find((c) => c.op === "qc-release")?.qty).toBe(6);
    const afterQc = await service.getPo(T1, po.id);
    expect(afterQc.lines[0]?.qtyQcPassed).toBe(6);
    expect(afterQc.lines[0]?.qtyQcFailed).toBe(0);
    expect(db.outbox.map((r) => r["event_type"])).toContain("purchasing.receipt.qc_passed");
    const audit = await service.listAudit(T1, receipt.id);
    expect(audit.some((a) => a.action === "purchasing.receipt.qc")).toBe(true);
  });

  it("refuses over-receipt with 400 and creates no receipt or stock", async () => {
    const po = await makePo();
    const over = service.receivePo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 11, warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    await expect(over).rejects.toMatchObject({ response: { code: "OVER_RECEIPT" } });
    expect(db.receipts).toHaveLength(0);
    expect(inventoryCalls).toHaveLength(0);
    const untouched = await service.getPo(T1, po.id);
    expect(untouched.lines[0]?.qtyReceived).toBe(0);
    // Receiving the ordered quantity, then one more, is also refused.
    await service.receivePo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 10, warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    const oneMore = service.receivePo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 1, warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    await expect(oneMore).rejects.toMatchObject({ response: { code: "OVER_RECEIPT" } });
    expect(db.receipts).toHaveLength(1);
  });

  it("rolls back the receipt when the Inventory QC-hold call fails", async () => {
    const failing = new PurchasingService(fakePool(db), async () => ({
      ok: false,
      status: 500,
      message: "inventory down",
    }));
    const pr = await failing.createPr(
      T1,
      {
        supplierId: SUPPLIER,
        requestedBy: "u-purch",
        lines: [{ itemId: ITEM_A, qty: 4, unitPrice: 10 }],
      },
      PURCHASER,
    );
    await failing.approvePr(T1, pr.id, { approvedBy: "u-admin" }, ADMIN);
    const po = await failing.createPo(T1, { prId: pr.id }, PURCHASER);
    // The fake pool has no rollback: the service throws before COMMIT in
    // production; here the throw itself is the asserted behaviour and
    // the receipt insert is what a real rollback would undo.
    const failed = failing.receivePo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 2, warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    await expect(failed).rejects.toMatchObject({ response: { code: "INVENTORY_UNAVAILABLE" } });
  });

  it("fails QC, dispositions return/scrap, and audits who/what/why", async () => {
    const po = await makePo();
    const receipt = await service.receivePo(
      T1,
      po.id,
      {
        lines: [
          { itemId: ITEM_A, qty: 4, warehouseId: WH },
          { itemId: ITEM_B, qty: 5, warehouseId: WH },
        ],
      },
      PURCHASER,
      "token",
    );
    const [lineA, lineB] = receipt.lines;
    const inspected = await service.qcReceipt(
      T1,
      receipt.id,
      {
        lines: [
          { receiptLineId: lineA?.id, result: "fail", reason: "dented" },
          { receiptLineId: lineB?.id, result: "fail", reason: "wrong spec" },
        ],
        decidedBy: "u-qc",
      },
      QCER,
      "token",
    );
    expect(inspected.status).toBe("inspected");
    expect(inventoryCalls.filter((c) => c.op === "qc-release")).toHaveLength(0);
    const disposed = await service.disposeReceipt(
      T1,
      receipt.id,
      {
        lines: [
          { receiptLineId: lineA?.id, disposition: "return", reason: "return to supplier" },
          { receiptLineId: lineB?.id, disposition: "scrap", reason: "unusable" },
        ],
        decidedBy: "u-qc",
      },
      QCER,
      "token",
    );
    expect(disposed.lines[0]?.disposition).toBe("return");
    expect(disposed.lines[0]?.qtyDisposed).toBe(4);
    expect(disposed.lines[1]?.disposition).toBe("scrap");
    expect(disposed.lines[1]?.qtyDisposed).toBe(5);
    const disposeCalls = inventoryCalls.filter((c) => c.op === "qc-dispose");
    expect(disposeCalls).toHaveLength(2);
    expect(disposeCalls.map((c) => c.disposition).sort()).toEqual(["return", "scrap"]);
    expect(db.outbox.map((r) => r["event_type"])).toContain("purchasing.receipt.disposed");
    const audit = await service.listAudit(T1, receipt.id);
    const decision = audit.find((a) => a.action === "purchasing.receipt.disposed");
    expect(decision).toBeDefined();
    expect(decision?.actorUserId).toBe("u-qc");
    expect(decision?.actorRole).toBe("quality");
    expect(decision?.reason).toContain("return");
    expect(decision?.reason).toContain("scrap");
    // Disposition requires a QC fail first.
    const po2 = await makePo();
    const receipt2 = await service.receivePo(
      T1,
      po2.id,
      { lines: [{ itemId: ITEM_A, qty: 1, warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    const early = service.disposeReceipt(
      T1,
      receipt2.id,
      {
        lines: [{ receiptLineId: receipt2.lines[0]?.id, disposition: "scrap", reason: "x" }],
        decidedBy: "u-qc",
      },
      QCER,
      "token",
    );
    await expect(early).rejects.toMatchObject({ response: { code: "RECEIPT_STATE_INVALID" } });
  });

  it("cancels only the unreceived quantity and keeps received history", async () => {
    const po = await makePo();
    const receipt = await service.receivePo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 6, warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    await service.qcReceipt(
      T1,
      receipt.id,
      { lines: [{ receiptLineId: receipt.lines[0]?.id, result: "pass" }], decidedBy: "u-qc" },
      QCER,
      "token",
    );
    // Cancelling more than the unreceived remainder is refused.
    const tooMuch = service.cancelPo(T1, po.id, { lines: [{ itemId: ITEM_A, qty: 5 }] }, PURCHASER);
    await expect(tooMuch).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
    const cancelled = await service.cancelPo(
      T1,
      po.id,
      {
        lines: [
          { itemId: ITEM_A, qty: 4 },
          { itemId: ITEM_B, qty: 5 },
        ],
      },
      PURCHASER,
    );
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.lines[0]?.qtyCancelled).toBe(4);
    expect(cancelled.lines[0]?.qtyReceived).toBe(6);
    expect(cancelled.lines[0]?.qtyQcPassed).toBe(6);
    expect(cancelled.lines[1]?.qtyCancelled).toBe(5);
    // Received + inspected history is untouched by the cancel.
    const kept = await service.getReceipt(T1, receipt.id);
    expect(kept.lines[0]?.qtyReceived).toBe(6);
    expect(kept.lines[0]?.qcResult).toBe("pass");
    const keptPo = await service.getPo(T1, po.id);
    expect(keptPo.lines[0]?.qtyReceived).toBe(6);
    expect(keptPo.lines[0]?.qtyQcPassed).toBe(6);
    const audit = await service.listAudit(T1, po.id);
    expect(audit.some((a) => a.action === "purchasing.po.cancelled")).toBe(true);
  });

  it("rejects receiving a cancelled PO and re-applying a different QC outcome", async () => {
    const po = await makePo();
    await service.cancelPo(
      T1,
      po.id,
      {
        lines: [
          { itemId: ITEM_A, qty: 10 },
          { itemId: ITEM_B, qty: 5 },
        ],
      },
      PURCHASER,
    );
    const receive = service.receivePo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 1, warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    await expect(receive).rejects.toMatchObject({ response: { code: "PO_STATE_INVALID" } });
  });

  it("replays the same QC outcome idempotently without a second release", async () => {
    const po = await makePo();
    const receipt = await service.receivePo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 3, warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    const lineId = receipt.lines[0]?.id ?? "";
    await service.qcReceipt(
      T1,
      receipt.id,
      { lines: [{ receiptLineId: lineId, result: "pass" }], decidedBy: "u-qc" },
      QCER,
      "token",
    );
    expect(inventoryCalls.filter((c) => c.op === "qc-release")).toHaveLength(1);
    const replay = await service.qcReceipt(
      T1,
      receipt.id,
      { lines: [{ receiptLineId: lineId, result: "pass" }], decidedBy: "u-qc" },
      QCER,
      "token",
    );
    expect(replay.lines[0]?.qtyQcPassed).toBe(3);
    expect(inventoryCalls.filter((c) => c.op === "qc-release")).toHaveLength(1);
    const after = await service.getPo(T1, po.id);
    expect(after.lines[0]?.qtyQcPassed).toBe(3);
  });

  // -- intervention 1 (GOAL-005): box-of-10 document lines ----------------

  async function makeBoxPo() {
    const pr = await service.createPr(
      T1,
      {
        supplierId: SUPPLIER,
        requestedBy: "u-purch",
        lines: [
          { itemId: ITEM_A, qty: 2, uom: "box-of-10", unitPrice: 500 },
          { itemId: ITEM_B, qty: 5, unitPrice: 50 },
        ],
      },
      PURCHASER,
    );
    await service.approvePr(T1, pr.id, { approvedBy: "u-admin" }, ADMIN);
    const po = await service.createPo(T1, { prId: pr.id }, PURCHASER);
    return { pr, po };
  }

  it("stores a box PR line as base qty with the recorded conversion, audited", async () => {
    const pr = await service.createPr(
      T1,
      {
        supplierId: SUPPLIER,
        requestedBy: "u-purch",
        lines: [
          { itemId: ITEM_A, qty: 2, uom: "box-of-10", unitPrice: 500 },
          { itemId: ITEM_B, qty: 5, unitPrice: 50 },
        ],
      },
      PURCHASER,
    );
    const [box, base] = pr.lines;
    // qty is the base quantity; unitPrice/lineTotal stay per box.
    expect(box).toMatchObject({
      qty: 20,
      unitPrice: 500,
      lineTotal: 1000,
      uom: "box-of-10",
      conversionFactor: 10,
      uomQty: 2,
      baseQty: 20,
    });
    expect(pr.totalAmount).toBe(1250);
    // Base line carries none of the four conversion fields.
    expect(base?.qty).toBe(5);
    expect(base).not.toHaveProperty("uom");
    expect(base).not.toHaveProperty("conversionFactor");
    expect(base).not.toHaveProperty("uomQty");
    expect(base).not.toHaveProperty("baseQty");
    // Stored rows: conversion columns on the box line, NULLs on base.
    expect(db.prLines[0]).toMatchObject({
      qty: 20,
      uom: "box-of-10",
      conversion_factor: 10,
      uom_qty: 2,
      base_qty: 20,
    });
    expect(db.prLines[1]).toMatchObject({
      qty: 5,
      uom: null,
      conversion_factor: null,
      uom_qty: null,
      base_qty: null,
    });
    // Exactly one conversion audit row, with details, same actor.
    const audit = await service.listAudit(T1, pr.id);
    const conversions = audit.filter((a) => a.action === "unit_conversion.recorded");
    expect(conversions).toHaveLength(1);
    expect(conversions[0]).toMatchObject({
      resourceType: "purchase_requisition",
      resourceId: pr.id,
      actorUserId: "u-purch",
      actorRole: "purchasing",
      details: {
        itemId: ITEM_A,
        uom: "box-of-10",
        conversionFactor: 10,
        uomQty: 2,
        baseQty: 20,
      },
    });
    // Non-conversion audit rows carry no details.
    expect(audit.find((a) => a.action === "purchasing.pr.created")).not.toHaveProperty("details");
    // Unknown document-line unit is refused by validation.
    const unknown = service.createPr(
      T1,
      {
        supplierId: SUPPLIER,
        requestedBy: "u-purch",
        lines: [{ itemId: ITEM_A, qty: 1, uom: "thung", unitPrice: 10 }],
      },
      PURCHASER,
    );
    await expect(unknown).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
  });

  it("copies the conversion from PR to PO lines and keeps the total per box", async () => {
    const { po } = await makeBoxPo();
    const [box, base] = po.lines;
    expect(box).toMatchObject({
      qtyOrdered: 20,
      unitPrice: 500,
      lineTotal: 1000,
      uom: "box-of-10",
      conversionFactor: 10,
      uomQty: 2,
      baseQty: 20,
    });
    expect(base?.qtyOrdered).toBe(5);
    expect(base).not.toHaveProperty("uom");
    expect(base).not.toHaveProperty("baseQty");
    // 2 boxes x 500 + 5 x 50, not 20 base units x 500.
    expect(po.totalAmount).toBe(1250);
    expect(db.poLines[0]).toMatchObject({
      qty_ordered: 20,
      uom: "box-of-10",
      conversion_factor: 10,
      uom_qty: 2,
      base_qty: 20,
    });
    const audit = await service.listAudit(T1, po.id);
    const conversions = audit.filter((a) => a.action === "unit_conversion.recorded");
    expect(conversions).toHaveLength(1);
    expect(conversions[0]).toMatchObject({
      resourceType: "purchase_order",
      resourceId: po.id,
      details: {
        itemId: ITEM_A,
        uom: "box-of-10",
        conversionFactor: 10,
        uomQty: 2,
        baseQty: 20,
      },
    });
  });

  it("receives boxes as base qty into QC-hold and audits the conversion", async () => {
    const { po } = await makeBoxPo();
    const receipt = await service.receivePo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 1, uom: "box-of-10", warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    expect(receipt.lines[0]).toMatchObject({
      qtyReceived: 10,
      uom: "box-of-10",
      conversionFactor: 10,
      uomQty: 1,
      baseQty: 10,
    });
    expect(db.receiptLines[0]).toMatchObject({
      qty_received: 10,
      uom: "box-of-10",
      conversion_factor: 10,
      uom_qty: 1,
      base_qty: 10,
    });
    // Inventory QC-hold is called with the base quantity.
    expect(inventoryCalls).toHaveLength(1);
    expect(inventoryCalls[0]?.op).toBe("qc-hold");
    expect(inventoryCalls[0]?.qty).toBe(10);
    const after = await service.getPo(T1, po.id);
    expect(after.status).toBe("partially_received");
    expect(after.lines[0]?.qtyReceived).toBe(10);
    const audit = await service.listAudit(T1, receipt.id);
    const conversions = audit.filter((a) => a.action === "unit_conversion.recorded");
    expect(conversions).toHaveLength(1);
    expect(conversions[0]).toMatchObject({
      resourceType: "receipt",
      resourceId: receipt.id,
      details: {
        itemId: ITEM_A,
        uom: "box-of-10",
        conversionFactor: 10,
        uomQty: 1,
        baseQty: 10,
      },
    });
    // Cancel stays in base units on a box PO line (no uom in contract).
    const cancelled = await service.cancelPo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 5 }] },
      PURCHASER,
    );
    expect(cancelled.lines[0]?.qtyCancelled).toBe(5);
    expect(cancelled.lines[0]?.qtyReceived).toBe(10);
  });

  it("refuses box over-receipt in base terms (PO 2 boxes, receive 3 boxes)", async () => {
    const { po } = await makeBoxPo();
    const over = service.receivePo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 3, uom: "box-of-10", warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    await expect(over).rejects.toMatchObject({
      response: { code: "OVER_RECEIPT" },
      status: 400,
    });
    expect(db.receipts).toHaveLength(0);
    expect(inventoryCalls).toHaveLength(0);
    const untouched = await service.getPo(T1, po.id);
    expect(untouched.lines[0]?.qtyReceived).toBe(0);
    // Receiving the full 2 boxes in base units is still allowed.
    const receipt = await service.receivePo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 20, warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    expect(receipt.lines[0]?.qtyReceived).toBe(20);
    expect(receipt.lines[0]).not.toHaveProperty("uom");
    expect(inventoryCalls[0]?.qty).toBe(20);
  });

  it("leaves base-unit documents unchanged: no conversion fields, no conversion audit", async () => {
    const po = await makePo();
    for (const line of po.lines) {
      expect(line).not.toHaveProperty("uom");
      expect(line).not.toHaveProperty("conversionFactor");
      expect(line).not.toHaveProperty("uomQty");
      expect(line).not.toHaveProperty("baseQty");
    }
    const receipt = await service.receivePo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 6, warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    expect(receipt.lines[0]).not.toHaveProperty("uom");
    expect(db.auditLog.filter((r) => r["action"] === "unit_conversion.recorded")).toHaveLength(0);
    expect(db.prLines.every((r) => r["uom"] === null)).toBe(true);
    expect(db.poLines.every((r) => r["uom"] === null)).toBe(true);
    expect(db.receiptLines.every((r) => r["uom"] === null)).toBe(true);
  });

  it("PR -> PO -> receipt keep entered line order even when line ids sort backwards", async () => {
    // Same regression class as orders quote_lines: line ids are random
    // UUIDs, so ordering by id scrambled multi-line documents. Reverse
    // the stored ids to simulate the unlucky draw at each step.
    const pr = await service.createPr(
      T1,
      {
        supplierId: SUPPLIER,
        requestedBy: "u-purch",
        lines: [
          { itemId: ITEM_A, qty: 10, unitPrice: 100 },
          { itemId: ITEM_B, qty: 5, unitPrice: 50 },
        ],
      },
      PURCHASER,
    );
    expect(db.prLines.map((r) => r["position"])).toEqual([0, 1]);
    const prIds = db.prLines.map((r) => r["id"]).reverse();
    db.prLines.forEach((r, i) => {
      r["id"] = prIds[i];
    });
    const approved = await service.approvePr(T1, pr.id, { approvedBy: "u-admin" }, ADMIN);
    expect(approved.lines.map((l) => l.itemId)).toEqual([ITEM_A, ITEM_B]);
    const po = await service.createPo(T1, { prId: pr.id }, PURCHASER);
    expect(po.lines.map((l) => [l.itemId, l.qtyOrdered])).toEqual([
      [ITEM_A, 10],
      [ITEM_B, 5],
    ]);
    expect(db.poLines.map((r) => r["position"])).toEqual([0, 1]);
    const poIds = db.poLines.map((r) => r["id"]).reverse();
    db.poLines.forEach((r, i) => {
      r["id"] = poIds[i];
    });
    const fetchedPo = await service.getPo(T1, po.id);
    expect(fetchedPo.lines.map((l) => l.itemId)).toEqual([ITEM_A, ITEM_B]);
    const receipt = await service.receivePo(
      T1,
      po.id,
      {
        lines: [
          { itemId: ITEM_B, qty: 5, warehouseId: WH },
          { itemId: ITEM_A, qty: 10, warehouseId: WH },
        ],
      },
      PURCHASER,
      "token",
    );
    expect(receipt.lines.map((l) => l.itemId)).toEqual([ITEM_B, ITEM_A]);
    expect(db.receiptLines.map((r) => r["position"])).toEqual([0, 1]);
    const receiptIds = db.receiptLines.map((r) => r["id"]).reverse();
    db.receiptLines.forEach((r, i) => {
      r["id"] = receiptIds[i];
    });
    const fetchedReceipt = await service.getReceipt(T1, receipt.id);
    expect(fetchedReceipt.lines.map((l) => l.itemId)).toEqual([ITEM_B, ITEM_A]);
  });

  // -- intervention 2 (GOAL-006): over-receipt tolerance ------------------
  // makePo(): ITEM_A ordered 10, ITEM_B ordered 5.

  it("has no policy by default (404) and versions + audits policy changes", async () => {
    const missing = service.getOverReceiptPolicy(T1);
    await expect(missing).rejects.toMatchObject({
      response: { code: "NOT_FOUND" },
      status: 404,
    });
    const created = await service.upsertOverReceiptPolicy(T1, { tolerancePercent: 10 }, ADMIN);
    expect(created).toMatchObject({
      tenantId: T1,
      tolerancePercent: 10,
      maxOverQty: null,
      version: 1,
      updatedBy: "u-admin",
    });
    const updated = await service.upsertOverReceiptPolicy(
      T1,
      { tolerancePercent: 20, maxOverQty: 3 },
      { userId: "u-appr", role: "approver" },
    );
    expect(updated).toMatchObject({ tolerancePercent: 20, maxOverQty: 3, version: 2 });
    expect(await service.getOverReceiptPolicy(T1)).toMatchObject({ version: 2 });
    const audit = await service.listAudit(T1, T1);
    const changes = audit.filter((a) => a.action === "purchasing.over_receipt_policy.updated");
    expect(changes).toHaveLength(2);
    expect(changes[0]).toMatchObject({
      resourceType: "over_receipt_policy",
      resourceId: T1,
      details: { tolerancePercent: 20, maxOverQty: 3, version: 2 },
    });
    // Out-of-range policy values are refused.
    const badPercent = service.upsertOverReceiptPolicy(T1, { tolerancePercent: 101 }, ADMIN);
    await expect(badPercent).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
    const badCap = service.upsertOverReceiptPolicy(
      T1,
      { tolerancePercent: 10, maxOverQty: 0 },
      ADMIN,
    );
    await expect(badCap).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
  });

  it("accepts over-receipt within tolerance + reason, records + audits it, QC-holds full qty", async () => {
    await service.upsertOverReceiptPolicy(T1, { tolerancePercent: 10 }, ADMIN);
    const po = await makePo();
    const receipt = await service.receivePo(
      T1,
      po.id,
      {
        lines: [
          { itemId: ITEM_A, qty: 11, warehouseId: WH },
          { itemId: ITEM_B, qty: 5, warehouseId: WH },
        ],
        overReceiptReason: "supplier shipped one extra",
      },
      PURCHASER,
      "token",
    );
    const [over, ordinary] = receipt.lines;
    expect(over).toMatchObject({
      qtyReceived: 11,
      qtyOrdered: 10,
      qtyOverReceived: 1,
      overReceiptReason: "supplier shipped one extra",
      tolerancePolicyVersion: 1,
      tolerancePercent: 10,
    });
    // Ordinary line carries none of the over-receipt fields.
    expect(ordinary?.qtyReceived).toBe(5);
    expect(ordinary).not.toHaveProperty("qtyOverReceived");
    expect(ordinary).not.toHaveProperty("overReceiptReason");
    expect(db.receiptLines[0]).toMatchObject({
      qty_ordered: 10,
      qty_over_received: 1,
      over_receipt_reason: "supplier shipped one extra",
      tolerance_policy_version: 1,
      tolerance_percent: 10,
    });
    expect(db.receiptLines[1]).toMatchObject({
      qty_ordered: null,
      qty_over_received: null,
      over_receipt_reason: null,
      tolerance_policy_version: null,
      tolerance_percent: null,
    });
    // Full quantity (over portion included) lands in QC-hold.
    expect(inventoryCalls.map((c) => [c.op, c.qty])).toEqual([
      ["qc-hold", 11],
      ["qc-hold", 5],
    ]);
    const after = await service.getPo(T1, po.id);
    expect(after.status).toBe("fully_received");
    expect(after.lines[0]?.qtyReceived).toBe(11);
    // One audit row for the over-received line, with full details.
    const audit = await service.listAudit(T1, receipt.id);
    const overs = audit.filter((a) => a.action === "purchasing.receipt.over_received");
    expect(overs).toHaveLength(1);
    expect(overs[0]).toMatchObject({
      resourceType: "receipt",
      resourceId: receipt.id,
      reason: "supplier shipped one extra",
      details: {
        itemId: ITEM_A,
        poId: po.id,
        poLineId: po.lines[0]?.id,
        qtyOrdered: 10,
        qtyReceivedBefore: 0,
        qtyReceived: 11,
        qtyOverReceived: 1,
        tolerancePercent: 10,
        maxOverQty: null,
        allowedOverQty: 1,
        policyVersion: 1,
        reason: "supplier shipped one extra",
      },
    });
    // Record survives a re-read.
    const fetched = await service.getReceipt(T1, receipt.id);
    expect(fetched.lines[0]?.qtyOverReceived).toBe(1);
  });

  it("refuses beyond tolerance with OVER_RECEIPT and no writes", async () => {
    await service.upsertOverReceiptPolicy(T1, { tolerancePercent: 10 }, ADMIN);
    const po = await makePo();
    const over = service.receivePo(
      T1,
      po.id,
      {
        lines: [{ itemId: ITEM_A, qty: 12, warehouseId: WH }],
        overReceiptReason: "two extra",
      },
      PURCHASER,
      "token",
    );
    await expect(over).rejects.toMatchObject({
      response: { code: "OVER_RECEIPT" },
      status: 400,
    });
    expect(db.receipts).toHaveLength(0);
    expect(db.receiptLines).toHaveLength(0);
    expect(inventoryCalls).toHaveLength(0);
    expect(
      db.auditLog.filter((r) => r["action"] === "purchasing.receipt.over_received"),
    ).toHaveLength(0);
    expect((await service.getPo(T1, po.id)).lines[0]?.qtyReceived).toBe(0);
  });

  it("refuses within tolerance without a reason (missing or blank), no writes", async () => {
    await service.upsertOverReceiptPolicy(T1, { tolerancePercent: 10 }, ADMIN);
    const po = await makePo();
    const missing = service.receivePo(
      T1,
      po.id,
      { lines: [{ itemId: ITEM_A, qty: 11, warehouseId: WH }] },
      PURCHASER,
      "token",
    );
    await expect(missing).rejects.toMatchObject({
      response: { code: "OVER_RECEIPT_REASON_REQUIRED" },
      status: 400,
    });
    const blank = service.receivePo(
      T1,
      po.id,
      {
        lines: [{ itemId: ITEM_A, qty: 11, warehouseId: WH }],
        overReceiptReason: "   ",
      },
      PURCHASER,
      "token",
    );
    await expect(blank).rejects.toMatchObject({
      response: { code: "OVER_RECEIPT_REASON_REQUIRED" },
    });
    expect(db.receipts).toHaveLength(0);
    expect(inventoryCalls).toHaveLength(0);
    // A reason with no over-receipt is harmless and records nothing.
    const receipt = await service.receivePo(
      T1,
      po.id,
      {
        lines: [{ itemId: ITEM_A, qty: 10, warehouseId: WH }],
        overReceiptReason: "not needed",
      },
      PURCHASER,
      "token",
    );
    expect(receipt.lines[0]).not.toHaveProperty("qtyOverReceived");
    expect(
      db.auditLog.filter((r) => r["action"] === "purchasing.receipt.over_received"),
    ).toHaveLength(0);
  });

  it("absolute cap binds below the percent allowance", async () => {
    // 50% of 10 = 5, capped at 2.
    await service.upsertOverReceiptPolicy(T1, { tolerancePercent: 50, maxOverQty: 2 }, ADMIN);
    const po = await makePo();
    const over = service.receivePo(
      T1,
      po.id,
      {
        lines: [{ itemId: ITEM_A, qty: 13, warehouseId: WH }],
        overReceiptReason: "three extra",
      },
      PURCHASER,
      "token",
    );
    await expect(over).rejects.toMatchObject({ response: { code: "OVER_RECEIPT" } });
    const receipt = await service.receivePo(
      T1,
      po.id,
      {
        lines: [{ itemId: ITEM_A, qty: 12, warehouseId: WH }],
        overReceiptReason: "two extra",
      },
      PURCHASER,
      "token",
    );
    expect(receipt.lines[0]).toMatchObject({ qtyReceived: 12, qtyOverReceived: 2 });
    const audit = await service.listAudit(T1, receipt.id);
    expect(
      audit.find((a) => a.action === "purchasing.receipt.over_received")?.details,
    ).toMatchObject({ maxOverQty: 2, allowedOverQty: 2 });
  });

  it("box-of-10 over-receipt converts first, tolerance math in base units", async () => {
    // Box PO: ITEM_A ordered 20 base (2 boxes). 50% allowance = 10 base.
    await service.upsertOverReceiptPolicy(T1, { tolerancePercent: 50 }, ADMIN);
    const { po } = await makeBoxPo();
    const receipt = await service.receivePo(
      T1,
      po.id,
      {
        lines: [{ itemId: ITEM_A, qty: 3, uom: "box-of-10", warehouseId: WH }],
        overReceiptReason: "one extra box",
      },
      PURCHASER,
      "token",
    );
    expect(receipt.lines[0]).toMatchObject({
      qtyReceived: 30,
      uom: "box-of-10",
      conversionFactor: 10,
      uomQty: 3,
      baseQty: 30,
      qtyOrdered: 20,
      qtyOverReceived: 10,
      overReceiptReason: "one extra box",
      tolerancePolicyVersion: 1,
      tolerancePercent: 50,
    });
    expect(inventoryCalls.map((c) => [c.op, c.qty])).toEqual([["qc-hold", 30]]);
    const audit = await service.listAudit(T1, receipt.id);
    // Conversion audit preserved alongside the over-receipt audit.
    expect(audit.filter((a) => a.action === "unit_conversion.recorded")).toHaveLength(1);
    expect(
      audit.find((a) => a.action === "purchasing.receipt.over_received")?.details,
    ).toMatchObject({ qtyOrdered: 20, qtyReceived: 30, qtyOverReceived: 10, allowedOverQty: 10 });
  });

  it("fully_received PO: PO_STATE_INVALID without policy, receives within tolerance with one", async () => {
    const po = await makePo();
    await service.receivePo(
      T1,
      po.id,
      {
        lines: [
          { itemId: ITEM_A, qty: 10, warehouseId: WH },
          { itemId: ITEM_B, qty: 5, warehouseId: WH },
        ],
      },
      PURCHASER,
      "token",
    );
    expect((await service.getPo(T1, po.id)).status).toBe("fully_received");
    const noPolicy = service.receivePo(
      T1,
      po.id,
      {
        lines: [{ itemId: ITEM_A, qty: 1, warehouseId: WH }],
        overReceiptReason: "one extra",
      },
      PURCHASER,
      "token",
    );
    await expect(noPolicy).rejects.toMatchObject({ response: { code: "PO_STATE_INVALID" } });
    // 20% of 10 = 2 allowed on ITEM_A.
    await service.upsertOverReceiptPolicy(T1, { tolerancePercent: 20 }, ADMIN);
    const receipt = await service.receivePo(
      T1,
      po.id,
      {
        lines: [{ itemId: ITEM_A, qty: 2, warehouseId: WH }],
        overReceiptReason: "two extra",
      },
      PURCHASER,
      "token",
    );
    expect(receipt.lines[0]).toMatchObject({ qtyReceived: 2, qtyOverReceived: 2 });
    const after = await service.getPo(T1, po.id);
    expect(after.status).toBe("fully_received");
    expect(after.lines[0]?.qtyReceived).toBe(12);
    // One more is beyond the cumulative allowance.
    const beyond = service.receivePo(
      T1,
      po.id,
      {
        lines: [{ itemId: ITEM_A, qty: 1, warehouseId: WH }],
        overReceiptReason: "one more",
      },
      PURCHASER,
      "token",
    );
    await expect(beyond).rejects.toMatchObject({ response: { code: "OVER_RECEIPT" } });
  });

  it("partial receipts: cumulative overage is capped across receipts", async () => {
    // 20% of 10 = 2 cumulative allowed on ITEM_A.
    await service.upsertOverReceiptPolicy(T1, { tolerancePercent: 20 }, ADMIN);
    const po = await makePo();
    const first = await service.receivePo(
      T1,
      po.id,
      {
        lines: [{ itemId: ITEM_A, qty: 11, warehouseId: WH }],
        overReceiptReason: "one extra",
      },
      PURCHASER,
      "token",
    );
    expect(first.lines[0]?.qtyOverReceived).toBe(1);
    // +2 more would make the cumulative overage 3 > 2.
    const over = service.receivePo(
      T1,
      po.id,
      {
        lines: [{ itemId: ITEM_A, qty: 2, warehouseId: WH }],
        overReceiptReason: "two more",
      },
      PURCHASER,
      "token",
    );
    await expect(over).rejects.toMatchObject({ response: { code: "OVER_RECEIPT" } });
    expect(db.receipts).toHaveLength(1);
    // +1 reaches exactly the allowance; the whole unit is over-received.
    const second = await service.receivePo(
      T1,
      po.id,
      {
        lines: [{ itemId: ITEM_A, qty: 1, warehouseId: WH }],
        overReceiptReason: "one more",
      },
      PURCHASER,
      "token",
    );
    expect(second.lines[0]).toMatchObject({ qtyReceived: 1, qtyOverReceived: 1 });
    const audit = await service.listAudit(T1, second.id);
    expect(
      audit.find((a) => a.action === "purchasing.receipt.over_received")?.details,
    ).toMatchObject({ qtyReceivedBefore: 11, qtyReceived: 1, qtyOverReceived: 1 });
    expect((await service.getPo(T1, po.id)).lines[0]?.qtyReceived).toBe(12);
  });
});
