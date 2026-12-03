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
    const result = await selectTenant(
      "",
      "10000000-0000-4000-8000-000000000001",
      "csrf-1",
    );
    expect(result.selectedTenantId).toBe("10000000-0000-4000-8000-000000000001");
    const [, init] = fetchMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["X-CSRF-Token"]).toBe("csrf-1");
    expect(String(init.body)).toContain("10000000-0000-4000-8000-000000000001");
  });

  it("listOrgUnits and listItems hit the BFF proxy paths", async () => {
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Response("[]", { status: 200, headers: { "content-type": "application/json" } }),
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
