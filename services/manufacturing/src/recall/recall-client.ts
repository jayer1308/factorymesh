import type {
  CreateOrderReturn,
  CreateRefund,
  FaultyLotRequest,
  FaultyLotResult,
  RecallBlockRequest,
  RecallBlockResult,
  SerialPlacement,
} from "@factorymesh/contracts";

/**
 * Orders/Inventory/Finance client for recall (M7), injectable like the
 * production client. All calls forward the user's bearer token; a call
 * without a token is refused locally (fail-closed). Any non-2xx or
 * network failure throws RecallClientError carrying the upstream
 * {code,message} when present, so the caller can surface it; every
 * mutating call here is idempotent upstream (quarantine-faulty,
 * recall-blocks, order return by serial, refund by idempotency key),
 * so a retry never double-applies.
 *
 *   POST {ORDERS_URL}/api/v1/tenants/:tenantId/delivery/serial-placements
 *   POST {ORDERS_URL}/api/v1/tenants/:tenantId/delivery/recall-blocks
 *   POST {ORDERS_URL}/api/v1/tenants/:tenantId/orders/:orderId/returns
 *   POST {INVENTORY_URL}/api/v1/tenants/:tenantId/stock/lots/:lotId/quarantine-faulty
 *   POST {FINANCE_URL}/api/v1/tenants/:tenantId/refunds
 */

export const RECALL_CLIENT = "RECALL_CLIENT";

/** The slice of an order return the recall flow links back. */
export interface RecallOrderReturn {
  id: string;
  code?: string;
  serial: string;
  status: string;
}

/** The slice of a finance refund the recall flow links back. */
export interface RecallRefundUpstream {
  id: string;
  orderId: string;
  amount: number;
  status: string;
}

export interface RecallClient {
  serialPlacements(
    tenantId: string,
    serials: string[],
    bearerToken: string,
  ): Promise<SerialPlacement[]>;
  recallBlocks(
    tenantId: string,
    body: RecallBlockRequest,
    bearerToken: string,
  ): Promise<RecallBlockResult>;
  createOrderReturn(
    tenantId: string,
    orderId: string,
    body: CreateOrderReturn,
    bearerToken: string,
  ): Promise<RecallOrderReturn>;
  quarantineFaultyLot(
    tenantId: string,
    lotId: string,
    body: FaultyLotRequest,
    bearerToken: string,
  ): Promise<FaultyLotResult>;
  createRefund(
    tenantId: string,
    body: CreateRefund,
    bearerToken: string,
  ): Promise<RecallRefundUpstream>;
}

export class RecallClientError extends Error {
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
const FINANCE_URL = (): string => process.env.FINANCE_URL ?? "http://localhost:3004";

async function request<T>(
  base: string,
  path: string,
  body: unknown,
  bearerToken: string,
  service: string,
): Promise<T> {
  if (!bearerToken) {
    throw new RecallClientError(
      502,
      "UPSTREAM_UNAUTHORIZED",
      `no bearer token to forward to ${service}`,
    );
  }
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    throw new RecallClientError(502, "UPSTREAM_UNAVAILABLE", `${service} service unreachable`);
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
    throw new RecallClientError(
      res.status,
      typeof err?.code === "string" ? err.code : "UPSTREAM_SYNC_FAILED",
      typeof err?.message === "string"
        ? err.message
        : `${service} rejected the request with ${res.status}`,
    );
  }
  return parsed as T;
}

export const DEFAULT_RECALL_CLIENT: RecallClient = {
  async serialPlacements(tenantId, serials, bearerToken) {
    const result = await request<SerialPlacement[] | { placements: SerialPlacement[] }>(
      ORDERS_URL(),
      `/api/v1/tenants/${tenantId}/delivery/serial-placements`,
      { serials },
      bearerToken,
      "orders",
    );
    return Array.isArray(result) ? result : (result?.placements ?? []);
  },
  recallBlocks(tenantId, body, bearerToken) {
    return request<RecallBlockResult>(
      ORDERS_URL(),
      `/api/v1/tenants/${tenantId}/delivery/recall-blocks`,
      body,
      bearerToken,
      "orders",
    );
  },
  createOrderReturn(tenantId, orderId, body, bearerToken) {
    return request<RecallOrderReturn>(
      ORDERS_URL(),
      `/api/v1/tenants/${tenantId}/orders/${orderId}/returns`,
      body,
      bearerToken,
      "orders",
    );
  },
  quarantineFaultyLot(tenantId, lotId, body, bearerToken) {
    return request<FaultyLotResult>(
      INVENTORY_URL(),
      `/api/v1/tenants/${tenantId}/stock/lots/${lotId}/quarantine-faulty`,
      body,
      bearerToken,
      "inventory",
    );
  },
  createRefund(tenantId, body, bearerToken) {
    return request<RecallRefundUpstream>(
      FINANCE_URL(),
      `/api/v1/tenants/${tenantId}/refunds`,
      body,
      bearerToken,
      "finance",
    );
  },
};
