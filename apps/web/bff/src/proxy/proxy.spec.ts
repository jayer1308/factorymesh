import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  checkTenantAccess,
  createProxyMiddleware,
  extractPathTenantId,
  resolveProxyTarget,
} from "./proxy.js";
import { isCsrfValid } from "../auth/csrf.middleware.js";

const T1 = "10000000-0000-4000-8000-000000000001";
const T2 = "10000000-0000-4000-8000-000000000002";

function mockRes(): {
  statusCode: number;
  body: unknown;
  headers: Record<string, string>;
  ended: boolean;
  status: (code: number) => unknown;
  json: (value: unknown) => unknown;
  setHeader: (key: string, value: string) => void;
  send: (value: unknown) => unknown;
  end: () => unknown;
} {
  const res: ReturnType<typeof mockRes> = {
    statusCode: 200,
    body: undefined,
    headers: {},
    ended: false,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(value: unknown) {
      res.body = value;
      return res;
    },
    setHeader(key: string, value: string) {
      res.headers[key] = value;
    },
    send(value: unknown) {
      res.body = value;
      return res;
    },
    end() {
      res.ended = true;
      return res;
    },
  };
  return res;
}

function mockReq(overrides: Record<string, unknown>, body?: string): unknown {
  const stream = new Readable({ read() {} });
  if (body !== undefined) {
    stream.push(body);
  }
  stream.push(null);
  return Object.assign(stream, {
    method: "GET",
    path: "/",
    originalUrl: "/",
    headers: {},
    session: undefined,
    ...overrides,
  });
}

describe("resolveProxyTarget", () => {
  it("routes partners to orders, items to inventory, boms to manufacturing", () => {
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/partners`)).toBe("orders");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/partners/abc`)).toBe("orders");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/items`)).toBe("inventory");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/items/x/convert`)).toBe("inventory");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/boms`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/boms/b1/versions/1`)).toBe("manufacturing");
  });

  it("routes M2 sales resources to orders, inventory and finance", () => {
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/quotes`)).toBe("orders");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/quotes/q1/confirm`)).toBe("orders");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/orders`)).toBe("orders");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/orders/o1/ship`)).toBe("orders");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/orders/o1/revisions`)).toBe("orders");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/demands`)).toBe("orders");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/reservations`)).toBe("inventory");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/reservations/r1/consume`)).toBe("inventory");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/stock`)).toBe("inventory");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/stock-movements`)).toBe("inventory");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/payments`)).toBe("finance");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/payments/p1`)).toBe("finance");
  });

  it("routes M3 purchasing resources to purchasing, QC to manufacturing", () => {
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/prs`)).toBe("purchasing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/prs/pr1/approve`)).toBe("purchasing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/pos`)).toBe("purchasing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/pos/po1/receive`)).toBe("purchasing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/pos/po1/cancel`)).toBe("purchasing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/receipts`)).toBe("purchasing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/over-receipt-policy`)).toBe("purchasing");
    expect(resolveProxyTarget("/api/purchasing/over-receipt-policy")).toBe("purchasing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/qc/inspections`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/qc/inspections/i1/decide`)).toBe(
      "manufacturing",
    );
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/qc/audit`)).toBe("manufacturing");
  });

  it("routes M4 manufacturing resources to manufacturing, stock lots to inventory", () => {
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/machines`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/machines/m1/failure`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/machines/m1/repair`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/work-orders`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/work-orders/wo1/schedule`)).toBe(
      "manufacturing",
    );
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/work-orders/wo1/material-events`)).toBe(
      "manufacturing",
    );
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/production/plans`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/serials/SN-000001`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/lots`)).toBe("manufacturing");
    // Lot stock levels live in inventory under the /stock resource.
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/stock/lots`)).toBe("inventory");
  });

  it("routes M5 delivery resources to orders, money resources to finance", () => {
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/shipments`)).toBe("orders");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/shipments/s1/proof-of-delivery`)).toBe(
      "orders",
    );
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/shipments/s1/fail`)).toBe("orders");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/shipments/s1/decision`)).toBe("orders");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/returns`)).toBe("orders");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/returns/r1/qc`)).toBe("orders");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/collections`)).toBe("finance");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/refunds`)).toBe("finance");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/refunds/rf1/approve`)).toBe("finance");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/refunds/rf1/reject`)).toBe("finance");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/finance/orders/o1/money-summary`)).toBe(
      "finance",
    );
  });

  it("routes M6 telemetry resources to telemetry", () => {
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/telemetry/devices`)).toBe("telemetry");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/telemetry/devices/dev-1/state`)).toBe(
      "telemetry",
    );
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/telemetry/devices/dev-1/readings`)).toBe(
      "telemetry",
    );
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/telemetry/stats`)).toBe("telemetry");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/telemetry/quarantine`)).toBe("telemetry");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/telemetry/threshold-rules`)).toBe("telemetry");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/telemetry/tickets`)).toBe("telemetry");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/telemetry/tickets/tk-1/resolve`)).toBe(
      "telemetry",
    );
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/telemetry/audit`)).toBe("telemetry");
  });
  it("routes M7 recall and warranty resources to manufacturing", () => {
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/recalls`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/recalls/rc1`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/recalls/rc1/returns`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/recalls/rc1/refunds`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/warranty`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/warranty/SN-000001`)).toBe("manufacturing");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/warranty/register-batch`)).toBe(
      "manufacturing",
    );
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/warranty/SN-000001/claims`)).toBe(
      "manufacturing",
    );
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/warranty/claims/cl1/resolve`)).toBe(
      "manufacturing",
    );
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/warranty/SN-000001/void`)).toBe(
      "manufacturing",
    );
  });

  it("routes all other tenant paths and non-tenant paths to platform", () => {
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/org-units`)).toBe("platform");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/members/me`)).toBe("platform");
    expect(resolveProxyTarget(`/api/v1/tenants/${T1}/audit`)).toBe("platform");
    expect(resolveProxyTarget("/api/v1/members/me")).toBe("platform");
    expect(resolveProxyTarget("/api/v1/invites/abc/accept")).toBe("platform");
  });

  it("returns null outside /api/v1/", () => {
    expect(resolveProxyTarget("/api/auth/me")).toBeNull();
    expect(resolveProxyTarget("/health")).toBeNull();
  });
});

describe("extractPathTenantId / checkTenantAccess", () => {
  it("extracts the tenant from tenant-scoped paths only", () => {
    expect(extractPathTenantId(`/api/v1/tenants/${T1}/items`)).toBe(T1);
    expect(extractPathTenantId("/api/v1/members/me")).toBeNull();
    expect(extractPathTenantId("/api/auth/me")).toBeNull();
  });

  it("allows matching tenant, rejects mismatch and missing selection", () => {
    expect(checkTenantAccess(T1, T1)).toBe(true);
    expect(checkTenantAccess(T1, T2)).toBe(false);
    expect(checkTenantAccess(T1, null)).toBe(false);
    expect(checkTenantAccess(T1, undefined)).toBe(false);
    expect(checkTenantAccess(null, null)).toBe(true);
  });
});

describe("CSRF enforcement (isCsrfValid)", () => {
  const session = { csrfToken: "tok-123" };
  it("allows GETs without a token", () => {
    expect(isCsrfValid({ method: "GET", path: "/api/v1/x", session } as never)).toBe(true);
  });
  it("requires the matching header on mutations to /api/*", () => {
    expect(
      isCsrfValid({
        method: "POST",
        path: "/api/v1/x",
        session,
        header: () => "tok-123",
      } as never),
    ).toBe(true);
    expect(
      isCsrfValid({
        method: "POST",
        path: "/api/v1/x",
        session,
        header: () => "wrong",
      } as never),
    ).toBe(false);
    expect(
      isCsrfValid({
        method: "DELETE",
        path: "/api/v1/x",
        session,
        header: () => undefined,
      } as never),
    ).toBe(false);
    expect(
      isCsrfValid({
        method: "POST",
        path: "/api/v1/x",
        session: {},
        header: () => "tok-123",
      } as never),
    ).toBe(false);
  });
  it("ignores non-API paths", () => {
    expect(
      isCsrfValid({ method: "POST", path: "/other", session, header: () => undefined } as never),
    ).toBe(true);
  });
});

describe("createProxyMiddleware", () => {
  const session = {
    user: { id: "00000000-0000-4000-8000-000000000002", email: "owner-t1@demo.local" },
    accessToken: "access-123",
    selectedTenantId: T1,
  };

  it("forwards to the right service with the session Bearer token", async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(JSON.stringify([{ id: "p1" }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const middleware = createProxyMiddleware({ fetchFn });
    const req = mockReq({
      method: "GET",
      path: `/api/v1/tenants/${T1}/partners`,
      originalUrl: `/api/v1/tenants/${T1}/partners?page=1`,
      session,
    });
    const res = mockRes();
    const next = vi.fn();
    await middleware(req as never, res as never, next);
    expect(next).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe(`http://localhost:3001/api/v1/tenants/${T1}/partners?page=1`);
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer access-123");
    expect(res.statusCode).toBe(200);
    expect(String(res.body)).toContain("p1");
  });

  it("rejects cross-tenant paths with 403 and never calls upstream", async () => {
    const fetchFn = vi.fn();
    const middleware = createProxyMiddleware({ fetchFn });
    const req = mockReq({
      method: "GET",
      path: `/api/v1/tenants/${T2}/items`,
      originalUrl: `/api/v1/tenants/${T2}/items`,
      session,
    });
    const res = mockRes();
    await middleware(req as never, res as never, vi.fn());
    expect(fetchFn).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ code: "TENANT_FORBIDDEN" });
  });

  it("rejects unauthenticated requests with 401", async () => {
    const fetchFn = vi.fn();
    const middleware = createProxyMiddleware({ fetchFn });
    const req = mockReq({
      method: "GET",
      path: `/api/v1/tenants/${T1}/items`,
      originalUrl: `/api/v1/tenants/${T1}/items`,
      session: {},
    });
    const res = mockRes();
    await middleware(req as never, res as never, vi.fn());
    expect(fetchFn).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body).toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("passes non-/api/v1 paths to next()", async () => {
    const fetchFn = vi.fn();
    const middleware = createProxyMiddleware({ fetchFn });
    const req = mockReq({ method: "GET", path: "/api/auth/me", originalUrl: "/api/auth/me" });
    const res = mockRes();
    const next = vi.fn();
    await middleware(req as never, res as never, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("forwards a POST body and returns the upstream status", async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response("", { status: 201 }));
    const middleware = createProxyMiddleware({ fetchFn });
    const req = mockReq(
      {
        method: "POST",
        path: `/api/v1/tenants/${T1}/items`,
        originalUrl: `/api/v1/tenants/${T1}/items`,
        headers: { "content-type": "application/json" },
        session,
      },
      JSON.stringify({ code: "FM-01", name: "Bo dieu khien", baseUom: "cai" }),
    );
    const res = mockRes();
    await middleware(req as never, res as never, vi.fn());
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [, init] = fetchFn.mock.calls[0] as [string, Record<string, unknown>];
    expect(Buffer.from(init.body as Uint8Array).toString("utf8")).toContain("FM-01");
    expect(res.statusCode).toBe(201);
  });

  it("passes a 409 SHIP_CONFLICT body through unchanged", async () => {
    const conflictBody = {
      code: "SHIP_CONFLICT",
      message: "Đã xuất kho đơn vị này rồi.",
      shippedQty: 6,
    };
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(conflictBody), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    );
    const middleware = createProxyMiddleware({ fetchFn });
    const req = mockReq(
      {
        method: "POST",
        path: `/api/v1/tenants/${T1}/orders/o1/ship`,
        originalUrl: `/api/v1/tenants/${T1}/orders/o1/ship`,
        headers: { "content-type": "application/json" },
        session,
      },
      JSON.stringify({ lineId: "l1", qty: 6, clientMutationId: "m-1" }),
    );
    const res = mockRes();
    await middleware(req as never, res as never, vi.fn());
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url] = fetchFn.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe(`http://localhost:3001/api/v1/tenants/${T1}/orders/o1/ship`);
    expect(res.statusCode).toBe(409);
    expect(JSON.parse(String(res.body))).toEqual(conflictBody);
  });

  it("rewrites the over-receipt-policy alias to the session tenant (GOAL-006)", async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ tenantId: T1, tolerancePercent: 10, version: 2 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const middleware = createProxyMiddleware({ fetchFn });
    const req = mockReq(
      {
        method: "PUT",
        path: "/api/purchasing/over-receipt-policy",
        originalUrl: "/api/purchasing/over-receipt-policy",
        headers: { "content-type": "application/json" },
        session,
      },
      JSON.stringify({ tolerancePercent: 10, maxOverQty: null }),
    );
    const res = mockRes();
    await middleware(req as never, res as never, vi.fn());
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe(`http://localhost:3009/api/v1/tenants/${T1}/over-receipt-policy`);
    expect(init.method).toBe("PUT");
    expect(JSON.parse(Buffer.from(init.body as Uint8Array).toString("utf8"))).toEqual({
      tolerancePercent: 10,
      maxOverQty: null,
    });
    expect(res.statusCode).toBe(200);
  });

  it("rejects the over-receipt-policy alias without a selected tenant", async () => {
    const fetchFn = vi.fn();
    const middleware = createProxyMiddleware({ fetchFn });
    const req = mockReq({
      method: "GET",
      path: "/api/purchasing/over-receipt-policy",
      originalUrl: "/api/purchasing/over-receipt-policy",
      session: { ...session, selectedTenantId: null },
    });
    const res = mockRes();
    await middleware(req as never, res as never, vi.fn());
    expect(fetchFn).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ code: "TENANT_FORBIDDEN" });
  });

  it("returns 502 when the upstream is unreachable", async () => {
    const fetchFn = vi.fn().mockRejectedValue(new Error("connect ECONNREFUSED"));
    const middleware = createProxyMiddleware({ fetchFn });
    const req = mockReq({
      method: "GET",
      path: `/api/v1/tenants/${T1}/boms`,
      originalUrl: `/api/v1/tenants/${T1}/boms`,
      session,
    });
    const res = mockRes();
    await middleware(req as never, res as never, vi.fn());
    expect(res.statusCode).toBe(502);
    expect(res.body).toMatchObject({ code: "UPSTREAM_UNREACHABLE" });
  });
});
