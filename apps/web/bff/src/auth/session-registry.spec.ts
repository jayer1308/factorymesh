import { describe, expect, it } from "vitest";
import {
  SessionRegistry,
  userSessionsKey,
  type SessionIndexRedis,
  type SessionStoreLike,
} from "./session-registry.js";

function fakeRedis(): SessionIndexRedis & { sets: Map<string, Set<string>> } {
  const sets = new Map<string, Set<string>>();
  return {
    sets,
    async sAdd(key: string, member: string): Promise<number> {
      const set = sets.get(key) ?? new Set<string>();
      const added = set.has(member) ? 0 : 1;
      set.add(member);
      sets.set(key, set);
      return added;
    },
    async sRem(key: string, member: string): Promise<number> {
      const set = sets.get(key);
      if (!set || !set.delete(member)) {
        return 0;
      }
      return 1;
    },
    async sMembers(key: string): Promise<string[]> {
      return [...(sets.get(key) ?? [])];
    },
    async del(key: string): Promise<number> {
      return sets.delete(key) ? 1 : 0;
    },
  };
}

function fakeStore(destroyed: string[]): SessionStoreLike {
  return {
    destroy(sid: string, callback?: (err?: unknown) => void): void {
      destroyed.push(sid);
      callback?.();
    },
  };
}

describe("SessionRegistry", () => {
  it("tracks login/logout in the per-user Redis SET", async () => {
    const redis = fakeRedis();
    const registry = new SessionRegistry(redis, fakeStore([]));
    await registry.trackLogin("user-1", "sess-a");
    await registry.trackLogin("user-1", "sess-b");
    expect([...(redis.sets.get(userSessionsKey("user-1")) ?? [])].sort()).toEqual([
      "sess-a",
      "sess-b",
    ]);
    await registry.trackLogout("user-1", "sess-a");
    expect([...(redis.sets.get(userSessionsKey("user-1")) ?? [])]).toEqual(["sess-b"]);
  });

  it("revokeUserSessions destroys every session and drops the key", async () => {
    const redis = fakeRedis();
    const destroyed: string[] = [];
    const registry = new SessionRegistry(redis, fakeStore(destroyed));
    await registry.trackLogin("user-1", "sess-a");
    await registry.trackLogin("user-1", "sess-b");
    const result = await registry.revokeUserSessions("user-1");
    expect(result.sort()).toEqual(["sess-a", "sess-b"]);
    expect(destroyed.sort()).toEqual(["sess-a", "sess-b"]);
    expect(redis.sets.has(userSessionsKey("user-1"))).toBe(false);
  });

  it("revoke returns [] for a user with no sessions", async () => {
    const registry = new SessionRegistry(fakeRedis(), fakeStore([]));
    expect(await registry.revokeUserSessions("nobody")).toEqual([]);
  });

  it("is a no-op when Redis is unavailable", async () => {
    const registry = new SessionRegistry(null, null);
    await registry.trackLogin("user-1", "sess-a");
    expect(await registry.revokeUserSessions("user-1")).toEqual([]);
  });
});
