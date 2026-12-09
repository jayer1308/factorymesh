// M7 AC-5 — returned goods not resalable before receipt + QC
// (GOAL-011).
//
// A recalled serial returned against the case lands in quarantine;
// shipping it is refused 409 (SERIAL_RECALLED /
// SERIAL_NOT_RESALABLE) and QC-passing it back to usable stock is
// refused 409 RECALL_DISPOSITION_REQUIRED — recalled faulty units
// never return via QC pass alone. QC fail + scrap disposes it
// (quarantine empties, recall serial disposed). Spot-check: a
// non-recalled return still QC-passes back to usable stock (M5).
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus, pollUntil, T1 } from "./helpers.js";
import { resolveM4Catalog } from "./m4-flow.js";
import {
  buildRecallFixture,
  createRecallReturnOk,
  createReservedOrder,
  createReturnOk,
  createShipment,
  declareRecallOk,
  getPartnerId,
  getQuarantineQty,
  getRecall,
  getStockLevel,
  idOf,
  pollQuarantineQty,
  recallSerialEntries,
  returnQc,
  type Auth,
} from "./m7-flow.js";

const TIMEOUT = 240_000;

describe("m7-resale", () => {
  let ownerAuth: Auth;
  let kho01Id: string;
  let kh01Id: string;
  let kh02Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ kho01Id, kh01Id } = await resolveM4Catalog(ownerAuth));
    kh02Id = await getPartnerId(T1, "KH-02", ownerAuth);
  }, TIMEOUT);

  it(
    "recalled return is quarantined, unshippable, QC-pass refused, scrap disposes it",
    async () => {
      const fixture = await buildRecallFixture(ownerAuth, {
        warehouseId: kho01Id,
        customer1Id: kh01Id,
        customer2Id: kh02Id,
        seed: 42,
      });
      const quarantineBefore = await getQuarantineQty(ownerAuth, fixture.finishedId, kho01Id);
      expect(quarantineBefore).toBe(0);
      const usableBefore = await getStockLevel(T1, fixture.finishedId, kho01Id, ownerAuth);

      const recall = await declareRecallOk(ownerAuth, fixture.lotA.id);
      const returnedSerial = fixture.order1.shippedA[0];
      const recallReturn = await createRecallReturnOk(
        ownerAuth,
        idOf(recall),
        returnedSerial,
        kho01Id,
      );
      const returnId = String(recallReturn.returnId ?? "");
      expect(returnId).not.toBe("");
      await pollQuarantineQty(ownerAuth, fixture.finishedId, kho01Id, quarantineBefore + 1);
      const usableAfterReturn = await getStockLevel(T1, fixture.finishedId, kho01Id, ownerAuth);
      expect(usableAfterReturn.onHand).toBe(usableBefore.onHand);

      const detail = await getRecall(ownerAuth, idOf(recall));
      const entry = recallSerialEntries(detail).find((e) => String(e.serial) === returnedSerial);
      expect(String(entry?.status)).toBe("returned_quarantine");
      expect(String(entry?.returnId ?? "")).toBe(returnId);

      // QC pass cannot put a recalled faulty unit back on sale.
      const qcPass = await returnQc(ownerAuth, returnId, {
        outcome: "pass",
        reason: "Kiem tra dat",
      });
      expectStatus(qcPass, 409, "RECALL_DISPOSITION_REQUIRED");

      // Shipping the quarantined recalled serial is refused.
      const { orderId, lineId } = await createReservedOrder(
        ownerAuth,
        kh01Id,
        fixture.finishedId,
        1,
        fixture.unitPrice,
      );
      const ship = await createShipment(ownerAuth, orderId, [
        { lineId, qty: 1, serials: [returnedSerial] },
      ]);
      expect(ship.status).toBe(409);
      expect(["SERIAL_RECALLED", "SERIAL_NOT_RESALABLE"]).toContain(
        String((ship.body as Record<string, unknown>).code ?? ""),
      );

      // Disposition scrap: quarantine empties, serial disposed, the
      // unit never becomes usable.
      const qcFail = await returnQc(ownerAuth, returnId, {
        outcome: "fail",
        disposition: "scrap",
        reason: "Cam bien loi theo thu hoi, huy bo",
      });
      expectStatus(qcFail, 200);
      await pollQuarantineQty(ownerAuth, fixture.finishedId, kho01Id, quarantineBefore);
      const usableAfterScrap = await getStockLevel(T1, fixture.finishedId, kho01Id, ownerAuth);
      expect(usableAfterScrap.onHand).toBe(usableBefore.onHand);
      // The disposed marking may land via an orders -> manufacturing
      // callback, so poll the case instead of reading it once.
      await pollUntil("recall serial to be marked disposed", async () => {
        const afterScrap = await getRecall(ownerAuth, idOf(recall));
        const disposed = recallSerialEntries(afterScrap).find(
          (e) => String(e.serial) === returnedSerial,
        );
        return String(disposed?.status) === "disposed";
      });

      // Spot-check (M5): a non-recalled return QC-passes to usable.
      const goodSerial = fixture.order1.shippedB[0];
      const goodReturn = await createReturnOk(
        ownerAuth,
        fixture.order1.orderId,
        goodSerial,
        kho01Id,
      );
      await pollQuarantineQty(ownerAuth, fixture.finishedId, kho01Id, quarantineBefore + 1);
      const goodQc = await returnQc(ownerAuth, idOf(goodReturn), {
        outcome: "pass",
        reason: "Kiem tra dat, dua vao kho ban lai",
      });
      expectStatus(goodQc, 200);
      await pollQuarantineQty(ownerAuth, fixture.finishedId, kho01Id, quarantineBefore);
      const usableFinal = await getStockLevel(T1, fixture.finishedId, kho01Id, ownerAuth);
      expect(usableFinal.onHand).toBe(usableBefore.onHand + 1);
    },
    TIMEOUT,
  );
});
