import { describe, expect, it } from "vitest";
import {
  CollectionSchema,
  CreateCollectionSchema,
  CreatePaymentSchema,
  CreateRefundSchema,
  MONEY_CURRENCY,
  MoneyLedgerEntrySchema,
  MoneySummarySchema,
  PaymentSchema,
  RefundSchema,
} from "./finance.js";

/**
 * Intervention 4 contract compatibility: money currency is explicit
 * VND. Old-shape requests (no currency) parse with VND defaulted,
 * new-shape responses always carry it, non-VND is refused.
 */

const ORDER_ID = "11111111-1111-4111-8111-111111111111";
const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const ID = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-12-09T00:00:00.000Z";

describe("currency contract compatibility (intervention 4)", () => {
  it("old-shape collection request parses with VND defaulted", () => {
    const parsed = CreateCollectionSchema.parse({
      orderId: ORDER_ID,
      amount: 150_000_000,
      kind: "deposit",
      idempotencyKey: "k1",
    });
    expect(parsed.currency).toBe(MONEY_CURRENCY);
  });

  it("old-shape refund request parses with VND defaulted", () => {
    const parsed = CreateRefundSchema.parse({
      orderId: ORDER_ID,
      amount: 10_000_000,
      reason: "recall",
      idempotencyKey: "k2",
    });
    expect(parsed.currency).toBe("VND");
  });

  it("old-shape payment request parses with VND defaulted", () => {
    const parsed = CreatePaymentSchema.parse({ orderId: ORDER_ID, amount: 500_000 });
    expect(parsed.currency).toBe("VND");
  });

  it("explicit VND is accepted on every money request", () => {
    expect(
      CreateCollectionSchema.parse({
        orderId: ORDER_ID,
        amount: 1,
        currency: "VND",
        kind: "collection",
        idempotencyKey: "k3",
      }).currency,
    ).toBe("VND");
    expect(
      CreateRefundSchema.parse({
        orderId: ORDER_ID,
        amount: 1,
        currency: "VND",
        reason: "r",
        idempotencyKey: "k4",
      }).currency,
    ).toBe("VND");
  });

  it("non-VND currency is refused on every money request", () => {
    expect(() =>
      CreateCollectionSchema.parse({
        orderId: ORDER_ID,
        amount: 1,
        currency: "USD",
        kind: "collection",
        idempotencyKey: "k5",
      }),
    ).toThrow();
    expect(() =>
      CreateRefundSchema.parse({
        orderId: ORDER_ID,
        amount: 1,
        currency: "EUR",
        reason: "r",
        idempotencyKey: "k6",
      }),
    ).toThrow();
    expect(() =>
      CreatePaymentSchema.parse({ orderId: ORDER_ID, amount: 1, currency: "JPY" }),
    ).toThrow();
  });

  it("money responses carry explicit VND and refuse anything else", () => {
    const collection = {
      id: ID,
      tenantId: TENANT_ID,
      orderId: ORDER_ID,
      amount: 150_000_000,
      currency: "VND",
      kind: "deposit",
      status: "paid",
      providerReference: "SIM-ABC",
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(CollectionSchema.parse(collection).currency).toBe("VND");
    expect(() => CollectionSchema.parse({ ...collection, currency: "USD" })).toThrow();
    expect(() => CollectionSchema.parse({ ...collection, currency: undefined })).toThrow();

    const summary = MoneySummarySchema.parse({
      orderId: ORDER_ID,
      currency: "VND",
      orderTotal: 500_000_000,
      totalCollected: 500_000_000,
      totalRefunded: 10_000_000,
      netCollected: 490_000_000,
      outstandingDebt: 0,
      refundableBalance: 490_000_000,
      entries: [
        {
          id: ID,
          kind: "deposit",
          amount: 150_000_000,
          currency: "VND",
          reference: "SIM-ABC",
          createdAt: NOW,
        },
      ],
    });
    expect(summary.currency).toBe("VND");
    expect(summary.entries[0]?.currency).toBe("VND");

    expect(
      MoneyLedgerEntrySchema.parse({
        id: ID,
        kind: "refund",
        amount: -10_000_000,
        currency: "VND",
        reference: "RF-1",
        createdAt: NOW,
      }).currency,
    ).toBe("VND");

    expect(
      RefundSchema.parse({
        id: ID,
        tenantId: TENANT_ID,
        orderId: ORDER_ID,
        amount: 10_000_000,
        currency: "VND",
        reason: "recall",
        status: "approved",
        createdAt: NOW,
        updatedAt: NOW,
      }).currency,
    ).toBe("VND");

    expect(
      PaymentSchema.parse({
        id: ID,
        tenantId: TENANT_ID,
        orderId: ORDER_ID,
        amount: 500_000,
        currency: "VND",
        status: "paid",
        adapter: "simulated",
        reference: "SIM-ABC",
        createdAt: NOW,
      }).currency,
    ).toBe("VND");
  });
});
