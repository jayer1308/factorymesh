// M5 AC-5 — deposit, partial collection, debt and approved refund
// reconcile exactly in the money ledger (GOAL-009).
//
// A draft order totalling 10,000,000 VND takes a 3,000,000 deposit
// and a 2,000,000 partial collection: collected 5,000,000, debt
// 5,000,000. A 1,000,000 refund request stays pending and moves no
// money until approved; after approval net collected is 4,000,000
// and refunded 1,000,000. Collecting beyond the order total is
// refused 409. All amounts are VND whole dong.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus } from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import { resolveM4Catalog } from "./m4-flow.js";
import {
  createCollection,
  createCollectionOk,
  createDraftOrder,
  createRefundOk,
  getMoneySummary,
  idOf,
  pollMoneySummary,
  refundAction,
  statusOf,
} from "./m5-flow.js";

const TIMEOUT = 120_000;

describe("m5-money", () => {
  let ownerAuth: Auth;
  let fm01Id: string;
  let kh01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, kh01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "deposit + partial collection + debt + approved refund reconcile exactly",
    async () => {
      // 2 x 5,000,000 = 10,000,000 order total.
      const { orderId } = await createDraftOrder(ownerAuth, kh01Id, fm01Id, 2, 5_000_000);
      const initial = await getMoneySummary(ownerAuth, orderId);
      expect(initial.totalCollected).toBe(0);
      expect(initial.netCollected).toBe(0);

      const deposit = await createCollectionOk(ownerAuth, {
        orderId,
        amount: 3_000_000,
        kind: "deposit",
      });
      expect(statusOf(deposit)).toBe("paid");
      expect(String(deposit.providerReference ?? "")).not.toBe("");

      const partial = await createCollectionOk(ownerAuth, {
        orderId,
        amount: 2_000_000,
        kind: "collection",
      });
      expect(statusOf(partial)).toBe("paid");

      const collected = await pollMoneySummary(
        ownerAuth,
        orderId,
        (s) => s.totalCollected === 5_000_000,
      );
      expect(collected.orderTotal).toBe(10_000_000);
      expect(collected.totalCollected).toBe(5_000_000);
      expect(collected.totalRefunded).toBe(0);
      expect(collected.netCollected).toBe(5_000_000);
      expect(collected.outstandingDebt).toBe(5_000_000);
      expect(collected.refundableBalance).toBe(5_000_000);

      // A pending refund moves no money.
      const refund = await createRefundOk(ownerAuth, orderId, 1_000_000);
      expect(statusOf(refund)).toBe("pending");
      const whilePending = await getMoneySummary(ownerAuth, orderId);
      expect(whilePending.totalCollected).toBe(5_000_000);
      expect(whilePending.totalRefunded).toBe(0);
      expect(whilePending.netCollected).toBe(5_000_000);

      // Approval pays it out of the ledger exactly once.
      const approved = await refundAction(ownerAuth, idOf(refund), "approve");
      expectStatus(approved, 200);
      const afterRefund = await pollMoneySummary(
        ownerAuth,
        orderId,
        (s) => s.totalRefunded === 1_000_000,
      );
      expect(afterRefund.totalCollected).toBe(5_000_000);
      expect(afterRefund.totalRefunded).toBe(1_000_000);
      expect(afterRefund.netCollected).toBe(4_000_000);
      expect(afterRefund.netCollected).toBe(afterRefund.totalCollected - afterRefund.totalRefunded);
      expect(afterRefund.refundableBalance).toBe(4_000_000);

      // Over-collection beyond the order total is refused.
      const over = await createCollection(ownerAuth, {
        orderId,
        amount: 7_000_000,
        kind: "collection",
      });
      expectStatus(over, 409);
      const final = await getMoneySummary(ownerAuth, orderId);
      expect(final.totalCollected).toBe(5_000_000);
      expect(final.netCollected).toBe(4_000_000);
    },
    TIMEOUT,
  );
});
