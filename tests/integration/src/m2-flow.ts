// M2 shared flow helpers for the sales/inventory integration suites.
//
// The suites assume the core compose stack is already up and the demo seed
// has run (the gate scripts bring the stack up and seed it first). They
// never boot compose themselves.
//
// ASSUMPTIONS (coordinator contract; reconcile at merge if W1/W2 differ):
// - Services return camelCase JSON (M1 convention): order lines carry
//   qtyOrdered/qtyReserved/qtyShipped/qtyReturned/qtyCancelled. The
//   accessors below also accept snake_case, so either spelling passes.
// - Quote flow: POST /quotes { partnerId, lines: [{ itemId, qty,
//   unitPrice }] } -> 201; POST /quotes/:id/confirm -> 200 (the order is
//   created from the confirmed quote). POST /orders accepts { quoteId };
//   if that is rejected, the helper falls back to a direct create with
//   { partnerId, lines }.
// - Order confirm starts the saga (confirm -> reserve -> pay -> ship
//   readiness): the order reaches status `reserved` asynchronously, so
//   callers poll with waitForOrderStatus.
// - Ship: POST /orders/:id/ship { lineId, qty, clientMutationId } with
//   header X-Idempotency-Key.
// - NO warehouse demo user exists in the realm (7 users only, M1
//   contract): ship/close/revise use ownerT1 (company_admin), which the
//   M2 contract allows to ship. If W1 adds a warehouse demo user, switch
//   the ship calls to it.
// - Stock rows are read via GET /stock?itemId=&warehouseId=, which may
//   return an object or a one-element list.

import { randomUUID } from "node:crypto";
import {
  asList,
  asObject,
  expectStatus,
  INVENTORY_URL,
  ORDERS_URL,
  pickField,
  PLATFORM_URL,
  pollUntil,
  request,
  T1,
} from "./helpers.js";

export type Auth = { Authorization: string };

export interface OrderLineInput {
  itemId: string;
  qty: number;
  unitPrice: number;
}

/** Per-line quantities, tolerating camelCase or snake_case field names. */
export function lineQty(
  line: Record<string, unknown>,
  field: "ordered" | "reserved" | "shipped" | "returned" | "cancelled",
): number {
  const cap = field[0].toUpperCase() + field.slice(1);
  const value = pickField(line, `qty${cap}`, `qty_${field}`, field);
  if (typeof value !== "number") {
    throw new Error(`line ${JSON.stringify(line)?.slice(0, 200)} has no numeric ${field} quantity`);
  }
  return value;
}

/** Order lines, tolerating `lines` / `orderLines` / `items`. */
export function orderLines(order: Record<string, unknown>): Record<string, unknown>[] {
  const lines = pickField(order, "lines", "orderLines", "items");
  if (!Array.isArray(lines)) {
    throw new Error(`order has no lines array: ${JSON.stringify(order)?.slice(0, 300)}`);
  }
  return lines as Record<string, unknown>[];
}

export function orderStatus(order: Record<string, unknown>): string {
  return String(pickField(order, "status") ?? "");
}

export function orderTotal(order: Record<string, unknown>): number | undefined {
  const total = pickField(order, "totalAmount", "total_amount");
  return typeof total === "number" ? total : undefined;
}

export function orderIdOf(order: Record<string, unknown>): string {
  return String(pickField(order, "id", "orderId") ?? "");
}

export function lineIdOf(line: Record<string, unknown>): string {
  return String(pickField(line, "id", "lineId") ?? "");
}

function numField(obj: Record<string, unknown>, ...names: string[]): number {
  const value = pickField(obj, ...names);
  if (typeof value !== "number") {
    throw new Error(`expected numeric ${names[0]}, got: ${JSON.stringify(obj)?.slice(0, 300)}`);
  }
  return value;
}

/** A stock row, from either an object or a one-element list response. */
export function parseStock(body: unknown): { onHand: number; reserved: number } {
  const row = Array.isArray(body) ? body[0] : body;
  if (row === null || typeof row !== "object") {
    throw new Error(`expected a stock object, got: ${JSON.stringify(body)?.slice(0, 300)}`);
  }
  const obj = row as Record<string, unknown>;
  return {
    onHand: numField(obj, "onHand", "on_hand"),
    reserved: numField(obj, "reserved"),
  };
}

/** Assert a response status is one of the allowed values. */
export function expectOkStatus(res: request.Response, allowed: number[]): void {
  if (!allowed.includes(res.status)) {
    throw new Error(
      `expected HTTP ${allowed.join(" or ")}, got ${res.status}: ${JSON.stringify(res.body)?.slice(0, 500)}`,
    );
  }
}

export async function getItemId(tenantId: string, code: string, auth: Auth): Promise<string> {
  const res = await request(INVENTORY_URL).get(`/api/v1/tenants/${tenantId}/items`).set(auth);
  expectStatus(res, 200);
  const item = asList(res.body).find((i) => i.code === code);
  if (!item) throw new Error(`item ${code} not found in tenant ${tenantId}`);
  return String(item.id);
}

export async function getWarehouseId(tenantId: string, code: string, auth: Auth): Promise<string> {
  const res = await request(PLATFORM_URL)
    .get(`/api/v1/tenants/${tenantId}/org-units?kind=warehouse`)
    .set(auth);
  expectStatus(res, 200);
  const unit = asList(res.body).find((u) => u.code === code);
  if (!unit) throw new Error(`warehouse ${code} not found in tenant ${tenantId}`);
  return String(unit.id);
}

export async function getPartnerId(tenantId: string, code: string, auth: Auth): Promise<string> {
  const res = await request(ORDERS_URL).get(`/api/v1/tenants/${tenantId}/partners`).set(auth);
  expectStatus(res, 200);
  const partner = asList(res.body).find((p) => p.code === code);
  if (!partner) throw new Error(`partner ${code} not found in tenant ${tenantId}`);
  return String(partner.id);
}

export async function getStock(
  tenantId: string,
  itemId: string,
  warehouseId: string,
  auth: Auth,
): Promise<{ onHand: number; reserved: number }> {
  const res = await request(INVENTORY_URL)
    .get(`/api/v1/tenants/${tenantId}/stock?itemId=${itemId}&warehouseId=${warehouseId}`)
    .set(auth);
  expectStatus(res, 200);
  return parseStock(res.body);
}

/**
 * Poll stock until it reaches the expected onHand/reserved. The inventory
 * hold is released by the async `orders.saga.compensate` event (outbox ->
 * relay -> BullMQ -> inventory consumer), so a stock read immediately
 * after a cancel still shows the unreleased hold; wait for the
 * compensation to land instead of asserting a stale snapshot.
 */
export async function waitForStock(
  tenantId: string,
  itemId: string,
  warehouseId: string,
  auth: Auth,
  expected: { onHand: number; reserved: number },
  timeoutMs = 90_000,
): Promise<{ onHand: number; reserved: number }> {
  let last: { onHand: number; reserved: number } = { onHand: -1, reserved: -1 };
  await pollUntil(
    `stock ${itemId} in ${warehouseId} to reach onHand=${expected.onHand} reserved=${expected.reserved} (last: onHand=${last.onHand} reserved=${last.reserved})`,
    async () => {
      last = await getStock(tenantId, itemId, warehouseId, auth);
      return last.onHand === expected.onHand && last.reserved === expected.reserved;
    },
    timeoutMs,
  );
  return last;
}

export async function createQuote(
  tenantId: string,
  auth: Auth,
  partnerId: string,
  lines: OrderLineInput[],
): Promise<Record<string, unknown>> {
  const res = await request(ORDERS_URL)
    .post(`/api/v1/tenants/${tenantId}/quotes`)
    .set(auth)
    .send({ partnerId, lines });
  expectStatus(res, 201);
  return asObject(res.body);
}

export async function confirmQuote(
  tenantId: string,
  auth: Auth,
  quoteId: string,
): Promise<Record<string, unknown>> {
  const res = await request(ORDERS_URL)
    .post(`/api/v1/tenants/${tenantId}/quotes/${quoteId}/confirm`)
    .set(auth)
    .send({});
  expectOkStatus(res, [200, 201]);
  return asObject(res.body);
}

/**
 * Create a draft order from a confirmed quote. If the quote-based create
 * is rejected (W1 may only support direct creation), fall back to a
 * direct create with { partnerId, lines }.
 */
export async function createOrder(
  tenantId: string,
  auth: Auth,
  opts: { quoteId?: string; partnerId?: string; lines?: OrderLineInput[] },
): Promise<Record<string, unknown>> {
  if (opts.quoteId) {
    const res = await request(ORDERS_URL)
      .post(`/api/v1/tenants/${tenantId}/orders`)
      .set(auth)
      .send({ quoteId: opts.quoteId });
    if (res.status === 201) return asObject(res.body);
    if (![400, 404, 422].includes(res.status)) {
      throw new Error(
        `create order from quote failed: HTTP ${res.status}: ${JSON.stringify(res.body)?.slice(0, 300)}`,
      );
    }
    // Fall through to the direct create below.
  }
  if (!opts.partnerId || !opts.lines) {
    throw new Error("createOrder: quote-based create failed and no direct-create fallback given");
  }
  const res = await request(ORDERS_URL)
    .post(`/api/v1/tenants/${tenantId}/orders`)
    .set(auth)
    .send({ partnerId: opts.partnerId, lines: opts.lines });
  expectStatus(res, 201);
  return asObject(res.body);
}

/** Full quote -> confirm -> order chain; returns the draft order. */
export async function createOrderFromQuote(
  tenantId: string,
  auth: Auth,
  partnerId: string,
  lines: OrderLineInput[],
): Promise<{ quote: Record<string, unknown>; order: Record<string, unknown> }> {
  const quote = await createQuote(tenantId, auth, partnerId, lines);
  const quoteId = String(pickField(quote, "id", "quoteId") ?? "");
  const confirmed = await confirmQuote(tenantId, auth, quoteId);
  // A quote confirm may hand back the created order directly.
  const embedded = pickField(confirmed, "order", "orderId");
  if (embedded !== undefined) {
    if (typeof embedded === "object") return { quote, order: embedded as Record<string, unknown> };
    const fetched = await getOrder(tenantId, auth, String(embedded));
    return { quote, order: fetched };
  }
  const order = await createOrder(tenantId, auth, { quoteId, partnerId, lines });
  return { quote, order };
}

export async function getOrder(
  tenantId: string,
  auth: Auth,
  orderId: string,
): Promise<Record<string, unknown>> {
  const res = await request(ORDERS_URL)
    .get(`/api/v1/tenants/${tenantId}/orders/${orderId}`)
    .set(auth);
  expectStatus(res, 200);
  return asObject(res.body);
}

/** Start the confirm saga (confirm -> reserve -> pay -> reserved). */
export async function confirmOrder(
  tenantId: string,
  auth: Auth,
  orderId: string,
): Promise<Record<string, unknown>> {
  const res = await request(ORDERS_URL)
    .post(`/api/v1/tenants/${tenantId}/orders/${orderId}/confirm`)
    .set(auth)
    .send({});
  expectOkStatus(res, [200, 201, 202]);
  return asObject(res.body);
}

/** Poll GET order until `predicate` holds; returns the last body. */
export async function pollOrder(
  tenantId: string,
  auth: Auth,
  orderId: string,
  predicate: (order: Record<string, unknown>) => boolean,
  timeoutMs = 90_000,
): Promise<Record<string, unknown>> {
  let last: Record<string, unknown> = {};
  await pollUntil(
    `order ${orderId} to satisfy the expected state (last status: ${orderStatus(last) || "?"})`,
    async () => {
      last = await getOrder(tenantId, auth, orderId);
      return predicate(last);
    },
    timeoutMs,
  );
  return last;
}

/** Poll until the order reaches one of the given statuses. */
export async function waitForOrderStatus(
  tenantId: string,
  auth: Auth,
  orderId: string,
  statuses: string[],
  timeoutMs = 90_000,
): Promise<Record<string, unknown>> {
  return pollOrder(tenantId, auth, orderId, (o) => statuses.includes(orderStatus(o)), timeoutMs);
}

/** Ship `qty` units of one order line (idempotency-keyed). */
export async function shipLine(
  tenantId: string,
  auth: Auth,
  orderId: string,
  lineId: string,
  qty: number,
): Promise<request.Response> {
  const mutationId = randomUUID();
  return request(ORDERS_URL)
    .post(`/api/v1/tenants/${tenantId}/orders/${orderId}/ship`)
    .set(auth)
    .set("X-Idempotency-Key", mutationId)
    .send({ lineId, qty, clientMutationId: mutationId });
}

/** T1 ids + the seeded FM-01/FM-02 item ids, resolved once per suite. */
export async function resolveT1Catalog(auth: Auth): Promise<{
  fm01Id: string;
  fm02Id: string;
  kho01Id: string;
  kh01Id: string;
  kh02Id: string;
}> {
  const [fm01Id, fm02Id, kho01Id, kh01Id, kh02Id] = await Promise.all([
    getItemId(T1, "FM-01", auth),
    getItemId(T1, "FM-02", auth),
    getWarehouseId(T1, "KHO-01", auth),
    getPartnerId(T1, "KH-01", auth),
    getPartnerId(T1, "KH-02", auth),
  ]);
  return { fm01Id, fm02Id, kho01Id, kh01Id, kh02Id };
}
