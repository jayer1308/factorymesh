// Intervention 2 (GOAL-006) — over-receipt refusals (AC-3).
//
// Under a 10% policy on T1: receiving 120 on a 100 line (beyond the
// allowance of 10) is refused 400 OVER_RECEIPT, and receiving 105
// (within tolerance) without a reason is refused 400
// OVER_RECEIPT_REASON_REQUIRED. A tenant with no policy (T3 — no int2
// suite ever sets one on it) still refuses any over-receipt with 400
// OVER_RECEIPT, the M3 zero-tolerance behavior. Every refusal creates
// no receipt and changes no stock (asserted via inventory reads).
//
// ISOLATION: runs after int2-tolerance on the shared stack, so the T1
// PUT below re-sets the same 10% (version bumps, not asserted); on
// its fresh per-check stack it creates the policy. Either way the
// allowance under test is 10% of 100 = 10 (see int2-flow.ts).
//
// DOCKER-GATED: needs the live compose stack (scripts/check-int2-
// refusal.sh). NOT run on the home VM (no Docker) — written against
// the frozen GOAL-006 API. DO NOT claim it green locally.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus, T1, T3 } from "./helpers.js";
import {
  getPo,
  listReceipts,
  OWNER_T1_USER_ID,
  poIdOf,
  poLineQty,
  poLines,
  poStatus,
  resolveT1Purchasing,
  type Auth,
} from "./m3-flow.js";
import {
  createApprovedPoFor,
  expectNoPolicy,
  getStockOrZero,
  OWNER_T3_USER_ID,
  putPolicy,
  receiveRaw,
  resolveTenantPurchasing,
} from "./int2-flow.js";

const TIMEOUT = 30_000;
const REASON = "int2-refusal: supplier shipped extra units";

describe("int2-refusal", () => {
  let ownerAuth: Auth;
  let fm01Id: string;
  let kho01Id: string;
  let ncc01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, kho01Id, ncc01Id } = await resolveT1Purchasing(ownerAuth));
    await putPolicy(T1, ownerAuth, { tolerancePercent: 10 });
  }, TIMEOUT);

  it(
    "beyond tolerance (120 under 10%) -> 400 OVER_RECEIPT, no receipt, no stock change",
    async () => {
      const before = await getStockOrZero(T1, fm01Id, kho01Id, ownerAuth);
      const { po } = await createApprovedPoFor(T1, ownerAuth, ncc01Id, OWNER_T1_USER_ID, [
        { itemId: fm01Id, qty: 100, unitPrice: 1_400_000 },
      ]);
      const poId = poIdOf(po);

      // 120 = 20 over, beyond the allowance of 10 — refused even with a reason.
      const refused = await receiveRaw(
        T1,
        ownerAuth,
        poId,
        [{ itemId: fm01Id, qty: 120, warehouseId: kho01Id }],
        REASON,
      );
      expectStatus(refused, 400, "OVER_RECEIPT");

      // No receipt was created, no stock moved, the PO is untouched.
      expect(await listReceipts(T1, ownerAuth, poId)).toHaveLength(0);
      expect(await getStockOrZero(T1, fm01Id, kho01Id, ownerAuth)).toEqual(before);
      const poAfter = await getPo(T1, ownerAuth, poId);
      expect(poStatus(poAfter)).toBe("open");
      expect(poLineQty(poLines(poAfter)[0], "received")).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "within tolerance without a reason (105) -> 400 OVER_RECEIPT_REASON_REQUIRED, no stock",
    async () => {
      const before = await getStockOrZero(T1, fm01Id, kho01Id, ownerAuth);
      const { po } = await createApprovedPoFor(T1, ownerAuth, ncc01Id, OWNER_T1_USER_ID, [
        { itemId: fm01Id, qty: 100, unitPrice: 1_400_000 },
      ]);
      const poId = poIdOf(po);

      // 105 is within the allowance of 10, but no reason was given.
      const refused = await receiveRaw(T1, ownerAuth, poId, [
        { itemId: fm01Id, qty: 105, warehouseId: kho01Id },
      ]);
      expectStatus(refused, 400, "OVER_RECEIPT_REASON_REQUIRED");

      expect(await listReceipts(T1, ownerAuth, poId)).toHaveLength(0);
      expect(await getStockOrZero(T1, fm01Id, kho01Id, ownerAuth)).toEqual(before);
      const poAfter = await getPo(T1, ownerAuth, poId);
      expect(poStatus(poAfter)).toBe("open");
      expect(poLineQty(poLines(poAfter)[0], "received")).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "tenant with no policy -> over-receipt 400 OVER_RECEIPT (M3 behavior)",
    async () => {
      const ownerT3Auth = await bearer("ownerT3");
      const t3 = await resolveTenantPurchasing(T3, ownerT3Auth, "KHO-05");

      // T3 never gets a policy in any int2 suite (see int2-flow.ts).
      await expectNoPolicy(T3, ownerT3Auth);

      const before = await getStockOrZero(T3, t3.fm01Id, t3.warehouseId, ownerT3Auth);
      const { po } = await createApprovedPoFor(T3, ownerT3Auth, t3.ncc01Id, OWNER_T3_USER_ID, [
        { itemId: t3.fm01Id, qty: 100, unitPrice: 1_400_000 },
      ]);
      const poId = poIdOf(po);

      // Even 5 over with a reason is refused: no policy, no tolerance.
      const refused = await receiveRaw(
        T3,
        ownerT3Auth,
        poId,
        [{ itemId: t3.fm01Id, qty: 105, warehouseId: t3.warehouseId }],
        REASON,
      );
      expectStatus(refused, 400, "OVER_RECEIPT");

      expect(await listReceipts(T3, ownerT3Auth, poId)).toHaveLength(0);
      expect(await getStockOrZero(T3, t3.fm01Id, t3.warehouseId, ownerT3Auth)).toEqual(before);
      const poAfter = await getPo(T3, ownerT3Auth, poId);
      expect(poStatus(poAfter)).toBe("open");
      expect(poLineQty(poLines(poAfter)[0], "received")).toBe(0);
    },
    TIMEOUT,
  );
});
