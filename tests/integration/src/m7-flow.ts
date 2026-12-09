// M7 shared flow helpers for the recall/warranty integration suites
// (GOAL-011).
//
// The suites assume the core compose stack is already up and the demo
// seed has run (the gate scripts bring the stack up and seed it first).
// They never boot compose themselves.
//
// API CONTRACT (coordinator contract for GOAL-011; base
// /api/v1/tenants/:tenantId, owner token = company_admin):
// - Manufacturing :3003 owns recalls and warranty:
//   POST /recalls { lotId, reason, idempotencyKey? }
//   (company_admin|production|quality) -> 201 recall case
//   { id, code TH-######, lotId, lotCode, reason, status,
//   serials: [{ serial, orderId?, orderCode?, customerId?,
//   shipmentId?, shipmentCode?, deliveredAt?,
//   status affected|returned_quarantine|disposed, returnId? }],
//   groups: [{ orderId?, customerId?, shipmentId?, serials[] }],
//   affectedCount, quarantinedLotQty }; GET /recalls[/:id];
//   POST /recalls/:id/returns { serial, warehouseId?, reason? } -> 201
//   { recallId, serial, returnId, returnCode?, status };
//   POST /recalls/:id/refunds { orderId, amount, reason,
//   idempotencyKey } -> 201 { recallId, refundId, orderId, amount,
//   status pending } (409 RECALL_ORDER_NOT_AFFECTED for an order with
//   no affected serial).
//   POST /warranty { serial, termMonths?, deliveredAt? };
//   POST /warranty/register-batch { serials[], deliveredAt,
//   termMonths?, orderId?, shipmentId?, customerId? } ->
//   { registered, skipped }; GET /warranty; GET /warranty/:serial ->
//   { serial, deliveredAt, termMonths, expiresAt,
//   status active|voided|replaced, eligible, replacedBySerial?,
//   replacesSerial?, claims: [{ id, issue,
//   status open|repaired|replaced|rejected, parts: [{ itemId,
//   lotId?, qty }] }] }; POST /warranty/:serial/claims { issue,
//   claimedAt? } -> 201 (409 WARRANTY_EXPIRED / WARRANTY_VOIDED);
//   POST /warranty/claims/:claimId/resolve { outcome repair|replace,
//   note?, replacementSerial?, parts? };
//   POST /warranty/:serial/void { reason }.
// - Orders :3001 (M5 + M7 blocks): shipment create with a recalled
//   serial -> 409 SERIAL_RECALLED; shipping a return-quarantine serial
//   -> 409 SERIAL_NOT_RESALABLE; return QC pass on a recalled serial
//   -> 409 RECALL_DISPOSITION_REQUIRED.
// - Inventory :3002 (M4/M5 + M7): allocating a faulty lot -> 409
//   FAULTY_LOT_BLOCKED; GET /stock/lots carries faultyAt once a lot is
//   declared faulty and its remaining qtyOnHand is quarantined to 0.
// - Finance :3004 (M5): collections, refund approval (409
//   REFUND_EXCEEDS_BALANCE over the refundable balance) and the money
//   summary, reused through m5-flow.
//
// ISOLATION + ORACLE: every suite builds its own finished item,
// sensor component, BOM, two component lots (A faulty-to-be, B good),
// two work orders, two orders/customers and two POD shipments under
// unique codes, so suites share one stack in any order. The fixture
// records exactly which serials consumed lot A vs lot B while
// producing (verified against each produce response's consumedLots);
// that recorded set is the independent oracle the recall assertions
// compare against — never a hardcoded serial list. Counts derive
// from a fixed seed (mulberry32) so the split is seed-determined yet
// reproducible.
import { randomUUID } from "node:crypto";
import {
  asList,
  asObject,
  expectStatus,
  INVENTORY_URL,
  MANUFACTURING_URL,
  ORDERS_URL,
  pickField,
  pollUntil,
  request,
  T1,
} from "./helpers.js";
import { getPartnerId, type Auth } from "./m2-flow.js";
import {
  allocate,
  allocationForLot,
  createComponentLot,
  createMachine,
  createWorkOrder,
  listLots,
  materialEvents,
  produce,
  setupFinishedWithComponent,
  waitForOnHand,
  woId,
  workOrderAction,
  workOrderActionOk,
  type Lot,
} from "./m4-flow.js";
import {
  createReservedOrder,
  createShipmentOk,
  getOrder,
  getQuarantineQty,
  getStockLevel,
  idOf,
  pollQuarantineQty,
  proofOfDelivery,
  statusOf,
} from "./m5-flow.js";

export type { Auth, Lot };
export {
  createReservedOrder,
  getOrder,
  getQuarantineQty,
  getStockLevel,
  idOf,
  listLots,
  pollQuarantineQty,
  statusOf,
  workOrderAction,
};
export {
  createCollectionOk,
  createReturnOk,
  createShipment,
  getMoneySummary,
  pollMoneySummary,
  refundAction,
  returnQc,
} from "./m5-flow.js";
export { createWorkOrder, getPartnerId };

/** Deterministic PRNG for the seed-determined fixture split. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* Recall + warranty API ------------------------------------------------- */

/** Raw recall declare, for suites asserting refusals (400/403). */
export async function declareRecall(
  auth: Auth,
  body: Record<string, unknown>,
): Promise<request.Response> {
  return request(MANUFACTURING_URL).post(`/api/v1/tenants/${T1}/recalls`).set(auth).send(body);
}

/** Recall declare that must succeed (201); returns the recall case. */
export async function declareRecallOk(
  auth: Auth,
  lotId: string,
  reason = "Cam bien lo nay loi hang loat, thu hoi toan bo",
): Promise<Record<string, unknown>> {
  const res = await declareRecall(auth, { lotId, reason, idempotencyKey: randomUUID() });
  expectStatus(res, 201);
  return asObject(res.body);
}

export async function listRecalls(auth: Auth): Promise<Record<string, unknown>[]> {
  const res = await request(MANUFACTURING_URL).get(`/api/v1/tenants/${T1}/recalls`).set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

export async function getRecall(auth: Auth, recallId: string): Promise<Record<string, unknown>> {
  const res = await request(MANUFACTURING_URL)
    .get(`/api/v1/tenants/${T1}/recalls/${recallId}`)
    .set(auth);
  expectStatus(res, 200);
  return asObject(res.body);
}

/** Serial entries of a recall case (contract `serials` array). */
export function recallSerialEntries(recall: Record<string, unknown>): Record<string, unknown>[] {
  const serials = pickField(recall, "serials");
  if (!Array.isArray(serials)) {
    throw new Error(`recall has no serials array: ${JSON.stringify(recall)?.slice(0, 300)}`);
  }
  return serials as Record<string, unknown>[];
}

export function recallSerialCodes(recall: Record<string, unknown>): string[] {
  return recallSerialEntries(recall).map((entry) => String(entry.serial ?? ""));
}

export function recallGroups(recall: Record<string, unknown>): Record<string, unknown>[] {
  const groups = pickField(recall, "groups");
  if (!Array.isArray(groups)) {
    throw new Error(`recall has no groups array: ${JSON.stringify(recall)?.slice(0, 300)}`);
  }
  return groups as Record<string, unknown>[];
}

export function groupSerials(group: Record<string, unknown>): string[] {
  const serials = pickField(group, "serials");
  if (!Array.isArray(serials)) return [];
  return serials.map((entry) =>
    typeof entry === "string"
      ? entry
      : String(pickField(entry as Record<string, unknown>, "serial", "code") ?? ""),
  );
}

/** Raw recall return (recalled unit back into quarantine). */
export async function createRecallReturn(
  auth: Auth,
  recallId: string,
  serial: string,
  warehouseId?: string,
): Promise<request.Response> {
  return request(MANUFACTURING_URL)
    .post(`/api/v1/tenants/${T1}/recalls/${recallId}/returns`)
    .set(auth)
    .send({
      serial,
      reason: "Khach hang tra lai hang thu hoi",
      ...(warehouseId ? { warehouseId } : {}),
    });
}

export async function createRecallReturnOk(
  auth: Auth,
  recallId: string,
  serial: string,
  warehouseId?: string,
): Promise<Record<string, unknown>> {
  const res = await createRecallReturn(auth, recallId, serial, warehouseId);
  expectStatus(res, 201);
  return asObject(res.body);
}

/** Raw recall refund request (pending until finance approval). */
export async function createRecallRefund(
  auth: Auth,
  recallId: string,
  orderId: string,
  amount: number,
): Promise<request.Response> {
  return request(MANUFACTURING_URL)
    .post(`/api/v1/tenants/${T1}/recalls/${recallId}/refunds`)
    .set(auth)
    .send({
      orderId,
      amount,
      reason: "Hoan tien hang thu hoi",
      idempotencyKey: randomUUID(),
    });
}

export async function createRecallRefundOk(
  auth: Auth,
  recallId: string,
  orderId: string,
  amount: number,
): Promise<Record<string, unknown>> {
  const res = await createRecallRefund(auth, recallId, orderId, amount);
  expectStatus(res, 201);
  return asObject(res.body);
}

/** Raw warranty register for one serial. */
export async function registerWarranty(
  auth: Auth,
  body: Record<string, unknown>,
): Promise<request.Response> {
  return request(MANUFACTURING_URL).post(`/api/v1/tenants/${T1}/warranty`).set(auth).send(body);
}

export async function listWarranty(auth: Auth): Promise<Record<string, unknown>[]> {
  const res = await request(MANUFACTURING_URL).get(`/api/v1/tenants/${T1}/warranty`).set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

/** Raw warranty lookup by serial (suites assert 200/404 themselves). */
export async function getWarrantyRaw(auth: Auth, serial: string): Promise<request.Response> {
  return request(MANUFACTURING_URL)
    .get(`/api/v1/tenants/${T1}/warranty/${encodeURIComponent(serial)}`)
    .set(auth);
}

export async function getWarranty(auth: Auth, serial: string): Promise<Record<string, unknown>> {
  const res = await getWarrantyRaw(auth, serial);
  expectStatus(res, 200);
  return asObject(res.body);
}

/**
 * Poll until a warranty record exists for the serial (POD registration
 * may land asynchronously through the orders -> manufacturing hop).
 */
export async function pollWarranty(
  auth: Auth,
  serial: string,
  timeoutMs = 60_000,
): Promise<Record<string, unknown>> {
  let last: request.Response | undefined;
  await pollUntil(
    `warranty record for serial ${serial} to exist`,
    async () => {
      last = await getWarrantyRaw(auth, serial);
      return last.status === 200;
    },
    timeoutMs,
  );
  return asObject((last as request.Response).body);
}

export function warrantyClaims(record: Record<string, unknown>): Record<string, unknown>[] {
  const claims = pickField(record, "claims");
  return Array.isArray(claims) ? (claims as Record<string, unknown>[]) : [];
}

/** Raw warranty claim create (409 WARRANTY_EXPIRED / WARRANTY_VOIDED). */
export async function createWarrantyClaim(
  auth: Auth,
  serial: string,
  issue: string,
  claimedAt?: string,
): Promise<request.Response> {
  return request(MANUFACTURING_URL)
    .post(`/api/v1/tenants/${T1}/warranty/${encodeURIComponent(serial)}/claims`)
    .set(auth)
    .send({ issue, ...(claimedAt ? { claimedAt } : {}) });
}

export async function createWarrantyClaimOk(
  auth: Auth,
  serial: string,
  issue: string,
): Promise<Record<string, unknown>> {
  const res = await createWarrantyClaim(auth, serial, issue);
  expectStatus(res, 201);
  return asObject(res.body);
}

/** Raw warranty claim resolve (repair | replace, with parts history). */
export async function resolveWarrantyClaim(
  auth: Auth,
  claimId: string,
  body: Record<string, unknown>,
): Promise<request.Response> {
  return request(MANUFACTURING_URL)
    .post(`/api/v1/tenants/${T1}/warranty/claims/${claimId}/resolve`)
    .set(auth)
    .send(body);
}

export async function resolveWarrantyClaimOk(
  auth: Auth,
  claimId: string,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await resolveWarrantyClaim(auth, claimId, body);
  if (![200, 201].includes(res.status)) {
    throw new Error(
      `resolve warranty claim ${claimId} failed: HTTP ${res.status}: ${JSON.stringify(res.body)?.slice(0, 500)}`,
    );
  }
  return asObject(res.body);
}

/** Raw warranty void. */
export async function voidWarranty(
  auth: Auth,
  serial: string,
  reason: string,
): Promise<request.Response> {
  return request(MANUFACTURING_URL)
    .post(`/api/v1/tenants/${T1}/warranty/${encodeURIComponent(serial)}/void`)
    .set(auth)
    .send({ reason });
}

/** One stock lot by id from the inventory lot list (faultyAt included). */
export async function getLot(
  auth: Auth,
  itemId: string,
  warehouseId: string,
  lotId: string,
): Promise<Lot> {
  const lot = (await listLots(auth, itemId, warehouseId)).find((l) => l.id === lotId);
  if (!lot) {
    throw new Error(`lot ${lotId} not listed for item ${itemId} in warehouse ${warehouseId}`);
  }
  return lot;
}

/** Poll a lot until `predicate` holds (quarantine may land async). */
export async function pollLot(
  auth: Auth,
  itemId: string,
  warehouseId: string,
  lotId: string,
  predicate: (lot: Lot) => boolean,
  timeoutMs = 60_000,
): Promise<Lot> {
  let last: Lot | undefined;
  await pollUntil(
    `lot ${lotId} to satisfy the expected state`,
    async () => {
      last = await getLot(auth, itemId, warehouseId, lotId);
      return predicate(last);
    },
    timeoutMs,
  );
  return last as Lot;
}

export { INVENTORY_URL, ORDERS_URL, randomUUID };

/* Fixture --------------------------------------------------------------- */

export interface RecallFixtureOrder {
  orderId: string;
  lineId: string;
  orderCode: string;
  customerId: string;
  shipmentId: string;
  shipmentCode: string;
  /** Affected (lot A) serials shipped on this order. */
  shippedA: string[];
  /** Good (lot B) serials shipped on this order. */
  shippedB: string[];
}

export interface RecallFixture {
  finishedId: string;
  componentId: string;
  warehouseId: string;
  lotA: Lot;
  lotB: Lot;
  /** Lot A units left in stock after production (quarantined on declare). */
  lotARemaining: number;
  lotBRemaining: number;
  /** Oracle: every serial that consumed lot A, recorded at produce time. */
  serialsA: string[];
  /** Oracle: every serial that consumed lot B (never in the recall). */
  serialsB: string[];
  workOrderACode: string;
  workOrderBCode: string;
  order1: RecallFixtureOrder;
  order2: RecallFixtureOrder;
  /** Affected serial never shipped (exactly one). */
  unshippedA: string[];
  /** Good serial never shipped (exactly one). */
  unshippedB: string[];
  unitPrice: number;
}

async function produceFromLot(
  auth: Auth,
  warehouseId: string,
  finishedId: string,
  componentId: string,
  lot: Lot,
  qty: number,
): Promise<{ serials: string[]; workOrderCode: string }> {
  const wo = await createWorkOrder(auth, { itemId: finishedId, qtyPlanned: qty, warehouseId });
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
  // Oracle check at the source: every minted serial consumed this lot.
  for (const serial of serials) {
    const lots = serial.consumedLots.map((l) => l.lotId);
    if (!lots.includes(lot.id)) {
      throw new Error(
        `serial ${serial.serial} consumed lots ${JSON.stringify(lots)}, expected ${lot.id}`,
      );
    }
  }
  const codes = serials.map((s) => s.serial);
  if (codes.length !== qty || codes.some((c) => c === "")) {
    throw new Error(`produce minted ${JSON.stringify(codes)}, expected ${qty} serials`);
  }
  return { serials: codes, workOrderCode: String(wo.code ?? "") };
}

/**
 * Build the M7 fixture: finished item + sensor component + BOM, lot A
 * and lot B, serials produced consuming A then B, two reserved orders
 * for two customers shipped with exact serials + POD. Exactly one A
 * serial and one B serial stay unshipped; lot A keeps
 * `lotARemaining` units in stock. Counts/split derive from `seed`.
 */
export async function buildRecallFixture(
  auth: Auth,
  opts: {
    warehouseId: string;
    customer1Id: string;
    customer2Id: string;
    seed?: number;
    unitPrice?: number;
    lotARemaining?: number;
  },
): Promise<RecallFixture> {
  const rand = mulberry32(opts.seed ?? 42);
  const aCount = 4 + Math.floor(rand() * 3); // 4..6 affected serials
  const bCount = 3 + Math.floor(rand() * 3); // 3..5 good serials
  const shippedA1Count = 1 + Math.floor(rand() * (aCount - 2)); // leave >=1 for order2 + 1 unshipped
  const shippedA2Count = aCount - shippedA1Count - 1;
  const shippedB1Count = 1 + Math.floor(rand() * (bCount - 2));
  const shippedB2Count = bCount - shippedB1Count - 1;
  const lotARemaining = opts.lotARemaining ?? 3;
  const lotBRemaining = 2;
  const unitPrice = opts.unitPrice ?? 1_500_000;
  const { warehouseId } = opts;

  const { finishedId, componentId } = await setupFinishedWithComponent(auth, 1);
  const lotA = await createComponentLot(auth, componentId, warehouseId, aCount + lotARemaining);
  const lotB = await createComponentLot(auth, componentId, warehouseId, bCount + lotBRemaining);

  const producedA = await produceFromLot(auth, warehouseId, finishedId, componentId, lotA, aCount);
  await waitForOnHand(auth, finishedId, warehouseId, aCount);
  const producedB = await produceFromLot(auth, warehouseId, finishedId, componentId, lotB, bCount);
  await waitForOnHand(auth, finishedId, warehouseId, aCount + bCount);

  const serialsA = producedA.serials;
  const serialsB = producedB.serials;
  const shippedA1 = serialsA.slice(0, shippedA1Count);
  const shippedA2 = serialsA.slice(shippedA1Count, shippedA1Count + shippedA2Count);
  const unshippedA = serialsA.slice(shippedA1Count + shippedA2Count);
  const shippedB1 = serialsB.slice(0, shippedB1Count);
  const shippedB2 = serialsB.slice(shippedB1Count, shippedB1Count + shippedB2Count);
  const unshippedB = serialsB.slice(shippedB1Count + shippedB2Count);

  async function shipOrder(
    customerId: string,
    shippedA: string[],
    shippedB: string[],
  ): Promise<RecallFixtureOrder> {
    const serials = [...shippedA, ...shippedB];
    const { order, orderId, lineId } = await createReservedOrder(
      auth,
      customerId,
      finishedId,
      serials.length,
      unitPrice,
    );
    const shipment = await createShipmentOk(auth, orderId, [
      { lineId, qty: serials.length, serials },
    ]);
    const delivered = await proofOfDelivery(auth, idOf(shipment));
    return {
      orderId,
      lineId,
      orderCode: String(order.code ?? ""),
      customerId,
      shipmentId: idOf(shipment),
      shipmentCode: String(delivered.code ?? shipment.code ?? ""),
      shippedA,
      shippedB,
    };
  }

  const order1 = await shipOrder(opts.customer1Id, shippedA1, shippedB1);
  const order2 = await shipOrder(opts.customer2Id, shippedA2, shippedB2);

  return {
    finishedId,
    componentId,
    warehouseId,
    lotA,
    lotB,
    lotARemaining,
    lotBRemaining,
    serialsA,
    serialsB,
    workOrderACode: producedA.workOrderCode,
    workOrderBCode: producedB.workOrderCode,
    order1,
    order2,
    unshippedA,
    unshippedB,
    unitPrice,
  };
}
