import { describe, expect, it } from "vitest";
import {
  authHeaders,
  DEMO_USERS,
  isoNow,
  keycloakTokenUrl,
  login,
  stubHealthServer,
  uniqueId,
  waitFor,
} from "./index.js";

describe("test-support", () => {
  it("waitFor resolves when the condition becomes true", async () => {
    let calls = 0;
    await waitFor(
      () => {
        calls += 1;
        return calls >= 3;
      },
      { timeoutMs: 1000, intervalMs: 5 },
    );
    expect(calls).toBe(3);
  });

  it("waitFor rejects on timeout", async () => {
    await expect(waitFor(() => false, { timeoutMs: 50, intervalMs: 5 })).rejects.toThrow(
      /timed out/,
    );
  });

  it("uniqueId returns distinct ids with the given prefix", () => {
    const a = uniqueId("tenant");
    const b = uniqueId("tenant");
    expect(a).not.toBe(b);
    expect(a.startsWith("tenant-")).toBe(true);
    expect(uniqueId().startsWith("id-")).toBe(true);
  });

  it("isoNow returns a parseable ISO timestamp", () => {
    expect(Number.isNaN(Date.parse(isoNow()))).toBe(false);
  });

  it("stubHealthServer answers /health", async () => {
    const stub = await stubHealthServer(0, "orders");
    try {
      const res = await fetch(`${stub.url}/health`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        service: "orders",
        status: "ok",
        version: "0.1.0",
      });
      const missing = await fetch(`${stub.url}/nope`);
      expect(missing.status).toBe(404);
    } finally {
      await stub.close();
    }
  });
});

describe("keycloak auth helper", () => {
  it("demo users carry the fixed contract ids and emails", () => {
    expect(DEMO_USERS.admin.keycloakUserId).toBe("00000000-0000-4000-8000-000000000001");
    expect(DEMO_USERS.admin.email).toBe("admin@factorymesh.local");
    expect(DEMO_USERS.ownerT1.email).toBe("owner-t1@demo.local");
    expect(DEMO_USERS.invited.keycloakUserId).toBe("00000000-0000-4000-8000-000000000007");
    expect(Object.keys(DEMO_USERS)).toHaveLength(7);
  });

  it("token URL points at the factorymesh realm", () => {
    expect(keycloakTokenUrl("http://localhost:8080")).toBe(
      "http://localhost:8080/realms/factorymesh/protocol/openid-connect/token",
    );
  });

  it("authHeaders builds a Bearer header", () => {
    expect(authHeaders("tok-123")).toEqual({ Authorization: "Bearer tok-123" });
  });

  it("login rejects when Keycloak is unreachable", async () => {
    await expect(
      login("owner-t1@demo.local", "demo-owner-2026", "http://127.0.0.1:1"),
    ).rejects.toThrow();
  });
});
