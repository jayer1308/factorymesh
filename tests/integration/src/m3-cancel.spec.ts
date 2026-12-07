// M3 CHK-6 — cancelling the unreceived quantity keeps the received history (AC-6).
//
// Receive + QC-pass part of a PO, then cancel the unreceived remainder:
// what was received, inspected and stocked stays in history and in
// stock — the cancel never deletes received data. A further receipt
// after the cancel is refused (nothing remains to receive).
//
// DOCKER-GATED: needs the live compose stack (see the check-m3-*.sh
// scripts). It was NOT run on the home VM (no Docker there) — written
// against the landed contracts (packages/contracts/src/purchasing.ts
// PoLine: received + cancelled <= ordered). DO NOT claim it green locally.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus, T1 } from "./helpers.js";
import {
  cancelPo,
  createApprovedPo,
  createQcInspection,
  decideQcInspection,
  getPo,
  getStockLevel,
  inspectionIdOf,
  poIdOf,
  poLineQty,
  poLines,
  pollStockLevel,
  receiptIdOf,
  receiptLines,
  receiptLineIdOf,
  receivePo,
  receivePoRaw,
  resolveT1Purchasing,
  usableOf,
  type Auth,
} from "./m3-flow.js";

const TIMEOUT = 30_000;
const POLL_TIMEOUT = 120_000;

describe("m3-cancel", () => {
  let ownerAuth: Auth;
  let fm01Id: string;
  let kho01Id: string;
  let ncc01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, kho01Id, ncc01Id } = await resolveT1Purchasing(ownerAuth));
  }, TIMEOUT);

  it(
    "cancelling the unreceived remainder keeps received, QC and stock history",
    async () => {
      const stockBefore = await getStockLevel(T1, fm01Id, kho01Id, ownerAuth);
      const usableBefore = usableOf(stockBefore);

      const { po } = await createApprovedPo(T1, ownerAuth, ncc01Id, [
        { itemId: fm01Id, qty: 10, unitPrice: 1400000 },
      ]);
      const poId = poIdOf(po);
      const receipt = await receivePo(T1, ownerAuth, poId, [
        { itemId: fm01Id, qty: 4, warehouseId: kho01Id },
      ]);
      const inspection = await createQcInspection(T1, ownerAuth, receiptIdOf(receipt));
      await decideQcInspection(T1, ownerAuth, inspectionIdOf(inspection), [
        { receiptLineId: receiptLineIdOf(receiptLines(receipt)[0]), result: "pass" },
      ]);
      await pollStockLevel(
        T1,
        fm01Id,
        kho01Id,
        ownerAuth,
        (s) => usableOf(s) === usableBefore + 4 && s.qcHold === stockBefore.qcHold,
      );

      // Cancel the 6 unreceived units.
      const cancelled = await cancelPo(T1, ownerAuth, poId, [
        { itemId: fm01Id, qty: 6 },
      ]);
      expect(poLineQty(poLines(cancelled)[0], "cancelled")).toBe(6);

      // Received history is intact: received 4, QC-passed 4, ordered 10.
      const after = await getPo(T1, ownerAuth, poId);
      const line = poLines(after)[0];
      expect(poLineQty(line, "ordered")).toBe(10);
      expect(poLineQty(line, "received")).toBe(4);
      expect(poLineQty(line, "qcPassed")).toBe(4);
      expect(poLineQty(line, "qcFailed")).toBe(0);
      expect(poLineQty(line, "cancelled")).toBe(6);

      // The 4 passed units stay in usable stock; nothing left the hold.
      const stockAfter = await getStockLevel(T1, fm01Id, kho01Id, ownerAuth);
      expect(usableOf(stockAfter)).toBe(usableBefore + 4);
      expect(stockAfter.qcHold).toBe(stockBefore.qcHold);

      // Nothing remains to receive: a further receipt is refused.
      const more = await receivePoRaw(T1, ownerAuth, poId, [
        { itemId: fm01Id, qty: 1, warehouseId: kho01Id },
      ]);
      expectStatus(more, 400);

      // A re-read still shows the same history (the cancel deleted nothing).
      const reread = await getPo(T1, ownerAuth, poId);
      const rereadLine = poLines(reread)[0];
      expect(poLineQty(rereadLine, "received")).toBe(4);
      expect(poLineQty(rereadLine, "qcPassed")).toBe(4);
      expect(poLineQty(rereadLine, "cancelled")).toBe(6);
    },
    POLL_TIMEOUT,
  );
});
