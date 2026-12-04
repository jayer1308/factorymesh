import { beforeEach, describe, expect, it, vi } from "vitest";
import { processOrdersEvent, type OrdersEventProcessorDeps } from "./orders-events.consumer";
import { SalesService } from "../sales/sales.service";
import { createFakeDb, fakePool, type FakeDb } from "../test/fake-db";

const T1 = "10000000-0000-4000-8000-000000000001";
const ITEM_A = "00000000-0000-4000-8000-000000000001";

function envelope(eventId: string, payload: Record<string, unknown>, tenantId = T1) {
  return {
    eventId,
    tenantId,
    aggregateId: "00000000-0000-4000-8000-000000000001",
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

describe("processOrdersEvent", () => {
  let db: FakeDb;
  let sales: SalesService;
  let redis: ReturnType<typeof fakeRedis>;
  let deps: OrdersEventProcessorDeps;

  beforeEach(() => {
    db = createFakeDb();
    sales = new SalesService(fakePool(db), async () => ({ ok: true }));
    redis = fakeRedis();
    deps = {
      redis,
      sales,
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    };
  });

  async function confirmedOrder() {
    const order = await sales.createOrder(T1, {
      lines: [{ itemId: ITEM_A, qty: 4, unitPrice: 10 }],
    });
    await sales.confirmOrder(T1, order.id);
    const saga = db.sagas[0];
    return { order, corr: String(saga?.["correlation_id"]) };
  }

  it("processes reservation.failed: demand created, event marked processed", async () => {
    const { order, corr } = await confirmedOrder();
    const result = await processOrdersEvent(
      "inventory.reservation.failed",
      envelope("evt-failed-1", {
        tenantId: T1,
        orderId: order.id,
        correlationId: corr,
        reason: "insufficient stock",
        shortfall: [{ itemId: ITEM_A, requested: 4, available: 1 }],
      }),
      deps,
    );
    expect(result).toBe("processed");
    expect(redis.seen.has("evt-failed-1")).toBe(true);
    expect((await sales.listDemands(T1, order.id)).length).toBe(1);
  });

  it("skips an already-processed event without re-applying it", async () => {
    const { order, corr } = await confirmedOrder();
    const job = envelope("evt-dup-1", {
      tenantId: T1,
      orderId: order.id,
      correlationId: corr,
      reason: "insufficient stock",
      shortfall: [{ itemId: ITEM_A, requested: 4, available: 1 }],
    });
    await processOrdersEvent("inventory.reservation.failed", job, deps);
    const second = await processOrdersEvent("inventory.reservation.failed", job, deps);
    expect(second).toBe("duplicate");
    expect((await sales.listDemands(T1, order.id)).length).toBe(1);
  });

  it("rejects a forged event (payload tenant != envelope tenant) with no state change", async () => {
    const { order, corr } = await confirmedOrder();
    const forged = envelope(
      "evt-forged-1",
      {
        tenantId: "10000000-0000-4000-8000-000000000002",
        orderId: order.id,
        correlationId: corr,
        reason: "insufficient stock",
        shortfall: [{ itemId: ITEM_A, requested: 4, available: 0 }],
      },
      T1,
    );
    await expect(processOrdersEvent("inventory.reservation.failed", forged, deps)).rejects.toThrow(
      /tenant does not match/,
    );
    expect(redis.seen.has("evt-forged-1")).toBe(false);
    expect((await sales.listDemands(T1, order.id)).length).toBe(0);
  });

  it("rejects an unknown event type with no state change", async () => {
    const { order, corr } = await confirmedOrder();
    await expect(
      processOrdersEvent(
        "inventory.stock.exploded",
        envelope("evt-unknown-1", {
          tenantId: T1,
          orderId: order.id,
          correlationId: corr,
        }),
        deps,
      ),
    ).rejects.toThrow(/Unknown event type/);
    expect(redis.seen.has("evt-unknown-1")).toBe(false);
  });

  it("rejects an invalid envelope", async () => {
    await expect(
      processOrdersEvent("inventory.reservation.failed", { nope: true }, deps),
    ).rejects.toThrow(/Invalid event envelope/);
  });

  it("rejects an unsupported eventVersion", async () => {
    const { order, corr } = await confirmedOrder();
    const job = envelope("evt-v2-1", {
      tenantId: T1,
      orderId: order.id,
      correlationId: corr,
      reason: "x",
      shortfall: [],
    });
    job.eventVersion = 99;
    await expect(processOrdersEvent("inventory.reservation.failed", job, deps)).rejects.toThrow(
      /Unsupported eventVersion/,
    );
    expect(redis.seen.has("evt-v2-1")).toBe(false);
  });
});
