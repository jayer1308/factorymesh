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

/** Minimal pool stub: answers the relay's SELECT, records the UPDATEs. */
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
  aggregateId: "00000000-0000-4000-8000-000000000301",
  aggregateVersion: 1,
  eventVersion: 1,
  occurredAt: "2026-12-03T12:00:00.000Z",
  payload: {
    tenantId: "10000000-0000-4000-8000-000000000001",
    orderId: "00000000-0000-4000-8000-000000000301",
    reservationId: "00000000-0000-4000-8000-000000000501",
    correlationId: "corr-1",
  },
};

describe("OutboxRelayService.relayOnce (inventory)", () => {
  it("uses the outbox event_type column as the BullMQ job name", async () => {
    // The envelope payload carries NO eventType field — the type lives
    // in the event_type column (M1 relay bug: reading it from the
    // payload queued every event as a wrong fallback name).
    mockAdd.mockClear();
    const { pool, calls } = makePool([
      {
        id: "row-1",
        event_id: "evt-1",
        event_type: "inventory.reservation.created",
        payload: ENVELOPE,
      },
    ]);
    const relay = new OutboxRelayService(pool as never);
    const published = await relay.relayOnce();
    expect(published).toBe(1);
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockAdd).toHaveBeenCalledWith("inventory.reservation.created", ENVELOPE, {
      jobId: "evt-1",
    });
    expect(calls.some((c) => c.text.includes("SET published_at") && c.params[0] === "row-1")).toBe(
      true,
    );
    await relay.onModuleDestroy();
  });

  it("stamps a row published when the job already exists (relay crashed mid-tick)", async () => {
    mockAdd.mockClear();
    mockAdd.mockRejectedValueOnce(new Error("Job with id evt-2 already exists"));
    const { pool, calls } = makePool([
      {
        id: "row-2",
        event_id: "evt-2",
        event_type: "inventory.reservation.failed",
        payload: ENVELOPE,
      },
    ]);
    const relay = new OutboxRelayService(pool as never);
    expect(await relay.relayOnce()).toBe(1);
    expect(calls.some((c) => c.text.includes("SET published_at") && c.params[0] === "row-2")).toBe(
      true,
    );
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

  it("routes inventory.reservation.created to the orders queue", async () => {
    // Per-service routing (contracts queueForEventType): a shared queue
    // lets an idle worker win the race for every forwarded job and
    // starve the handler (observed 07/12: a saga event bounced 50
    // times and was lost). Reservation events belong to orders.
    createdQueueNames.length = 0;
    mockAdd.mockClear();
    const { pool } = makePool([
      {
        id: "row-1",
        event_id: "evt-1",
        event_type: "inventory.reservation.created",
        payload: ENVELOPE,
      },
    ]);
    const relay = new OutboxRelayService(pool as never);
    expect(await relay.relayOnce()).toBe(1);
    expect(createdQueueNames).toEqual(["factorymesh-orders-events"]);
    expect(mockAdd).toHaveBeenCalledWith("inventory.reservation.created", ENVELOPE, {
      jobId: "evt-1",
    });
    await relay.onModuleDestroy();
  });

  it("routes inventory.stock.shipped to the orders queue", async () => {
    createdQueueNames.length = 0;
    mockAdd.mockClear();
    const { pool } = makePool([
      {
        id: "row-2",
        event_id: "evt-2",
        event_type: "inventory.stock.shipped",
        payload: ENVELOPE,
      },
    ]);
    const relay = new OutboxRelayService(pool as never);
    expect(await relay.relayOnce()).toBe(1);
    expect(createdQueueNames).toEqual(["factorymesh-orders-events"]);
    expect(mockAdd).toHaveBeenCalledWith("inventory.stock.shipped", ENVELOPE, {
      jobId: "evt-2",
    });
    await relay.onModuleDestroy();
  });
});
