// M3 CHK-3 — new receipts sit in QC-hold and are unusable (AC-3).
//
// Receive FM-02 into QC-hold, then try to allocate it: any reservation
// that would need the held units is refused with 409 INSUFFICIENT_STOCK
// and usable stock is unchanged until QC passes. FM-02 is the fixture:
// the seed gives it exactly 10 usable units in KHO-01 and nothing else
// holds it, so a reservation for (usable + held) can only succeed by
// wrongly drawing from the hold.
//
// DOCKER-GATED: needs the live compose stack (see the check-m3-*.sh
// scripts). It was NOT run on the home VM (no Docker there) — written
// against the landed contracts (packages/contracts/src/inventory.ts
// StockLevelSchema: onHand counts usable units only, qcHold separate).
// DO NOT claim it green locally.
import { beforeAll, describe, expect, it } from "vitest";
import { asObject, bearer, expectStatus, INVENTORY_URL, request, T1 } from "./helpers.js";
import {
  createApprovedPo,
  createQcInspection,
  decideQcInspection,
  getStockLevel,
  inspectionIdOf,
  poIdOf,
  pollStockLevel,
  receiptIdOf,
  receiptLines,
  receiptLineIdOf,
  receivePo,
  resolveT1Purchasing,
  tryReserve,
  usableOf,
  type Auth,
} from "./m3-flow.js";

const TIMEOUT = 30_000;
const POLL_TIMEOUT = 120_000;

describe("m3-qc-hold", () => {
  let ownerAuth: Auth;
  let fm02Id: string;
  let kho01Id: string;
  let ncc01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm02Id, kho01Id, ncc01Id } = await resolveT1Purchasing(ownerAuth));
  }, TIMEOUT);

  it(
    "allocation from QC-hold is refused; usable stock is unchanged until QC passes",
    async () => {
      const stockBefore = await getStockLevel(T1, fm02Id, kho01Id, ownerAuth);
      const usableBefore = usableOf(stockBefore);
      expect(usableBefore).toBeGreaterThan(0);

      const { po } = await createApprovedPo(T1, ownerAuth, ncc01Id, [
        { itemId: fm02Id, qty: 6, unitPrice: 900000 },
      ]);
      const poId = poIdOf(po);
      const receipt = await receivePo(T1, ownerAuth, poId, [
        { itemId: fm02Id, qty: 6, warehouseId: kho01Id },
      ]);

      // The 6 received units sit in QC-hold: usable stock is unchanged.
      const held = await pollStockLevel(
        T1,
        fm02Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === stockBefore.qcHold + 6 && usableOf(s) === usableBefore,
      );
      expect(held.qcHold).toBe(stockBefore.qcHold + 6);
      expect(usableOf(held)).toBe(usableBefore);

      // Any reservation that needs the held units is refused: usable + 1
      // and usable + held both exceed what is actually usable.
      for (const qty of [usableBefore + 1, usableBefore + 6]) {
        const attempt = await tryReserve(T1, ownerAuth, fm02Id, kho01Id, qty);
        expect(attempt.status).toBe(409);
        expect(asObject(attempt.body).code).toBe("INSUFFICIENT_STOCK");
      }
      const afterAttempts = await getStockLevel(T1, fm02Id, kho01Id, ownerAuth);
      expect(usableOf(afterAttempts)).toBe(usableBefore);
      expect(afterAttempts.qcHold).toBe(stockBefore.qcHold + 6);

      // QC pass releases the hold: the 6 become usable stock.
      const inspection = await createQcInspection(T1, ownerAuth, receiptIdOf(receipt));
      await decideQcInspection(T1, ownerAuth, inspectionIdOf(inspection), [
        { receiptLineId: receiptLineIdOf(receiptLines(receipt)[0]), result: "pass" },
      ]);
      const released = await pollStockLevel(
        T1,
        fm02Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === stockBefore.qcHold && usableOf(s) === usableBefore + 6,
      );
      expect(usableOf(released)).toBe(usableBefore + 6);
      expect(released.qcHold).toBe(stockBefore.qcHold);
    },
    POLL_TIMEOUT,
  );

  it(
    "a reservation for exactly the usable quantity still works (hold is not double-counted)",
    async () => {
      const stockBefore = await getStockLevel(T1, fm02Id, kho01Id, ownerAuth);
      const usableBefore = usableOf(stockBefore);
      expect(usableBefore).toBeGreaterThan(0);
      const { po } = await createApprovedPo(T1, ownerAuth, ncc01Id, [
        { itemId: fm02Id, qty: 3, unitPrice: 900000 },
      ]);
      const poId = poIdOf(po);
      await receivePo(T1, ownerAuth, poId, [
        { itemId: fm02Id, qty: 3, warehouseId: kho01Id },
      ]);
      await pollStockLevel(
        T1,
        fm02Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === stockBefore.qcHold + 3,
      );
      // Reserving the whole usable quantity succeeds: the hold neither
      // feeds the reservation nor blocks it.
      const attempt = await tryReserve(T1, ownerAuth, fm02Id, kho01Id, usableBefore);
      expectStatus(attempt, 201);
      const reservation = asObject(attempt.body);
      expect(String(reservation.id)).not.toBe("");
      // Release it again so later suites see the pristine baseline.
      const released = await request(INVENTORY_URL)
        .post(`/api/v1/tenants/${T1}/reservations/${reservation.id}/release`)
        .set(ownerAuth);
      expectStatus(released, 200);
    },
    POLL_TIMEOUT,
  );
});
