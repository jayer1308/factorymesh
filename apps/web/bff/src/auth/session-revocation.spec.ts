import { describe, expect, it, vi } from "vitest";
import {
  createSessionRevocationMiddleware,
  isSessionRevoked,
} from "./session-revocation.js";

const PLATFORM = "http://localhost:3008";
const T1 = "10000000-0000-4000-8000-000000000001";
const LOGIN_AT = "2026-12-04T01:00:00.000Z";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("isSessionRevoked", () => {
  it("returns false when the platform reports no revocation", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse({ revoked: false, revokedAt: null }));
    const result = await isSessionRevoked(PLATFORM, "at-1", T1, LOGIN_AT, fetchFn as never);
    expect(result).toBe(false);
    expect(fetchFn).toHaveBeenCalledWith(
      `${PLATFORM}/api/v1/tenants/${T1}/sessions/me/revoked`,
      expect.objectContaining({ headers: { authorization: "Bearer at-1" } }),
    );
  });

  it("returns true when the revocation is after the login", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ revoked: true, revokedAt: "2026-12-04T01:00:01.000Z" }),
      );
    const result = await isSessionRevoked(PLATFORM, "at-1", T1, LOGIN_AT, fetchFn as never);
    expect(result).toBe(true);
  });

  it("returns false when the revocation predates the login (re-login after a revoke)", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ revoked: true, revokedAt: "2026-12-04T00:59:59.000Z" }),
      );
    const result = await isSessionRevoked(PLATFORM, "at-1", T1, LOGIN_AT, fetchFn as never);
    expect(result).toBe(false);
  });

  it("returns true when the platform refuses the token or the membership (401/403)", async () => {
    for (const status of [401, 403]) {
      const fetchFn = vi.fn().mockResolvedValue(new Response("{}", { status }));
      const result = await isSessionRevoked(PLATFORM, "at-1", T1, LOGIN_AT, fetchFn as never);
      expect(result).toBe(true);
    }
  });

  it("fails open on platform errors, malformed bodies and network failures", async () => {
    const cases: unknown[] = [
      vi.fn().mockResolvedValue(new Response("{}", { status: 500 })),
      vi.fn().mockResolvedValue(jsonResponse({ revoked: "yes" })),
      vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED")),
    ];
    for (const fetchFn of cases) {
      const result = await isSessionRevoked(
        PLATFORM,
        "at-1",
        T1,
        LOGIN_AT,
        fetchFn as never,
      );
      expect(result).toBe(false);
    }
  });
});

describe("createSessionRevocationMiddleware", () => {
  function mockReq(path: string, session: Record<string, unknown> | undefined) {
    const destroy = vi.fn((cb?: () => void) => {
      cb?.();
    });
    return {
      path,
      sessionID: "sess-1",
      session: session === undefined ? undefined : { ...session, destroy },
      destroyMock: destroy,
    };
  }

  function mockRes() {
    return {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    };
  }

  const authedSession = {
    user: { id: "u-sales", email: "sales-t1@demo.local", name: "Sales T1" },
    accessToken: "at-1",
    memberships: [{ tenantId: T1, tenantCode: "APHAT", role: "sales" }],
    selectedTenantId: T1,
    loginAt: LOGIN_AT,
  };

  it("passes through unauthenticated, non-API and login/callback/logout requests", async () => {
    const fetchFn = vi.fn();
    const middleware = createSessionRevocationMiddleware(PLATFORM, fetchFn as never);
    const next = vi.fn();
    // Not an /api path.
    await middleware(
      mockReq("/org", authedSession) as never,
      mockRes() as never,
      next as never,
    );
    // Unauthenticated session.
    await middleware(
      mockReq("/api/auth/me", undefined) as never,
      mockRes() as never,
      next as never,
    );
    // Login path (no session yet).
    await middleware(
      mockReq("/api/auth/login", authedSession) as never,
      mockRes() as never,
      next as never,
    );
    expect(next).toHaveBeenCalledTimes(3);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("passes through when the session has no revocation", async () => {
    const fetchFn = vi.fn().mockResolvedValue(jsonResponse({ revoked: false, revokedAt: null }));
    const middleware = createSessionRevocationMiddleware(PLATFORM, fetchFn as never);
    const next = vi.fn();
    const res = mockRes();
    await middleware(
      mockReq("/api/auth/me", authedSession) as never,
      res as never,
      next as never,
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it("destroys the session and answers 401 when the revocation postdates the login", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(
        jsonResponse({ revoked: true, revokedAt: "2026-12-04T01:00:01.000Z" }),
      );
    const middleware = createSessionRevocationMiddleware(PLATFORM, fetchFn as never);
    const next = vi.fn();
    const req = mockReq("/api/auth/me", authedSession);
    const res = mockRes();
    await middleware(req as never, res as never, next as never);
    expect(next).not.toHaveBeenCalled();
    expect(req.destroyMock).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: "UNAUTHORIZED" }),
    );
  });
});
