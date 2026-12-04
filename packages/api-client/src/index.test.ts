import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiClientError,
  getAuthMe,
  getCsrfToken,
  getHealth,
  getServicesHealth,
  listItems,
  listOrgUnits,
  selectTenant,
} from "./index.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api-client", () => {
  it("parses a good services-health response", async () => {
    const body = {
      checkedAt: "2026-12-03T12:00:00.000Z",
      services: [{ name: "orders", status: "ok", url: "http://localhost:3001" }],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const result = await getServicesHealth("http://localhost:3000");
    expect(result.services).toHaveLength(1);
    expect(result.services[0].name).toBe("orders");
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:3000/api/services/health",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("throws ApiClientError on a 500 response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));
    await expect(getServicesHealth("http://localhost:3000")).rejects.toBeInstanceOf(ApiClientError);
    await expect(getServicesHealth("http://localhost:3000")).rejects.toMatchObject({
      status: 500,
    });
  });

  it("getHealth parses a single-service health response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ service: "web", status: "ok", version: "0.1.0" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const result = await getHealth("http://localhost:3000");
    expect(result).toEqual({ service: "web", status: "ok", version: "0.1.0" });
  });

  it("getAuthMe parses the session response", async () => {
    const body = {
      authenticated: true,
      user: { id: "00000000-0000-4000-8000-000000000002", email: "owner-t1@demo.local" },
      memberships: [
        {
          tenantId: "10000000-0000-4000-8000-000000000001",
          tenantCode: "APHAT",
          role: "company_admin",
        },
      ],
      selectedTenantId: "10000000-0000-4000-8000-000000000001",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const result = await getAuthMe("http://localhost:3000");
    expect(result.authenticated).toBe(true);
    expect(result.memberships[0].role).toBe("company_admin");
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:3000/api/auth/me",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("getCsrfToken returns the token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ csrfToken: "tok-1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    await expect(getCsrfToken("")).resolves.toBe("tok-1");
  });

  it("selectTenant sends the CSRF header and tenant id", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          authenticated: true,
          user: null,
          memberships: [],
          selectedTenantId: "10000000-0000-4000-8000-000000000001",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await selectTenant("", "10000000-0000-4000-8000-000000000001", "csrf-1");
    expect(result.selectedTenantId).toBe("10000000-0000-4000-8000-000000000001");
    const [, init] = fetchMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("csrf-1");
    expect(String(init.body)).toContain("10000000-0000-4000-8000-000000000001");
  });

  it("listOrgUnits and listItems hit the BFF proxy paths", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(
        () => new Response("[]", { status: 200, headers: { "content-type": "application/json" } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    await listOrgUnits("", "10000000-0000-4000-8000-000000000001", "warehouse");
    await listItems("", "10000000-0000-4000-8000-000000000001");
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/tenants/10000000-0000-4000-8000-000000000001/org-units?kind=warehouse",
      expect.anything(),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/tenants/10000000-0000-4000-8000-000000000001/items",
      expect.anything(),
    );
  });
});

import {
  createOrder,
  createQuote,
  getOrder,
  getStock,
  listDemands,
  listOrders,
  listQuotes,
  shipOrder,
} from "./index.js";

const T1 = "10000000-0000-4000-8000-000000000001";

describe("sales client (M2)", () => {
  it("listQuotes / listOrders hit the BFF proxy paths", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(
        () => new Response("[]", { status: 200, headers: { "content-type": "application/json" } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    await listQuotes("", T1);
    await listOrders("", T1);
    expect(fetchMock).toHaveBeenNthCalledWith(1, `/api/v1/tenants/${T1}/quotes`, expect.anything());
    expect(fetchMock).toHaveBeenNthCalledWith(2, `/api/v1/tenants/${T1}/orders`, expect.anything());
  });

  it("createQuote posts partner + lines with a CSRF token", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "q1",
          tenantId: T1,
          partnerId: "p1",
          status: "draft",
          lines: [],
          totalAmount: 0,
          createdAt: "2026-12-04T00:00:00.000Z",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const quote = await createQuote(
      "",
      T1,
      { partnerId: "p1", lines: [{ itemId: "i1", qty: 2, unitPrice: 1000 }] },
      "csrf-1",
    );
    expect(quote.id).toBe("q1");
    const [, init] = fetchMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("csrf-1");
    expect(JSON.parse(String(init.body))).toEqual({
      partnerId: "p1",
      lines: [{ itemId: "i1", qty: 2, unitPrice: 1000 }],
    });
  });

  it("shipOrder posts lineId/qty/clientMutationId and surfaces SHIP_CONFLICT", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: "SHIP_CONFLICT", message: "Đã xuất kho rồi." }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      shipOrder("", T1, "o1", { lineId: "l1", qty: 6, clientMutationId: "m-123" }, "csrf-1"),
    ).rejects.toMatchObject({ status: 409, code: "SHIP_CONFLICT" });
    const [, init] = fetchMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(JSON.parse(String(init.body))).toEqual({
      lineId: "l1",
      qty: 6,
      clientMutationId: "m-123",
    });
  });

  it("getOrder parses per-line quantities", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "o1",
          tenantId: T1,
          quoteId: null,
          partnerId: "p1",
          status: "partially_shipped",
          lines: [
            {
              id: "l1",
              itemId: "i1",
              qtyOrdered: 10,
              qtyReserved: 4,
              qtyShipped: 6,
              qtyReturned: 0,
              qtyCancelled: 0,
              unitPrice: 1000,
            },
          ],
          totalAmount: 10000,
          revision: 1,
          createdAt: "2026-12-04T00:00:00.000Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const order = await getOrder("", T1, "o1");
    expect(order.lines[0].qtyShipped).toBe(6);
    expect(order.status).toBe("partially_shipped");
  });

  it("createOrder posts partner + lines", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "o1" }), {
        status: 201,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await createOrder(
      "",
      T1,
      { partnerId: "p1", lines: [{ itemId: "i1", qty: 10, unitPrice: 1000 }] },
      "csrf-1",
    );
    const [, init] = fetchMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(JSON.parse(String(init.body))).toEqual({
      partnerId: "p1",
      lines: [{ itemId: "i1", qty: 10, unitPrice: 1000 }],
    });
  });

  it("listDemands and getStock hit the right paths with filters", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(
        () => new Response("[]", { status: 200, headers: { "content-type": "application/json" } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    await listDemands("", T1);
    await getStock("", T1, { itemId: "i1", warehouseId: "w1" });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `/api/v1/tenants/${T1}/demands`,
      expect.anything(),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `/api/v1/tenants/${T1}/stock?itemId=i1&warehouseId=w1`,
      expect.anything(),
    );
  });

  it("ApiClientError keeps the upstream code on non-JSON error bodies too", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("boom", { status: 500 })));
    await expect(listQuotes("", T1)).rejects.toMatchObject({
      status: 500,
      code: undefined,
    });
    await expect(listQuotes("", T1)).rejects.toBeInstanceOf(ApiClientError);
  });
});
