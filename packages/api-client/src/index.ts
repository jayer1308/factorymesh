import type {
  AuthMeResponse,
  CreateThresholdRule,
  CsrfResponse,
  Device as ContractDevice,
  DeviceState as ContractDeviceState,
  QuarantineEntry as ContractQuarantineEntry,
  Reading as ContractReading,
  RegisterDevice,
  ServicesHealthResponse,
  TelemetryStats as ContractTelemetryStats,
  TelemetryStatus,
  ThresholdRule as ContractThresholdRule,
  Ticket as ContractTicket,
  TicketStatus,
} from "@factorymesh/contracts";

/** Org unit (branch / factory / warehouse / location), platform service. */
export interface OrgUnit {
  id: string;
  tenantId: string;
  kind: "branch" | "factory" | "warehouse" | "location";
  parentId: string | null;
  name: string;
  code: string;
}

export interface OrgUnitInput {
  kind: OrgUnit["kind"];
  parentId: string | null;
  name: string;
  code: string;
}

export interface OrgUnitUpdate {
  parentId?: string | null;
  name?: string;
  code?: string;
}

/** Tenant, platform service. */
export interface Tenant {
  id: string;
  code: string;
  name: string;
}

/** Partner (customer / supplier), orders service. */
export interface Partner {
  id: string;
  tenantId: string;
  type: "customer" | "supplier";
  name: string;
  code: string;
}

export interface PartnerInput {
  type: Partner["type"];
  name: string;
  code: string;
}

export interface PartnerUpdate {
  name?: string;
  code?: string;
}

/** Item, inventory service. */
export interface Item {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  baseUom: string;
}

export interface ItemInput {
  code: string;
  name: string;
  baseUom: string;
}

export interface ItemUpdate {
  name?: string;
  baseUom?: string;
}

/** BOM version, manufacturing service. */
export interface BomLine {
  componentItemId: string;
  qty: number;
  uom: string;
}

export interface BomVersion {
  id: string;
  tenantId: string;
  itemId: string;
  version: number;
  lines: BomLine[];
}

export interface BomInput {
  itemId: string;
  lines: BomLine[];
}

export interface BomUpdate {
  lines: BomLine[];
}

/** Error thrown by the typed client on transport or HTTP failures. */
export class ApiClientError extends Error {
  readonly status?: number;
  /** Upstream error code (e.g. SHIP_CONFLICT) when the body carried one. */
  readonly code?: string;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
  }
}

async function fetchJson(url: string, timeoutMs: number): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new ApiClientError(
      `Request to ${url} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return response;
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${path}`;
}

/**
 * GET /api/services/health from the BFF.
 * `baseUrl` is the BFF origin ("" for same-origin in the browser).
 * Throws ApiClientError on non-2xx responses.
 */
export async function getServicesHealth(baseUrl: string): Promise<ServicesHealthResponse> {
  const response = await fetchJson(joinUrl(baseUrl, "/api/services/health"), 5000);
  if (!response.ok) {
    throw new ApiClientError(
      `GET /api/services/health failed with status ${response.status}`,
      response.status,
    );
  }
  return (await response.json()) as ServicesHealthResponse;
}

/** GET /health of a single service (BFF or any backend service). */
export async function getHealth(
  baseUrl: string,
): Promise<{ service: string; status: string; version: string }> {
  const response = await fetchJson(joinUrl(baseUrl, "/health"), 5000);
  if (!response.ok) {
    throw new ApiClientError(`GET /health failed with status ${response.status}`, response.status);
  }
  return (await response.json()) as {
    service: string;
    status: string;
    version: string;
  };
}

/** Shared JSON request helper: throws ApiClientError on non-2xx. */
async function requestJson<T>(
  baseUrl: string,
  path: string,
  init: RequestInit & { csrfToken?: string } = {},
): Promise<T> {
  const { csrfToken, ...requestInit } = init;
  const headers: Record<string, string> = {
    ...(requestInit.headers as Record<string, string> | undefined),
  };
  if (csrfToken) {
    headers["X-CSRF-Token"] = csrfToken;
  }
  if (requestInit.body !== undefined && !headers["content-type"]) {
    headers["content-type"] = "application/json";
  }
  const response = await fetchJsonWithInit(joinUrl(baseUrl, path), 5000, {
    ...requestInit,
    headers,
  });
  if (!response.ok) {
    // Surface the upstream { code, message } body when present so callers
    // can distinguish e.g. 409 SHIP_CONFLICT from other failures.
    let code: string | undefined;
    let message = `${requestInit.method ?? "GET"} ${path} failed with status ${response.status}`;
    try {
      const body = (await response.clone().json()) as { code?: unknown; message?: unknown };
      if (typeof body.code === "string") {
        code = body.code;
      }
      if (typeof body.message === "string" && body.message.length > 0) {
        message = body.message;
      }
    } catch {
      // Non-JSON error body: keep the generic message.
    }
    throw new ApiClientError(message, response.status, code);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

async function fetchJsonWithInit(
  url: string,
  timeoutMs: number,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new ApiClientError(
      `Request to ${url} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** GET /api/auth/me — session info (user, memberships, selected tenant). */
export async function getAuthMe(baseUrl: string): Promise<AuthMeResponse> {
  return requestJson<AuthMeResponse>(baseUrl, "/api/auth/me");
}

/** GET /api/auth/csrf — per-session CSRF token (kept in memory only). */
export async function getCsrfToken(baseUrl: string): Promise<string> {
  const body = await requestJson<CsrfResponse>(baseUrl, "/api/auth/csrf");
  return body.csrfToken;
}

/** POST /api/auth/logout — destroys the server-side session. */
export async function logout(baseUrl: string, csrfToken: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(baseUrl, "/api/auth/logout", {
    method: "POST",
    csrfToken,
  });
}

/** POST /api/auth/select-tenant — switch the session's selected tenant. */
export async function selectTenant(
  baseUrl: string,
  tenantId: string,
  csrfToken: string,
): Promise<AuthMeResponse> {
  return requestJson<AuthMeResponse>(baseUrl, "/api/auth/select-tenant", {
    method: "POST",
    body: JSON.stringify({ tenantId }),
    csrfToken,
  });
}

/** GET /api/v1/tenants (platform_admin only). */
export async function listTenants(baseUrl: string): Promise<Tenant[]> {
  return requestJson<Tenant[]>(baseUrl, "/api/v1/tenants");
}

/** GET /api/v1/tenants/:tenantId/org-units (optional ?kind= filter). */
export async function listOrgUnits(
  baseUrl: string,
  tenantId: string,
  kind?: OrgUnit["kind"],
): Promise<OrgUnit[]> {
  const query = kind ? `?kind=${encodeURIComponent(kind)}` : "";
  return requestJson<OrgUnit[]>(baseUrl, `/api/v1/tenants/${tenantId}/org-units${query}`);
}

/** POST /api/v1/tenants/:tenantId/org-units */
export async function createOrgUnit(
  baseUrl: string,
  tenantId: string,
  input: OrgUnitInput,
  csrfToken: string,
): Promise<OrgUnit> {
  return requestJson<OrgUnit>(baseUrl, `/api/v1/tenants/${tenantId}/org-units`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** PATCH /api/v1/tenants/:tenantId/org-units/:unitId */
export async function updateOrgUnit(
  baseUrl: string,
  tenantId: string,
  unitId: string,
  input: OrgUnitUpdate,
  csrfToken: string,
): Promise<OrgUnit> {
  return requestJson<OrgUnit>(baseUrl, `/api/v1/tenants/${tenantId}/org-units/${unitId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** DELETE /api/v1/tenants/:tenantId/org-units/:unitId */
export async function deleteOrgUnit(
  baseUrl: string,
  tenantId: string,
  unitId: string,
  csrfToken: string,
): Promise<void> {
  await requestJson<void>(baseUrl, `/api/v1/tenants/${tenantId}/org-units/${unitId}`, {
    method: "DELETE",
    csrfToken,
  });
}

/** GET /api/v1/tenants/:tenantId/partners */
export async function listPartners(baseUrl: string, tenantId: string): Promise<Partner[]> {
  return requestJson<Partner[]>(baseUrl, `/api/v1/tenants/${tenantId}/partners`);
}

/** POST /api/v1/tenants/:tenantId/partners */
export async function createPartner(
  baseUrl: string,
  tenantId: string,
  input: PartnerInput,
  csrfToken: string,
): Promise<Partner> {
  return requestJson<Partner>(baseUrl, `/api/v1/tenants/${tenantId}/partners`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** PATCH /api/v1/tenants/:tenantId/partners/:partnerId */
export async function updatePartner(
  baseUrl: string,
  tenantId: string,
  partnerId: string,
  input: PartnerUpdate,
  csrfToken: string,
): Promise<Partner> {
  return requestJson<Partner>(baseUrl, `/api/v1/tenants/${tenantId}/partners/${partnerId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** DELETE /api/v1/tenants/:tenantId/partners/:partnerId */
export async function deletePartner(
  baseUrl: string,
  tenantId: string,
  partnerId: string,
  csrfToken: string,
): Promise<void> {
  await requestJson<void>(baseUrl, `/api/v1/tenants/${tenantId}/partners/${partnerId}`, {
    method: "DELETE",
    csrfToken,
  });
}

/** GET /api/v1/tenants/:tenantId/items */
export async function listItems(baseUrl: string, tenantId: string): Promise<Item[]> {
  return requestJson<Item[]>(baseUrl, `/api/v1/tenants/${tenantId}/items`);
}

/** POST /api/v1/tenants/:tenantId/items */
export async function createItem(
  baseUrl: string,
  tenantId: string,
  input: ItemInput,
  csrfToken: string,
): Promise<Item> {
  return requestJson<Item>(baseUrl, `/api/v1/tenants/${tenantId}/items`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** PATCH /api/v1/tenants/:tenantId/items/:itemId */
export async function updateItem(
  baseUrl: string,
  tenantId: string,
  itemId: string,
  input: ItemUpdate,
  csrfToken: string,
): Promise<Item> {
  return requestJson<Item>(baseUrl, `/api/v1/tenants/${tenantId}/items/${itemId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** DELETE /api/v1/tenants/:tenantId/items/:itemId */
export async function deleteItem(
  baseUrl: string,
  tenantId: string,
  itemId: string,
  csrfToken: string,
): Promise<void> {
  await requestJson<void>(baseUrl, `/api/v1/tenants/${tenantId}/items/${itemId}`, {
    method: "DELETE",
    csrfToken,
  });
}

/** GET /api/v1/tenants/:tenantId/boms (latest version of each BOM). */
export async function listBoms(baseUrl: string, tenantId: string): Promise<BomVersion[]> {
  return requestJson<BomVersion[]>(baseUrl, `/api/v1/tenants/${tenantId}/boms`);
}

/** GET /api/v1/tenants/:tenantId/boms/:bomId (latest version). */
export async function getBom(
  baseUrl: string,
  tenantId: string,
  bomId: string,
): Promise<BomVersion> {
  return requestJson<BomVersion>(baseUrl, `/api/v1/tenants/${tenantId}/boms/${bomId}`);
}

/** GET /api/v1/tenants/:tenantId/boms/:bomId/versions/:version (read-only old version). */
export async function getBomVersion(
  baseUrl: string,
  tenantId: string,
  bomId: string,
  version: number,
): Promise<BomVersion> {
  return requestJson<BomVersion>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/boms/${bomId}/versions/${version}`,
  );
}

/** POST /api/v1/tenants/:tenantId/boms (creates version 1). */
export async function createBom(
  baseUrl: string,
  tenantId: string,
  input: BomInput,
  csrfToken: string,
): Promise<BomVersion> {
  return requestJson<BomVersion>(baseUrl, `/api/v1/tenants/${tenantId}/boms`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** PATCH /api/v1/tenants/:tenantId/boms/:bomId (creates version N+1). */
export async function updateBom(
  baseUrl: string,
  tenantId: string,
  bomId: string,
  input: BomUpdate,
  csrfToken: string,
): Promise<BomVersion> {
  return requestJson<BomVersion>(baseUrl, `/api/v1/tenants/${tenantId}/boms/${bomId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/* ------------------------------------------------------------------ */
/* M2 sales + inventory + finance (GOAL-003)                           */
/*                                                                     */
/* Shapes follow the M2 coordinator contract (docs/goals/GOAL-003.json */
/* + factorymesh-coord-notes-m2.md). The orders/inventory/finance      */
/* services (W1/W2) own the server side; if a field name differs       */
/* there, this client is the reconciliation point — the field names    */
/* below are the ones the SPA relies on.                               */
/* ------------------------------------------------------------------ */

/**
 * Intervention 1 (GOAL-005) "box of 10" document-line unit: the only
 * packaging unit. On input, `uom: "box-of-10"` means qty is boxes and
 * unitPrice is per box; omit uom for the item's base unit. On output,
 * qty/qtyOrdered/qtyReceived are always BASE quantities, and box lines
 * additionally carry the recorded conversion (all four fields); base
 * lines carry none of them.
 */
export type DocumentLineUom = "box-of-10";

export interface LineConversion {
  uom?: DocumentLineUom;
  conversionFactor?: 10;
  uomQty?: number;
  baseQty?: number;
}

/** One line of a quote (price/quantity as entered by sales). */
export interface QuoteLineInput {
  itemId: string;
  qty: number;
  unitPrice: number;
  uom?: DocumentLineUom;
}

export interface QuoteLine extends Omit<QuoteLineInput, "qty">, LineConversion {
  id?: string;
  /** Base quantity (boxes x 10 on a box-of-10 line). */
  qty: number;
}

export type QuoteStatus = "draft" | "confirmed" | "converted" | "cancelled";

/** Quote, orders service. */
export interface Quote {
  id: string;
  tenantId: string;
  partnerId: string | null;
  status: QuoteStatus;
  lines: QuoteLine[];
  totalAmount: number;
  createdAt: string;
}

export interface QuoteInput {
  partnerId: string;
  lines: QuoteLineInput[];
}

export type OrderStatus =
  "draft" | "confirmed" | "reserved" | "partially_shipped" | "shipped" | "closed" | "cancelled";

/** One order line with the reconciled quantities (R-3). */
export interface OrderLine extends LineConversion {
  id: string;
  itemId: string;
  /** Base quantity (boxes x 10 on a box-of-10 line). */
  qtyOrdered: number;
  qtyReserved: number;
  qtyShipped: number;
  qtyReturned: number;
  qtyCancelled: number;
  unitPrice: number;
}

export interface OrderLineInput {
  itemId: string;
  qty: number;
  unitPrice: number;
  uom?: DocumentLineUom;
}

/** Sales order, orders service. */
export interface Order {
  id: string;
  tenantId: string;
  quoteId: string | null;
  partnerId: string | null;
  status: OrderStatus;
  lines: OrderLine[];
  totalAmount: number;
  revision: number;
  createdAt: string;
}

export interface OrderInput {
  partnerId: string;
  lines: OrderLineInput[];
  quoteId?: string;
}

/** One immutable revision of an order (R-5). */
export interface OrderRevision {
  revision: number;
  lines: (OrderLineInput & LineConversion)[];
  totalAmount: number;
  createdAt: string;
}

/** Demand created by a shortage (R-4): never phantom stock. */
export interface Demand {
  id: string;
  tenantId: string;
  orderId: string | null;
  itemId: string;
  qty: number;
  kind: "purchase" | "production";
  status: string;
  createdAt: string;
}

/** Stock reservation, inventory service. */
export interface Reservation {
  id: string;
  tenantId: string;
  itemId: string;
  warehouseId: string;
  orderId: string | null;
  orderLineId: string | null;
  qty: number;
  status: "active" | "expired" | "released" | "consumed";
  expiresAt: string;
  createdAt: string;
}

export interface ReservationInput {
  orderId: string;
  lineId: string;
  itemId: string;
  warehouseId: string;
  qty: number;
  expiresInSec?: number;
  correlationId?: string;
}

/** One stock row, inventory service. */
export interface StockRow {
  tenantId: string;
  itemId: string;
  warehouseId: string;
  onHand: number;
  reserved: number;
}

/** Append-only stock movement, inventory service. */
export interface StockMovement {
  id: string;
  tenantId: string;
  itemId: string;
  warehouseId: string;
  kind: "receive" | "reserve" | "release" | "ship" | "adjust" | "expire";
  qty: number;
  refType: string;
  refId: string;
  occurredAt: string;
}

/** Payment, finance service (simulated adapter in M2). */
export interface Payment {
  id: string;
  tenantId: string;
  orderId: string;
  amount: number;
  /** Explicit money currency (intervention 4): VND whole dong. */
  currency: "VND";
  status: "pending" | "paid" | "failed" | "refunded";
  reference: string;
  createdAt: string;
}

export interface PaymentInput {
  orderId: string;
  amount: number;
  /** Omit for the VND default (old-shape payloads still parse). */
  currency?: "VND";
}

/** Idempotency key for ship (and other) mutations (R-6). */
export function newClientMutationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `cm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/* Quotes ------------------------------------------------------------ */

/** GET /api/v1/tenants/:tenantId/quotes */
export async function listQuotes(baseUrl: string, tenantId: string): Promise<Quote[]> {
  return requestJson<Quote[]>(baseUrl, `/api/v1/tenants/${tenantId}/quotes`);
}

/** GET /api/v1/tenants/:tenantId/quotes/:quoteId */
export async function getQuote(baseUrl: string, tenantId: string, quoteId: string): Promise<Quote> {
  return requestJson<Quote>(baseUrl, `/api/v1/tenants/${tenantId}/quotes/${quoteId}`);
}

/** POST /api/v1/tenants/:tenantId/quotes */
export async function createQuote(
  baseUrl: string,
  tenantId: string,
  input: QuoteInput,
  csrfToken: string,
): Promise<Quote> {
  return requestJson<Quote>(baseUrl, `/api/v1/tenants/${tenantId}/quotes`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** POST /api/v1/tenants/:tenantId/quotes/:quoteId/confirm */
export async function confirmQuote(
  baseUrl: string,
  tenantId: string,
  quoteId: string,
  csrfToken: string,
): Promise<Quote> {
  return requestJson<Quote>(baseUrl, `/api/v1/tenants/${tenantId}/quotes/${quoteId}/confirm`, {
    method: "POST",
    csrfToken,
  });
}

/* Orders ------------------------------------------------------------ */

/** GET /api/v1/tenants/:tenantId/orders */
export async function listOrders(baseUrl: string, tenantId: string): Promise<Order[]> {
  return requestJson<Order[]>(baseUrl, `/api/v1/tenants/${tenantId}/orders`);
}

/** GET /api/v1/tenants/:tenantId/orders/:orderId */
export async function getOrder(baseUrl: string, tenantId: string, orderId: string): Promise<Order> {
  return requestJson<Order>(baseUrl, `/api/v1/tenants/${tenantId}/orders/${orderId}`);
}

/** POST /api/v1/tenants/:tenantId/orders */
export async function createOrder(
  baseUrl: string,
  tenantId: string,
  input: OrderInput,
  csrfToken: string,
): Promise<Order> {
  return requestJson<Order>(baseUrl, `/api/v1/tenants/${tenantId}/orders`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** POST /api/v1/tenants/:tenantId/orders/:orderId/confirm (starts the saga) */
export async function confirmOrder(
  baseUrl: string,
  tenantId: string,
  orderId: string,
  csrfToken: string,
): Promise<Order> {
  return requestJson<Order>(baseUrl, `/api/v1/tenants/${tenantId}/orders/${orderId}/confirm`, {
    method: "POST",
    csrfToken,
  });
}

/**
 * PATCH /api/v1/tenants/:tenantId/orders/:orderId — price/quantity change.
 * Creates a new revision; the old revision stays retrievable.
 */
export async function reviseOrder(
  baseUrl: string,
  tenantId: string,
  orderId: string,
  input: { lines: OrderLineInput[] },
  csrfToken: string,
): Promise<Order> {
  return requestJson<Order>(baseUrl, `/api/v1/tenants/${tenantId}/orders/${orderId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/**
 * POST /api/v1/tenants/:tenantId/orders/:orderId/ship.
 * `clientMutationId` is the idempotency key: a retried/replayed ship with
 * the same key returns the original result instead of shipping twice.
 * A ship that would exceed the remaining quantity fails with
 * 409 SHIP_CONFLICT (ApiClientError.code === "SHIP_CONFLICT").
 */
export async function shipOrder(
  baseUrl: string,
  tenantId: string,
  orderId: string,
  input: { lineId: string; qty: number; clientMutationId: string },
  csrfToken: string,
): Promise<Order> {
  return requestJson<Order>(baseUrl, `/api/v1/tenants/${tenantId}/orders/${orderId}/ship`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** POST /api/v1/tenants/:tenantId/orders/:orderId/close */
export async function closeOrder(
  baseUrl: string,
  tenantId: string,
  orderId: string,
  csrfToken: string,
): Promise<Order> {
  return requestJson<Order>(baseUrl, `/api/v1/tenants/${tenantId}/orders/${orderId}/close`, {
    method: "POST",
    csrfToken,
  });
}

/** POST /api/v1/tenants/:tenantId/orders/:orderId/cancel */
export async function cancelOrder(
  baseUrl: string,
  tenantId: string,
  orderId: string,
  csrfToken: string,
): Promise<Order> {
  return requestJson<Order>(baseUrl, `/api/v1/tenants/${tenantId}/orders/${orderId}/cancel`, {
    method: "POST",
    csrfToken,
  });
}

/** GET /api/v1/tenants/:tenantId/orders/:orderId/revisions */
export async function listOrderRevisions(
  baseUrl: string,
  tenantId: string,
  orderId: string,
): Promise<OrderRevision[]> {
  return requestJson<OrderRevision[]>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/orders/${orderId}/revisions`,
  );
}

/** GET /api/v1/tenants/:tenantId/orders/:orderId/revisions/:rev */
export async function getOrderRevision(
  baseUrl: string,
  tenantId: string,
  orderId: string,
  revision: number,
): Promise<OrderRevision> {
  return requestJson<OrderRevision>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/orders/${orderId}/revisions/${revision}`,
  );
}

/* Demands ----------------------------------------------------------- */

/** GET /api/v1/tenants/:tenantId/demands */
export async function listDemands(baseUrl: string, tenantId: string): Promise<Demand[]> {
  return requestJson<Demand[]>(baseUrl, `/api/v1/tenants/${tenantId}/demands`);
}

/* Reservations + stock (inventory) ---------------------------------- */

/** GET /api/v1/tenants/:tenantId/reservations/:reservationId */
export async function getReservation(
  baseUrl: string,
  tenantId: string,
  reservationId: string,
): Promise<Reservation> {
  return requestJson<Reservation>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/reservations/${reservationId}`,
  );
}

/** POST /api/v1/tenants/:tenantId/reservations */
export async function createReservation(
  baseUrl: string,
  tenantId: string,
  input: ReservationInput,
  csrfToken: string,
): Promise<Reservation> {
  return requestJson<Reservation>(baseUrl, `/api/v1/tenants/${tenantId}/reservations`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** POST /api/v1/tenants/:tenantId/reservations/:reservationId/release */
export async function releaseReservation(
  baseUrl: string,
  tenantId: string,
  reservationId: string,
  csrfToken: string,
): Promise<Reservation> {
  return requestJson<Reservation>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/reservations/${reservationId}/release`,
    { method: "POST", csrfToken },
  );
}

/** POST /api/v1/tenants/:tenantId/reservations/:reservationId/consume { qty } */
export async function consumeReservation(
  baseUrl: string,
  tenantId: string,
  reservationId: string,
  qty: number,
  csrfToken: string,
): Promise<Reservation> {
  return requestJson<Reservation>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/reservations/${reservationId}/consume`,
    { method: "POST", body: JSON.stringify({ qty }), csrfToken },
  );
}

/** GET /api/v1/tenants/:tenantId/stock?itemId=&warehouseId= */
export async function getStock(
  baseUrl: string,
  tenantId: string,
  filter?: { itemId?: string; warehouseId?: string },
): Promise<StockRow[]> {
  const query = new URLSearchParams();
  if (filter?.itemId) {
    query.set("itemId", filter.itemId);
  }
  if (filter?.warehouseId) {
    query.set("warehouseId", filter.warehouseId);
  }
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return requestJson<StockRow[]>(baseUrl, `/api/v1/tenants/${tenantId}/stock${suffix}`);
}

/** GET /api/v1/tenants/:tenantId/stock-movements */
export async function listStockMovements(
  baseUrl: string,
  tenantId: string,
): Promise<StockMovement[]> {
  return requestJson<StockMovement[]>(baseUrl, `/api/v1/tenants/${tenantId}/stock-movements`);
}

/* Payments (finance) ------------------------------------------------- */

/** POST /api/v1/tenants/:tenantId/payments (simulated adapter in M2) */
export async function createPayment(
  baseUrl: string,
  tenantId: string,
  input: PaymentInput,
  csrfToken: string,
): Promise<Payment> {
  return requestJson<Payment>(baseUrl, `/api/v1/tenants/${tenantId}/payments`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** GET /api/v1/tenants/:tenantId/payments/:paymentId */
export async function getPayment(
  baseUrl: string,
  tenantId: string,
  paymentId: string,
): Promise<Payment> {
  return requestJson<Payment>(baseUrl, `/api/v1/tenants/${tenantId}/payments/${paymentId}`);
}

/* ------------------------------------------------------------------ */
/* M3 purchasing + incoming QC (GOAL-004)                              */
/*                                                                     */
/* Shapes mirror packages/contracts/src/purchasing.ts (PR/PO/receipt) */
/* and packages/contracts/src/manufacturing.ts (QC inspection)         */
/* exactly — field names, statuses and per-line quantities are the     */
/* ones the SPA relies on; if a service body differs, this client is   */
/* the reconciliation point (same rule as the M2 section above).        */
/* Routes follow the M1/M2 tenant-scoped convention:                   */
/*   /api/v1/tenants/:tenantId/prs | pos | receipts (purchasing :3009) */
/*   /api/v1/tenants/:tenantId/qc/... (manufacturing :3003)            */
/* The BFF proxy (apps/web/bff/src/proxy/proxy.ts) routes those       */
/* resources to the two services.                                      */
/* ------------------------------------------------------------------ */

export type PrStatus = "draft" | "approved" | "converted";

/** One PR line (price/quantity as entered by purchasing). */
export interface PrLineInput {
  itemId: string;
  qty: number;
  unitPrice: number;
  uom?: DocumentLineUom;
}

export interface PrLine extends Omit<PrLineInput, "qty">, LineConversion {
  id: string;
  prId: string;
  itemCode?: string;
  /** Base quantity (boxes x 10 on a box-of-10 line). */
  qty: number;
  lineTotal: number;
}

/** Purchase requisition, purchasing service. */
export interface PurchaseRequisition {
  id: string;
  tenantId: string;
  supplierId: string;
  code: string;
  status: PrStatus;
  requestedBy: string;
  approvedBy: string | null;
  totalAmount: number;
  createdAt: string;
  updatedAt: string;
  lines: PrLine[];
}

export interface PrInput {
  supplierId: string;
  requestedBy: string;
  lines: PrLineInput[];
}

export type PoStatus = "open" | "partially_received" | "fully_received" | "cancelled";

/** One PO line with the reconciled quantities (R-1/R-4/R-5). */
export interface PoLine extends LineConversion {
  id: string;
  poId: string;
  prLineId: string | null;
  itemId: string;
  itemCode?: string;
  /** Base quantity (boxes x 10 on a box-of-10 line). */
  qtyOrdered: number;
  qtyReceived: number;
  qtyQcPassed: number;
  qtyQcFailed: number;
  qtyCancelled: number;
  unitPrice: number;
  lineTotal: number;
}

/** Purchase order, purchasing service. */
export interface PurchaseOrder {
  id: string;
  tenantId: string;
  prId: string;
  supplierId: string;
  code: string;
  status: PoStatus;
  totalAmount: number;
  createdAt: string;
  updatedAt: string;
  lines: PoLine[];
}

export interface ReceivePoLineInput {
  itemId: string;
  qty: number;
  warehouseId: string;
  /** "box-of-10" = qty is boxes received; omit for base units. */
  uom?: DocumentLineUom;
}

export interface ReceivePoInput {
  lines: ReceivePoLineInput[];
  /**
   * Intervention 2 (GOAL-006): required by the backend iff a line
   * over-receives (within the tenant's tolerance policy); omit otherwise.
   */
  overReceiptReason?: string;
}

/**
 * Over-receipt tolerance policy, purchasing service (GOAL-006).
 * Tenant-scoped; `version` increments on every change. No policy
 * configured means zero tolerance (GET answers 404).
 */
export interface OverReceiptPolicy {
  tenantId: string;
  /** Allowed over-receipt as a percent of the ordered qty, 0..100. */
  tolerancePercent: number;
  /** Absolute cap on the over-received qty; null = no cap. */
  maxOverQty: number | null;
  version: number;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface OverReceiptPolicyInput {
  tolerancePercent: number;
  maxOverQty?: number | null;
}

export interface CancelPoLineInput {
  itemId: string;
  qty: number;
}

export type ReceiptStatus = "pending_qc" | "partially_inspected" | "inspected";
export type ReceiptLineQcResult = "pending" | "pass" | "fail";
export type QcDisposition = "return" | "scrap";

/** One received line, in QC-hold until its QC outcome is decided. */
export interface ReceiptLine extends LineConversion {
  id: string;
  receiptId: string;
  poLineId: string;
  itemId: string;
  warehouseId: string;
  /** Base quantity (boxes x 10 on a box-of-10 receipt). */
  qtyReceived: number;
  qtyQcPassed: number;
  qtyQcFailed: number;
  qtyDisposed: number;
  qcResult: ReceiptLineQcResult;
  disposition: QcDisposition | null;
  decidedBy: string | null;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * Intervention 2 (GOAL-006): present only when the line was
   * over-received within the tolerance policy; absent otherwise.
   */
  qtyOrdered?: number;
  qtyOverReceived?: number;
  overReceiptReason?: string;
  tolerancePolicyVersion?: number;
  tolerancePercent?: number;
}

/** Receipt, purchasing service. */
export interface Receipt {
  id: string;
  tenantId: string;
  poId: string;
  code: string;
  status: ReceiptStatus;
  createdAt: string;
  updatedAt: string;
  lines: ReceiptLine[];
}

export type QcResult = "pass" | "fail";
export type InspectionStatus = "draft" | "decided";

/** One receipt line as stored on a QC inspection. */
export interface InspectionLine {
  id: string;
  inspectionId: string;
  receiptLineId: string;
  result: QcResult | null;
  reason: string | null;
  disposition: QcDisposition | null;
  dispositionReason: string | null;
  dispositionDecidedBy: string | null;
  dispositionDecidedAt: string | null;
  decidedAt: string | null;
  createdAt: string;
}

/** QC inspection, manufacturing service. */
export interface QcInspection {
  id: string;
  tenantId: string;
  receiptId: string;
  inspectorId: string;
  status: InspectionStatus;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lines: InspectionLine[];
}

export interface QcDecideLineInput {
  receiptLineId: string;
  result: QcResult;
  reason?: string;
}

export interface QcDispositionLineInput {
  receiptLineId: string;
  disposition: QcDisposition;
  reason: string;
}

/** One QC audit entry (GET .../qc/audit, same shape as the platform audit log). */
export interface QcAuditEntry {
  id: string;
  tenantId: string;
  actorUserId: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  reason: string | null;
  correlationId: string | null;
  occurredAt: string;
}

/* Purchase requisitions ---------------------------------------------- */

/** GET /api/v1/tenants/:tenantId/prs */
export async function listPrs(baseUrl: string, tenantId: string): Promise<PurchaseRequisition[]> {
  return requestJson<PurchaseRequisition[]>(baseUrl, `/api/v1/tenants/${tenantId}/prs`);
}

/** GET /api/v1/tenants/:tenantId/prs/:prId */
export async function getPr(
  baseUrl: string,
  tenantId: string,
  prId: string,
): Promise<PurchaseRequisition> {
  return requestJson<PurchaseRequisition>(baseUrl, `/api/v1/tenants/${tenantId}/prs/${prId}`);
}

/** POST /api/v1/tenants/:tenantId/prs */
export async function createPr(
  baseUrl: string,
  tenantId: string,
  input: PrInput,
  csrfToken: string,
): Promise<PurchaseRequisition> {
  return requestJson<PurchaseRequisition>(baseUrl, `/api/v1/tenants/${tenantId}/prs`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** POST /api/v1/tenants/:tenantId/prs/:prId/approve */
export async function approvePr(
  baseUrl: string,
  tenantId: string,
  prId: string,
  approvedBy: string,
  csrfToken: string,
): Promise<PurchaseRequisition> {
  return requestJson<PurchaseRequisition>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/prs/${prId}/approve`,
    { method: "POST", body: JSON.stringify({ approvedBy }), csrfToken },
  );
}

/* Purchase orders ----------------------------------------------------- */

/** GET /api/v1/tenants/:tenantId/pos */
export async function listPos(baseUrl: string, tenantId: string): Promise<PurchaseOrder[]> {
  return requestJson<PurchaseOrder[]>(baseUrl, `/api/v1/tenants/${tenantId}/pos`);
}

/** GET /api/v1/tenants/:tenantId/pos/:poId */
export async function getPo(
  baseUrl: string,
  tenantId: string,
  poId: string,
): Promise<PurchaseOrder> {
  return requestJson<PurchaseOrder>(baseUrl, `/api/v1/tenants/${tenantId}/pos/${poId}`);
}

/** POST /api/v1/tenants/:tenantId/pos { prId } — an approved PR becomes a PO. */
export async function createPo(
  baseUrl: string,
  tenantId: string,
  prId: string,
  csrfToken: string,
): Promise<PurchaseOrder> {
  return requestJson<PurchaseOrder>(baseUrl, `/api/v1/tenants/${tenantId}/pos`, {
    method: "POST",
    body: JSON.stringify({ prId }),
    csrfToken,
  });
}

/**
 * POST /api/v1/tenants/:tenantId/pos/:poId/receive.
 * Goods land in QC-hold (never usable stock) until they pass QC.
 * Over-receipt (GOAL-006): within the tenant's tolerance policy and
 * with `overReceiptReason` it is accepted; beyond the tolerance (or
 * with no policy) it fails 400 OVER_RECEIPT, and within tolerance
 * without a reason 400 OVER_RECEIPT_REASON_REQUIRED.
 */
export async function receivePo(
  baseUrl: string,
  tenantId: string,
  poId: string,
  input: ReceivePoInput,
  csrfToken: string,
): Promise<Receipt> {
  return requestJson<Receipt>(baseUrl, `/api/v1/tenants/${tenantId}/pos/${poId}/receive`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/**
 * POST /api/v1/tenants/:tenantId/pos/:poId/cancel.
 * Cancels the unreceived quantity only; received history stays intact (R-5).
 */
export async function cancelPo(
  baseUrl: string,
  tenantId: string,
  poId: string,
  input: { lines: CancelPoLineInput[] },
  csrfToken: string,
): Promise<PurchaseOrder> {
  return requestJson<PurchaseOrder>(baseUrl, `/api/v1/tenants/${tenantId}/pos/${poId}/cancel`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/* Over-receipt tolerance policy (GOAL-006) ---------------------------- */

/**
 * GET /api/v1/tenants/:tenantId/over-receipt-policy.
 * Throws ApiClientError with status 404 when no policy is configured
 * (zero tolerance). The BFF also exposes the session-tenant alias
 * GET /api/purchasing/over-receipt-policy for the same resource.
 */
export async function getOverReceiptPolicy(
  baseUrl: string,
  tenantId: string,
): Promise<OverReceiptPolicy> {
  return requestJson<OverReceiptPolicy>(baseUrl, `/api/v1/tenants/${tenantId}/over-receipt-policy`);
}

/**
 * PUT /api/v1/tenants/:tenantId/over-receipt-policy.
 * Backend restricts this to company_admin + approver; the returned
 * policy carries the incremented version.
 */
export async function upsertOverReceiptPolicy(
  baseUrl: string,
  tenantId: string,
  input: OverReceiptPolicyInput,
  csrfToken: string,
): Promise<OverReceiptPolicy> {
  return requestJson<OverReceiptPolicy>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/over-receipt-policy`,
    { method: "PUT", body: JSON.stringify(input), csrfToken },
  );
}

/* Receipts ------------------------------------------------------------ */

/** GET /api/v1/tenants/:tenantId/receipts (optionally ?poId= to scope to one PO) */
export async function listReceipts(
  baseUrl: string,
  tenantId: string,
  poId?: string,
): Promise<Receipt[]> {
  const query = poId ? `?poId=${encodeURIComponent(poId)}` : "";
  return requestJson<Receipt[]>(baseUrl, `/api/v1/tenants/${tenantId}/receipts${query}`);
}

/** GET /api/v1/tenants/:tenantId/receipts/:receiptId */
export async function getReceipt(
  baseUrl: string,
  tenantId: string,
  receiptId: string,
): Promise<Receipt> {
  return requestJson<Receipt>(baseUrl, `/api/v1/tenants/${tenantId}/receipts/${receiptId}`);
}

/* Incoming QC (manufacturing) ----------------------------------------- */

/** POST /api/v1/tenants/:tenantId/qc/inspections { receiptId, inspectorId } */
export async function createQcInspection(
  baseUrl: string,
  tenantId: string,
  input: { receiptId: string; inspectorId: string },
  csrfToken: string,
): Promise<QcInspection> {
  return requestJson<QcInspection>(baseUrl, `/api/v1/tenants/${tenantId}/qc/inspections`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** GET /api/v1/tenants/:tenantId/qc/inspections/:inspectionId */
export async function getQcInspection(
  baseUrl: string,
  tenantId: string,
  inspectionId: string,
): Promise<QcInspection> {
  return requestJson<QcInspection>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/qc/inspections/${inspectionId}`,
  );
}

/**
 * POST /api/v1/tenants/:tenantId/qc/inspections/:inspectionId/decide.
 * Pass moves the line's hold to usable stock; fail keeps it in hold
 * until a disposition (return/scrap) is recorded.
 */
export async function decideQcInspection(
  baseUrl: string,
  tenantId: string,
  inspectionId: string,
  input: { lines: QcDecideLineInput[]; decidedBy: string },
  csrfToken: string,
): Promise<QcInspection> {
  return requestJson<QcInspection>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/qc/inspections/${inspectionId}/decide`,
    { method: "POST", body: JSON.stringify(input), csrfToken },
  );
}

/**
 * POST /api/v1/tenants/:tenantId/qc/inspections/:inspectionId/disposition.
 * Failed lines only: return to supplier, or scrap — with a reason (R-3).
 */
export async function dispositionQcInspection(
  baseUrl: string,
  tenantId: string,
  inspectionId: string,
  input: { lines: QcDispositionLineInput[]; decidedBy: string },
  csrfToken: string,
): Promise<QcInspection> {
  return requestJson<QcInspection>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/qc/inspections/${inspectionId}/disposition`,
    { method: "POST", body: JSON.stringify(input), csrfToken },
  );
}

/** GET /api/v1/tenants/:tenantId/qc/audit — QC decisions, newest first. */
export async function listQcAudit(baseUrl: string, tenantId: string): Promise<QcAuditEntry[]> {
  return requestJson<QcAuditEntry[]>(baseUrl, `/api/v1/tenants/${tenantId}/qc/audit`);
}

/* ------------------------------------------------------------------ */
/* M4 manufacturing (GOAL-007)                                         */
/*                                                                     */
/* Shapes follow the M4 coordinator contract: machines, work orders    */
/* (pinned BOM version + material snapshot + lot allocations),          */
/* production planning from demand, serial genealogy, and stock lots   */
/* (inventory). Routes are tenant-scoped under the BFF proxy:          */
/*   /machines, /work-orders, /production, /serials, /lots             */
/*     -> manufacturing :3003                                          */
/*   /stock/lots -> inventory :3002 (via the /stock resource)          */
/* Writes are role-gated server-side (production + company_admin).     */
/* ------------------------------------------------------------------ */

export type MachineStatus = "active" | "failed" | "maintenance";

/** Machine, manufacturing service. At most one running job per machine. */
export interface Machine {
  id: string;
  tenantId?: string;
  code: string;
  name: string;
  status: MachineStatus;
  currentWorkOrderId: string | null;
}

export interface MachineInput {
  code: string;
  name: string;
}

export type WorkOrderStatus =
  "planned" | "scheduled" | "running" | "paused" | "completed" | "cancelled";

/** One material line of the BOM snapshot pinned at work-order creation. */
export interface WorkOrderMaterial {
  componentItemId: string;
  qtyPerUnit: number;
  qtyRequired: number;
  uom: string;
}

/** Lot allocation against one material of a work order. */
export interface WorkOrderAllocation {
  id: string;
  itemId: string;
  lotId: string;
  lotCode: string;
  qtyAllocated: number;
  qtyConsumed: number;
  qtyReturned: number;
  qtyScrapped: number;
}

/** Work order, manufacturing service. */
export interface WorkOrder {
  id: string;
  tenantId?: string;
  code: string;
  itemId: string;
  warehouseId: string;
  /** BOM version issued at creation; later BOM edits never change it. */
  bomVersion: number;
  qtyPlanned: number;
  qtyProduced: number;
  qtyCancelled: number;
  status: WorkOrderStatus;
  machineId: string | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  materials: WorkOrderMaterial[];
  allocations: WorkOrderAllocation[];
}

export interface WorkOrderInput {
  itemId: string;
  warehouseId: string;
  qtyPlanned: number;
}

export interface PlanProductionInput {
  warehouseId: string;
  maxWorkOrderQty?: number;
}

export interface ScheduleWorkOrderInput {
  machineId: string;
  scheduledStart: string;
  scheduledEnd: string;
}

export type MaterialEventKind = "consume" | "return" | "scrap";

export interface MaterialEventInput {
  /** Work-order allocation id (not the inventory allocation id). */
  allocationId: string;
  kind: MaterialEventKind;
  qty: number;
  /** Required for scrap (recorded with the event). */
  reason?: string;
}

export interface AllocateWorkOrderInput {
  /** Generated when omitted; reuse the same key to retry safely. */
  idempotencyKey?: string;
  /** Omitted = allocate the remaining BOM need. */
  lines?: { itemId: string; lotId?: string; qty: number }[];
}

/** POST /production/plans result: created work orders + skipped demand. */
export interface ProductionPlanResult {
  created: WorkOrder[];
  skipped: {
    orderId: string;
    orderLineId: string;
    itemId: string;
    qty: number;
    reason: string;
  }[];
}

/** POST /work-orders/:id/produce result: updated WO + issued serials. */
export interface ProduceResult {
  workOrder: WorkOrder;
  serials: SerialTrace[];
}

/** Serial genealogy: one produced unit and the lots consumed into it. */
export interface SerialTrace {
  serial: string;
  workOrderCode: string;
  itemId: string;
  producedAt: string;
  consumedLots: { itemId: string; lotId: string; lotCode: string; qty: number }[];
}

/** One stock lot, inventory service (QC-hold quantity is never allocated). */
export interface StockLot {
  id: string;
  tenantId?: string;
  itemId: string;
  warehouseId: string;
  lotCode: string;
  qtyOnHand: number;
  qtyAllocated: number;
  qtyQcHold: number;
  sourceType?: string;
  sourceId?: string | null;
  /** M7: set when the lot is declared faulty (recall); stock is quarantined. */
  faultyAt?: string | null;
  faultyQuarantinedQty?: number;
}

/* Machines ------------------------------------------------------------ */

/** GET /api/v1/tenants/:tenantId/machines */
export async function listMachines(baseUrl: string, tenantId: string): Promise<Machine[]> {
  return requestJson<Machine[]>(baseUrl, `/api/v1/tenants/${tenantId}/machines`);
}

/** POST /api/v1/tenants/:tenantId/machines */
export async function createMachine(
  baseUrl: string,
  tenantId: string,
  input: MachineInput,
  csrfToken: string,
): Promise<Machine> {
  return requestJson<Machine>(baseUrl, `/api/v1/tenants/${tenantId}/machines`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/**
 * POST /api/v1/tenants/:tenantId/machines/:machineId/failure { reason }.
 * Pauses the running job on the machine, preserving produced-so-far.
 */
export async function machineFailure(
  baseUrl: string,
  tenantId: string,
  machineId: string,
  input: { reason: string },
  csrfToken: string,
): Promise<Machine> {
  return requestJson<Machine>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/machines/${machineId}/failure`,
    { method: "POST", body: JSON.stringify(input), csrfToken },
  );
}

/** POST /api/v1/tenants/:tenantId/machines/:machineId/repair */
export async function machineRepair(
  baseUrl: string,
  tenantId: string,
  machineId: string,
  csrfToken: string,
): Promise<Machine> {
  return requestJson<Machine>(baseUrl, `/api/v1/tenants/${tenantId}/machines/${machineId}/repair`, {
    method: "POST",
    csrfToken,
  });
}

/* Work orders --------------------------------------------------------- */

/** GET /api/v1/tenants/:tenantId/work-orders */
export async function listWorkOrders(baseUrl: string, tenantId: string): Promise<WorkOrder[]> {
  return requestJson<WorkOrder[]>(baseUrl, `/api/v1/tenants/${tenantId}/work-orders`);
}

/** GET /api/v1/tenants/:tenantId/work-orders/:workOrderId */
export async function getWorkOrder(
  baseUrl: string,
  tenantId: string,
  workOrderId: string,
): Promise<WorkOrder> {
  return requestJson<WorkOrder>(baseUrl, `/api/v1/tenants/${tenantId}/work-orders/${workOrderId}`);
}

/** POST /api/v1/tenants/:tenantId/work-orders (pins the current BOM version) */
export async function createWorkOrder(
  baseUrl: string,
  tenantId: string,
  input: WorkOrderInput,
  csrfToken: string,
): Promise<WorkOrder> {
  return requestJson<WorkOrder>(baseUrl, `/api/v1/tenants/${tenantId}/work-orders`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/**
 * POST /api/v1/tenants/:tenantId/production/plans.
 * Plans confirmed-order demand (net of reserved finished stock) into
 * work orders, optionally split at maxWorkOrderQty per work order.
 */
export async function planProduction(
  baseUrl: string,
  tenantId: string,
  input: PlanProductionInput,
  csrfToken: string,
): Promise<ProductionPlanResult> {
  return requestJson<ProductionPlanResult>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/production/plans`,
    {
      method: "POST",
      body: JSON.stringify(input),
      csrfToken,
    },
  );
}

async function workOrderAction<T = WorkOrder>(
  baseUrl: string,
  tenantId: string,
  workOrderId: string,
  action: string,
  input: unknown,
  csrfToken: string,
): Promise<T> {
  return requestJson<T>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/work-orders/${workOrderId}/${action}`,
    {
      method: "POST",
      ...(input !== undefined ? { body: JSON.stringify(input) } : {}),
      csrfToken,
    },
  );
}

/**
 * POST .../work-orders/:id/schedule { machineId, scheduledStart, scheduledEnd }.
 * An overlapping window on the same machine is flagged/refused upstream.
 */
export async function scheduleWorkOrder(
  baseUrl: string,
  tenantId: string,
  workOrderId: string,
  input: ScheduleWorkOrderInput,
  csrfToken: string,
): Promise<WorkOrder> {
  return workOrderAction(baseUrl, tenantId, workOrderId, "schedule", input, csrfToken);
}

/** POST .../work-orders/:id/start (refused when the machine already runs a job) */
export async function startWorkOrder(
  baseUrl: string,
  tenantId: string,
  workOrderId: string,
  csrfToken: string,
): Promise<WorkOrder> {
  return workOrderAction(baseUrl, tenantId, workOrderId, "start", undefined, csrfToken);
}

/** POST .../work-orders/:id/allocate — allocate material lots (never QC-hold). */
export async function allocateWorkOrder(
  baseUrl: string,
  tenantId: string,
  workOrderId: string,
  csrfToken: string,
  input: AllocateWorkOrderInput = {},
): Promise<WorkOrder> {
  return workOrderAction(
    baseUrl,
    tenantId,
    workOrderId,
    "allocate",
    {
      idempotencyKey: input.idempotencyKey ?? newClientMutationId(),
      ...(input.lines ? { lines: input.lines } : {}),
    },
    csrfToken,
  );
}

/**
 * POST .../work-orders/:id/material-events { idempotencyKey, lines }.
 * Actual consumption / returns / scrap (with reason) per allocation.
 */
export async function materialEvents(
  baseUrl: string,
  tenantId: string,
  workOrderId: string,
  input: { lines: MaterialEventInput[]; idempotencyKey?: string },
  csrfToken: string,
): Promise<WorkOrder> {
  return workOrderAction(
    baseUrl,
    tenantId,
    workOrderId,
    "material-events",
    { idempotencyKey: input.idempotencyKey ?? newClientMutationId(), lines: input.lines },
    csrfToken,
  );
}

/** POST .../work-orders/:id/produce { qty, idempotencyKey } — units + serials. */
export async function produceWorkOrder(
  baseUrl: string,
  tenantId: string,
  workOrderId: string,
  input: { qty: number; idempotencyKey?: string },
  csrfToken: string,
): Promise<ProduceResult> {
  return workOrderAction(
    baseUrl,
    tenantId,
    workOrderId,
    "produce",
    { qty: input.qty, idempotencyKey: input.idempotencyKey ?? newClientMutationId() },
    csrfToken,
  );
}

/**
 * POST .../work-orders/:id/complete.
 * Refused unless allocated = consumed + returned + scrap per material.
 */
export async function completeWorkOrder(
  baseUrl: string,
  tenantId: string,
  workOrderId: string,
  csrfToken: string,
): Promise<WorkOrder> {
  return workOrderAction(baseUrl, tenantId, workOrderId, "complete", undefined, csrfToken);
}

/** POST .../work-orders/:id/move { machineId } — explicit, audited move. */
export async function moveWorkOrder(
  baseUrl: string,
  tenantId: string,
  workOrderId: string,
  input: { machineId: string },
  csrfToken: string,
): Promise<WorkOrder> {
  return workOrderAction(baseUrl, tenantId, workOrderId, "move", input, csrfToken);
}

/**
 * POST .../work-orders/:id/cancel { reason }.
 * Cancels only the unproduced remainder; produced history stays intact.
 */
export async function cancelWorkOrder(
  baseUrl: string,
  tenantId: string,
  workOrderId: string,
  input: { reason: string },
  csrfToken: string,
): Promise<WorkOrder> {
  return workOrderAction(baseUrl, tenantId, workOrderId, "cancel", input, csrfToken);
}

/* Serials + stock lots ------------------------------------------------- */

/** GET /api/v1/tenants/:tenantId/serials/:serial — serial -> WO + consumed lots. */
export async function getSerial(
  baseUrl: string,
  tenantId: string,
  serial: string,
): Promise<SerialTrace> {
  return requestJson<SerialTrace>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/serials/${encodeURIComponent(serial)}`,
  );
}

/** GET /api/v1/tenants/:tenantId/stock/lots (inventory) */
export async function listStockLots(baseUrl: string, tenantId: string): Promise<StockLot[]> {
  return requestJson<StockLot[]>(baseUrl, `/api/v1/tenants/${tenantId}/stock/lots`);
}

/* ------------------------------------------------------------------ */
/* M5 delivery + payment (GOAL-009)                                    */
/*                                                                     */
/* Shapes follow the M5 coordinator contract: multi-shipment orders    */
/* with proof of delivery, failed-delivery decisions, returns into     */
/* quarantine with QC, and the finance money ledger (collections,      */
/* refunds with approval, per-order money summary). Routes are         */
/* tenant-scoped under the BFF proxy:                                  */
/*   /shipments, /returns -> orders :3001                              */
/*   /collections, /refunds, /finance -> finance :3004                 */
/* Amounts are VND whole dong. Writes are role-gated server-side       */
/* (warehouse/admin shipments, quality/production/admin return QC,     */
/* finance/admin refund approval).                                     */
/* ------------------------------------------------------------------ */

/**
 * Shipment status. Known values are listed for autocomplete; the
 * `(string & {})` arm keeps the client tolerant of a status the
 * server adds later (the UI falls back to the raw value).
 */
export type ShipmentStatus =
  "in_transit" | "delivered" | "waiting" | "returned_to_stock" | (string & {});

/** One shipped line: quantity plus the exact serials shipped. */
export interface ShipmentLine {
  lineId: string;
  itemId: string;
  qty: number;
  serials: string[];
}

/** Proof of delivery recorded per shipment. */
export interface ProofOfDelivery {
  receiverName: string;
  deliveredAt: string;
  evidenceRef: string;
}

/** Shipment, orders service. */
export interface Shipment {
  id: string;
  tenantId?: string;
  orderId: string;
  code: string;
  status: ShipmentStatus;
  carrier?: string | null;
  trackingCode?: string | null;
  lines: ShipmentLine[];
  proofOfDelivery?: ProofOfDelivery | null;
  failureReason?: string | null;
  attempts: number;
  createdAt: string;
}

export interface ProofOfDeliveryInput {
  receiverName: string;
  deliveredAt?: string;
  evidenceRef: string;
}

export type ShipmentDecision = "reship" | "return_to_stock";

/** Return status: quarantine until QC decides (see ShipmentStatus note). */
export type ReturnStatus = "quarantine" | "qc_passed" | "qc_failed" | (string & {});

export type ReturnQcOutcome = "pass" | "fail";
export type ReturnDisposition = "scrap" | "repair";

/** Order return, orders service. Received into quarantine, never sellable. */
export interface OrderReturn {
  id: string;
  tenantId?: string;
  orderId: string;
  shipmentId?: string;
  lineId?: string;
  itemId?: string;
  warehouseId?: string;
  /** RT-###### per-tenant code (absent on legacy rows). */
  code?: string;
  serial: string;
  reason: string;
  status: ReturnStatus;
  qcOutcome?: ReturnQcOutcome | null;
  disposition?: ReturnDisposition | null;
  createdAt: string;
}

export interface ReturnQcInput {
  outcome: ReturnQcOutcome;
  /** Required on a QC fail (scrap/repair path). */
  disposition?: ReturnDisposition;
  reason?: string;
}

export type CollectionKind = "deposit" | "collection";
export type CollectionStatus =
  "pending" | "paid" | "reconciliation_required" | "failed" | (string & {});

/** Money collection (deposit or partial collection), finance service. */
export interface Collection {
  id: string;
  tenantId?: string;
  orderId: string;
  amount: number;
  currency: "VND";
  kind: CollectionKind;
  status: CollectionStatus;
  providerReference: string;
  createdAt: string;
}

export interface CollectionInput {
  orderId: string;
  amount: number;
  /** Omit for the VND default (old-shape payloads still parse). */
  currency?: "VND";
  kind: CollectionKind;
  /** Generated when omitted; reuse the same key to retry safely. */
  idempotencyKey?: string;
}

/** One append-only money-ledger entry (signed amount, VND whole dong). */
export interface MoneyLedgerEntry {
  id: string;
  kind: string;
  amount: number;
  currency: "VND";
  reference: string;
  createdAt: string;
}

/** Per-order money state derived from the ledger, finance service. */
export interface MoneySummary {
  orderId: string;
  currency: "VND";
  /** Latest collection snapshot; null before any collection. */
  orderTotal: number | null;
  totalCollected: number;
  totalRefunded: number;
  netCollected: number;
  outstandingDebt: number | null;
  refundableBalance: number;
  entries: MoneyLedgerEntry[];
}

export type RefundStatus = "pending" | "approved" | "rejected" | (string & {});

/** Refund request, finance service. Money moves only after approval. */
export interface Refund {
  id: string;
  tenantId?: string;
  orderId: string;
  amount: number;
  currency: "VND";
  reason: string;
  status: RefundStatus;
  createdAt: string;
}

export interface RefundInput {
  orderId: string;
  amount: number;
  /** Omit for the VND default (old-shape payloads still parse). */
  currency?: "VND";
  reason: string;
  /** Generated when omitted; reuse the same key to retry safely. */
  idempotencyKey?: string;
}

function orderQuery(orderId?: string): string {
  return orderId ? `?orderId=${encodeURIComponent(orderId)}` : "";
}

/* Shipments ----------------------------------------------------------- */

/** GET /api/v1/tenants/:tenantId/shipments (optional ?orderId= filter) */
export async function listShipments(
  baseUrl: string,
  tenantId: string,
  orderId?: string,
): Promise<Shipment[]> {
  return requestJson<Shipment[]>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/shipments${orderQuery(orderId)}`,
  );
}

/** POST .../shipments/:id/proof-of-delivery { receiverName, deliveredAt?, evidenceRef } */
export async function recordProofOfDelivery(
  baseUrl: string,
  tenantId: string,
  shipmentId: string,
  input: ProofOfDeliveryInput,
  csrfToken: string,
): Promise<Shipment> {
  return requestJson<Shipment>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/shipments/${shipmentId}/proof-of-delivery`,
    { method: "POST", body: JSON.stringify(input), csrfToken },
  );
}

/** POST .../shipments/:id/fail { reason } — waits for an explicit decision. */
export async function failShipment(
  baseUrl: string,
  tenantId: string,
  shipmentId: string,
  input: { reason: string },
  csrfToken: string,
): Promise<Shipment> {
  return requestJson<Shipment>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/shipments/${shipmentId}/fail`,
    { method: "POST", body: JSON.stringify(input), csrfToken },
  );
}

/** POST .../shipments/:id/decision { decision, reason } — reship or return to stock. */
export async function decideShipment(
  baseUrl: string,
  tenantId: string,
  shipmentId: string,
  input: { decision: ShipmentDecision; reason: string },
  csrfToken: string,
): Promise<Shipment> {
  return requestJson<Shipment>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/shipments/${shipmentId}/decision`,
    { method: "POST", body: JSON.stringify(input), csrfToken },
  );
}

/* Returns ------------------------------------------------------------- */

/** GET /api/v1/tenants/:tenantId/returns (optional ?orderId= filter) */
export async function listReturns(
  baseUrl: string,
  tenantId: string,
  orderId?: string,
): Promise<OrderReturn[]> {
  return requestJson<OrderReturn[]>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/returns${orderQuery(orderId)}`,
  );
}

/** POST .../returns/:id/qc { outcome, disposition?, reason? } */
export async function qcReturn(
  baseUrl: string,
  tenantId: string,
  returnId: string,
  input: ReturnQcInput,
  csrfToken: string,
): Promise<OrderReturn> {
  return requestJson<OrderReturn>(baseUrl, `/api/v1/tenants/${tenantId}/returns/${returnId}/qc`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/* Collections + money summary ----------------------------------------- */

/** GET /api/v1/tenants/:tenantId/collections (optional ?orderId= filter) */
export async function listCollections(
  baseUrl: string,
  tenantId: string,
  orderId?: string,
): Promise<Collection[]> {
  return requestJson<Collection[]>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/collections${orderQuery(orderId)}`,
  );
}

/** POST /api/v1/tenants/:tenantId/collections { orderId, amount, currency, kind, idempotencyKey } */
export async function createCollection(
  baseUrl: string,
  tenantId: string,
  input: CollectionInput,
  csrfToken: string,
): Promise<Collection> {
  return requestJson<Collection>(baseUrl, `/api/v1/tenants/${tenantId}/collections`, {
    method: "POST",
    body: JSON.stringify({
      ...input,
      idempotencyKey: input.idempotencyKey ?? newClientMutationId(),
    }),
    csrfToken,
  });
}

/** GET /api/v1/tenants/:tenantId/finance/orders/:orderId/money-summary */
export async function getMoneySummary(
  baseUrl: string,
  tenantId: string,
  orderId: string,
): Promise<MoneySummary> {
  return requestJson<MoneySummary>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/finance/orders/${orderId}/money-summary`,
  );
}

/* Refunds ------------------------------------------------------------- */

/** GET /api/v1/tenants/:tenantId/refunds (optional ?orderId= filter) */
export async function listRefunds(
  baseUrl: string,
  tenantId: string,
  orderId?: string,
): Promise<Refund[]> {
  return requestJson<Refund[]>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/refunds${orderQuery(orderId)}`,
  );
}

/** POST /api/v1/tenants/:tenantId/refunds { orderId, amount, reason, idempotencyKey } */
export async function createRefund(
  baseUrl: string,
  tenantId: string,
  input: RefundInput,
  csrfToken: string,
): Promise<Refund> {
  return requestJson<Refund>(baseUrl, `/api/v1/tenants/${tenantId}/refunds`, {
    method: "POST",
    body: JSON.stringify({
      ...input,
      idempotencyKey: input.idempotencyKey ?? newClientMutationId(),
    }),
    csrfToken,
  });
}

/** POST .../refunds/:id/approve — money moves only after this approval. */
export async function approveRefund(
  baseUrl: string,
  tenantId: string,
  refundId: string,
  csrfToken: string,
): Promise<Refund> {
  return requestJson<Refund>(baseUrl, `/api/v1/tenants/${tenantId}/refunds/${refundId}/approve`, {
    method: "POST",
    csrfToken,
  });
}

/** POST .../refunds/:id/reject { reason? } */
export async function rejectRefund(
  baseUrl: string,
  tenantId: string,
  refundId: string,
  input: { reason?: string },
  csrfToken: string,
): Promise<Refund> {
  return requestJson<Refund>(baseUrl, `/api/v1/tenants/${tenantId}/refunds/${refundId}/reject`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/* ------------------------------------------------------------------ */
/* M6 IoT + maintenance (GOAL-010)                                     */
/*                                                                     */
/* Shapes are the contracts types (packages/contracts/src/           */
/* telemetry.ts, Worker 1) re-exported under client names; the audit  */
/* entry shape is defined locally (no contracts audit type).          */
/* Routes are tenant-scoped under the BFF proxy:                      */
/*   /api/v1/tenants/:tenantId/telemetry/... -> telemetry :3005       */
/* Writes are role-gated server-side (company_admin + production).    */
/* ------------------------------------------------------------------ */

export type TelemetryDeviceStatus = TelemetryStatus;

/** Registered (simulated) device, telemetry service. (tenantId, deviceId) is unique. */
export type TelemetryDevice = ContractDevice;

export type TelemetryDeviceInput = RegisterDevice;

/**
 * Current state of a device: the reading with the highest
 * (seq, measuredAt) — a late/replayed message never regresses it (R-3).
 */
export type TelemetryDeviceState = ContractDeviceState;

/** One stored telemetry reading (history; backfill keeps both times). */
export type TelemetryReading = ContractReading;

/** Per-tenant ingestion counters (dedup/quarantine observable, R-1/R-5). */
export type TelemetryStats = ContractTelemetryStats;

/** Invalid message held in quarantine with its reason (R-2/R-5). */
export type TelemetryQuarantineEntry = ContractQuarantineEntry;

/** Versioned alert threshold with effective-from time (R-4). */
export type ThresholdRule = ContractThresholdRule;

export type ThresholdRuleInput = CreateThresholdRule;

export type MaintenanceTicketStatus = TicketStatus;

/** One maintenance ticket per threshold-breach incident (R-4). */
export type MaintenanceTicket = ContractTicket;

/** One telemetry audit entry (same shape as the platform audit log). */
export interface TelemetryAuditEntry {
  id: string;
  tenantId: string;
  actorUserId: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  reason: string | null;
  correlationId: string | null;
  occurredAt: string;
}

function telemetryBase(tenantId: string): string {
  return `/api/v1/tenants/${tenantId}/telemetry`;
}

function limitQuery(limit?: number): string {
  return limit !== undefined ? `?limit=${encodeURIComponent(String(limit))}` : "";
}

/* Devices + state + readings ----------------------------------------- */

/** GET /api/v1/tenants/:tenantId/telemetry/devices */
export async function listTelemetryDevices(
  baseUrl: string,
  tenantId: string,
): Promise<TelemetryDevice[]> {
  return requestJson<TelemetryDevice[]>(baseUrl, `${telemetryBase(tenantId)}/devices`);
}

/** POST /api/v1/tenants/:tenantId/telemetry/devices (company_admin + production) */
export async function registerTelemetryDevice(
  baseUrl: string,
  tenantId: string,
  input: TelemetryDeviceInput,
  csrfToken: string,
): Promise<TelemetryDevice> {
  return requestJson<TelemetryDevice>(baseUrl, `${telemetryBase(tenantId)}/devices`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/**
 * GET .../telemetry/devices/:deviceId/state.
 * Throws ApiClientError with status 404 / code "NO_STATE" when the
 * device has not reported any reading yet.
 */
export async function getTelemetryDeviceState(
  baseUrl: string,
  tenantId: string,
  deviceId: string,
): Promise<TelemetryDeviceState> {
  return requestJson<TelemetryDeviceState>(
    baseUrl,
    `${telemetryBase(tenantId)}/devices/${encodeURIComponent(deviceId)}/state`,
  );
}

/** GET .../telemetry/devices/:deviceId/readings?limit= */
export async function listTelemetryReadings(
  baseUrl: string,
  tenantId: string,
  deviceId: string,
  limit?: number,
): Promise<TelemetryReading[]> {
  return requestJson<TelemetryReading[]>(
    baseUrl,
    `${telemetryBase(tenantId)}/devices/${encodeURIComponent(deviceId)}/readings${limitQuery(limit)}`,
  );
}

/* Stats + quarantine -------------------------------------------------- */

/** GET /api/v1/tenants/:tenantId/telemetry/stats */
export async function getTelemetryStats(
  baseUrl: string,
  tenantId: string,
): Promise<TelemetryStats> {
  return requestJson<TelemetryStats>(baseUrl, `${telemetryBase(tenantId)}/stats`);
}

/** GET /api/v1/tenants/:tenantId/telemetry/quarantine?limit= */
export async function listTelemetryQuarantine(
  baseUrl: string,
  tenantId: string,
  limit?: number,
): Promise<TelemetryQuarantineEntry[]> {
  return requestJson<TelemetryQuarantineEntry[]>(
    baseUrl,
    `${telemetryBase(tenantId)}/quarantine${limitQuery(limit)}`,
  );
}

/* Threshold rules ----------------------------------------------------- */

/** GET /api/v1/tenants/:tenantId/telemetry/threshold-rules */
export async function listThresholdRules(
  baseUrl: string,
  tenantId: string,
): Promise<ThresholdRule[]> {
  return requestJson<ThresholdRule[]>(baseUrl, `${telemetryBase(tenantId)}/threshold-rules`);
}

/**
 * POST /api/v1/tenants/:tenantId/telemetry/threshold-rules.
 * Creates the next version of `code`, effective from `effectiveFrom`;
 * evaluation uses the version effective at a reading's measured time.
 */
export async function createThresholdRule(
  baseUrl: string,
  tenantId: string,
  input: ThresholdRuleInput,
  csrfToken: string,
): Promise<ThresholdRule> {
  return requestJson<ThresholdRule>(baseUrl, `${telemetryBase(tenantId)}/threshold-rules`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/* Maintenance tickets ------------------------------------------------- */

/** GET /api/v1/tenants/:tenantId/telemetry/tickets?status= */
export async function listMaintenanceTickets(
  baseUrl: string,
  tenantId: string,
  status?: MaintenanceTicketStatus,
): Promise<MaintenanceTicket[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : "";
  return requestJson<MaintenanceTicket[]>(baseUrl, `${telemetryBase(tenantId)}/tickets${query}`);
}

/** POST .../telemetry/tickets/:ticketId/resolve { note? } (role-gated, audited) */
export async function resolveMaintenanceTicket(
  baseUrl: string,
  tenantId: string,
  ticketId: string,
  input: { note?: string },
  csrfToken: string,
): Promise<MaintenanceTicket> {
  return requestJson<MaintenanceTicket>(
    baseUrl,
    `${telemetryBase(tenantId)}/tickets/${encodeURIComponent(ticketId)}/resolve`,
    { method: "POST", body: JSON.stringify(input), csrfToken },
  );
}

/** POST .../telemetry/tickets/:ticketId/close { note? } (role-gated, audited) */
export async function closeMaintenanceTicket(
  baseUrl: string,
  tenantId: string,
  ticketId: string,
  input: { note?: string },
  csrfToken: string,
): Promise<MaintenanceTicket> {
  return requestJson<MaintenanceTicket>(
    baseUrl,
    `${telemetryBase(tenantId)}/tickets/${encodeURIComponent(ticketId)}/close`,
    { method: "POST", body: JSON.stringify(input), csrfToken },
  );
}

/* Audit --------------------------------------------------------------- */

/** GET /api/v1/tenants/:tenantId/telemetry/audit */
export async function listTelemetryAudit(
  baseUrl: string,
  tenantId: string,
): Promise<TelemetryAuditEntry[]> {
  return requestJson<TelemetryAuditEntry[]>(baseUrl, `${telemetryBase(tenantId)}/audit`);
}

/* ------------------------------------------------------------------ */
/* M7 recall + warranty (GOAL-011)                                     */
/*                                                                     */
/* Shapes are defined locally from the coordinator contract (no       */
/* contracts recall/warranty type is imported here). Routes are       */
/* tenant-scoped under the BFF proxy:                                  */
/*   /api/v1/tenants/:tenantId/recalls|warranty -> manufacturing      */
/* Declaring a recall is company_admin + production + quality; the    */
/* server stays the authority for every write role.                    */
/* ------------------------------------------------------------------ */

export type RecallCaseStatus = "open" | "closed" | (string & {});

export type RecallSerialStatus = "affected" | "returned_quarantine" | "disposed" | (string & {});

/** One serial that consumed the faulty lot, with its delivery snapshot. */
export interface RecallSerial {
  serial: string;
  serialId: string;
  itemId: string;
  workOrderId: string;
  workOrderCode: string;
  orderId?: string | null;
  orderCode?: string | null;
  customerId?: string | null;
  customerName?: string | null;
  shipmentId?: string | null;
  shipmentCode?: string | null;
  shipmentStatus?: string | null;
  deliveredAt?: string | null;
  status: RecallSerialStatus;
  returnId?: string | null;
  returnCode?: string | null;
}

/** Affected serials grouped by order / customer / shipment. */
export interface RecallGroup {
  orderId?: string | null;
  orderCode?: string | null;
  customerId?: string | null;
  customerName?: string | null;
  shipmentId?: string | null;
  shipmentCode?: string | null;
  serials: string[];
}

/** Recall case opened by declaring a material lot faulty (TH-######). */
export interface RecallCase {
  id: string;
  tenantId: string;
  code: string;
  lotId: string;
  lotCode: string;
  itemId?: string | null;
  reason: string;
  status: RecallCaseStatus;
  declaredBy: string;
  declaredAt: string;
  serials: RecallSerial[];
  groups: RecallGroup[];
  affectedCount: number;
  quarantinedLotQty: number;
  createdAt: string;
  updatedAt: string;
}

export interface DeclareRecallInput {
  lotId: string;
  reason: string;
  /** Generated when omitted; reuse the same key to retry safely. */
  idempotencyKey?: string;
}

/** A recalled unit received back into quarantine against the case. */
export interface RecallReturn {
  recallId: string;
  serial: string;
  returnId: string;
  returnCode?: string | null;
  status: string;
}

export interface RecallReturnInput {
  serial: string;
  warehouseId?: string;
  reason?: string;
}

/** Pending refund opened against the recall (money moves on approval). */
export interface RecallRefund {
  recallId: string;
  refundId: string;
  orderId: string;
  amount: number;
  status: string;
}

export interface RecallRefundInput {
  orderId: string;
  amount: number;
  reason: string;
  /** Generated when omitted; reuse the same key to retry safely. */
  idempotencyKey?: string;
}

export type WarrantyStatus = "active" | "voided" | "replaced" | (string & {});

export type WarrantyClaimStatus = "open" | "repaired" | "replaced" | "rejected" | (string & {});

/** One part consumed by a warranty repair/replacement. */
export interface WarrantyPart {
  id?: string;
  itemId: string;
  itemCode?: string | null;
  lotId?: string | null;
  lotCode?: string | null;
  qty: number;
  recordedBy: string;
  recordedAt: string;
}

export interface WarrantyPartInput {
  itemId: string;
  itemCode?: string;
  lotId?: string;
  lotCode?: string;
  qty: number;
}

/** One warranty claim and its resolution (repair or replace). */
export interface WarrantyClaim {
  id: string;
  warrantyId: string;
  serial: string;
  issue: string;
  status: WarrantyClaimStatus;
  claimedAt: string;
  resolvedAt?: string | null;
  outcome?: string | null;
  resolutionNote?: string | null;
  replacementSerial?: string | null;
  parts: WarrantyPart[];
}

/** Warranty record for one shipped serial (start = delivery/POD). */
export interface WarrantyRecord {
  id: string;
  tenantId: string;
  serial: string;
  itemId: string;
  orderId?: string | null;
  shipmentId?: string | null;
  customerId?: string | null;
  deliveredAt: string;
  termMonths: number;
  expiresAt: string;
  status: WarrantyStatus;
  eligible: boolean;
  eligibilityReason?: string | null;
  replacedBySerial?: string | null;
  replacesSerial?: string | null;
  claims: WarrantyClaim[];
}

export interface RegisterWarrantyInput {
  serial: string;
  termMonths?: number;
  deliveredAt?: string;
}

export interface RegisterWarrantyBatchInput {
  serials: string[];
  deliveredAt: string;
  termMonths?: number;
  orderId?: string;
  shipmentId?: string;
  customerId?: string;
}

export interface RegisterWarrantyBatchResult {
  registered: number;
  skipped: number;
}

export interface WarrantyClaimInput {
  issue: string;
  claimedAt?: string;
}

export interface ResolveWarrantyClaimInput {
  outcome: "repair" | "replace";
  note?: string;
  replacementSerial?: string;
  parts?: WarrantyPartInput[];
}

/* Recalls ------------------------------------------------------------- */

/** GET /api/v1/tenants/:tenantId/recalls */
export async function listRecalls(baseUrl: string, tenantId: string): Promise<RecallCase[]> {
  return requestJson<RecallCase[]>(baseUrl, `/api/v1/tenants/${tenantId}/recalls`);
}

/** GET /api/v1/tenants/:tenantId/recalls/:id */
export async function getRecall(
  baseUrl: string,
  tenantId: string,
  recallId: string,
): Promise<RecallCase> {
  return requestJson<RecallCase>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/recalls/${encodeURIComponent(recallId)}`,
  );
}

/**
 * POST /api/v1/tenants/:tenantId/recalls { lotId, reason, idempotencyKey }
 * (company_admin + production + quality). Opens the case, blocks the
 * lot/serials and quarantines the remaining lot stock immediately.
 */
export async function declareRecall(
  baseUrl: string,
  tenantId: string,
  input: DeclareRecallInput,
  csrfToken: string,
): Promise<RecallCase> {
  return requestJson<RecallCase>(baseUrl, `/api/v1/tenants/${tenantId}/recalls`, {
    method: "POST",
    body: JSON.stringify({
      ...input,
      idempotencyKey: input.idempotencyKey ?? newClientMutationId(),
    }),
    csrfToken,
  });
}

/** POST .../recalls/:id/returns { serial, warehouseId?, reason? } — into quarantine. */
export async function createRecallReturn(
  baseUrl: string,
  tenantId: string,
  recallId: string,
  input: RecallReturnInput,
  csrfToken: string,
): Promise<RecallReturn> {
  return requestJson<RecallReturn>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/recalls/${encodeURIComponent(recallId)}/returns`,
    { method: "POST", body: JSON.stringify(input), csrfToken },
  );
}

/**
 * POST .../recalls/:id/refunds { orderId, amount, reason, idempotencyKey }
 * — opens a pending refund; money moves only after finance approval.
 */
export async function createRecallRefund(
  baseUrl: string,
  tenantId: string,
  recallId: string,
  input: RecallRefundInput,
  csrfToken: string,
): Promise<RecallRefund> {
  return requestJson<RecallRefund>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/recalls/${encodeURIComponent(recallId)}/refunds`,
    {
      method: "POST",
      body: JSON.stringify({
        ...input,
        idempotencyKey: input.idempotencyKey ?? newClientMutationId(),
      }),
      csrfToken,
    },
  );
}

/* Warranty ------------------------------------------------------------ */

/** GET /api/v1/tenants/:tenantId/warranty */
export async function listWarranty(baseUrl: string, tenantId: string): Promise<WarrantyRecord[]> {
  return requestJson<WarrantyRecord[]>(baseUrl, `/api/v1/tenants/${tenantId}/warranty`);
}

/** GET /api/v1/tenants/:tenantId/warranty/:serial */
export async function getWarranty(
  baseUrl: string,
  tenantId: string,
  serial: string,
): Promise<WarrantyRecord> {
  return requestJson<WarrantyRecord>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/warranty/${encodeURIComponent(serial)}`,
  );
}

/** POST /api/v1/tenants/:tenantId/warranty { serial, termMonths?, deliveredAt? } */
export async function registerWarranty(
  baseUrl: string,
  tenantId: string,
  input: RegisterWarrantyInput,
  csrfToken: string,
): Promise<WarrantyRecord> {
  return requestJson<WarrantyRecord>(baseUrl, `/api/v1/tenants/${tenantId}/warranty`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** POST .../warranty/register-batch — POD registration for a shipment. */
export async function registerWarrantyBatch(
  baseUrl: string,
  tenantId: string,
  input: RegisterWarrantyBatchInput,
  csrfToken: string,
): Promise<RegisterWarrantyBatchResult> {
  return requestJson<RegisterWarrantyBatchResult>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/warranty/register-batch`,
    { method: "POST", body: JSON.stringify(input), csrfToken },
  );
}

/** POST .../warranty/:serial/claims { issue, claimedAt? } — eligibility checked. */
export async function createWarrantyClaim(
  baseUrl: string,
  tenantId: string,
  serial: string,
  input: WarrantyClaimInput,
  csrfToken: string,
): Promise<WarrantyClaim> {
  return requestJson<WarrantyClaim>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/warranty/${encodeURIComponent(serial)}/claims`,
    { method: "POST", body: JSON.stringify(input), csrfToken },
  );
}

/** POST .../warranty/claims/:claimId/resolve { outcome, note?, replacementSerial?, parts? } */
export async function resolveWarrantyClaim(
  baseUrl: string,
  tenantId: string,
  claimId: string,
  input: ResolveWarrantyClaimInput,
  csrfToken: string,
): Promise<WarrantyClaim> {
  return requestJson<WarrantyClaim>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/warranty/claims/${encodeURIComponent(claimId)}/resolve`,
    { method: "POST", body: JSON.stringify(input), csrfToken },
  );
}

/** POST .../warranty/:serial/void { reason } */
export async function voidWarranty(
  baseUrl: string,
  tenantId: string,
  serial: string,
  input: { reason: string },
  csrfToken: string,
): Promise<WarrantyRecord> {
  return requestJson<WarrantyRecord>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/warranty/${encodeURIComponent(serial)}/void`,
    { method: "POST", body: JSON.stringify(input), csrfToken },
  );
}
