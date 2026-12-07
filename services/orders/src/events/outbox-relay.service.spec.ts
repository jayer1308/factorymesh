import { describe, expect, it, vi } from "vitest";
import { OutboxRelayService } from "./outbox-relay.service";

const mockAdd = vi.fn().mockResolvedValue({ id: "1" });
const mockClose = vi.fn().mockResolvedValue(undefined);
/** Queue names the relay constructed (in creation order). */
const createdQueueNames: string[] = [];

vi.mock("bullmq", () => ({
  Queue: class {
    constructor(name: string) {
      createdQueueNames.push(name);
    }
    on = vi.fn();
    add = mockAdd;
    close = mockClose;
  },
}));

function makePool(rows: Record<string, unknown>[]) {
  const calls: { text: string; params: unknown[] }[] = [];
  const pool = {
    query: vi.fn(async (text: string, params: unknown[] = []) => {
      calls.push({ text, params });
      if (text.includes("FROM outbox")) {
        return { rows };
      }
      return { rows: [] };
    }),
  };
  return { pool, calls };
}

const ENVELOPE = {
  eventId: "evt-1",
  tenantId: "10000000-0000-4000-8000-000000000001",
  aggregateId: "00000000-0000-4000-8000-000000000001",
  aggregateVersion: 1,
  eventVersion: 1,
  occurredAt: "2026-12-04T00:00:00.000Z",
  payload: {
    tenantId: "10000000-0000-4000-8000-000000000001",
    orderId: "00000000-0000-4000-8000-000000000001",
    correlationId: "corr-1",
    lines: [],
    totalAmount: 0,
  },
};

describe("OutboxRelayService.relayOnce (orders)", () => {
  it("uses the outbox event_type column as the BullMQ job name", async () => {
    mockAdd.mockClear();
    const { pool, calls } = makePool([
      { id: "row-1", event_id: "evt-1", event_type: "orders.order.confirmed", payload: ENVELOPE },
    ]);
    const relay = new OutboxRelayService(pool as never);
    const published = await relay.relayOnce();
    expect(published).toBe(1);
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockAdd).toHaveBeenCalledWith("orders.order.confirmed", ENVELOPE, { jobId: "evt-1" });
    expect(calls.some((c) => c.text.includes("SET published_at") && c.params[0] === "row-1")).toBe(
      true,
    );
    await relay.onModuleDestroy();
  });

  it("publishes a finance.payment.requested row under its own type", async () => {
    mockAdd.mockClear();
    const { pool } = makePool([
      {
        id: "row-2",
        event_id: "evt-2",
        event_type: "finance.payment.requested",
        payload: ENVELOPE,
      },
    ]);
    const relay = new OutboxRelayService(pool as never);
    expect(await relay.relayOnce()).toBe(1);
    expect(mockAdd).toHaveBeenCalledWith("finance.payment.requested", ENVELOPE, {
      jobId: "evt-2",
    });
    await relay.onModuleDestroy();
  });

  it("publishes nothing when the outbox is empty", async () => {
    mockAdd.mockClear();
    const { pool } = makePool([]);
    const relay = new OutboxRelayService(pool as never);
    expect(await relay.relayOnce()).toBe(0);
    expect(mockAdd).not.toHaveBeenCalled();
    await relay.onModuleDestroy();
  });

  it("routes orders.order.confirmed to the inventory queue", async () => {
    // Per-service routing (contracts queueForEventType): a shared queue
    // lets an idle worker win the race for every forwarded job and
    // starve the handler (observed 07/12: a saga event bounced 50
    // times and was lost). The confirm event belongs to inventory.
    createdQueueNames.length = 0;
    mockAdd.mockClear();
    const { pool } = makePool([
      { id: "row-1", event_id: "evt-1", event_type: "orders.order.confirmed", payload: ENVELOPE },
    ]);
    const relay = new OutboxRelayService(pool as never);
    expect(await relay.relayOnce()).toBe(1);
    expect(createdQueueNames).toEqual(["factorymesh-inventory-events"]);
    expect(mockAdd).toHaveBeenCalledWith("orders.order.confirmed", ENVELOPE, { jobId: "evt-1" });
    await relay.onModuleDestroy();
  });

  it("routes finance.payment.requested to the finance queue", async () => {
    createdQueueNames.length = 0;
    mockAdd.mockClear();
    const { pool } = makePool([
      {
        id: "row-2",
        event_id: "evt-2",
        event_type: "finance.payment.requested",
        payload: ENVELOPE,
      },
    ]);
    const relay = new OutboxRelayService(pool as never);
    expect(await relay.relayOnce()).toBe(1);
    expect(createdQueueNames).toEqual(["factorymesh-finance-events"]);
    expect(mockAdd).toHaveBeenCalledWith("finance.payment.requested", ENVELOPE, {
      jobId: "evt-2",
    });
    await relay.onModuleDestroy();
  });

  it("routes orders.saga.compensate to the inventory queue", async () => {
    createdQueueNames.length = 0;
    mockAdd.mockClear();
    const { pool } = makePool([
      {
        id: "row-3",
        event_id: "evt-3",
        event_type: "orders.saga.compensate",
        payload: ENVELOPE,
      },
    ]);
    const relay = new OutboxRelayService(pool as never);
    expect(await relay.relayOnce()).toBe(1);
    expect(createdQueueNames).toEqual(["factorymesh-inventory-events"]);
    expect(mockAdd).toHaveBeenCalledWith("orders.saga.compensate", ENVELOPE, {
      jobId: "evt-3",
    });
    await relay.onModuleDestroy();
  });
});
