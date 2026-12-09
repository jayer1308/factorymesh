import type {
  AllocateStockLots,
  AllocateStockLotsResult,
  ProductionOutput,
  ProductionOutputResult,
  SalesOrder,
  SettleStockLots,
  StockLevel,
} from "@factorymesh/contracts";

/**
 * Orders/Inventory client for production (M4), injectable like the QC
 * purchasing-client. All calls forward the user's bearer token; a call
 * without a token is refused locally (fail-closed). Any non-2xx or
 * network failure throws ProductionClientError carrying the upstream
 * {code,message} when present, so the caller can surface it and must
 * not record the local change (the operation is safely retryable:
 * allocate/settle/production-output are idempotent by key).
 *
 *   GET  {ORDERS_URL}/api/v1/tenants/:tenantId/orders
 *   GET  {INVENTORY_URL}/api/v1/tenants/:tenantId/stock
 *   POST {INVENTORY_URL}/api/v1/tenants/:tenantId/stock/lots/allocate
 *   POST {INVENTORY_URL}/api/v1/tenants/:tenantId/stock/lots/settle
 *   POST {INVENTORY_URL}/api/v1/tenants/:tenantId/stock/production-output
 */

export const PRODUCTION_CLIENT = "PRODUCTION_CLIENT";

export interface ProductionClient {
  listOrders(tenantId: string, bearerToken: string): Promise<SalesOrder[]>;
  listStock(tenantId: string, bearerToken: string): Promise<StockLevel[]>;
  allocateLots(
    tenantId: string,
    body: AllocateStockLots,
    bearerToken: string,
  ): Promise<AllocateStockLotsResult>;
  settleLots(tenantId: string, body: SettleStockLots, bearerToken: string): Promise<void>;
  productionOutput(
    tenantId: string,
    body: ProductionOutput,
    bearerToken: string,
  ): Promise<ProductionOutputResult>;
}

export class ProductionClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const ORDERS_URL = (): string => process.env.ORDERS_URL ?? "http://localhost:3001";
const INVENTORY_URL = (): string => process.env.INVENTORY_URL ?? "http://localhost:3002";

async function request<T>(
  base: string,
  path: string,
  method: "GET" | "POST",
  body: unknown,
  bearerToken: string,
  service: string,
): Promise<T> {
  if (!bearerToken) {
    throw new ProductionClientError(
      502,
      "UPSTREAM_UNAUTHORIZED",
      `no bearer token to forward to ${service}`,
    );
  }
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bearerToken}`,
      },
      body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new ProductionClientError(502, "UPSTREAM_UNAVAILABLE", `${service} service unreachable`);
  }
  const text = await res.text().catch(() => "");
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const err = parsed as { code?: unknown; message?: unknown } | null;
    throw new ProductionClientError(
      res.status,
      typeof err?.code === "string" ? err.code : "UPSTREAM_SYNC_FAILED",
      typeof err?.message === "string"
        ? err.message
        : `${service} rejected the request with ${res.status}`,
    );
  }
  return parsed as T;
}

export const DEFAULT_PRODUCTION_CLIENT: ProductionClient = {
  listOrders(tenantId, bearerToken) {
    return request<SalesOrder[]>(
      ORDERS_URL(),
      `/api/v1/tenants/${tenantId}/orders`,
      "GET",
      undefined,
      bearerToken,
      "orders",
    );
  },
  listStock(tenantId, bearerToken) {
    return request<StockLevel[]>(
      INVENTORY_URL(),
      `/api/v1/tenants/${tenantId}/stock`,
      "GET",
      undefined,
      bearerToken,
      "inventory",
    );
  },
  allocateLots(tenantId, body, bearerToken) {
    return request<AllocateStockLotsResult>(
      INVENTORY_URL(),
      `/api/v1/tenants/${tenantId}/stock/lots/allocate`,
      "POST",
      body,
      bearerToken,
      "inventory",
    );
  },
  async settleLots(tenantId, body, bearerToken) {
    await request<unknown>(
      INVENTORY_URL(),
      `/api/v1/tenants/${tenantId}/stock/lots/settle`,
      "POST",
      body,
      bearerToken,
      "inventory",
    );
  },
  productionOutput(tenantId, body, bearerToken) {
    return request<ProductionOutputResult>(
      INVENTORY_URL(),
      `/api/v1/tenants/${tenantId}/stock/production-output`,
      "POST",
      body,
      bearerToken,
      "inventory",
    );
  },
};
