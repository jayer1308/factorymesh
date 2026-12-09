// M5 AC-6 — webhook integrity and anti-replay (GOAL-009).
//
// A webhook_pending collection of 2,000,000 moves no money until the
// signed payment.succeeded webhook arrives: it is processed and the
// ledger gains exactly 2,000,000 once. Replaying the same eventId
// is a duplicate that changes nothing; a forged signature is 401; a
// correctly signed but amount-mismatched webhook is 400; and an
// out-of-order payment.failed after the payment succeeded is
// ignored with the ledger unchanged.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus, T1 } from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import { resolveM4Catalog } from "./m4-flow.js";
import {
  createCollectionOk,
  createDraftOrder,
  getMoneySummary,
  idOf,
  pollMoneySummary,
  postWebhook,
  signWebhook,
  statusOf,
  type WebhookBody,
} from "./m5-flow.js";

const TIMEOUT = 120_000;

describe("m5-webhook", () => {
  let ownerAuth: Auth;
  let fm01Id: string;
  let kh01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, kh01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "signed webhook settles once; duplicate, forged, mismatched and out-of-order never double-count",
    async () => {
      const { orderId } = await createDraftOrder(ownerAuth, kh01Id, fm01Id, 2, 5_000_000);

      const collection = await createCollectionOk(ownerAuth, {
        orderId,
        amount: 2_000_000,
        kind: "collection",
        simulate: "webhook_pending",
      });
      expect(statusOf(collection)).toBe("pending");
      const providerReference = String(collection.providerReference ?? "");
      expect(providerReference).not.toBe("");

      // Pending: the money summary is unchanged.
      const before = await getMoneySummary(ownerAuth, orderId);
      expect(before.totalCollected).toBe(0);
      expect(before.netCollected).toBe(0);

      const succeeded: WebhookBody = {
        eventId: `evt-${randomUUID()}`,
        type: "payment.succeeded",
        tenantId: T1,
        orderId,
        collectionId: idOf(collection),
        providerReference,
        amount: 2_000_000,
        currency: "VND",
        sequence: 2,
      };

      // Correctly signed: processed, collected +2,000,000 exactly once.
      const processed = await postWebhook(succeeded);
      expectStatus(processed, 200);
      expect(String((processed.body as Record<string, unknown>).status)).toBe("processed");
      const settled = await pollMoneySummary(
        ownerAuth,
        orderId,
        (s) => s.totalCollected === 2_000_000,
      );
      expect(settled.netCollected).toBe(2_000_000);
      expect(settled.outstandingDebt).toBe(8_000_000);

      // Duplicate delivery of the same eventId: acknowledged, no
      // double-count.
      const duplicate = await postWebhook(succeeded);
      expectStatus(duplicate, 200);
      expect(String((duplicate.body as Record<string, unknown>).status)).toBe("duplicate");
      let summary = await getMoneySummary(ownerAuth, orderId);
      expect(summary.totalCollected).toBe(2_000_000);
      expect(summary.netCollected).toBe(2_000_000);

      // Forged signature: refused 401, ledger untouched.
      const forgedBody: WebhookBody = { ...succeeded, eventId: `evt-${randomUUID()}` };
      const forged = await postWebhook(forgedBody, signWebhook(forgedBody, "wrong-secret"));
      expectStatus(forged, 401);
      summary = await getMoneySummary(ownerAuth, orderId);
      expect(summary.totalCollected).toBe(2_000_000);

      // Correctly signed but amount-mismatched: refused 400.
      const mismatched: WebhookBody = {
        ...succeeded,
        eventId: `evt-${randomUUID()}`,
        amount: 1_000_000,
      };
      const mismatch = await postWebhook(mismatched);
      expectStatus(mismatch, 400);
      summary = await getMoneySummary(ownerAuth, orderId);
      expect(summary.totalCollected).toBe(2_000_000);
      expect(summary.netCollected).toBe(2_000_000);

      // Out-of-order payment.failed (earlier sequence) after the
      // payment succeeded: ignored, ledger unchanged.
      const failedLate: WebhookBody = {
        ...succeeded,
        eventId: `evt-${randomUUID()}`,
        type: "payment.failed",
        sequence: 1,
      };
      const ignored = await postWebhook(failedLate);
      expectStatus(ignored, 200);
      expect(String((ignored.body as Record<string, unknown>).status)).toBe("ignored");
      summary = await getMoneySummary(ownerAuth, orderId);
      expect(summary.totalCollected).toBe(2_000_000);
      expect(summary.totalRefunded).toBe(0);
      expect(summary.netCollected).toBe(2_000_000);
    },
    TIMEOUT,
  );
});
