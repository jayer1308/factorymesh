import { describe, expect, it, vi, type Mock } from "vitest";
import type { ReserveForOrderResult } from "./inventory.service";
import {
  processInventoryEvent,
  type EventProcessorDeps,
  type InventoryEventHandler,
} from "./events-consumer";

const T1 = "10000000-0000-4000-8000-000000000001";
const ITEM = "00000000-0000-4000-8000-000000000101";
const WH = "00000000-0000-4000-8000-000000000201";
const ORDER = "00000000-0000-4000-8000-000000000301";
const LINE = "00000000-0000-4000-8000-000000000401";
const RES = "00000000-0000-4000-8000-000000000501";

function envelope(jobName: string, payload: Record<string, unknown>, eventId = "evt-1") {
  return {
    eventId,
    tenantId: T1,
    aggregateId: ORDER,
    aggregateVersion: 1,
    eventVersion: 1,
    occurredAt: "2026-12-04T09:00:00.000Z",
    payload,
  };
}

function makeDeps(overrides: Partial<EventProcessorDeps> = {}) {
  const processed = new Set<string>();
  const redis = {
    sIsMember: vi.fn(async (_key: string, member: string) => processed.has(member)),
    sAdd: vi.fn(async (_key: string, member: string) => {
      processed.add(member);
      return 1;
    }),
    expire: vi.fn(async () => true),
  };
  const inventory = {
    reserveForOrder: vi.fn() as Mock<InventoryEventHandler["reserveForOrder"]>,
    releaseReservationsForOrder: vi.fn() as Mock<
      InventoryEventHandler["releaseReservationsForOrder"]
    >,
    releaseReservationSilent: vi.fn() as Mock<
      InventoryEventHandler["releaseReservationSilent"]
    >,
    recordInboxEvent: vi.fn() as Mock<InventoryEventHandler["recordInboxEvent"]>,
  };
  inventory.reserveForOrder.mockResolvedValue({
    ok: true,
    reservations: [],
  } as ReserveForOrderResult);
  inventory.releaseReservationsForOrder.mockResolvedValue([RES]);
  inventory.releaseReservationSilent.mockResolvedValue(true);
  inventory.recordInboxEvent.mockResolvedValue(undefined);
  const requeue = vi.fn() as Mock<EventProcessorDeps["requeue"]>;
  requeue.mockResolvedValue(undefined);
  const deps: EventProcessorDeps = {
    redis,
    inventory,
    requeue,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    ...overrides,
  };
  return { deps, redis, inventory, requeue, processed };
}

const CONFIRMED_PAYLOAD = {
  tenantId: T1,
  orderId: ORDER,
  correlationId: "corr-1",
  lines: [{ lineId: LINE, itemId: ITEM, qty: 5, unitPrice: 1000, warehouseId: WH }],
  totalAmount: 5000,
};

describe("processInventoryEvent", () => {
  it("reserves every line on orders.order.confirmed and marks the event processed", async () => {
    const { deps, inventory, processed } = makeDeps();
    const result = await processInventoryEvent(
      "orders.order.confirmed",
      envelope("orders.order.confirmed", CONFIRMED_PAYLOAD),
      deps,
    );
    expect(result).toBe("processed");
    expect(inventory.reserveForOrder).toHaveBeenCalledTimes(1);
    const call = inventory.reserveForOrder.mock.calls[0];
    expect(call[0]).toBe(T1);
    expect(call[1]).toBe(ORDER);
    expect(call[2]).toEqual(CONFIRMED_PAYLOAD.lines);
    expect(call[3]).toBe("corr-1");
    expect(processed.has("evt-1")).toBe(true);
    expect(inventory.recordInboxEvent).toHaveBeenCalledWith(
      "evt-1",
      "orders.order.confirmed",
      ORDER,
    );
  });

  it("skips a duplicate eventId without re-reserving", async () => {
    const { deps, inventory } = makeDeps();
    const job = envelope("orders.order.confirmed", CONFIRMED_PAYLOAD);
    expect(await processInventoryEvent("orders.order.confirmed", job, deps)).toBe("processed");
    expect(await processInventoryEvent("orders.order.confirmed", job, deps)).toBe("duplicate");
    expect(inventory.reserveForOrder).toHaveBeenCalledTimes(1);
  });

  it("throws on a forged event (payload tenant != envelope tenant) with no state change", async () => {
    const { deps, inventory, processed } = makeDeps();
    const forged = envelope("orders.order.confirmed", {
      ...CONFIRMED_PAYLOAD,
      tenantId: "10000000-0000-4000-8000-000000000099",
    });
    await expect(processInventoryEvent("orders.order.confirmed", forged, deps)).rejects.toThrow(
      "tenant",
    );
    expect(inventory.reserveForOrder).not.toHaveBeenCalled();
    expect(processed.has("evt-1")).toBe(false);
  });

  it("throws on an unknown event type and on an unsupported eventVersion", async () => {
    const { deps, inventory } = makeDeps();
    await expect(
      processInventoryEvent(
        "orders.order.cancelled",
        envelope("orders.order.cancelled", { tenantId: T1 }),
        deps,
      ),
    ).rejects.toThrow("Unknown event type");
    expect(inventory.reserveForOrder).not.toHaveBeenCalled();
    const badVersion = {
      ...envelope("orders.order.confirmed", CONFIRMED_PAYLOAD),
      eventVersion: 2,
    };
    await expect(processInventoryEvent("orders.order.confirmed", badVersion, deps)).rejects.toThrow(
      "Unsupported eventVersion",
    );
  });

  it("throws on a malformed envelope", async () => {
    const { deps } = makeDeps();
    await expect(
      processInventoryEvent("orders.order.confirmed", { nope: true }, deps),
    ).rejects.toThrow("Invalid event envelope");
  });

  it("forwards a known event for another service instead of failing it", async () => {
    const { deps, inventory, processed, requeue } = makeDeps();
    const job = envelope("finance.payment.paid", {
      tenantId: T1,
      orderId: ORDER,
      paymentId: "00000000-0000-4000-8000-000000000601",
      amount: 5000,
      correlationId: "corr-1",
    });
    const result = await processInventoryEvent("finance.payment.paid", job, deps);
    expect(result).toBe("forwarded");
    expect(requeue).toHaveBeenCalledTimes(1);
    expect(requeue.mock.calls[0][0]).toBe("finance.payment.paid");
    expect(requeue.mock.calls[0][2]).toBe(1);
    expect(inventory.reserveForOrder).not.toHaveBeenCalled();
    expect(processed.has("evt-1")).toBe(false);
  });

  it("gives up forwarding after the hop cap", async () => {
    const { deps, requeue } = makeDeps();
    const job = {
      ...envelope("finance.payment.paid", { tenantId: T1 }),
      _forwardHops: 50,
    };
    await expect(processInventoryEvent("finance.payment.paid", job, deps)).rejects.toThrow(
      "no handling worker",
    );
    expect(requeue).not.toHaveBeenCalled();
  });

  it("releases named reservations on orders.saga.compensate", async () => {
    const { deps, inventory } = makeDeps();
    const result = await processInventoryEvent(
      "orders.saga.compensate",
      envelope("orders.saga.compensate", {
        tenantId: T1,
        orderId: ORDER,
        correlationId: "corr-1",
        reservationIds: [RES],
        reason: "payment_timeout",
      }),
      deps,
    );
    expect(result).toBe("processed");
    expect(inventory.releaseReservationsForOrder).toHaveBeenCalledWith(
      T1,
      ORDER,
      [RES],
      "corr-1",
      "payment_timeout",
    );
  });

  it("applies an inbound inventory.reservation.released silently (no echo)", async () => {
    const { deps, inventory } = makeDeps();
    const result = await processInventoryEvent(
      "inventory.reservation.released",
      envelope("inventory.reservation.released", {
        tenantId: T1,
        orderId: ORDER,
        reservationId: RES,
        correlationId: "corr-1",
        reason: "saga_compensate",
      }),
      deps,
    );
    expect(result).toBe("processed");
    expect(inventory.releaseReservationSilent).toHaveBeenCalledWith(T1, RES, ORDER);
  });

  it("throws when the released event names a reservation of another order", async () => {
    const { deps, inventory } = makeDeps();
    inventory.releaseReservationSilent = vi.fn(async () => {
      throw new Error("belongs to another order");
    });
    await expect(
      processInventoryEvent(
        "inventory.reservation.released",
        envelope("inventory.reservation.released", {
          tenantId: T1,
          orderId: ORDER,
          reservationId: RES,
          correlationId: "corr-1",
          reason: "saga_compensate",
        }),
        deps,
      ),
    ).rejects.toThrow("another order");
  });
});
