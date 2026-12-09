// M5 AC-8 — concurrent refunds never exceed the refundable balance
// (GOAL-009).
//
// Collect 3,000,000, then create five 1,000,000 refund requests and
// approve them all in parallel: exactly three succeed, the other
// two are refused 409 REFUND_EXCEEDS_BALANCE, and the ledger ends
// with refunded 3,000,000 / net 0 — total refunded never exceeds
// total collected.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer } from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import { resolveM4Catalog } from "./m4-flow.js";
import {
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

describe("m5-concurrent-refund", () => {
  let ownerAuth: Auth;
  let fm01Id: string;
  let kh01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, kh01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "parallel approvals serialize on the ledger: 3 of 5 succeed, refunded never exceeds collected",
    async () => {
      const { orderId } = await createDraftOrder(ownerAuth, kh01Id, fm01Id, 2, 5_000_000);
      const collection = await createCollectionOk(ownerAuth, {
        orderId,
        amount: 3_000_000,
        kind: "collection",
      });
      expect(statusOf(collection)).toBe("paid");
      await pollMoneySummary(ownerAuth, orderId, (s) => s.totalCollected === 3_000_000);

      const refunds = [];
      for (let i = 0; i < 5; i += 1) {
        const refund = await createRefundOk(ownerAuth, orderId, 1_000_000);
        expect(statusOf(refund)).toBe("pending");
        refunds.push(refund);
      }

      const results = await Promise.all(
        refunds.map((refund) => refundAction(ownerAuth, idOf(refund), "approve")),
      );
      const succeeded = results.filter((r) => [200, 201].includes(r.status));
      const refused = results.filter((r) => r.status === 409);
      expect(succeeded).toHaveLength(3);
      expect(refused).toHaveLength(2);
      for (const res of refused) {
        expect(String((res.body as Record<string, unknown>).code)).toBe("REFUND_EXCEEDS_BALANCE");
      }

      const summary = await pollMoneySummary(
        ownerAuth,
        orderId,
        (s) => s.totalRefunded === 3_000_000,
      );
      expect(summary.totalCollected).toBe(3_000_000);
      expect(summary.totalRefunded).toBe(3_000_000);
      expect(summary.netCollected).toBe(0);
      expect(summary.refundableBalance).toBe(0);
      const final = await getMoneySummary(ownerAuth, orderId);
      expect(final.totalRefunded).toBeLessThanOrEqual(final.totalCollected);
    },
    TIMEOUT,
  );
});
