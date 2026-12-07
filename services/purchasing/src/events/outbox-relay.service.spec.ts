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

describe("OutboxRelayService.relayOnce (purchasing)", () => {
  it("uses the outbox event_type column as the BullMQ job name", async () => {
    mockAdd.mockClear();
    const { pool, calls } = makePool([
      {
        id: "row-1",
        event_id: "evt-1",
        event_type: "purchasing.receipt.created",
        payload: ENVELOPE,
      },
    ]);
    const relay = new OutboxRelayService(pool as never);
    const published = await relay.relayOnce();
    expect(published).toBe(1);
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockAdd).toHaveBeenCalledWith("purchasing.receipt.created", ENVELOPE, {
      jobId: "evt-1",
    });
    expect(calls.some((c) => c.text.includes("SET published_at") && c.params[0] === "row-1")).toBe(
      true,
    );
    await relay.onModuleDestroy();
  });

  it("publishes a purchasing.receipt.qc_passed row under its own type", async () => {
    mockAdd.mockClear();
    const { pool } = makePool([
      {
        id: "row-2",
        event_id: "evt-2",
        event_type: "purchasing.receipt.qc_passed",
        payload: ENVELOPE,
      },
    ]);
    const relay = new OutboxRelayService(pool as never);
    expect(await relay.relayOnce()).toBe(1);
    expect(mockAdd).toHaveBeenCalledWith("purchasing.receipt.qc_passed", ENVELOPE, {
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

  it("routes purchasing receipt events to the shared queue (no handler yet)", async () => {
    // Purchasing receipt events have no consumer yet (the platform
    // consumer for them is future work), so queueForEventType falls
    // back to the shared queue — they sit unconsumed there rather
    // than being silently dropped. The outbox row is still stamped
    // published (the audit trail lives in the outbox table).
    createdQueueNames.length = 0;
    mockAdd.mockClear();
    const { pool } = makePool([
      {
        id: "row-2",
        event_id: "evt-2",
        event_type: "purchasing.receipt.qc_passed",
        payload: ENVELOPE,
      },
    ]);
    const relay = new OutboxRelayService(pool as never);
    expect(await relay.relayOnce()).toBe(1);
    expect(createdQueueNames).toEqual(["factorymesh-events"]);
    expect(mockAdd).toHaveBeenCalledWith("purchasing.receipt.qc_passed", ENVELOPE, {
      jobId: "evt-2",
    });
    await relay.onModuleDestroy();
  });
});
