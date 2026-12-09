/**
 * Orders client for warranty (M7), injectable like the production
 * client. The single call resolves where serials were delivered
 * (order / shipment / customer / POD time) so a warranty record can
 * be materialized lazily when POD-time registration was missed.
 * The user's bearer token is forwarded; a call without a token is
 * refused locally (fail-closed). Any non-2xx or network failure
 * throws WarrantyClientError carrying the upstream {code,message}
 * when present.
 *
 *   POST {ORDERS_URL}/api/v1/tenants/:tenantId/delivery/serial-placements
 *        body { serials: string[] } -> SerialPlacement[]
 *
 * NOTE (M7 parallel build): the recall/warranty contract types live
 * in packages/contracts (recall.ts). They are mirrored structurally
 * here so this module compiles regardless of contract-build timing;
 * swap for `import type { SerialPlacement } from
 * "@factorymesh/contracts"` once that lands — shapes are identical.
 */

export const WARRANTY_CLIENT = "WARRANTY_CLIENT";

/** Mirror of the contracts SerialPlacement (recall.ts). */
export interface SerialPlacement {
  serial: string;
  orderId: string;
  orderCode: string;
  customerId?: string;
  customerName?: string;
  shipmentId: string;
  shipmentCode: string;
  shipmentStatus: string;
  deliveredAt?: string;
  itemId: string;
  active: boolean;
}

export interface WarrantyClient {
  serialPlacements(
    tenantId: string,
    serials: string[],
    bearerToken: string,
  ): Promise<SerialPlacement[]>;
}

export class WarrantyClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const ORDERS_URL = (): string => process.env.ORDERS_URL ?? "http://localhost:3001";

export const DEFAULT_WARRANTY_CLIENT: WarrantyClient = {
  async serialPlacements(tenantId, serials, bearerToken) {
    if (!bearerToken) {
      throw new WarrantyClientError(
        502,
        "UPSTREAM_UNAUTHORIZED",
        "no bearer token to forward to orders",
      );
    }
    let res: Response;
    try {
      res = await fetch(`${ORDERS_URL()}/api/v1/tenants/${tenantId}/delivery/serial-placements`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bearerToken}`,
        },
        body: JSON.stringify({ serials }),
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new WarrantyClientError(502, "UPSTREAM_UNAVAILABLE", "orders service unreachable");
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
      throw new WarrantyClientError(
        res.status,
        typeof err?.code === "string" ? err.code : "UPSTREAM_SYNC_FAILED",
        typeof err?.message === "string"
          ? err.message
          : `orders rejected the request with ${res.status}`,
      );
    }
    return Array.isArray(parsed) ? (parsed as SerialPlacement[]) : [];
  },
};
