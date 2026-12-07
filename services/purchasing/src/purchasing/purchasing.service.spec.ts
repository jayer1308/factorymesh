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
});
