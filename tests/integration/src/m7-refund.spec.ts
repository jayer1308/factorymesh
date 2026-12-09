// M7 AC-6 — recall return + refund through the ledger (GOAL-011).
//
// Order 1 is confirmed through the saga, which collects it in full
// (reserved is only reached after finance.payment.paid), the recall
// is declared and one affected unit returns into quarantine. A
// recall refund for one unit stays pending and moves no money; after approval (owner =
// company_admin, M5 rule) net collected drops by exactly the refund.
// A refund for an order with no affected serial is refused 409
// RECALL_ORDER_NOT_AFFECTED, and approving a refund beyond the
// refundable balance is refused 409 REFUND_EXCEEDS_BALANCE.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus, T1 } from "./helpers.js";
import { resolveM4Catalog } from "./m4-flow.js";
import {
  buildRecallFixture,
  createRecallRefund,
  createRecallRefundOk,
  createRecallReturnOk,
  declareRecallOk,
  getMoneySummary,
  getPartnerId,
  idOf,
  pollMoneySummary,
  refundAction,
  statusOf,
  type Auth,
} from "./m7-flow.js";
import { createDraftOrder } from "./m5-flow.js";

const TIMEOUT = 240_000;

describe("m7-refund", () => {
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
    "pending recall refund moves no money; approval nets exactly; unaffected/over-balance refuse",
    async () => {
      const fixture = await buildRecallFixture(ownerAuth, {
        warehouseId: kho01Id,
        customer1Id: kh01Id,
        customer2Id: kh02Id,
        seed: 42,
      });
      const order1Qty = fixture.order1.shippedA.length + fixture.order1.shippedB.length;
      const orderTotal = order1Qty * fixture.unitPrice;

      // The confirm saga already collected order 1 in full:
      // createReservedOrder only returns once the order is
      // `reserved`, which happens after finance.payment.paid settles
      // the whole total in the ledger. A manual collection here
      // would (correctly) be refused 409 OVER_COLLECTION, so assert
      // the saga-collected baseline exactly instead.
      const collected = await pollMoneySummary(
        ownerAuth,
        fixture.order1.orderId,
        (s) => s.totalCollected === orderTotal,
      );
      expect(collected.totalCollected).toBe(orderTotal);
      expect(collected.totalRefunded).toBe(0);
      expect(collected.netCollected).toBe(orderTotal);
      expect(collected.outstandingDebt).toBe(0);
      expect(collected.refundableBalance).toBe(orderTotal);

      // Declare the recall and receive one affected unit back.
      const recall = await declareRecallOk(ownerAuth, fixture.lotA.id);
      await createRecallReturnOk(ownerAuth, idOf(recall), fixture.order1.shippedA[0], kho01Id);

      // Refund for an order with no affected serial is refused.
      const unaffected = await createDraftOrder(
        ownerAuth,
        kh01Id,
        fixture.finishedId,
        1,
        fixture.unitPrice,
      );
      const unaffectedRefund = await createRecallRefund(
        ownerAuth,
        idOf(recall),
        unaffected.orderId,
        fixture.unitPrice,
      );
      expectStatus(unaffectedRefund, 409, "RECALL_ORDER_NOT_AFFECTED");

      // One-unit recall refund: pending, money unchanged.
      const refund = await createRecallRefundOk(
        ownerAuth,
        idOf(recall),
        fixture.order1.orderId,
        fixture.unitPrice,
      );
      expect(statusOf(refund)).toBe("pending");
      const refundId = String(refund.refundId ?? "");
      expect(refundId).not.toBe("");
      const whilePending = await getMoneySummary(ownerAuth, fixture.order1.orderId);
      expect(whilePending.totalCollected).toBe(orderTotal);
      expect(whilePending.totalRefunded).toBe(0);
      expect(whilePending.netCollected).toBe(orderTotal);

      // Approval pays exactly one unit out of the ledger.
      const approved = await refundAction(ownerAuth, refundId, "approve");
      expectStatus(approved, 200);
      const afterRefund = await pollMoneySummary(
        ownerAuth,
        fixture.order1.orderId,
        (s) => s.totalRefunded === fixture.unitPrice,
      );
      expect(afterRefund.totalCollected).toBe(orderTotal);
      expect(afterRefund.netCollected).toBe(orderTotal - fixture.unitPrice);
      expect(afterRefund.refundableBalance).toBe(orderTotal - fixture.unitPrice);

      // Over-collected: a second refund for the full order total
      // exceeds the remaining refundable balance at approval.
      const overRefund = await createRecallRefundOk(
        ownerAuth,
        idOf(recall),
        fixture.order1.orderId,
        orderTotal,
      );
      const overApprove = await refundAction(
        ownerAuth,
        String(overRefund.refundId ?? ""),
        "approve",
      );
      expectStatus(overApprove, 409, "REFUND_EXCEEDS_BALANCE");
      const final = await getMoneySummary(ownerAuth, fixture.order1.orderId);
      expect(final.netCollected).toBe(orderTotal - fixture.unitPrice);
      expect(final.totalRefunded).toBe(fixture.unitPrice);
    },
    TIMEOUT,
  );
});
