// M3 CHK-4 — rejected goods are returned or scrapped by an audited decision (AC-4).
//
// Receive two lines, fail QC on both, decide return-to-supplier for one
// line and scrap for the other. The audit entry must record who decided,
// what (return/scrap) and why, and the stock state must reflect the
// decision: the failed quantities leave QC-hold and never enter usable
// stock. One QC decision applies to the whole received quantity of a
// receipt line (contract), so the return/scrap split uses two lines.
//
// AUDIT BOUNDARY (coordinator, 2026-12-07; ADR-002): the platform
// service has NO POST audit endpoint and cross-service DB writes are
// forbidden, so the QC decision/disposition audit does NOT land in the
// platform audit store. It is durably audited inside Manufacturing:
// one qc_audit_log row per line (who/what/why) + outbox events,
// retrievable via GET /qc/audit and the inspection detail — and this
// suite asserts the evidence THERE, nowhere else. Manufacturing has
// no outbox relay yet, so its outbox rows are written but not
// published: this suite does NOT assert on event delivery from
// Manufacturing in M3.
//
// DOCKER-GATED: needs the live compose stack (see the check-m3-*.sh
// scripts). It was NOT run on the home VM (no Docker there) — written
// against the landed contracts (manufacturing.qc AuditEntry shape,
// inventory QcHoldReceipt + stock-movement kinds). DO NOT claim it
// green locally.
import { beforeAll, describe, expect, it } from "vitest";
import {
  asList,
  asObject,
  bearer,
  expectStatus,
  INVENTORY_URL,
  pollUntil,
  request,
  T1,
  uniqueCode,
} from "./helpers.js";
import {
  createApprovedPo,
  createQcInspection,
  decideQcInspection,
  dispositionQcInspection,
  getPo,
  getQcInspection,
  getStockLevel,
  inspectionIdOf,
  inspectionLines,
  inspectionStatus,
  listQcAudit,
  OWNER_T1_USER_ID,
  poIdOf,
  poLineQty,
  poLines,
  pollStockLevel,
  receiptIdOf,
  receiptLines,
  receiptLineIdOf,
  receivePo,
  resolveT1Purchasing,
  usableOf,
  type Auth,
} from "./m3-flow.js";

const TIMEOUT = 30_000;
const POLL_TIMEOUT = 120_000;

describe("m3-reject", () => {
  let ownerAuth: Auth;
  let fm01Id: string;
  let fm02Id: string;
  let kho01Id: string;
  let ncc01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, fm02Id, kho01Id, ncc01Id } = await resolveT1Purchasing(ownerAuth));
  }, TIMEOUT);

  it(
    "failed goods are returned / scrapped by an audited decision; stock reflects it",
    async () => {
      const marker = uniqueCode("M3-REJECT");
      const returnReason = `${marker} tra lai NCC: cam bien hong`;
      const scrapReason = `${marker} huy: vo nut khong sua duoc`;
      const stockFm01Before = await getStockLevel(T1, fm01Id, kho01Id, ownerAuth);
      const stockFm02Before = await getStockLevel(T1, fm02Id, kho01Id, ownerAuth);

      const { po } = await createApprovedPo(T1, ownerAuth, ncc01Id, [
        { itemId: fm01Id, qty: 10, unitPrice: 1400000 },
        { itemId: fm02Id, qty: 4, unitPrice: 900000 },
      ]);
      const poId = poIdOf(po);
      const receipt = await receivePo(T1, ownerAuth, poId, [
        { itemId: fm01Id, qty: 10, warehouseId: kho01Id },
        { itemId: fm02Id, qty: 4, warehouseId: kho01Id },
      ]);
      const [fm01ReceiptLine, fm02ReceiptLine] = receiptLines(receipt);
      const fm01LineId = receiptLineIdOf(fm01ReceiptLine);
      const fm02LineId = receiptLineIdOf(fm02ReceiptLine);

      // Both lines are in QC-hold; usable stock is unchanged.
      await pollStockLevel(
        T1,
        fm01Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === stockFm01Before.qcHold + 10,
      );
      await pollStockLevel(
        T1,
        fm02Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === stockFm02Before.qcHold + 4,
      );

      const inspection = await createQcInspection(T1, ownerAuth, receiptIdOf(receipt));
      const inspectionId = inspectionIdOf(inspection);
      const decided = await decideQcInspection(T1, ownerAuth, inspectionId, [
        { receiptLineId: fm01LineId, result: "fail", reason: `${marker} FM-01 hong` },
        { receiptLineId: fm02LineId, result: "fail", reason: `${marker} FM-02 hong` },
      ]);
      expect(inspectionStatus(decided)).toBe("decided");

      // Return the FM-01 line, scrap the FM-02 line — each with its reason.
      const dispositioned = await dispositionQcInspection(T1, ownerAuth, inspectionId, [
        { receiptLineId: fm01LineId, disposition: "return", reason: returnReason },
        { receiptLineId: fm02LineId, disposition: "scrap", reason: scrapReason },
      ]);
      const lines = inspectionLines(dispositioned);
      const byReceiptLine = new Map(lines.map((l) => [String(l.receiptLineId), l]));
      expect(String(byReceiptLine.get(fm01LineId)?.disposition)).toBe("return");
      expect(String(byReceiptLine.get(fm02LineId)?.disposition)).toBe("scrap");

      // Stock state: the failed quantities leave QC-hold and never
      // become usable stock; the hold ledger closes both lines.
      await pollStockLevel(
        T1,
        fm01Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === stockFm01Before.qcHold,
      );
      await pollStockLevel(
        T1,
        fm02Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === stockFm02Before.qcHold,
      );
      const stockFm01After = await getStockLevel(T1, fm01Id, kho01Id, ownerAuth);
      const stockFm02After = await getStockLevel(T1, fm02Id, kho01Id, ownerAuth);
      expect(usableOf(stockFm01After)).toBe(usableOf(stockFm01Before));
      expect(usableOf(stockFm02After)).toBe(usableOf(stockFm02Before));

      for (const [receiptLineId, qty, disposition] of [
        [fm01LineId, 10, "return"],
        [fm02LineId, 4, "scrap"],
      ] as const) {
        const holds = await request(INVENTORY_URL)
          .get(`/api/v1/tenants/${T1}/stock/qc-hold?receiptLineId=${receiptLineId}`)
          .set(ownerAuth);
        expectStatus(holds, 200);
        const hold = asList(holds.body)[0];
        expect(hold).toBeDefined();
        const h = asObject(hold);
        expect(String(h.status)).toBe("closed");
        expect(Number(h.qtyReceived)).toBe(qty);
        const disposedKey = disposition === "return" ? "qtyReturned" : "qtyScrapped";
        expect(Number(h[disposedKey] ?? h[dispositionKey(disposition)] ?? 0)).toBe(qty);
      }

      // The PO records the QC failures (may land via the QC notify, so poll).
      let poAfter: Record<string, unknown> = {};
      await pollUntil(
        `PO ${poId} to record QC failures`,
        async () => {
          poAfter = await getPo(T1, ownerAuth, poId);
          return poLines(poAfter).every((l) => poLineQty(l, "qcFailed") > 0);
        },
        POLL_TIMEOUT,
      );
      const byItem = new Map(poLines(poAfter).map((l) => [String(l.itemId), l]));
      expect(poLineQty(byItem.get(fm01Id)!, "qcFailed")).toBe(10);
      expect(poLineQty(byItem.get(fm02Id)!, "qcFailed")).toBe(4);
      expect(poLineQty(byItem.get(fm01Id)!, "qcPassed")).toBe(0);

      // Audit (Manufacturing GET /qc/audit — NOT the platform audit
      // store, per the ADR-002 boundary above): one qc.dispositioned
      // entry per line, naming who decided, what was decided and why
      // (resourceId = the inspection).
      const audit = await listQcAudit(T1, ownerAuth);
      const dispositions = audit.filter(
        (e) => e.action === "qc.dispositioned" && e.resourceId === inspectionId,
      );
      expect(dispositions.length).toBeGreaterThanOrEqual(2);
      const reasons = dispositions.map((e) => String(e.reason ?? ""));
      expect(reasons.some((r) => r.includes(returnReason))).toBe(true);
      expect(reasons.some((r) => r.includes(scrapReason))).toBe(true);
      for (const entry of dispositions) {
        expect(entry.actorUserId).toBe(OWNER_T1_USER_ID);
        expect(entry.resourceType).toBe("qc_inspection");
      }
      const decidedEntries = audit.filter(
        (e) => e.action === "qc.decided" && e.resourceId === inspectionId,
      );
      expect(decidedEntries.length).toBeGreaterThanOrEqual(2);

      // The inspection itself still carries the decisions (retrievable).
      const fetched = await getQcInspection(T1, ownerAuth, inspectionId);
      expect(inspectionStatus(fetched)).toBe("decided");
      expect(inspectionLines(fetched)).toHaveLength(2);
    },
    POLL_TIMEOUT,
  );
});

/** snake_case alias for a qtyReturned / qtyScrapped hold field. */
function dispositionKey(disposition: "return" | "scrap"): string {
  return disposition === "return" ? "qty_returned" : "qty_scrapped";
}
