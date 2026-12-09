// M5 AC-4 — returns are quarantined until QC (GOAL-009).
//
// Produce 4, ship all 4 with exact serials and record POD, then
// return 2 of the shipped serials: they land in quarantine (qty 2),
// usable stock is unchanged and available excludes the quarantined
// units, so they cannot be allocated or shipped. QC-passing one
// return puts exactly 1 unit back into usable stock (quarantine 1);
// QC-failing the other with a scrap disposition empties quarantine
// without ever making the unit usable.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus, T1 } from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import { resolveM4Catalog } from "./m4-flow.js";
import {
  createReservedOrder,
  createReturnOk,
  createShipment,
  createShipmentOk,
  getQuarantineQty,
  getStockLevel,
  idOf,
  listReturns,
  pollQuarantineQty,
  pollStockLevel,
  produceSerials,
  proofOfDelivery,
  returnQc,
  statusOf,
} from "./m5-flow.js";

const TIMEOUT = 180_000;

describe("m5-returns", () => {
  let ownerAuth: Auth;
  let kho01Id: string;
  let kh01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ kho01Id, kh01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "returned units sit in quarantine unusable until QC pass; QC fail scrap never becomes usable",
    async () => {
      const { finishedId, serials } = await produceSerials(ownerAuth, kho01Id, 4);
      const { orderId, lineId } = await createReservedOrder(ownerAuth, kh01Id, finishedId, 4);

      const shipment = await createShipmentOk(ownerAuth, orderId, [{ lineId, qty: 4, serials }]);
      await proofOfDelivery(ownerAuth, idOf(shipment));
      await pollStockLevel(T1, finishedId, kho01Id, ownerAuth, (s) => s.onHand === 0);
      const usableBefore = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);
      expect(await getQuarantineQty(ownerAuth, finishedId, kho01Id)).toBe(0);

      // Return 2 shipped serials: physical receipt into quarantine.
      const first = await createReturnOk(ownerAuth, orderId, serials[0], kho01Id);
      const second = await createReturnOk(ownerAuth, orderId, serials[1], kho01Id);
      for (const [ret, serial] of [
        [first, serials[0]],
        [second, serials[1]],
      ] as const) {
        expect(statusOf(ret)).toBe("quarantine");
        expect(String(ret.code ?? "")).not.toBe("");
        expect(String(ret.serial ?? "")).toBe(serial);
      }
      const listed = await listReturns(ownerAuth, orderId);
      expect(listed.map((r) => idOf(r)).sort()).toEqual([idOf(first), idOf(second)].sort());

      await pollQuarantineQty(ownerAuth, finishedId, kho01Id, 2);
      // Usable stock is unchanged and available excludes quarantine:
      // the returned units are neither sellable nor allocatable.
      const usableAfterReturn = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);
      expect(usableAfterReturn.onHand).toBe(usableBefore.onHand);
      expect(usableAfterReturn.available).toBe(usableBefore.available);
      expect(usableAfterReturn.available).toBe(
        usableAfterReturn.onHand - usableAfterReturn.reserved,
      );

      // Shipping a quarantined serial is impossible.
      const shipQuarantined = await createShipment(ownerAuth, orderId, [
        { lineId, qty: 1, serials: [serials[0]] },
      ]);
      expect([400, 409, 422]).toContain(shipQuarantined.status);

      // QC pass on the first return: exactly 1 unit back to usable.
      const passed = await returnQc(ownerAuth, idOf(first), {
        outcome: "pass",
        reason: "Kiem tra dat, dua vao kho ban lai",
      });
      expectStatus(passed, 200);
      await pollQuarantineQty(ownerAuth, finishedId, kho01Id, 1);
      const usableAfterPass = await pollStockLevel(
        T1,
        finishedId,
        kho01Id,
        ownerAuth,
        (s) => s.onHand === usableBefore.onHand + 1,
      );
      expect(usableAfterPass.onHand).toBe(usableBefore.onHand + 1);

      // QC fail (scrap) on the second: quarantine empties, usable
      // stock does not move.
      const failed = await returnQc(ownerAuth, idOf(second), {
        outcome: "fail",
        disposition: "scrap",
        reason: "Cam bien hong, huy bo",
      });
      expectStatus(failed, 200);
      await pollQuarantineQty(ownerAuth, finishedId, kho01Id, 0);
      const usableAfterFail = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);
      expect(usableAfterFail.onHand).toBe(usableAfterPass.onHand);
      expect(usableAfterFail.available).toBe(usableAfterPass.available);
    },
    TIMEOUT,
  );
});
