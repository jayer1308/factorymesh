// M3 CHK-5 — over-receipt is refused in v1, no auto tolerance (AC-5).
//
// A receipt above the ordered quantity is rejected with 400, creates no
// stock, and leaves the ordered quantity unchanged. The tolerance
// intervention (assignment §17-2) comes after M3, not here.
//
// DOCKER-GATED: needs the live compose stack (see the check-m3-*.sh
// scripts). It was NOT run on the home VM (no Docker there) — written
// against the landed contracts (packages/contracts/src/purchasing.ts
// PoLine refine: received + cancelled <= ordered). DO NOT claim it
// green locally.
import { beforeAll, describe, expect, it } from "vitest";
import { asObject, bearer, expectStatus, T1 } from "./helpers.js";
import {
  createApprovedPo,
  getPo,
  getStockLevel,
  poIdOf,
  poLineQty,
  poLines,
  poStatus,
  receivePo,
  receivePoRaw,
  resolveT1Purchasing,
  usableOf,
  type Auth,
} from "./m3-flow.js";

const TIMEOUT = 30_000;

describe("m3-over-receipt", () => {
  let ownerAuth: Auth;
  let fm01Id: string;
  let kho01Id: string;
  let ncc01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, kho01Id, ncc01Id } = await resolveT1Purchasing(ownerAuth));
  }, TIMEOUT);

  it(
    "receiving more than ordered is refused with 400 and creates no stock",
    async () => {
      const stockBefore = await getStockLevel(T1, fm01Id, kho01Id, ownerAuth);
      const { po } = await createApprovedPo(T1, ownerAuth, ncc01Id, [
        { itemId: fm01Id, qty: 10, unitPrice: 1400000 },
      ]);
      const poId = poIdOf(po);

      // One unit over the ordered quantity: refused, with a contract error body.
      const over = await receivePoRaw(T1, ownerAuth, poId, [
        { itemId: fm01Id, qty: 11, warehouseId: kho01Id },
      ]);
      expectStatus(over, 400);
      expect(asObject(over.body).code).toBeDefined();
      expect(asObject(over.body).message).toBeDefined();

      // No stock was created and the PO is untouched.
      const stockAfter = await getStockLevel(T1, fm01Id, kho01Id, ownerAuth);
      expect(usableOf(stockAfter)).toBe(usableOf(stockBefore));
      expect(stockAfter.qcHold).toBe(stockBefore.qcHold);
      const poAfter = await getPo(T1, ownerAuth, poId);
      expect(poStatus(poAfter)).toBe("open");
      expect(poLineQty(poLines(poAfter)[0], "ordered")).toBe(10);
      expect(poLineQty(poLines(poAfter)[0], "received")).toBe(0);

      // Receiving exactly the ordered quantity still works afterwards.
      const receipt = await receivePo(T1, ownerAuth, poId, [
        { itemId: fm01Id, qty: 10, warehouseId: kho01Id },
      ]);
      expect(String(receipt.id)).not.toBe("");
      const poReceived = await getPo(T1, ownerAuth, poId);
      expect(poLineQty(poLines(poReceived)[0], "received")).toBe(10);
    },
    TIMEOUT,
  );

  it(
    "a second receipt that would push the line over ordered is refused too",
    async () => {
      const { po } = await createApprovedPo(T1, ownerAuth, ncc01Id, [
        { itemId: fm01Id, qty: 10, unitPrice: 1400000 },
      ]);
      const poId = poIdOf(po);
      await receivePo(T1, ownerAuth, poId, [
        { itemId: fm01Id, qty: 6, warehouseId: kho01Id },
      ]);
      // 6 already received; 5 more would make 11 > 10.
      const over = await receivePoRaw(T1, ownerAuth, poId, [
        { itemId: fm01Id, qty: 5, warehouseId: kho01Id },
      ]);
      expectStatus(over, 400);
      const poAfter = await getPo(T1, ownerAuth, poId);
      expect(poLineQty(poLines(poAfter)[0], "received")).toBe(6);
      // The remaining 4 can still be received.
      await receivePo(T1, ownerAuth, poId, [
        { itemId: fm01Id, qty: 4, warehouseId: kho01Id },
      ]);
      const poFull = await getPo(T1, ownerAuth, poId);
      expect(poLineQty(poLines(poFull)[0], "received")).toBe(10);
    },
    TIMEOUT,
  );
});
