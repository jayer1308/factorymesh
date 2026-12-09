// M5 shared flow helpers for the delivery/payment integration suites
// (GOAL-009).
//
// The suites assume the core compose stack is already up and the demo
// seed has run (the gate scripts bring the stack up and seed it first).
// They never boot compose themselves.
//
// API CONTRACT (coordinator contract for GOAL-009; base
// /api/v1/tenants/:tenantId, owner token = company_admin):
// - Orders service :3001 owns shipments and returns:
//   POST /orders/:orderId/shipments { lines: [{ lineId, qty,
//   serials? }], carrier?, trackingCode?, idempotencyKey } -> 201
//   shipment { id, code, status: "in_transit", lines: [{ lineId,
//   itemId, qty, serials }], attempts }; GET /shipments?orderId=;
//   GET /shipments/:id; POST /shipments/:id/proof-of-delivery
//   { receiverName, deliveredAt?, evidenceRef }; POST
//   /shipments/:id/fail { reason } -> status "waiting"; POST
//   /shipments/:id/decision { decision: "reship"|"return_to_stock",
//   reason }. POST /orders/:orderId/returns { serial, reason,
//   warehouseId? } -> 201 return { id, code, serial, status:
//   "quarantine" }; GET /returns?orderId=; POST /returns/:id/qc
//   { outcome: "pass"|"fail", disposition?: "scrap"|"repair",
//   reason? }.
// - Inventory :3002: GET /stock?itemId=&warehouseId= (an empty list
//   means all zeros for a fresh item — read through m4-flow's
//   getStockLevel, never m3-flow's, which throws on the empty list);
//   GET /stock/quarantine?itemId=&warehouseId= -> [{ itemId,
//   warehouseId, qty }]. Quarantined units are NOT in usable onHand /
//   available.
// - Finance service :3004 owns collections, refunds and the money
//   ledger: POST /collections { orderId, amount, currency: "VND",
//   kind: "deposit"|"collection", idempotencyKey, simulate?:
//   "timeout_after_accept"|"webhook_pending" } -> 201 collection
//   { id, status: "paid"|"pending", providerReference }; a simulated
//   timeout answers 504 { code: "PROVIDER_TIMEOUT", collectionId,
//   providerReference } and a retry with the same idempotencyKey
//   reconciles to paid with the ledger written exactly once. GET
//   /finance/orders/:orderId/money-summary -> { orderTotal,
//   totalCollected, totalRefunded, netCollected, outstandingDebt,
//   refundableBalance, entries }. POST /refunds { orderId, amount,
//   reason, idempotencyKey } -> 201 pending; POST /refunds/:id/approve
//   (409 REFUND_EXCEEDS_BALANCE when over the refundable balance);
//   POST /refunds/:id/reject.
// - Webhooks: POST /payments/webhooks/simulated on the finance service
//   with NO auth, header x-simulated-signature = hex HMAC-SHA256 of
//   JSON.stringify(body) under PAYMENT_WEBHOOK_SECRET (test default
//   "factorymesh-test-webhook-secret" — a test-only value, never a
//   real credential). Body { eventId, type:
//   "payment.succeeded"|"payment.failed", tenantId, orderId,
//   collectionId, providerReference, amount, currency, sequence? }.
//   Answers { status: "processed"|"duplicate"|"ignored" }; a bad
//   signature is 401, a mismatched amount/currency/object is 400.
//
// ISOLATION: every suite creates its own finished item, component,
// BOM, machine, order and money records with unique codes /
// idempotency keys, so suites never depend on (or disturb) seeded
// stock or seeded money and can share one stack in any order (the
// seed suite runs first and only reads). Stock and money assertions
// read runtime baselines for the unique fixtures.
import { createHmac, randomUUID } from "node:crypto";
import {
  asList,
  asObject,
  expectStatus,
  FINANCE_URL,
  INVENTORY_URL,
  ORDERS_URL,
  pickField,
  pollUntil,
  request,
  T1,
  uniqueCode,
} from "./helpers.js";
import {
  confirmOrder,
  createOrderFromQuote,
  getOrder,
  lineIdOf,
  orderIdOf,
  orderLines,
  pollOrder,
  waitForOrderStatus,
  type Auth,
} from "./m2-flow.js";
import {
  allocate,
  allocationForLot,
  createComponentLot,
  createMachine,
  createWorkOrder,
  getStockLevel,
  materialEvents,
  pollStockLevel,
  produce,
  setupFinishedWithComponent,
  waitForOnHand,
  woId,
  workOrderActionOk,
  type StockLevel,
} from "./m4-flow.js";

export type { Auth, StockLevel };
export { getOrder, getStockLevel, lineIdOf, orderIdOf, orderLines, pollOrder, pollStockLevel };
export { lineQty, orderStatus } from "./m2-flow.js";

export const WEBHOOK_SECRET =
  process.env.PAYMENT_WEBHOOK_SECRET ?? "factorymesh-test-webhook-secret";

function numField(obj: Record<string, unknown>, ...names: string[]): number {
  const value = pickField(obj, ...names);
  if (typeof value !== "number") {
    throw new Error(`expected numeric ${names[0]}, got: ${JSON.stringify(obj)?.slice(0, 300)}`);
  }
  return value;
}

export function idOf(obj: Record<string, unknown>): string {
  return String(pickField(obj, "id") ?? "");
}

export function statusOf(obj: Record<string, unknown>): string {
  return String(pickField(obj, "status") ?? "");
}

/* Production fixture ---------------------------------------------------- */

/**
 * A self-contained finished item with `qty` produced units (exact
 * serials) sitting in usable stock in `warehouseId`, built through
 * the M4 flow: fresh finished item + component + BOM, component lot,
 * work order, allocate, consume, start on a fresh machine (a running
 * job always occupies one), produce.
 */
export async function produceSerials(
  auth: Auth,
  warehouseId: string,
  qty: number,
): Promise<{ finishedId: string; componentId: string; serials: string[] }> {
  const { finishedId, componentId } = await setupFinishedWithComponent(auth, 1);
  const lot = await createComponentLot(auth, componentId, warehouseId, qty);
  const wo = await createWorkOrder(auth, {
    itemId: finishedId,
    qtyPlanned: qty,
    warehouseId,
  });
  const workOrderId = woId(wo);
  const allocated = await allocate(auth, workOrderId, [
    { itemId: componentId, lotId: lot.id, qty },
  ]);
  const allocation = allocationForLot(allocated, lot.id);
  await materialEvents(auth, workOrderId, [
    { allocationId: String(allocation.id), kind: "consume", qty },
  ]);
  const machine = await createMachine(auth);
  await workOrderActionOk(auth, workOrderId, "start", { machineId: machine.id });
  const { serials } = await produce(auth, workOrderId, qty);
  const codes = serials.map((s) => s.serial);
  if (codes.length !== qty || codes.some((c) => c === "")) {
    throw new Error(`produce minted ${JSON.stringify(codes)}, expected ${qty} serials`);
  }
  await waitForOnHand(auth, finishedId, warehouseId, qty);
  return { finishedId, componentId, serials: codes };
}

/* Order fixtures -------------------------------------------------------- */

/** Draft order (quote -> confirm quote -> order); no saga, no stock. */
export async function createDraftOrder(
  auth: Auth,
  partnerId: string,
  itemId: string,
  qty: number,
  unitPrice: number,
): Promise<{ order: Record<string, unknown>; orderId: string; lineId: string }> {
  const { order } = await createOrderFromQuote(T1, auth, partnerId, [{ itemId, qty, unitPrice }]);
  const orderId = orderIdOf(order);
  const fresh = await getOrder(T1, auth, orderId);
  return { order: fresh, orderId, lineId: lineIdOf(orderLines(fresh)[0]) };
}

/**
 * Order confirmed through the M2 saga and polled to `reserved`
 * (confirm -> reserve), so its quantity is held in stock and ready
 * to ship.
 */
export async function createReservedOrder(
  auth: Auth,
  partnerId: string,
  itemId: string,
  qty: number,
  unitPrice = 1_500_000,
): Promise<{ order: Record<string, unknown>; orderId: string; lineId: string }> {
  const draft = await createDraftOrder(auth, partnerId, itemId, qty, unitPrice);
  await confirmOrder(T1, auth, draft.orderId);
  const order = await waitForOrderStatus(T1, auth, draft.orderId, ["reserved"]);
  return { order, orderId: draft.orderId, lineId: lineIdOf(orderLines(order)[0]) };
}

/* Shipments ------------------------------------------------------------- */

export interface ShipmentLineInput {
  lineId: string;
  qty: number;
  serials?: string[];
}

/** Raw shipment create, for suites asserting refusals / replays. */
export async function createShipment(
  auth: Auth,
  orderId: string,
  lines: ShipmentLineInput[],
  idempotencyKey: string = randomUUID(),
): Promise<request.Response> {
  return request(ORDERS_URL)
    .post(`/api/v1/tenants/${T1}/orders/${orderId}/shipments`)
    .set(auth)
    .send({
      lines,
      carrier: "Van chuyen mo phong",
      trackingCode: uniqueCode("VD"),
      idempotencyKey,
    });
}

/** Shipment create that must succeed (201); returns the shipment. */
export async function createShipmentOk(
  auth: Auth,
  orderId: string,
  lines: ShipmentLineInput[],
  idempotencyKey: string = randomUUID(),
): Promise<Record<string, unknown>> {
  const res = await createShipment(auth, orderId, lines, idempotencyKey);
  expectStatus(res, 201);
  return asObject(res.body);
}

export async function listShipments(
  auth: Auth,
  orderId?: string,
): Promise<Record<string, unknown>[]> {
  const query = orderId ? `?orderId=${orderId}` : "";
  const res = await request(ORDERS_URL).get(`/api/v1/tenants/${T1}/shipments${query}`).set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

export async function getShipment(
  auth: Auth,
  shipmentId: string,
): Promise<Record<string, unknown>> {
  const res = await request(ORDERS_URL)
    .get(`/api/v1/tenants/${T1}/shipments/${shipmentId}`)
    .set(auth);
  expectStatus(res, 200);
  return asObject(res.body);
}

/** Raw shipment action (proof-of-delivery / fail / decision). */
export async function shipmentAction(
  auth: Auth,
  shipmentId: string,
  action: "proof-of-delivery" | "fail" | "decision",
  body: Record<string, unknown>,
): Promise<request.Response> {
  return request(ORDERS_URL)
    .post(`/api/v1/tenants/${T1}/shipments/${shipmentId}/${action}`)
    .set(auth)
    .send(body);
}

/** Shipment action that must succeed; returns the fresh shipment. */
export async function shipmentActionOk(
  auth: Auth,
  shipmentId: string,
  action: "proof-of-delivery" | "fail" | "decision",
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await shipmentAction(auth, shipmentId, action, body);
  if (![200, 201].includes(res.status)) {
    throw new Error(
      `shipment ${action} failed: HTTP ${res.status}: ${JSON.stringify(res.body)?.slice(0, 500)}`,
    );
  }
  return getShipment(auth, shipmentId);
}

export function proofOfDelivery(auth: Auth, shipmentId: string): Promise<Record<string, unknown>> {
  return shipmentActionOk(auth, shipmentId, "proof-of-delivery", {
    receiverName: "Nguyen Van Nhan",
    deliveredAt: new Date().toISOString(),
    evidenceRef: `bien-ban-${uniqueCode("POD").toLowerCase()}`,
  });
}

/** Exact serials recorded on a shipment, flattened across its lines. */
export function shipmentSerials(shipment: Record<string, unknown>): string[] {
  const lines = pickField(shipment, "lines");
  if (!Array.isArray(lines)) {
    throw new Error(`shipment has no lines array: ${JSON.stringify(shipment)?.slice(0, 300)}`);
  }
  const serials: string[] = [];
  for (const line of lines as Record<string, unknown>[]) {
    const raw = pickField(line, "serials");
    if (!Array.isArray(raw)) continue;
    for (const entry of raw) {
      serials.push(
        typeof entry === "string"
          ? entry
          : String(
              pickField(entry as Record<string, unknown>, "serial", "serialNumber", "code") ?? "",
            ),
      );
    }
  }
  return serials;
}

/* Returns + quarantine -------------------------------------------------- */

/** Raw return create, for suites asserting refusals. */
export async function createReturn(
  auth: Auth,
  orderId: string,
  serial: string,
  warehouseId?: string,
): Promise<request.Response> {
  return request(ORDERS_URL)
    .post(`/api/v1/tenants/${T1}/orders/${orderId}/returns`)
    .set(auth)
    .send({
      serial,
      reason: "Khach hang tra lai hang",
      ...(warehouseId ? { warehouseId } : {}),
    });
}

/** Return create that must succeed (201, status quarantine). */
export async function createReturnOk(
  auth: Auth,
  orderId: string,
  serial: string,
  warehouseId?: string,
): Promise<Record<string, unknown>> {
  const res = await createReturn(auth, orderId, serial, warehouseId);
  expectStatus(res, 201);
  return asObject(res.body);
}

export async function listReturns(
  auth: Auth,
  orderId?: string,
): Promise<Record<string, unknown>[]> {
  const query = orderId ? `?orderId=${orderId}` : "";
  const res = await request(ORDERS_URL).get(`/api/v1/tenants/${T1}/returns${query}`).set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

/** Raw return QC decision. */
export async function returnQc(
  auth: Auth,
  returnId: string,
  body: { outcome: "pass" | "fail"; disposition?: "scrap" | "repair"; reason?: string },
): Promise<request.Response> {
  return request(ORDERS_URL)
    .post(`/api/v1/tenants/${T1}/returns/${returnId}/qc`)
    .set(auth)
    .send(body);
}

/** Quarantined quantity for one item in one warehouse (0 when absent). */
export async function getQuarantineQty(
  auth: Auth,
  itemId: string,
  warehouseId: string,
): Promise<number> {
  const res = await request(INVENTORY_URL)
    .get(`/api/v1/tenants/${T1}/stock/quarantine?itemId=${itemId}&warehouseId=${warehouseId}`)
    .set(auth);
  expectStatus(res, 200);
  return asList(res.body)
    .filter(
      (row) =>
        String(pickField(row, "itemId", "item_id") ?? itemId) === itemId &&
        String(pickField(row, "warehouseId", "warehouse_id") ?? warehouseId) === warehouseId,
    )
    .reduce((sum, row) => sum + numField(row, "qty", "quantity"), 0);
}

/** Poll the quarantine quantity until it equals `expected`. */
export async function pollQuarantineQty(
  auth: Auth,
  itemId: string,
  warehouseId: string,
  expected: number,
  timeoutMs = 60_000,
): Promise<number> {
  let last = -1;
  await pollUntil(
    `quarantine ${itemId} in ${warehouseId} to reach ${expected} (last: ${last})`,
    async () => {
      last = await getQuarantineQty(auth, itemId, warehouseId);
      return last === expected;
    },
    timeoutMs,
  );
  return last;
}

/* Money: collections, refunds, ledger ----------------------------------- */

export interface CollectionInput {
  orderId: string;
  amount: number;
  kind?: "deposit" | "collection";
  idempotencyKey?: string;
  simulate?: "timeout_after_accept" | "webhook_pending";
}

/** Raw collection create (suites assert 201 / 504 / 409 themselves). */
export async function createCollection(
  auth: Auth,
  input: CollectionInput,
): Promise<request.Response> {
  return request(FINANCE_URL)
    .post(`/api/v1/tenants/${T1}/collections`)
    .set(auth)
    .send({
      orderId: input.orderId,
      amount: input.amount,
      currency: "VND",
      kind: input.kind ?? "collection",
      idempotencyKey: input.idempotencyKey ?? randomUUID(),
      ...(input.simulate ? { simulate: input.simulate } : {}),
    });
}

/** Collection create that must succeed (201); returns the collection. */
export async function createCollectionOk(
  auth: Auth,
  input: CollectionInput,
): Promise<Record<string, unknown>> {
  const res = await createCollection(auth, input);
  expectStatus(res, 201);
  return asObject(res.body);
}

export interface MoneySummary {
  /** Null until the first collection snapshots the order total. */
  orderTotal: number | null;
  totalCollected: number;
  totalRefunded: number;
  netCollected: number;
  outstandingDebt: number | null;
  refundableBalance: number;
  entries: Record<string, unknown>[];
  raw: Record<string, unknown>;
}

export async function getMoneySummary(auth: Auth, orderId: string): Promise<MoneySummary> {
  const res = await request(FINANCE_URL)
    .get(`/api/v1/tenants/${T1}/finance/orders/${orderId}/money-summary`)
    .set(auth);
  expectStatus(res, 200);
  const body = asObject(res.body);
  const entries = pickField(body, "entries");
  return {
    orderTotal:
      typeof pickField(body, "orderTotal", "order_total") === "number"
        ? numField(body, "orderTotal", "order_total")
        : null,
    totalCollected: numField(body, "totalCollected", "total_collected"),
    totalRefunded: numField(body, "totalRefunded", "total_refunded"),
    netCollected: numField(body, "netCollected", "net_collected"),
    outstandingDebt:
      typeof pickField(body, "outstandingDebt", "outstanding_debt") === "number"
        ? numField(body, "outstandingDebt", "outstanding_debt")
        : null,
    refundableBalance: numField(body, "refundableBalance", "refundable_balance"),
    entries: Array.isArray(entries) ? (entries as Record<string, unknown>[]) : [],
    raw: body,
  };
}

/** Poll the money summary until `predicate` holds; error names the last. */
export async function pollMoneySummary(
  auth: Auth,
  orderId: string,
  predicate: (summary: MoneySummary) => boolean,
  timeoutMs = 60_000,
): Promise<MoneySummary> {
  let last: MoneySummary | undefined;
  try {
    await pollUntil(
      `money summary of order ${orderId} to satisfy the expected state`,
      async () => {
        last = await getMoneySummary(auth, orderId);
        return predicate(last);
      },
      timeoutMs,
    );
  } catch {
    throw new Error(
      `money summary of order ${orderId} never matched; last: ${JSON.stringify(last?.raw)?.slice(0, 500)}`,
    );
  }
  return last as MoneySummary;
}

/** Raw refund request create. */
export async function createRefund(
  auth: Auth,
  orderId: string,
  amount: number,
  idempotencyKey: string = randomUUID(),
): Promise<request.Response> {
  return request(FINANCE_URL)
    .post(`/api/v1/tenants/${T1}/refunds`)
    .set(auth)
    .send({ orderId, amount, reason: "Hoan tien cho khach hang", idempotencyKey });
}

/** Refund request that must succeed (201, pending). */
export async function createRefundOk(
  auth: Auth,
  orderId: string,
  amount: number,
): Promise<Record<string, unknown>> {
  const res = await createRefund(auth, orderId, amount);
  expectStatus(res, 201);
  return asObject(res.body);
}

/** Raw refund approve/reject (suites assert 200 / 409 themselves). */
export async function refundAction(
  auth: Auth,
  refundId: string,
  action: "approve" | "reject",
): Promise<request.Response> {
  return request(FINANCE_URL)
    .post(`/api/v1/tenants/${T1}/refunds/${refundId}/${action}`)
    .set(auth)
    .send({});
}

/* Simulated payment webhooks -------------------------------------------- */

export interface WebhookBody {
  eventId: string;
  type: "payment.succeeded" | "payment.failed";
  tenantId: string;
  orderId: string;
  collectionId: string;
  providerReference: string;
  amount: number;
  currency: string;
  sequence?: number;
}

/** Hex HMAC-SHA256 signature exactly as the contract defines it. */
export function signWebhook(body: WebhookBody, secret: string = WEBHOOK_SECRET): string {
  return createHmac("sha256", secret).update(JSON.stringify(body)).digest("hex");
}

/**
 * POST a simulated webhook with NO auth. Pass `signature` to forge
 * one; by default the body is signed correctly.
 */
export async function postWebhook(
  body: WebhookBody,
  signature: string = signWebhook(body),
): Promise<request.Response> {
  const res = await request(FINANCE_URL)
    .post(`/api/v1/tenants/${T1}/payments/webhooks/simulated`)
    .set("x-simulated-signature", signature)
    .send(body);
  if (res.status !== 404) return res;
  // The webhook body carries tenantId itself, so the route may live
  // outside the tenant base path; only a 404 falls through to it.
  return request(FINANCE_URL)
    .post(`/api/v1/payments/webhooks/simulated`)
    .set("x-simulated-signature", signature)
    .send(body);
}

export { randomUUID, uniqueCode };
