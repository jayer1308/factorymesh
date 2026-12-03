import { describe, expect, it, vi } from "vitest";
import { OutboxRelayService } from "./outbox-relay.service.js";

const mockAdd = vi.fn().mockResolvedValue({ id: "1" });
const mockClose = vi.fn().mockResolvedValue(undefined);

vi.mock("bullmq", () => ({
  Queue: class {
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
  aggregateId: "00000000-0000-4000-8000-000000000002",
  aggregateVersion: 1,
  eventVersion: 1,
  occurredAt: "2026-12-03T12:00:00.000Z",
  payload: {
    tenantId: "10000000-0000-4000-8000-000000000001",
    userId: "00000000-0000-4000-8000-000000000002",
    revokedBy: "00000000-0000-4000-8000-000000000001",
    reason: null,
    occurredAt: "2026-12-03T12:00:00.000Z",
  },
};

describe("OutboxRelayService.relayOnce", () => {
  it("uses the outbox event_type column as the BullMQ job name", async () => {
    // The envelope payload carries NO eventType field (see
    // platform.service memberEventEnvelope) — the type lives in the
    // event_type column. Before the fix the relay read it from the
    // payload and every real event was queued as "platform.event",
    // which the BFF consumer rejects as an unknown type.
    mockAdd.mockClear();
    const { pool, calls } = makePool([
      { id: "row-1", event_id: "evt-1", event_type: "platform.member.revoked", payload: ENVELOPE },
    ]);
    const relay = new OutboxRelayService(pool as never);
    const published = await relay.relayOnce();
    expect(published).toBe(1);
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockAdd).toHaveBeenCalledWith("platform.member.revoked", ENVELOPE, { jobId: "evt-1" });
    expect(calls.some((c) => c.text.includes("SET published_at") && c.params[0] === "row-1")).toBe(
      true,
    );
    await relay.onModuleDestroy();
  });

  it("falls back to the payload eventType when the column is empty", async () => {
    mockAdd.mockClear();
    const payload = { ...ENVELOPE, eventType: "platform.member.role_changed" };
    const { pool } = makePool([
      { id: "row-2", event_id: "evt-2", event_type: "", payload },
    ]);
    const relay = new OutboxRelayService(pool as never);
    const published = await relay.relayOnce();
    expect(published).toBe(1);
    expect(mockAdd).toHaveBeenCalledWith("platform.member.role_changed", payload, {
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
});
