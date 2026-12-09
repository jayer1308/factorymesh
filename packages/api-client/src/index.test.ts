import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiClientError,
  approvePr,
  cancelPo,
  createPo,
  createPr,
  createQcInspection,
  decideQcInspection,
  dispositionQcInspection,
  getAuthMe,
  getCsrfToken,
  getHealth,
  getOverReceiptPolicy,
  getReceipt,
  getServicesHealth,
  listItems,
  listOrgUnits,
  listPos,
  listQcAudit,
  listReceipts,
  receivePo,
  selectTenant,
  upsertOverReceiptPolicy,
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

describe("api-client M3 purchasing + QC", () => {
  const T1 = "10000000-0000-4000-8000-000000000001";
  const SUPPLIER = "20000000-0000-4000-8000-000000000001";
  const ITEM = "20000000-0000-4000-8000-000000000002";
  const WAREHOUSE = "20000000-0000-4000-8000-000000000003";

  function stubJson(body: unknown, status = 200) {
    // A fresh Response per call: a Response body can only be read once,
    // and these tests make several calls against the same stub.
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("createPr posts supplier + lines to the tenant PR collection", async () => {
    const fetchMock = stubJson({ id: "pr-1", status: "draft" }, 201);
    await createPr(
      "",
      T1,
      {
        supplierId: SUPPLIER,
        requestedBy: "u-1",
        lines: [{ itemId: ITEM, qty: 5, unitPrice: 100 }],
      },
      "csrf-1",
    );
    const [url, init] = fetchMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe(`/api/v1/tenants/${T1}/prs`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      supplierId: SUPPLIER,
      requestedBy: "u-1",
      lines: [{ itemId: ITEM, qty: 5, unitPrice: 100 }],
    });
    expect(init.headers).toMatchObject({ "X-CSRF-Token": "csrf-1" });
  });

  it("approvePr / createPo hit the transition endpoints", async () => {
    const fetchMock = stubJson({ id: "pr-1", status: "approved" });
    await approvePr("", T1, "pr-1", "u-2", "csrf-1");
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/tenants/${T1}/prs/pr-1/approve`,
      expect.objectContaining({ method: "POST" }),
    );
    const body = JSON.parse(
      String((fetchMock.mock.calls[0] as [string, Record<string, unknown>])[1].body),
    );
    expect(body).toEqual({ approvedBy: "u-2" });
    await createPo("", T1, "pr-1", "csrf-1");
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `/api/v1/tenants/${T1}/pos`,
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("receivePo posts receipt lines and cancelPo posts cancel lines", async () => {
    const fetchMock = stubJson({ id: "rc-1", status: "pending_qc" }, 201);
    await receivePo(
      "",
      T1,
      "po-1",
      { lines: [{ itemId: ITEM, qty: 3, warehouseId: WAREHOUSE }] },
      "csrf-1",
    );
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/tenants/${T1}/pos/po-1/receive`,
      expect.objectContaining({ method: "POST" }),
    );
    await cancelPo("", T1, "po-1", { lines: [{ itemId: ITEM, qty: 2 }] }, "csrf-1");
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `/api/v1/tenants/${T1}/pos/po-1/cancel`,
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("QC inspection create/decide/disposition hit the manufacturing QC paths", async () => {
    const fetchMock = stubJson({ id: "insp-1", status: "draft" }, 201);
    await createQcInspection("", T1, { receiptId: "rc-1", inspectorId: "u-1" }, "csrf-1");
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/tenants/${T1}/qc/inspections`,
      expect.objectContaining({ method: "POST" }),
    );
    await decideQcInspection(
      "",
      T1,
      "insp-1",
      { lines: [{ receiptLineId: "rl-1", result: "fail", reason: "hong" }], decidedBy: "u-1" },
      "csrf-1",
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `/api/v1/tenants/${T1}/qc/inspections/insp-1/decide`,
      expect.objectContaining({ method: "POST" }),
    );
    await dispositionQcInspection(
      "",
      T1,
      "insp-1",
      {
        lines: [{ receiptLineId: "rl-1", disposition: "return", reason: "tra lai" }],
        decidedBy: "u-1",
      },
      "csrf-1",
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      `/api/v1/tenants/${T1}/qc/inspections/insp-1/disposition`,
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("listPos / listQcAudit are plain tenant-scoped GETs", async () => {
    const fetchMock = stubJson([]);
    await listPos("", T1);
    await listQcAudit("", T1);
    expect(fetchMock).toHaveBeenNthCalledWith(1, `/api/v1/tenants/${T1}/pos`, expect.anything());
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `/api/v1/tenants/${T1}/qc/audit`,
      expect.anything(),
    );
  });

  it("listReceipts scopes by PO and getReceipt fetches one receipt", async () => {
    const fetchMock = stubJson([]);
    await listReceipts("", T1, "po-1");
    await listReceipts("", T1);
    await getReceipt("", T1, "rc-1");
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `/api/v1/tenants/${T1}/receipts?poId=po-1`,
      expect.anything(),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `/api/v1/tenants/${T1}/receipts`,
      expect.anything(),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      `/api/v1/tenants/${T1}/receipts/rc-1`,
      expect.anything(),
    );
  });
});

describe("api-client box-of-10 (Intervention 1, GOAL-005)", () => {
  const T1 = "10000000-0000-4000-8000-000000000001";

  function stubJson(body: unknown, status = 200) {
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("passes uom through on order/PR/receive line inputs unchanged", async () => {
    const fetchMock = stubJson({ id: "x1" }, 201);
    await createOrder(
      "",
      T1,
      { partnerId: "p1", lines: [{ itemId: "i1", qty: 2, unitPrice: 10000, uom: "box-of-10" }] },
      "csrf-1",
    );
    await createPr(
      "",
      T1,
      {
        supplierId: "s1",
        requestedBy: "u-1",
        lines: [{ itemId: "i1", qty: 3, unitPrice: 9000, uom: "box-of-10" }],
      },
      "csrf-1",
    );
    await receivePo(
      "",
      T1,
      "po-1",
      { lines: [{ itemId: "i1", qty: 2, warehouseId: "w1", uom: "box-of-10" }] },
      "csrf-1",
    );
    const bodies = fetchMock.mock.calls.map((call) =>
      JSON.parse(String((call as [string, Record<string, unknown>])[1].body)),
    );
    expect(bodies[0].lines[0]).toEqual({
      itemId: "i1",
      qty: 2,
      unitPrice: 10000,
      uom: "box-of-10",
    });
    expect(bodies[1].lines[0].uom).toBe("box-of-10");
    expect(bodies[2].lines[0]).toEqual({
      itemId: "i1",
      qty: 2,
      warehouseId: "w1",
      uom: "box-of-10",
    });
  });
});

describe("api-client over-receipt tolerance (Intervention 2, GOAL-006)", () => {
  const T1 = "10000000-0000-4000-8000-000000000001";

  function stubJson(body: unknown, status = 200) {
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("getOverReceiptPolicy GETs the tenant policy", async () => {
    const policy = {
      tenantId: T1,
      tolerancePercent: 10,
      maxOverQty: 5,
      version: 1,
      updatedBy: "u-1",
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
    };
    const fetchMock = stubJson(policy);
    await expect(getOverReceiptPolicy("", T1)).resolves.toEqual(policy);
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/tenants/${T1}/over-receipt-policy`,
      expect.anything(),
    );
  });

  it("getOverReceiptPolicy surfaces 404 when no policy is configured", async () => {
    stubJson({ code: "NOT_FOUND", message: "Chưa cấu hình dung sai nhận thừa." }, 404);
    await expect(getOverReceiptPolicy("", T1)).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
  });

  it("upsertOverReceiptPolicy PUTs percent + cap with the CSRF header", async () => {
    const fetchMock = stubJson({
      tenantId: T1,
      tolerancePercent: 10,
      maxOverQty: null,
      version: 2,
    });
    const result = await upsertOverReceiptPolicy(
      "",
      T1,
      { tolerancePercent: 10, maxOverQty: null },
      "csrf-1",
    );
    expect(result.version).toBe(2);
    const [url, init] = fetchMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe(`/api/v1/tenants/${T1}/over-receipt-policy`);
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({ tolerancePercent: 10, maxOverQty: null });
    expect(init.headers).toMatchObject({ "X-CSRF-Token": "csrf-1" });
  });

  it("receivePo passes overReceiptReason through at the top level", async () => {
    const fetchMock = stubJson({ id: "rc-1", status: "pending_qc" }, 201);
    await receivePo(
      "",
      T1,
      "po-1",
      {
        lines: [{ itemId: "i1", qty: 105, warehouseId: "w1" }],
        overReceiptReason: "Nhà cung cấp giao thừa theo thùng",
      },
      "csrf-1",
    );
    const body = JSON.parse(
      String((fetchMock.mock.calls[0] as [string, Record<string, unknown>])[1].body),
    );
    expect(body).toEqual({
      lines: [{ itemId: "i1", qty: 105, warehouseId: "w1" }],
      overReceiptReason: "Nhà cung cấp giao thừa theo thùng",
    });
  });
});

import {
  allocateWorkOrder,
  cancelWorkOrder,
  completeWorkOrder,
  createMachine,
  createWorkOrder,
  getSerial,
  getWorkOrder,
  listMachines,
  listStockLots,
  listWorkOrders,
  machineFailure,
  machineRepair,
  materialEvents,
  moveWorkOrder,
  planProduction,
  produceWorkOrder,
  scheduleWorkOrder,
  startWorkOrder,
} from "./index.js";

describe("api-client M4 manufacturing (GOAL-007)", () => {
  const T1 = "10000000-0000-4000-8000-000000000001";

  function stubJson(body: unknown, status = 200) {
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function bodyOf(fetchMock: ReturnType<typeof stubJson>, call = 0): unknown {
    const init = (fetchMock.mock.calls[call] as [string, Record<string, unknown>])[1];
    return init.body === undefined ? undefined : JSON.parse(String(init.body));
  }

  it("machines: list/create/failure/repair hit the tenant machine paths", async () => {
    const fetchMock = stubJson({ id: "m1", code: "MAY-01", status: "active" }, 201);
    await listMachines("", T1);
    await createMachine("", T1, { code: "MAY-01", name: "May lap rap 01" }, "csrf-1");
    await machineFailure("", T1, "m1", { reason: "Hong dong co" }, "csrf-1");
    await machineRepair("", T1, "m1", "csrf-1");
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `/api/v1/tenants/${T1}/machines`,
      `/api/v1/tenants/${T1}/machines`,
      `/api/v1/tenants/${T1}/machines/m1/failure`,
      `/api/v1/tenants/${T1}/machines/m1/repair`,
    ]);
    expect(bodyOf(fetchMock, 1)).toEqual({ code: "MAY-01", name: "May lap rap 01" });
    expect(bodyOf(fetchMock, 2)).toEqual({ reason: "Hong dong co" });
    expect(bodyOf(fetchMock, 3)).toBeUndefined();
    const init = (fetchMock.mock.calls[1] as [string, Record<string, unknown>])[1];
    expect(init.headers).toMatchObject({ "X-CSRF-Token": "csrf-1" });
  });

  it("work orders: list/get/create/plan hit the tenant paths", async () => {
    const fetchMock = stubJson([], 201);
    await listWorkOrders("", T1);
    await getWorkOrder("", T1, "wo1");
    await createWorkOrder("", T1, { itemId: "i1", warehouseId: "w1", qtyPlanned: 5 }, "csrf-1");
    await planProduction("", T1, { warehouseId: "w1", maxWorkOrderQty: 100 }, "csrf-1");
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `/api/v1/tenants/${T1}/work-orders`,
      `/api/v1/tenants/${T1}/work-orders/wo1`,
      `/api/v1/tenants/${T1}/work-orders`,
      `/api/v1/tenants/${T1}/production/plans`,
    ]);
    expect(bodyOf(fetchMock, 2)).toEqual({ itemId: "i1", warehouseId: "w1", qtyPlanned: 5 });
    expect(bodyOf(fetchMock, 3)).toEqual({ warehouseId: "w1", maxWorkOrderQty: 100 });
  });

  it("work-order transitions post to their action endpoints", async () => {
    const fetchMock = stubJson({ id: "wo1", status: "running" });
    await scheduleWorkOrder(
      "",
      T1,
      "wo1",
      {
        machineId: "m1",
        scheduledStart: "2026-12-10T08:00:00.000Z",
        scheduledEnd: "2026-12-10T16:00:00.000Z",
      },
      "csrf-1",
    );
    await startWorkOrder("", T1, "wo1", "csrf-1");
    await allocateWorkOrder("", T1, "wo1", "csrf-1");
    await materialEvents(
      "",
      T1,
      "wo1",
      {
        lines: [{ allocationId: "a1", kind: "scrap", qty: 1, reason: "Hong" }],
        idempotencyKey: "me-1",
      },
      "csrf-1",
    );
    await produceWorkOrder("", T1, "wo1", { qty: 3, idempotencyKey: "p-1" }, "csrf-1");
    await completeWorkOrder("", T1, "wo1", "csrf-1");
    await moveWorkOrder("", T1, "wo1", { machineId: "m2" }, "csrf-1");
    await cancelWorkOrder("", T1, "wo1", { reason: "Khach huy" }, "csrf-1");
    const base = `/api/v1/tenants/${T1}/work-orders/wo1`;
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `${base}/schedule`,
      `${base}/start`,
      `${base}/allocate`,
      `${base}/material-events`,
      `${base}/produce`,
      `${base}/complete`,
      `${base}/move`,
      `${base}/cancel`,
    ]);
    expect(bodyOf(fetchMock, 2)).toEqual({ idempotencyKey: expect.any(String) });
    expect(bodyOf(fetchMock, 3)).toEqual({
      idempotencyKey: "me-1",
      lines: [{ allocationId: "a1", kind: "scrap", qty: 1, reason: "Hong" }],
    });
    expect(bodyOf(fetchMock, 4)).toEqual({ qty: 3, idempotencyKey: "p-1" });
    expect(bodyOf(fetchMock, 6)).toEqual({ machineId: "m2" });
    expect(bodyOf(fetchMock, 7)).toEqual({ reason: "Khach huy" });
    for (const call of fetchMock.mock.calls) {
      expect((call as [string, Record<string, unknown>])[1].method).toBe("POST");
    }
  });

  it("getSerial encodes the serial and listStockLots hits inventory lots", async () => {
    const fetchMock = stubJson({
      serial: "SN 1/2",
      workOrderCode: "WO-000001",
      itemId: "i1",
      producedAt: "2026-12-10T09:00:00.000Z",
      consumedLots: [{ itemId: "i2", lotId: "l1", lotCode: "LOT-FM02-SEED", qty: 1 }],
    });
    const trace = await getSerial("", T1, "SN 1/2");
    expect(trace.consumedLots[0].lotCode).toBe("LOT-FM02-SEED");
    await listStockLots("", T1);
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `/api/v1/tenants/${T1}/serials/SN%201%2F2`,
      `/api/v1/tenants/${T1}/stock/lots`,
    ]);
  });
});

import {
  approveRefund,
  createCollection,
  createRefund,
  decideShipment,
  failShipment,
  getMoneySummary,
  listCollections,
  listRefunds,
  listReturns,
  listShipments,
  qcReturn,
  recordProofOfDelivery,
  rejectRefund,
} from "./index.js";

describe("api-client M5 delivery + payment (GOAL-009)", () => {
  const T1 = "10000000-0000-4000-8000-000000000001";
  const ORDER = "20000000-0000-4000-8000-000000000010";

  function stubJson(body: unknown, status = 200) {
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function bodyOf(fetchMock: ReturnType<typeof stubJson>, call: number): unknown {
    return JSON.parse(
      String((fetchMock.mock.calls[call] as [string, Record<string, unknown>])[1].body),
    );
  }

  it("lists shipments/returns/collections/refunds with and without orderId", async () => {
    const fetchMock = stubJson([]);
    await listShipments("", T1);
    await listShipments("", T1, ORDER);
    await listReturns("", T1, ORDER);
    await listCollections("", T1);
    await listRefunds("", T1, ORDER);
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `/api/v1/tenants/${T1}/shipments`,
      `/api/v1/tenants/${T1}/shipments?orderId=${ORDER}`,
      `/api/v1/tenants/${T1}/returns?orderId=${ORDER}`,
      `/api/v1/tenants/${T1}/collections`,
      `/api/v1/tenants/${T1}/refunds?orderId=${ORDER}`,
    ]);
  });

  it("shipment actions POST POD, fail and decision with the CSRF header", async () => {
    const fetchMock = stubJson({ id: "sh-1", code: "GH-000001", status: "delivered" });
    const shipment = await recordProofOfDelivery(
      "",
      T1,
      "sh-1",
      { receiverName: "Khách hàng KH-02", evidenceRef: "POD-SEED-001" },
      "csrf-1",
    );
    expect(shipment.code).toBe("GH-000001");
    await failShipment("", T1, "sh-1", { reason: "Khách vắng nhà" }, "csrf-1");
    await decideShipment("", T1, "sh-1", { decision: "reship", reason: "Giao lại" }, "csrf-1");
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `/api/v1/tenants/${T1}/shipments/sh-1/proof-of-delivery`,
      `/api/v1/tenants/${T1}/shipments/sh-1/fail`,
      `/api/v1/tenants/${T1}/shipments/sh-1/decision`,
    ]);
    expect(bodyOf(fetchMock, 0)).toEqual({
      receiverName: "Khách hàng KH-02",
      evidenceRef: "POD-SEED-001",
    });
    expect(bodyOf(fetchMock, 1)).toEqual({ reason: "Khách vắng nhà" });
    expect(bodyOf(fetchMock, 2)).toEqual({ decision: "reship", reason: "Giao lại" });
    for (const call of fetchMock.mock.calls) {
      const init = (call as [string, Record<string, unknown>])[1];
      expect(init.method).toBe("POST");
      expect(init.headers).toMatchObject({ "X-CSRF-Token": "csrf-1" });
    }
  });

  it("qcReturn POSTs outcome + disposition to the return QC route", async () => {
    const fetchMock = stubJson({ id: "rt-1", serial: "SEED-RETURN-001", status: "qc_failed" });
    const result = await qcReturn(
      "",
      T1,
      "rt-1",
      { outcome: "fail", disposition: "scrap", reason: "Hỏng cảm biến" },
      "csrf-1",
    );
    expect(result.status).toBe("qc_failed");
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/v1/tenants/${T1}/returns/rt-1/qc`,
      expect.anything(),
    );
    expect(bodyOf(fetchMock, 0)).toEqual({
      outcome: "fail",
      disposition: "scrap",
      reason: "Hỏng cảm biến",
    });
  });

  it("createCollection/createRefund generate an idempotency key when omitted", async () => {
    const fetchMock = stubJson({ id: "c-1", status: "paid" }, 201);
    await createCollection(
      "",
      T1,
      { orderId: ORDER, amount: 4500000, currency: "VND", kind: "deposit" },
      "csrf-1",
    );
    await createRefund(
      "",
      T1,
      { orderId: ORDER, amount: 500000, reason: "Hoàn tiền mẫu", idempotencyKey: "rf-1" },
      "csrf-1",
    );
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `/api/v1/tenants/${T1}/collections`,
      `/api/v1/tenants/${T1}/refunds`,
    ]);
    expect(bodyOf(fetchMock, 0)).toEqual({
      orderId: ORDER,
      amount: 4500000,
      currency: "VND",
      kind: "deposit",
      idempotencyKey: expect.any(String),
    });
    expect(bodyOf(fetchMock, 1)).toEqual({
      orderId: ORDER,
      amount: 500000,
      reason: "Hoàn tiền mẫu",
      idempotencyKey: "rf-1",
    });
  });

  it("getMoneySummary GETs the finance money-summary and refund approve/reject POST", async () => {
    const summary = {
      orderId: ORDER,
      currency: "VND",
      orderTotal: 15000000,
      totalCollected: 4500000,
      totalRefunded: 0,
      netCollected: 4500000,
      outstandingDebt: 10500000,
      refundableBalance: 4500000,
      entries: [
        {
          id: "e-1",
          kind: "deposit",
          amount: 4500000,
          reference: "SEED-DEPOSIT-001",
          createdAt: "2026-12-10T09:00:00.000Z",
        },
      ],
    };
    const fetchMock = stubJson(summary);
    await expect(getMoneySummary("", T1, ORDER)).resolves.toEqual(summary);
    await approveRefund("", T1, "rf-1", "csrf-1");
    await rejectRefund("", T1, "rf-1", { reason: "Chưa đủ chứng từ" }, "csrf-1");
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `/api/v1/tenants/${T1}/finance/orders/${ORDER}/money-summary`,
      `/api/v1/tenants/${T1}/refunds/rf-1/approve`,
      `/api/v1/tenants/${T1}/refunds/rf-1/reject`,
    ]);
    expect(bodyOf(fetchMock, 2)).toEqual({ reason: "Chưa đủ chứng từ" });
  });
});

import {
  closeMaintenanceTicket,
  createThresholdRule,
  getTelemetryDeviceState,
  getTelemetryStats,
  listMaintenanceTickets,
  listTelemetryAudit,
  listTelemetryDevices,
  listTelemetryQuarantine,
  listTelemetryReadings,
  listThresholdRules,
  registerTelemetryDevice,
  resolveMaintenanceTicket,
} from "./index.js";

describe("api-client M6 IoT + maintenance (GOAL-010)", () => {
  const T1 = "10000000-0000-4000-8000-000000000001";
  const BASE = `/api/v1/tenants/${T1}/telemetry`;

  function stubJson(body: unknown, status = 200) {
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function bodyOf(fetchMock: ReturnType<typeof stubJson>, call = 0): unknown {
    return JSON.parse(
      String((fetchMock.mock.calls[call] as [string, Record<string, unknown>])[1].body),
    );
  }

  it("device list/register/state/readings hit the telemetry device routes", async () => {
    const fetchMock = stubJson({ id: "d-1", deviceId: "dev-1", machineCode: "MC-01" }, 201);
    await listTelemetryDevices("", T1);
    const device = await registerTelemetryDevice(
      "",
      T1,
      { deviceId: "dev-1", machineCode: "MC-01", name: "Cảm biến máy 1" },
      "csrf-1",
    );
    expect(device.deviceId).toBe("dev-1");
    await getTelemetryDeviceState("", T1, "dev 1/2");
    await listTelemetryReadings("", T1, "dev-1", 20);
    await listTelemetryReadings("", T1, "dev-1");
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `${BASE}/devices`,
      `${BASE}/devices`,
      `${BASE}/devices/dev%201%2F2/state`,
      `${BASE}/devices/dev-1/readings?limit=20`,
      `${BASE}/devices/dev-1/readings`,
    ]);
    const init = (fetchMock.mock.calls[1] as [string, Record<string, unknown>])[1];
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "X-CSRF-Token": "csrf-1" });
    expect(bodyOf(fetchMock, 1)).toEqual({
      deviceId: "dev-1",
      machineCode: "MC-01",
      name: "Cảm biến máy 1",
    });
  });

  it("getTelemetryDeviceState surfaces 404 NO_STATE as ApiClientError code", async () => {
    stubJson({ code: "NO_STATE", message: "Thiết bị chưa có dữ liệu." }, 404);
    await expect(getTelemetryDeviceState("", T1, "dev-1")).rejects.toMatchObject({
      status: 404,
      code: "NO_STATE",
    });
  });

  it("stats/quarantine/rules/tickets/audit GETs build the right URLs", async () => {
    const fetchMock = stubJson([]);
    await getTelemetryStats("", T1);
    await listTelemetryQuarantine("", T1, 50);
    await listThresholdRules("", T1);
    await listMaintenanceTickets("", T1);
    await listMaintenanceTickets("", T1, "open");
    await listTelemetryAudit("", T1);
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `${BASE}/stats`,
      `${BASE}/quarantine?limit=50`,
      `${BASE}/threshold-rules`,
      `${BASE}/tickets`,
      `${BASE}/tickets?status=open`,
      `${BASE}/audit`,
    ]);
  });

  it("createThresholdRule and ticket resolve/close POST with CSRF", async () => {
    const fetchMock = stubJson({ id: "r-1", code: "TEMP-HIGH", version: 2 }, 201);
    const rule = await createThresholdRule(
      "",
      T1,
      {
        code: "TEMP-HIGH",
        metric: "temperature",
        operator: ">",
        threshold: 80,
        effectiveFrom: "2026-12-10T00:00:00.000Z",
      },
      "csrf-1",
    );
    expect(rule.version).toBe(2);
    await resolveMaintenanceTicket("", T1, "tk-1", { note: "Đã vệ sinh quạt" }, "csrf-1");
    await closeMaintenanceTicket("", T1, "tk-1", {}, "csrf-1");
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `${BASE}/threshold-rules`,
      `${BASE}/tickets/tk-1/resolve`,
      `${BASE}/tickets/tk-1/close`,
    ]);
    expect(bodyOf(fetchMock, 0)).toEqual({
      code: "TEMP-HIGH",
      metric: "temperature",
      operator: ">",
      threshold: 80,
      effectiveFrom: "2026-12-10T00:00:00.000Z",
    });
    expect(bodyOf(fetchMock, 1)).toEqual({ note: "Đã vệ sinh quạt" });
    expect(bodyOf(fetchMock, 2)).toEqual({});
    for (const call of fetchMock.mock.calls) {
      const init = (call as [string, Record<string, unknown>])[1];
      expect(init.method).toBe("POST");
      expect(init.headers).toMatchObject({ "X-CSRF-Token": "csrf-1" });
    }
  });
});

import {
  createRecallRefund,
  createRecallReturn,
  createWarrantyClaim,
  declareRecall,
  getRecall,
  getWarranty,
  listRecalls,
  listWarranty,
  registerWarranty,
  registerWarrantyBatch,
  resolveWarrantyClaim,
  voidWarranty,
} from "./index.js";

describe("api-client M7 recall + warranty (GOAL-011)", () => {
  const T1 = "10000000-0000-4000-8000-000000000001";
  const BASE = `/api/v1/tenants/${T1}`;

  function stubJson(body: unknown, status = 200) {
    const fetchMock = vi.fn().mockImplementation(
      () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function bodyOf(fetchMock: ReturnType<typeof stubJson>, call = 0): Record<string, unknown> {
    return JSON.parse(
      String((fetchMock.mock.calls[call] as [string, Record<string, unknown>])[1].body),
    ) as Record<string, unknown>;
  }

  it("recall list/get/declare hit the manufacturing recall routes with CSRF + idempotency", async () => {
    const fetchMock = stubJson({ id: "rc-1", code: "TH-000001", affectedCount: 3 }, 201);
    await listRecalls("", T1);
    const recall = await declareRecall(
      "",
      T1,
      { lotId: "lot-1", reason: "Cảm biến lỗi hàng loạt" },
      "csrf-1",
    );
    expect(recall.code).toBe("TH-000001");
    await getRecall("", T1, "rc 1/2");
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `${BASE}/recalls`,
      `${BASE}/recalls`,
      `${BASE}/recalls/rc%201%2F2`,
    ]);
    const init = (fetchMock.mock.calls[1] as [string, Record<string, unknown>])[1];
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "X-CSRF-Token": "csrf-1" });
    const body = bodyOf(fetchMock, 1);
    expect(body.lotId).toBe("lot-1");
    expect(body.reason).toBe("Cảm biến lỗi hàng loạt");
    expect(typeof body.idempotencyKey).toBe("string");
    expect(body.idempotencyKey).not.toBe("");
  });

  it("recall return/refund POST to the case sub-routes", async () => {
    const fetchMock = stubJson({ status: "pending" }, 201);
    await createRecallReturn("", T1, "rc-1", { serial: "SN-1", warehouseId: "wh-1" }, "csrf-1");
    const refund = await createRecallRefund(
      "",
      T1,
      "rc-1",
      { orderId: "o-1", amount: 1500000, reason: "Hoàn tiền thu hồi", idempotencyKey: "k-1" },
      "csrf-1",
    );
    expect(refund.status).toBe("pending");
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `${BASE}/recalls/rc-1/returns`,
      `${BASE}/recalls/rc-1/refunds`,
    ]);
    expect(bodyOf(fetchMock, 0)).toEqual({ serial: "SN-1", warehouseId: "wh-1" });
    expect(bodyOf(fetchMock, 1)).toEqual({
      orderId: "o-1",
      amount: 1500000,
      reason: "Hoàn tiền thu hồi",
      idempotencyKey: "k-1",
    });
  });

  it("declareRecall surfaces 403 ROLE_FORBIDDEN as ApiClientError code", async () => {
    stubJson({ code: "ROLE_FORBIDDEN", message: "Không có quyền." }, 403);
    await expect(
      declareRecall("", T1, { lotId: "lot-1", reason: "x" }, "csrf-1"),
    ).rejects.toMatchObject({ status: 403, code: "ROLE_FORBIDDEN" });
  });

  it("warranty list/get/register/batch hit the warranty routes (serial encoded)", async () => {
    const fetchMock = stubJson({ serial: "SN-1", status: "active", eligible: true }, 201);
    await listWarranty("", T1);
    const record = await registerWarranty("", T1, { serial: "SN-1", termMonths: 12 }, "csrf-1");
    expect(record.status).toBe("active");
    await getWarranty("", T1, "SN 1/2");
    await registerWarrantyBatch(
      "",
      T1,
      { serials: ["SN-1", "SN-2"], deliveredAt: "2026-12-09T09:00:00.000Z", orderId: "o-1" },
      "csrf-1",
    );
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `${BASE}/warranty`,
      `${BASE}/warranty`,
      `${BASE}/warranty/SN%201%2F2`,
      `${BASE}/warranty/register-batch`,
    ]);
    expect(bodyOf(fetchMock, 1)).toEqual({ serial: "SN-1", termMonths: 12 });
    expect(bodyOf(fetchMock, 3)).toEqual({
      serials: ["SN-1", "SN-2"],
      deliveredAt: "2026-12-09T09:00:00.000Z",
      orderId: "o-1",
    });
  });

  it("warranty claim/resolve/void POST with parts history payload", async () => {
    const fetchMock = stubJson({ id: "cl-1", status: "open" }, 201);
    await createWarrantyClaim("", T1, "SN-1", { issue: "Không đo được độ ẩm" }, "csrf-1");
    await resolveWarrantyClaim(
      "",
      T1,
      "cl-1",
      {
        outcome: "repair",
        note: "Thay cảm biến",
        parts: [{ itemId: "fm-02", itemCode: "FM-02", lotId: "lot-9", lotCode: "LOT-9", qty: 1 }],
      },
      "csrf-1",
    );
    await voidWarranty("", T1, "SN-1", { reason: "Hư hỏng do người dùng" }, "csrf-1");
    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      `${BASE}/warranty/SN-1/claims`,
      `${BASE}/warranty/claims/cl-1/resolve`,
      `${BASE}/warranty/SN-1/void`,
    ]);
    expect(bodyOf(fetchMock, 0)).toEqual({ issue: "Không đo được độ ẩm" });
    expect(bodyOf(fetchMock, 1)).toEqual({
      outcome: "repair",
      note: "Thay cảm biến",
      parts: [{ itemId: "fm-02", itemCode: "FM-02", lotId: "lot-9", lotCode: "LOT-9", qty: 1 }],
    });
    expect(bodyOf(fetchMock, 2)).toEqual({ reason: "Hư hỏng do người dùng" });
    for (const call of fetchMock.mock.calls) {
      const init = (call as [string, Record<string, unknown>])[1];
      expect(init.method).toBe("POST");
      expect(init.headers).toMatchObject({ "X-CSRF-Token": "csrf-1" });
    }
  });

  it("createWarrantyClaim surfaces 409 WARRANTY_EXPIRED as ApiClientError code", async () => {
    stubJson({ code: "WARRANTY_EXPIRED", message: "Đã hết hạn bảo hành." }, 409);
    await expect(
      createWarrantyClaim("", T1, "SN-1", { issue: "x" }, "csrf-1"),
    ).rejects.toMatchObject({ status: 409, code: "WARRANTY_EXPIRED" });
  });
});
