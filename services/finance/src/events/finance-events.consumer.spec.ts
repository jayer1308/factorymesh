import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { processFinanceEvent, type FinanceEventProcessorDeps } from "./finance-events.consumer";
import { PaymentsService } from "../payments/payments.service";
import { createFakeFinanceDb, fakeFinancePool, type FakeFinanceDb } from "../test/fake-db";

const T1 = "10000000-0000-4000-8000-000000000001";
const ORDER_ID = "00000000-0000-4000-8000-000000000001";

function envelope(eventId: string, payload: Record<string, unknown>, tenantId = T1) {
  return {
    eventId,
    tenantId,
    aggregateId: ORDER_ID,
    aggregateVersion: 1,
    eventVersion: 1,
    occurredAt: "2026-12-04T00:00:00.000Z",
    payload,
  };
}

function fakeRedis() {
  const seen = new Set<string>();
  return {
    seen,
    sIsMember: vi.fn(async (_key: string, member: string) => seen.has(member)),
    sAdd: vi.fn(async (_key: string, member: string) => {
      seen.add(member);
      return 1;
    }),
    expire: vi.fn(async () => true),
  };
}

describe("processFinanceEvent", () => {
  let db: FakeFinanceDb;
  let payments: PaymentsService;
  let redis: ReturnType<typeof fakeRedis>;
  let deps: FinanceEventProcessorDeps;

  beforeEach(() => {
    db = createFakeFinanceDb();
    payments = new PaymentsService(fakeFinancePool(db));
    redis = fakeRedis();
    const requeue = vi.fn(async () => undefined);
    deps = {
      redis,
      payments,
      requeue,
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    };
  });

  it("pays a valid finance.payment.requested and marks it processed", async () => {
    const result = await processFinanceEvent(
      "finance.payment.requested",
      envelope("evt-pay-1", {
        tenantId: T1,
        orderId: ORDER_ID,
        amount: 1250,
        currency: "VND",
        correlationId: "corr-1",
      }),
      deps,
    );
    expect(result).toBe("processed");
    expect(redis.seen.has("evt-pay-1")).toBe(true);
    expect(db.payments).toHaveLength(1);
    expect(db.payments[0]?.["status"]).toBe("paid");
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0]?.["event_type"]).toBe("finance.payment.paid");
  });

  it("skips an already-processed event without paying twice", async () => {
    const job = envelope("evt-pay-dup", {
      tenantId: T1,
      orderId: ORDER_ID,
      amount: 100,
      currency: "VND",
      correlationId: "corr-dup",
    });
    await processFinanceEvent("finance.payment.requested", job, deps);
    const second = await processFinanceEvent("finance.payment.requested", job, deps);
    expect(second).toBe("duplicate");
    expect(db.payments).toHaveLength(1);
  });

  it("an invalid request publishes finance.payment.failed (no throw)", async () => {
    const result = await processFinanceEvent(
      "finance.payment.requested",
      envelope("evt-pay-bad", {
        tenantId: T1,
        orderId: ORDER_ID,
        amount: 0,
        currency: "VND",
        correlationId: "corr-bad",
      }),
      deps,
    );
    expect(result).toBe("processed");
    expect(db.payments).toHaveLength(0);
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0]?.["event_type"]).toBe("finance.payment.failed");
  });

  it("rejects a forged event (payload tenant != envelope tenant) with no state change", async () => {
    const forged = envelope(
      "evt-pay-forged",
      {
        tenantId: "10000000-0000-4000-8000-000000000002",
        orderId: ORDER_ID,
        amount: 100,
        currency: "VND",
        correlationId: "corr-forged",
      },
      T1,
    );
    await expect(processFinanceEvent("finance.payment.requested", forged, deps)).rejects.toThrow(
      /tenant does not match/,
    );
    expect(redis.seen.has("evt-pay-forged")).toBe(false);
    expect(db.payments).toHaveLength(0);
  });

  it("rejects an unknown event type with no state change", async () => {
    await expect(
      processFinanceEvent(
        "finance.payment.refunded",
        envelope("evt-pay-unknown", {
          tenantId: T1,
          orderId: ORDER_ID,
          amount: 100,
          currency: "VND",
          correlationId: "corr-x",
        }),
        deps,
      ),
    ).rejects.toThrow(/Unknown event type/);
    expect(db.payments).toHaveLength(0);
  });

  it("forwards a known event for another service instead of failing it", async () => {
    const requeue = vi.fn() as Mock<FinanceEventProcessorDeps["requeue"]>;
    const fwdDeps = { ...deps, requeue };
    const result = await processFinanceEvent(
      "inventory.reservation.created",
      envelope("evt-pay-fwd", {
        tenantId: T1,
        orderId: ORDER_ID,
        reservationId: "00000000-0000-4000-8000-000000000101",
        reservationIds: ["00000000-0000-4000-8000-000000000101"],
        itemId: "00000000-0000-4000-8000-000000000001",
        qty: 2,
        lines: [
          {
            reservationId: "00000000-0000-4000-8000-000000000101",
            lineId: "00000000-0000-4000-8000-000000000002",
            itemId: "00000000-0000-4000-8000-000000000001",
            qty: 2,
          },
        ],
        correlationId: "corr-fwd",
      }),
      fwdDeps,
    );
    expect(result).toBe("forwarded");
    expect(requeue).toHaveBeenCalledTimes(1);
    expect(requeue.mock.calls[0][0]).toBe("inventory.reservation.created");
    expect(db.payments).toHaveLength(0);
  });

  it("gives up forwarding after the hop cap", async () => {
    const requeue = vi.fn() as Mock<FinanceEventProcessorDeps["requeue"]>;
    const fwdDeps = { ...deps, requeue };
    const job = {
      ...envelope("evt-pay-fwd-cap", { tenantId: T1 }),
      _forwardHops: 50,
    };
    await expect(processFinanceEvent("orders.order.confirmed", job, fwdDeps)).rejects.toThrow(
      "no handling worker",
    );
    expect(requeue).not.toHaveBeenCalled();
  });
});
