import { describe, expect, it } from "vitest";
import {
  CreateOrderSchema,
  CreateQuoteSchema,
  isLegalOrderTransition,
  remainingToReserve,
  remainingToShip,
  SalesOrderSchema,
  ShipOrderSchema,
} from "./orders.js";
import { sagaStepTimeoutMs } from "./saga.js";
import { FinancePaymentRequestedPayloadSchema, simulatedReference } from "./finance.js";

describe("order state machine", () => {
  it("allows the happy path draft -> confirmed -> reserved -> partially_shipped -> shipped -> closed", () => {
    const path = [
      "draft",
      "confirmed",
      "reserved",
      "partially_shipped",
      "shipped",
      "closed",
    ] as const;
    for (let i = 0; i < path.length - 1; i += 1) {
      expect(isLegalOrderTransition(path[i], path[i + 1])).toBe(true);
    }
  });

  it("allows cancel from draft / confirmed / reserved / partially_shipped", () => {
    expect(isLegalOrderTransition("draft", "cancelled")).toBe(true);
    expect(isLegalOrderTransition("confirmed", "cancelled")).toBe(true);
    expect(isLegalOrderTransition("reserved", "cancelled")).toBe(true);
    // Cancelling a partially shipped order cancels only the unshipped
    // remainder per line; shipped quantities stay shipped (M2 R-3).
    expect(isLegalOrderTransition("partially_shipped", "cancelled")).toBe(true);
    expect(isLegalOrderTransition("shipped", "cancelled")).toBe(false);
  });

  it("rejects skipping states and transitions out of terminal states", () => {
    expect(isLegalOrderTransition("draft", "reserved")).toBe(false);
    expect(isLegalOrderTransition("draft", "shipped")).toBe(false);
    expect(isLegalOrderTransition("closed", "draft")).toBe(false);
    expect(isLegalOrderTransition("cancelled", "confirmed")).toBe(false);
    expect(isLegalOrderTransition("confirmed", "shipped")).toBe(false);
  });
});

describe("per-line quantity helpers", () => {
  it("remainingToShip is ordered minus shipped minus cancelled", () => {
    expect(remainingToShip({ qtyOrdered: 10, qtyShipped: 3, qtyCancelled: 2 })).toBe(5);
  });

  it("remainingToReserve respects shipped and cancelled", () => {
    expect(
      remainingToReserve({ qtyOrdered: 10, qtyReserved: 4, qtyShipped: 3, qtyCancelled: 1 }),
    ).toBe(2);
  });
});

describe("order schemas", () => {
  it("accepts a valid create-order body", () => {
    const parsed = CreateOrderSchema.safeParse({
      lines: [{ itemId: "00000000-0000-4000-8000-000000000001", qty: 2, unitPrice: 100 }],
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects an order with no lines", () => {
    expect(CreateOrderSchema.safeParse({ lines: [] }).success).toBe(false);
  });

  it("rejects a quote line with zero quantity", () => {
    expect(
      CreateQuoteSchema.safeParse({
        lines: [{ itemId: "00000000-0000-4000-8000-000000000001", qty: 0, unitPrice: 1 }],
      }).success,
    ).toBe(false);
  });

  it("accepts a sales order with shortage and saga status", () => {
    const parsed = SalesOrderSchema.safeParse({
      id: "00000000-0000-4000-8000-000000000001",
      tenantId: "10000000-0000-4000-8000-000000000001",
      code: "SO-1",
      status: "confirmed",
      currency: "VND",
      totalAmount: 100,
      currentRevision: 1,
      shortage: true,
      sagaStatus: "shortage",
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
      lines: [],
    });
    expect(parsed.success).toBe(true);
  });

  it("ship requires a positive quantity", () => {
    expect(
      ShipOrderSchema.safeParse({ lineId: "00000000-0000-4000-8000-000000000001", qty: 0 }).success,
    ).toBe(false);
  });
});

describe("saga timeout", () => {
  it("defaults to 30000ms and honours SAGA_STEP_TIMEOUT_MS", () => {
    expect(sagaStepTimeoutMs({})).toBe(30000);
    expect(sagaStepTimeoutMs({ SAGA_STEP_TIMEOUT_MS: "5000" })).toBe(5000);
    expect(sagaStepTimeoutMs({ SAGA_STEP_TIMEOUT_MS: "nope" })).toBe(30000);
  });
});

describe("finance contracts", () => {
  it("builds a SIM- reference", () => {
    expect(simulatedReference("9f2c41a8-1111-2222-3333-444455556666")).toBe("SIM-9F2C41A8");
  });

  it("rejects a payment request with a non-positive amount", () => {
    expect(
      FinancePaymentRequestedPayloadSchema.safeParse({
        tenantId: "10000000-0000-4000-8000-000000000001",
        orderId: "00000000-0000-4000-8000-000000000001",
        amount: 0,
        currency: "VND",
        correlationId: "corr-1",
      }).success,
    ).toBe(false);
  });
});
