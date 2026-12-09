// M7 AC-4 — warranty by serial (GOAL-011).
//
// POD registers warranty for shipped serials (eligible, term from
// delivery). A claim repaired with a consumed part records the parts
// history; a claim replaced links old -> new serial (old record
// replaced/replacedBySerial, new record replacesSerial). A warranty
// registered long past its term refuses claims 409 WARRANTY_EXPIRED
// and a voided warranty refuses 409 WARRANTY_VOIDED.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus, T1 } from "./helpers.js";
import { resolveM4Catalog } from "./m4-flow.js";
import {
  buildRecallFixture,
  createWarrantyClaim,
  createWarrantyClaimOk,
  getPartnerId,
  getWarranty,
  idOf,
  pollWarranty,
  registerWarranty,
  resolveWarrantyClaimOk,
  statusOf,
  voidWarranty,
  warrantyClaims,
  type Auth,
} from "./m7-flow.js";

const TIMEOUT = 240_000;

describe("m7-warranty", () => {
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
    "POD warranty is eligible; repair records parts, replace links serials, expired/voided refuse",
    async () => {
      const fixture = await buildRecallFixture(ownerAuth, {
        warehouseId: kho01Id,
        customer1Id: kh01Id,
        customer2Id: kh02Id,
        seed: 42,
      });

      // POD-registered warranty for a shipped serial.
      const shippedSerial = fixture.order1.shippedA[0];
      const record = await pollWarranty(ownerAuth, shippedSerial);
      expect(statusOf(record)).toBe("active");
      expect(record.eligible).toBe(true);
      expect(Number(record.termMonths)).toBeGreaterThan(0);
      expect(Date.parse(String(record.expiresAt))).toBeGreaterThan(
        Date.parse(String(record.deliveredAt)),
      );

      // Claim + repair with a consumed part (lot B sensor).
      const repairClaim = await createWarrantyClaimOk(
        ownerAuth,
        shippedSerial,
        "Khong do duoc do am dat",
      );
      expect(statusOf(repairClaim)).toBe("open");
      await resolveWarrantyClaimOk(ownerAuth, idOf(repairClaim), {
        outcome: "repair",
        note: "Thay cam bien",
        parts: [
          {
            itemId: fixture.componentId,
            lotId: fixture.lotB.id,
            lotCode: fixture.lotB.lotCode,
            qty: 1,
          },
        ],
      });
      const afterRepair = await getWarranty(ownerAuth, shippedSerial);
      const repaired = warrantyClaims(afterRepair).find((c) => idOf(c) === idOf(repairClaim));
      expect(repaired).toBeDefined();
      expect(statusOf(repaired as Record<string, unknown>)).toBe("repaired");
      const parts = (repaired as Record<string, unknown>).parts as Record<string, unknown>[];
      expect(Array.isArray(parts)).toBe(true);
      expect(parts).toHaveLength(1);
      expect(String(parts[0].itemId)).toBe(fixture.componentId);
      expect(String(parts[0].lotId)).toBe(fixture.lotB.id);
      expect(Number(parts[0].qty)).toBe(1);

      // Claim + replace: old serial replaced, linkage both ways. The
      // replacement is the unshipped good (lot B) serial from stock.
      const replacedSerial = fixture.order1.shippedB[0];
      const replacementSerial = fixture.unshippedB[0];
      await pollWarranty(ownerAuth, replacedSerial);
      const replaceClaim = await createWarrantyClaimOk(
        ownerAuth,
        replacedSerial,
        "Hong bo dieu khien, doi may moi",
      );
      await resolveWarrantyClaimOk(ownerAuth, idOf(replaceClaim), {
        outcome: "replace",
        note: "Doi may moi cung loai",
        replacementSerial,
      });
      const oldRecord = await getWarranty(ownerAuth, replacedSerial);
      expect(statusOf(oldRecord)).toBe("replaced");
      expect(String(oldRecord.replacedBySerial)).toBe(replacementSerial);
      const replacedClaim = warrantyClaims(oldRecord).find((c) => idOf(c) === idOf(replaceClaim));
      expect(statusOf(replacedClaim as Record<string, unknown>)).toBe("replaced");
      const newRecord = await pollWarranty(ownerAuth, replacementSerial);
      expect(String(newRecord.replacesSerial)).toBe(replacedSerial);
      expect(statusOf(newRecord)).toBe("active");

      // Expired: fresh serial registered delivered long ago, term 1mo.
      const expiredSerial = fixture.unshippedA[0];
      const registered = await registerWarranty(ownerAuth, {
        serial: expiredSerial,
        deliveredAt: "2020-01-01T00:00:00.000Z",
        termMonths: 1,
      });
      expectStatus(registered, 201);
      const expiredRecord = await getWarranty(ownerAuth, expiredSerial);
      expect(expiredRecord.eligible).toBe(false);
      const expiredClaim = await createWarrantyClaim(ownerAuth, expiredSerial, "Hong cam bien");
      expectStatus(expiredClaim, 409, "WARRANTY_EXPIRED");

      // Voided: void a POD warranty, then claims refuse.
      const voidedSerial = fixture.order2.shippedA[0];
      await pollWarranty(ownerAuth, voidedSerial);
      const voided = await voidWarranty(ownerAuth, voidedSerial, "Hu hong do nguoi dung");
      expectStatus(voided, 200);
      expect(statusOf(await getWarranty(ownerAuth, voidedSerial))).toBe("voided");
      const voidedClaim = await createWarrantyClaim(ownerAuth, voidedSerial, "Hong cam bien");
      expectStatus(voidedClaim, 409, "WARRANTY_VOIDED");
    },
    TIMEOUT,
  );
});
