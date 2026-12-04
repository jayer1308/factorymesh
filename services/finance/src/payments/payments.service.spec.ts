import { beforeEach, describe, expect, it } from "vitest";
import { PaymentsService } from "./payments.service";
import { createFakeFinanceDb, fakeFinancePool, type FakeFinanceDb } from "../test/fake-db";

const T1 = "10000000-0000-4000-8000-000000000001";
const ORDER_ID = "00000000-0000-4000-8000-000000000001";

describe("PaymentsService", () => {
  let db: FakeFinanceDb;
  let service: PaymentsService;

  beforeEach(() => {
    db = createFakeFinanceDb();
    service = new PaymentsService(fakeFinancePool(db));
  });

  it("creates a simulated payment (paid, SIM- reference) and publishes finance.payment.paid", async () => {
    const payment = await service.createPayment(T1, {
      orderId: ORDER_ID,
      amount: 1250,
      currency: "VND",
    });
    expect(payment.status).toBe("paid");
    expect(payment.adapter).toBe("simulated");
    expect(payment.reference).toMatch(/^SIM-[0-9A-F]{8}$/);
    expect(payment.amount).toBe(1250);
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0]?.["event_type"]).toBe("finance.payment.paid");
    const payload = db.outbox[0]?.["payload"] as { payload: Record<string, unknown> };
    expect(payload.payload["paymentId"]).toBe(payment.id);
    expect(payload.payload["amount"]).toBe(1250);
    const fetched = await service.getPayment(T1, payment.id);
    expect(fetched.id).toBe(payment.id);
  });

  it("rejects a non-positive amount (400 VALIDATION_FAILED)", async () => {
    await expect(
      service.createPayment(T1, { orderId: ORDER_ID, amount: 0, currency: "VND" }),
    ).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
    await expect(
      service.createPayment(T1, { orderId: ORDER_ID, amount: -5, currency: "VND" }),
    ).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" } });
    expect(db.payments).toHaveLength(0);
    expect(db.outbox).toHaveLength(0);
  });

  it("returns 404 for an unknown payment", async () => {
    await expect(
      service.getPayment(T1, "00000000-0000-4000-8000-000000000099"),
    ).rejects.toMatchObject({ response: { code: "NOT_FOUND" } });
  });

  it("processPaymentRequested pays and publishes paid; redelivery is a no-op", async () => {
    const first = await service.processPaymentRequested(T1, {
      tenantId: T1,
      orderId: ORDER_ID,
      amount: 500,
      currency: "VND",
      correlationId: "corr-1",
    });
    expect(first?.status).toBe("paid");
    expect(first?.correlationId).toBe("corr-1");
    const second = await service.processPaymentRequested(T1, {
      tenantId: T1,
      orderId: ORDER_ID,
      amount: 500,
      currency: "VND",
      correlationId: "corr-1",
    });
    expect(second?.id).toBe(first?.id);
    expect(db.payments).toHaveLength(1);
    expect(db.outbox.filter((r) => r["event_type"] === "finance.payment.paid")).toHaveLength(1);
  });

  it("an invalid payment request publishes finance.payment.failed and creates no payment", async () => {
    const result = await service.processPaymentRequested(T1, {
      tenantId: T1,
      orderId: ORDER_ID,
      amount: 0,
      currency: "VND",
      correlationId: "corr-bad",
    });
    expect(result).toBeNull();
    expect(db.payments).toHaveLength(0);
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0]?.["event_type"]).toBe("finance.payment.failed");
    const payload = db.outbox[0]?.["payload"] as { payload: Record<string, unknown> };
    expect(payload.payload["correlationId"]).toBe("corr-bad");
    expect(String(payload.payload["reason"])).toMatch(/invalid payment request/);
  });
});
