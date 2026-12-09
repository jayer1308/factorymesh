import { describe, expect, it } from "vitest";
import {
  CollectionSchema,
  CreateCollectionSchema,
  CreateRefundSchema,
  MoneySummarySchema,
  SimulatedPaymentWebhookSchema,
} from "./finance.js";

const ORDER_ID = "00000000-0000-4000-8000-000000000001";

describe("finance money contracts (M5)", () => {
  it("accepts a whole-dong deposit collection and rejects non-integer amounts", () => {
    const ok = CreateCollectionSchema.safeParse({
      orderId: ORDER_ID,
      amount: 150_000_000,
      kind: "deposit",
      idempotencyKey: "dep-1",
    });
    expect(ok.success).toBe(true);
    for (const amount of [0, -5, 1.5]) {
      expect(
        CreateCollectionSchema.safeParse({
          orderId: ORDER_ID,
          amount,
          kind: "collection",
          idempotencyKey: "k",
        }).success,
      ).toBe(false);
      expect(
        CreateRefundSchema.safeParse({
          orderId: ORDER_ID,
          amount,
          reason: "return",
          idempotencyKey: "k",
        }).success,
      ).toBe(false);
    }
  });

  it("collection, summary and webhook shapes parse", () => {
    expect(
      CollectionSchema.safeParse({
        id: ORDER_ID,
        tenantId: ORDER_ID,
        orderId: ORDER_ID,
        amount: 10,
        currency: "VND",
        kind: "deposit",
        status: "reconciliation_required",
        providerReference: "SIM-ABC",
        createdAt: "2026-12-09T00:00:00.000Z",
        updatedAt: "2026-12-09T00:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(
      MoneySummarySchema.safeParse({
        orderId: ORDER_ID,
        currency: "VND",
        orderTotal: null,
        totalCollected: 0,
        totalRefunded: 0,
        netCollected: 0,
        outstandingDebt: null,
        refundableBalance: 0,
        entries: [],
      }).success,
    ).toBe(true);
    expect(
      SimulatedPaymentWebhookSchema.safeParse({
        eventId: "evt-1",
        type: "payment.succeeded",
        tenantId: ORDER_ID,
        orderId: ORDER_ID,
        collectionId: ORDER_ID,
        providerReference: "SIM-ABC",
        amount: 10,
        currency: "VND",
        sequence: 1,
      }).success,
    ).toBe(true);
  });
});
