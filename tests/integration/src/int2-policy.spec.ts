// Intervention 2 (GOAL-006) — policy administration (AC-5).
//
// - Wrong role: only company_admin + approver may PUT the policy.
//   There is no purchasing/warehouse demo user in the realm (7 users,
//   M1 contract — same gap m3-flow documents), so the forbidden-role
//   checks drive the two non-admin T1 members that do exist:
//   execT1 (executive) and salesT1 (sales). Both must get 403 and the
//   attempted policy must not take effect.
// - Versioning: on T2 (which only this suite touches — see
//   int2-flow.ts) the first PUT is version 1, a change to 20% is
//   version 2, and a receipt accepted under the new policy records
//   tolerancePolicyVersion=2 (115 on a 100 line: over the old 10%
//   allowance, within the new 20%).
// - Cross-tenant: T2's policy does not leak — T3 still has no policy
//   and still refuses an over-receipt with 400 OVER_RECEIPT.
//
// DOCKER-GATED: needs the live compose stack (scripts/check-int2-
// policy.sh). NOT run on the home VM (no Docker) — written against
// the frozen GOAL-006 API. DO NOT claim it green locally.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus, T1, T2, T3 } from "./helpers.js";
import { poIdOf, poLineQty, poLines, receiptLines, type Auth } from "./m3-flow.js";
import {
  createApprovedPoFor,
  expectNoPolicy,
  getPolicyRaw,
  getStockOrZero,
  numOf,
  OWNER_T2_USER_ID,
  OWNER_T3_USER_ID,
  putPolicy,
  putPolicyRaw,
  receiveRaw,
  receiveWithReason,
  resolveTenantPurchasing,
  strOf,
} from "./int2-flow.js";

const TIMEOUT = 30_000;
const REASON = "int2-policy: supplier shipped extra units";

describe("int2-policy", () => {
  let ownerT2Auth: Auth;
  let t2: { fm01Id: string; warehouseId: string; ncc01Id: string };

  beforeAll(async () => {
    ownerT2Auth = await bearer("ownerT2");
    t2 = await resolveTenantPurchasing(T2, ownerT2Auth, "KHO-04");
  }, TIMEOUT);

  it(
    "wrong role (executive, sales) PUT is refused 403 and does not take effect",
    async () => {
      // A distinctive tolerance so a wrongly-accepted PUT is visible.
      for (const key of ["execT1", "salesT1"] as const) {
        const auth = await bearer(key);
        const refused = await putPolicyRaw(T1, auth, { tolerancePercent: 99 });
        expectStatus(refused, 403);
      }

      // T1's policy is whatever it was before (none on a fresh stack,
      // 10% on the shared stack) — never the attempted 99%.
      const ownerAuth = await bearer("ownerT1");
      const current = await getPolicyRaw(T1, ownerAuth);
      if (current.status === 200) {
        expect(numOf(current.body as Record<string, unknown>, "tolerancePercent")).not.toBe(99);
      } else {
        expectStatus(current, 404);
      }
    },
    TIMEOUT,
  );

  it(
    "version increments 1 -> 2 on change; new receipts record version 2",
    async () => {
      // Only this suite sets a T2 policy, so version 1 holds on both
      // the fresh per-check stack and the shared int2 stack.
      await expectNoPolicy(T2, ownerT2Auth);

      const v1 = await putPolicy(T2, ownerT2Auth, { tolerancePercent: 10 });
      expect(strOf(v1, "tenantId", "tenant_id")).toBe(T2);
      expect(numOf(v1, "tolerancePercent", "tolerance_percent")).toBe(10);
      expect(numOf(v1, "version")).toBe(1);

      const v2 = await putPolicy(T2, ownerT2Auth, { tolerancePercent: 20 });
      expect(numOf(v2, "tolerancePercent", "tolerance_percent")).toBe(20);
      expect(numOf(v2, "version")).toBe(2);

      // 115 on a 100 line: over 15 — beyond the old 10% allowance,
      // within the new 20% — accepted and stamped with version 2.
      const { po } = await createApprovedPoFor(T2, ownerT2Auth, t2.ncc01Id, OWNER_T2_USER_ID, [
        { itemId: t2.fm01Id, qty: 100, unitPrice: 1_400_000 },
      ]);
      const receipt = await receiveWithReason(
        T2,
        ownerT2Auth,
        poIdOf(po),
        [{ itemId: t2.fm01Id, qty: 115, warehouseId: t2.warehouseId }],
        REASON,
      );
      const line = receiptLines(receipt)[0];
      expect(numOf(line, "qtyOrdered", "qty_ordered")).toBe(100);
      expect(numOf(line, "qtyReceived", "qty_received")).toBe(115);
      expect(numOf(line, "qtyOverReceived", "qty_over_received")).toBe(15);
      expect(numOf(line, "tolerancePolicyVersion", "tolerance_policy_version")).toBe(2);
      expect(numOf(line, "tolerancePercent", "tolerance_percent")).toBe(20);
    },
    TIMEOUT,
  );

  it(
    "cross-tenant: T2's policy does not allow over-receipt on T3",
    async () => {
      const ownerT3Auth = await bearer("ownerT3");
      const t3 = await resolveTenantPurchasing(T3, ownerT3Auth, "KHO-05");

      // T3 still has no policy of its own, despite T2's 20%.
      await expectNoPolicy(T3, ownerT3Auth);

      const before = await getStockOrZero(T3, t3.fm01Id, t3.warehouseId, ownerT3Auth);
      const { po } = await createApprovedPoFor(T3, ownerT3Auth, t3.ncc01Id, OWNER_T3_USER_ID, [
        { itemId: t3.fm01Id, qty: 100, unitPrice: 1_400_000 },
      ]);
      const poId = poIdOf(po);
      expect(poLineQty(poLines(po)[0], "ordered")).toBe(100);

      const refused = await receiveRaw(
        T3,
        ownerT3Auth,
        poId,
        [{ itemId: t3.fm01Id, qty: 105, warehouseId: t3.warehouseId }],
        REASON,
      );
      expectStatus(refused, 400, "OVER_RECEIPT");
      expect(await getStockOrZero(T3, t3.fm01Id, t3.warehouseId, ownerT3Auth)).toEqual(before);
    },
    TIMEOUT,
  );
});
