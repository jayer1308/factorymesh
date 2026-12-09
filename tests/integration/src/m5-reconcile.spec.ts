// M5 AC-7 — simulator-timeout-after-accept reconciles before any
// replacement charge (GOAL-009).
//
// A collection simulated as timeout_after_accept answers 504
// PROVIDER_TIMEOUT with the collection id and provider reference,
// and the ledger does not move yet. Retrying with the same
// idempotency key reconciles the accepted charge to paid and the
// ledger gains the amount exactly once; a third retry still counts
// it once — the customer is never charged twice.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus } from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import { resolveM4Catalog } from "./m4-flow.js";
import {
  createCollection,
  createDraftOrder,
  getMoneySummary,
  pollMoneySummary,
  statusOf,
} from "./m5-flow.js";

const TIMEOUT = 120_000;

describe("m5-reconcile", () => {
  let ownerAuth: Auth;
  let fm01Id: string;
  let kh01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, kh01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "timeout after accept reconciles on retry and charges exactly once",
    async () => {
      const { orderId } = await createDraftOrder(ownerAuth, kh01Id, fm01Id, 2, 5_000_000);
      const idempotencyKey = randomUUID();
      const amount = 3_000_000;

      const timedOut = await createCollection(ownerAuth, {
        orderId,
        amount,
        kind: "deposit",
        idempotencyKey,
        simulate: "timeout_after_accept",
      });
      expectStatus(timedOut, 504, "PROVIDER_TIMEOUT");
      const timeoutBody = timedOut.body as Record<string, unknown>;
      expect(String(timeoutBody.collectionId ?? "")).not.toBe("");
      expect(String(timeoutBody.providerReference ?? "")).not.toBe("");

      // Not yet reconciled: the summary is unchanged.
      const before = await getMoneySummary(ownerAuth, orderId);
      expect(before.totalCollected).toBe(0);
      expect(before.netCollected).toBe(0);

      // Retry with the same key reconciles to paid, ledger once.
      const retry = await createCollection(ownerAuth, {
        orderId,
        amount,
        kind: "deposit",
        idempotencyKey,
      });
      expectStatus(retry, 201);
      const reconciled = retry.body as Record<string, unknown>;
      expect(statusOf(reconciled)).toBe("paid");
      expect(String(reconciled.providerReference ?? "")).toBe(
        String(timeoutBody.providerReference),
      );

      const settled = await pollMoneySummary(
        ownerAuth,
        orderId,
        (s) => s.totalCollected === amount,
      );
      expect(settled.netCollected).toBe(amount);
      expect(settled.outstandingDebt).toBe(10_000_000 - amount);

      // A third retry with the same key still counts exactly once.
      const third = await createCollection(ownerAuth, {
        orderId,
        amount,
        kind: "deposit",
        idempotencyKey,
      });
      expect([200, 201]).toContain(third.status);
      expect(statusOf(third.body as Record<string, unknown>)).toBe("paid");
      const final = await getMoneySummary(ownerAuth, orderId);
      expect(final.totalCollected).toBe(amount);
      expect(final.netCollected).toBe(amount);
    },
    TIMEOUT,
  );
});
