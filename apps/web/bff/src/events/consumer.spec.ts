import { describe, expect, it, vi, type Mock } from "vitest";
import {
  EVENTS_QUEUE,
  PROCESSED_EVENTS_KEY,
  PROCESSED_EVENTS_TTL_SECONDS,
  SHARED_EVENTS_QUEUE,
  processFactoryMeshEvent,
  type ConsumerRedis,
  type EventProcessorDeps,
} from "./consumer.js";

const T1 = "10000000-0000-4000-8000-000000000001";
const T2 = "10000000-0000-4000-8000-000000000002";
const USER = "00000000-0000-4000-8000-000000000003";

function fakeRedis(): ConsumerRedis & { processed: Set<string>; expires: Map<string, number> } {
  const processed = new Set<string>();
  const expires = new Map<string, number>();
  return {
    processed,
    expires,
    async sIsMember(key: string, member: string): Promise<boolean> {
      return key === PROCESSED_EVENTS_KEY && processed.has(member);
    },
    async sAdd(key: string, member: string): Promise<number> {
      if (key !== PROCESSED_EVENTS_KEY || processed.has(member)) {
        return 0;
      }
      processed.add(member);
      return 1;
    },
    async expire(key: string, seconds: number): Promise<boolean> {
      expires.set(key, seconds);
      return true;
    },
  };
}

function envelope(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    eventId: "evt-1",
    tenantId: T1,
    aggregateId: USER,
    aggregateVersion: 1,
    eventVersion: 1,
    occurredAt: "2026-12-04T00:00:00.000Z",
    payload: { tenantId: T1, userId: USER, revokedBy: "admin", reason: "test" },
    ...overrides,
  };
}

describe("processFactoryMeshEvent", () => {
  it("listens on the dedicated BFF queue and forwards to the shared queue", () => {
    // The BFF must not compete on the shared queue (see BFF_EVENTS_QUEUE
    // in contracts): an idle worker there wins the race for every
    // forwarded job and starves the handling worker (observed 07/12:
    // a saga event bounced 50 times and was lost).
    expect(EVENTS_QUEUE).toBe("factorymesh-bff-events");
    expect(SHARED_EVENTS_QUEUE).toBe("factorymesh-events");
  });

  it("revokes the user and marks the event processed (24h TTL)", async () => {
    const redis = fakeRedis();
    const revokeUserSessions = vi.fn().mockResolvedValue(["sess-a"]);
    const result = await processFactoryMeshEvent("platform.member.revoked", envelope(), {
      redis,
      revokeUserSessions,
    });
    expect(result).toBe("processed");
    expect(revokeUserSessions).toHaveBeenCalledWith(USER);
    expect(redis.processed.has("evt-1")).toBe(true);
    expect(redis.expires.get(PROCESSED_EVENTS_KEY)).toBe(PROCESSED_EVENTS_TTL_SECONDS);
  });

  it("dedups: a second delivery is skipped and revoke runs once", async () => {
    const redis = fakeRedis();
    const revokeUserSessions = vi.fn().mockResolvedValue(["sess-a"]);
    const deps = { redis, revokeUserSessions };
    expect(await processFactoryMeshEvent("platform.member.revoked", envelope(), deps)).toBe(
      "processed",
    );
    expect(await processFactoryMeshEvent("platform.member.revoked", envelope(), deps)).toBe(
      "duplicate",
    );
    expect(revokeUserSessions).toHaveBeenCalledTimes(1);
  });

  it("rejects a forged event (payload tenant != envelope tenant) with NO state change", async () => {
    const redis = fakeRedis();
    const revokeUserSessions = vi.fn().mockResolvedValue([]);
    const forged = envelope({ tenantId: T1, payload: { tenantId: T2, userId: USER } });
    await expect(
      processFactoryMeshEvent("platform.member.revoked", forged, { redis, revokeUserSessions }),
    ).rejects.toThrow(/does not match/);
    expect(revokeUserSessions).not.toHaveBeenCalled();
    expect(redis.processed.has("evt-1")).toBe(false);
  });

  it("rejects an event with no payload tenant and no userId with NO state change", async () => {
    const redis = fakeRedis();
    const revokeUserSessions = vi.fn().mockResolvedValue([]);
    await expect(
      processFactoryMeshEvent("platform.member.revoked", envelope({ payload: { userId: USER } }), {
        redis,
        revokeUserSessions,
      }),
    ).rejects.toThrow();
    expect(revokeUserSessions).not.toHaveBeenCalled();
    expect(redis.processed.has("evt-1")).toBe(false);
  });

  it("rejects an unsupported eventVersion with NO state change", async () => {
    const redis = fakeRedis();
    const revokeUserSessions = vi.fn().mockResolvedValue([]);
    await expect(
      processFactoryMeshEvent("platform.member.revoked", envelope({ eventVersion: 2 }), {
        redis,
        revokeUserSessions,
      }),
    ).rejects.toThrow(/Unsupported eventVersion/);
    expect(revokeUserSessions).not.toHaveBeenCalled();
    expect(redis.processed.has("evt-1")).toBe(false);
  });

  it("rejects an unknown event type with NO state change", async () => {
    const redis = fakeRedis();
    const revokeUserSessions = vi.fn().mockResolvedValue([]);
    await expect(
      processFactoryMeshEvent("platform.order.created", envelope(), { redis, revokeUserSessions }),
    ).rejects.toThrow(/Unknown event type/);
    expect(revokeUserSessions).not.toHaveBeenCalled();
    expect(redis.processed.has("evt-1")).toBe(false);
  });

  it("rejects a malformed envelope with NO state change", async () => {
    const redis = fakeRedis();
    const revokeUserSessions = vi.fn().mockResolvedValue([]);
    await expect(
      processFactoryMeshEvent(
        "platform.member.revoked",
        { eventId: "x" },
        {
          redis,
          revokeUserSessions,
        },
      ),
    ).rejects.toThrow(/Invalid event envelope/);
    expect(revokeUserSessions).not.toHaveBeenCalled();
  });

  it("role_changed is processed without revoking sessions", async () => {
    const redis = fakeRedis();
    const revokeUserSessions = vi.fn().mockResolvedValue([]);
    const result = await processFactoryMeshEvent(
      "platform.member.role_changed",
      envelope({ payload: { tenantId: T1, userId: USER, role: "sales" } }),
      { redis, revokeUserSessions },
    );
    expect(result).toBe("processed");
    expect(revokeUserSessions).not.toHaveBeenCalled();
    expect(redis.processed.has("evt-1")).toBe(true);
  });

  it("forwards an M2 saga event for another service instead of failing it", async () => {
    const redis = fakeRedis();
    const revokeUserSessions = vi.fn().mockResolvedValue([]);
    const requeue = vi.fn() as Mock<NonNullable<EventProcessorDeps["requeue"]>>;
    const result = await processFactoryMeshEvent(
      "inventory.reservation.created",
      envelope({
        payload: {
          tenantId: T1,
          orderId: "00000000-0000-4000-8000-000000000001",
          reservationId: "00000000-0000-4000-8000-000000000101",
          reservationIds: ["00000000-0000-4000-8000-000000000101"],
          itemId: "00000000-0000-4000-8000-000000000002",
          qty: 2,
          lines: [],
          correlationId: "corr-1",
        },
      }),
      { redis, revokeUserSessions, requeue },
    );
    expect(result).toBe("forwarded");
    expect(requeue).toHaveBeenCalledTimes(1);
    expect(requeue.mock.calls[0][0]).toBe("inventory.reservation.created");
    expect(revokeUserSessions).not.toHaveBeenCalled();
    expect(redis.processed.has("evt-1")).toBe(false);
  });
});
