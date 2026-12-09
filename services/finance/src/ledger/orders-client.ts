/**
 * Orders client for collections (M5): a collection is only taken
 * against a real order, so the finance service reads the order from
 * the Orders service first and snapshots its total + currency.
 *
 *   GET {ORDERS_URL}/api/v1/tenants/:tenantId/orders/:orderId
 *
 * The caller's bearer token is forwarded (the Orders guard re-checks
 * membership/roles); a call without a token is refused locally
 * (fail-closed). Injectable like the other cross-service clients so
 * unit tests substitute a stub.
 */

export const ORDERS_CLIENT = "ORDERS_CLIENT";

export interface OrderSnapshot {
  orderId: string;
  /** Order grand total (Orders `totalAmount`), VND whole dong. */
  orderTotal: number;
  currency: string;
}

export interface OrdersClient {
  getOrder(tenantId: string, orderId: string, bearerToken: string): Promise<OrderSnapshot>;
}

export class OrdersClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const ORDERS_URL = (): string => process.env.ORDERS_URL ?? "http://localhost:3001";

export const DEFAULT_ORDERS_CLIENT: OrdersClient = {
  async getOrder(tenantId, orderId, bearerToken) {
    if (!bearerToken) {
      throw new OrdersClientError(
        502,
        "UPSTREAM_UNAUTHORIZED",
        "no bearer token to forward to orders",
      );
    }
    let res: Response;
    try {
      res = await fetch(`${ORDERS_URL()}/api/v1/tenants/${tenantId}/orders/${orderId}`, {
        headers: { authorization: `Bearer ${bearerToken}` },
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new OrdersClientError(502, "UPSTREAM_UNAVAILABLE", "orders service unreachable");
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
      throw new OrdersClientError(
        res.status,
        typeof err?.code === "string" ? err.code : "UPSTREAM_SYNC_FAILED",
        typeof err?.message === "string"
          ? err.message
          : `orders rejected the request with ${res.status}`,
      );
    }
    const order = parsed as {
      id?: unknown;
      totalAmount?: unknown;
      total?: unknown;
      orderTotal?: unknown;
      currency?: unknown;
    } | null;
    const total = order?.totalAmount ?? order?.orderTotal ?? order?.total;
    if (!order || typeof total !== "number" || typeof order.currency !== "string") {
      throw new OrdersClientError(502, "UPSTREAM_SYNC_FAILED", "orders returned an invalid order");
    }
    return {
      orderId: typeof order.id === "string" ? order.id : orderId,
      orderTotal: total,
      currency: order.currency,
    };
  },
};
