// M4 shared flow helpers for the manufacturing integration suites
// (GOAL-007).
//
// The suites assume the core compose stack is already up and the demo
// seed has run (the gate scripts bring the stack up and seed it first).
// They never boot compose themselves.
//
// SHAPES (coordinator contract for GOAL-007):
// - Manufacturing :3003 owns machines, work orders, production plans and
//   serials under /api/v1/tenants/:t: POST/GET /machines { code, name };
//   POST /machines/:id/failure { reason } and /repair; POST /work-orders
//   { itemId, qtyPlanned, warehouseId, machineId?, scheduledStart?,
//   scheduledEnd? }; GET /work-orders[/:id]; POST /production/plans
//   { warehouseId, maxWorkOrderQty? } -> { created: [WO], skipped };
//   POST /work-orders/:id/schedule { machineId, scheduledStart,
//   scheduledEnd } (409 SCHEDULE_OVERLAP); /start { machineId? } (409
//   MACHINE_BUSY / MACHINE_FAILED); /allocate { idempotencyKey, lines?:
//   [{ itemId, lotId?, qty }] }; /material-events { idempotencyKey,
//   lines: [{ allocationId, kind: consume|scrap|return, qty, reason? }] };
//   /produce { qty, idempotencyKey } -> { workOrder, serials: [{ serial,
//   consumedLots: [{ itemId, lotId, lotCode, qty }] }] } (409
//   CONSUMPTION_REQUIRED / PRODUCE_EXCEEDS_PLANNED); /complete (409
//   RECONCILIATION_FAILED); /move { machineId, scheduledStart?,
//   scheduledEnd? }; /cancel { reason }. GET /serials/:serial;
//   GET /lots/:lotId/serials.
// - A work order carries id, code, itemId, bomVersion, bomVersionId,
//   qtyPlanned, qtyProduced, qtyCancelled, status, machineId, materials
//   [{ componentItemId, qtyPerUnit, qtyRequired }] and allocations
//   [{ id, itemId, lotId, lotCode, qtyAllocated, qtyConsumed,
//   qtyReturned, qtyScrapped }]. The BOM version is pinned at creation:
//   later BOM edits never rewrite an existing work order.
// - Inventory :3002: GET /stock/lots?itemId=&warehouseId= lists lots;
//   GET /stock?itemId=&warehouseId= is the stock level. Component stock
//   fixtures are made directly through the QC-hold endpoints with the
//   owner (company_admin) token: POST /stock/qc-hold { receiptLineId,
//   itemId, warehouseId, qty } then POST /stock/qc-release
//   { receiptLineId, qty } creates a usable lot. Each hold/release pair
//   is one lot, so two pairs make the two-lot fixtures. A hold that is
//   never released stays QC-held and must never be allocatable.
//
// ISOLATION: every suite creates its own finished item, component item,
// BOM, machines and orders with unique codes, so suites never depend on
// (or disturb) seeded stock and can share one stack in any order. Stock
// assertions read runtime baselines for the unique items.
import { randomUUID } from "node:crypto";
import {
  asList,
  asObject,
  expectStatus,
  INVENTORY_URL,
  MANUFACTURING_URL,
  pickField,
  pollUntil,
  request,
  T1,
  uniqueCode,
} from "./helpers.js";
import { expectOkStatus, getItemId, getPartnerId, getWarehouseId, type Auth } from "./m2-flow.js";
import { parseStockLevel, type StockLevel } from "./m3-flow.js";

export type { Auth, StockLevel };
export { expectOkStatus };

/**
 * Stock level, treating "no stock row yet" as all zeros. The M4
 * suites create fresh finished/component items whose baseline is
 * zero stock, and GET /stock returns an empty list until the first
 * movement creates a row; m3-flow's getStockLevel throws on the empty
 * list (it only ever reads seeded/received items), so the M4 suites
 * read stock through this helper — same pattern as int2-flow's
 * getStockOrZero. CI run 48236440054 failed m4-reconcile on exactly
 * this baseline read.
 */
export async function getStockLevel(
  tenantId: string,
  itemId: string,
  warehouseId: string,
  auth: Auth,
): Promise<StockLevel> {
  const res = await request(INVENTORY_URL)
    .get(`/api/v1/tenants/${tenantId}/stock?itemId=${itemId}&warehouseId=${warehouseId}`)
    .set(auth);
  expectStatus(res, 200);
  if (Array.isArray(res.body) && res.body.length === 0) {
    return { onHand: 0, reserved: 0, qcHold: 0, available: 0 };
  }
  return parseStockLevel(res.body);
}

/** Poll the tolerant stock level until `predicate` holds. */
export async function pollStockLevel(
  tenantId: string,
  itemId: string,
  warehouseId: string,
  auth: Auth,
  predicate: (stock: StockLevel) => boolean,
  timeoutMs = 90_000,
): Promise<StockLevel> {
  let last: StockLevel = { onHand: -1, reserved: -1, qcHold: -1, available: -1 };
  await pollUntil(
    `stock ${itemId} in ${warehouseId} to satisfy the expected state`,
    async () => {
      last = await getStockLevel(tenantId, itemId, warehouseId, auth);
      return predicate(last);
    },
    timeoutMs,
  );
  return last;
}

export type WorkOrder = Record<string, unknown>;

function numField(obj: Record<string, unknown>, ...names: string[]): number {
  const value = pickField(obj, ...names);
  if (typeof value !== "number") {
    throw new Error(`expected numeric ${names[0]}, got: ${JSON.stringify(obj)?.slice(0, 300)}`);
  }
  return value;
}

/** Seeded T1 catalog ids the M4 suites build on (items, warehouse, partner). */
export async function resolveM4Catalog(auth: Auth): Promise<{
  fm01Id: string;
  fm02Id: string;
  fm03Id: string;
  kho01Id: string;
  kh01Id: string;
}> {
  const [fm01Id, fm02Id, fm03Id, kho01Id, kh01Id] = await Promise.all([
    getItemId(T1, "FM-01", auth),
    getItemId(T1, "FM-02", auth),
    getItemId(T1, "FM-03", auth),
    getWarehouseId(T1, "KHO-01", auth),
    getPartnerId(T1, "KH-01", auth),
  ]);
  return { fm01Id, fm02Id, fm03Id, kho01Id, kh01Id };
}

/* Catalog fixtures ------------------------------------------------------ */

/** Create a unique item in T1; returns its id and code. */
export async function createItem(
  auth: Auth,
  prefix: string,
): Promise<{ id: string; code: string }> {
  const code = uniqueCode(prefix);
  const res = await request(INVENTORY_URL)
    .post(`/api/v1/tenants/${T1}/items`)
    .set(auth)
    .send({ code, name: `M4 ${code}`, baseUom: "cai" });
  expectStatus(res, 201);
  return { id: String(asObject(res.body).id), code };
}

/** Create a BOM (version 1) for a finished item. Returns the BOM id. */
export async function createBom(
  auth: Auth,
  itemId: string,
  lines: { componentItemId: string; qty: number }[],
): Promise<string> {
  const res = await request(MANUFACTURING_URL)
    .post(`/api/v1/tenants/${T1}/boms`)
    .set(auth)
    .send({ itemId, lines: lines.map((l) => ({ ...l, uom: "cai" })) });
  expectOkStatus(res, [200, 201]);
  return String(asObject(res.body).id);
}

/** Edit a BOM's lines; this creates the next immutable version. */
export async function patchBom(
  auth: Auth,
  bomId: string,
  lines: { componentItemId: string; qty: number }[],
): Promise<Record<string, unknown>> {
  const res = await request(MANUFACTURING_URL)
    .patch(`/api/v1/tenants/${T1}/boms/${bomId}`)
    .set(auth)
    .send({ lines: lines.map((l) => ({ ...l, uom: "cai" })) });
  expectStatus(res, 200);
  return asObject(res.body);
}

/**
 * A self-contained finished item + one component + BOM v1
 * (qtyPerUnit of the component per finished unit).
 */
export async function setupFinishedWithComponent(
  auth: Auth,
  qtyPerUnit = 1,
): Promise<{ finishedId: string; componentId: string; bomId: string }> {
  const finished = await createItem(auth, "M4FG");
  const component = await createItem(auth, "M4CP");
  const bomId = await createBom(auth, finished.id, [
    { componentItemId: component.id, qty: qtyPerUnit },
  ]);
  return { finishedId: finished.id, componentId: component.id, bomId };
}

/* Component stock fixtures (inventory QC-hold / release) ---------------- */

export interface Lot {
  id: string;
  lotCode: string;
  qtyOnHand: number | undefined;
  raw: Record<string, unknown>;
}

function parseLot(raw: Record<string, unknown>): Lot {
  const qtyOnHand = pickField(raw, "qtyOnHand", "qty_on_hand", "onHand", "qty");
  return {
    id: String(pickField(raw, "id", "lotId") ?? ""),
    lotCode: String(pickField(raw, "lotCode", "lot_code", "code") ?? ""),
    qtyOnHand: typeof qtyOnHand === "number" ? qtyOnHand : undefined,
    raw,
  };
}

export async function listLots(auth: Auth, itemId: string, warehouseId: string): Promise<Lot[]> {
  const res = await request(INVENTORY_URL)
    .get(`/api/v1/tenants/${T1}/stock/lots?itemId=${itemId}&warehouseId=${warehouseId}`)
    .set(auth);
  expectStatus(res, 200);
  return asList(res.body).map(parseLot);
}

/**
 * Record `qty` units into QC-hold without releasing them. Returns the
 * receipt line id and the hold lot when inventory lists one for it
 * (the lot that must stay unallocatable while held).
 */
export async function createQcHoldOnly(
  auth: Auth,
  itemId: string,
  warehouseId: string,
  qty: number,
): Promise<{ receiptLineId: string; lot: Lot | undefined }> {
  const before = new Set((await listLots(auth, itemId, warehouseId)).map((l) => l.id));
  const receiptLineId = randomUUID();
  const res = await request(INVENTORY_URL)
    .post(`/api/v1/tenants/${T1}/stock/qc-hold`)
    .set(auth)
    .send({ receiptLineId, itemId, warehouseId, qty });
  expectOkStatus(res, [200, 201]);
  const lot = (await listLots(auth, itemId, warehouseId)).find((l) => !before.has(l.id));
  return { receiptLineId, lot };
}

/**
 * Create one usable component lot of `qty` units via qc-hold + qc-release
 * and return the new lot (identified by diffing the lot list, so the
 * fixture never depends on lot-code generation).
 */
export async function createComponentLot(
  auth: Auth,
  itemId: string,
  warehouseId: string,
  qty: number,
): Promise<Lot> {
  const before = new Set((await listLots(auth, itemId, warehouseId)).map((l) => l.id));
  const { receiptLineId } = await createQcHoldOnly(auth, itemId, warehouseId, qty);
  const res = await request(INVENTORY_URL)
    .post(`/api/v1/tenants/${T1}/stock/qc-release`)
    .set(auth)
    .send({ receiptLineId, qty });
  expectOkStatus(res, [200, 201]);
  const lot = (await listLots(auth, itemId, warehouseId)).find((l) => !before.has(l.id));
  if (!lot) {
    throw new Error(
      `qc-release of ${qty} x ${itemId} created no new lot in warehouse ${warehouseId}`,
    );
  }
  return lot;
}

/* Machines -------------------------------------------------------------- */

export async function createMachine(
  auth: Auth,
): Promise<{ id: string; code: string; raw: Record<string, unknown> }> {
  const code = uniqueCode("MAY");
  const res = await request(MANUFACTURING_URL)
    .post(`/api/v1/tenants/${T1}/machines`)
    .set(auth)
    .send({ code, name: `May ${code}` });
  expectOkStatus(res, [200, 201]);
  const raw = asObject(res.body);
  return { id: String(raw.id), code, raw };
}

export async function listMachines(auth: Auth): Promise<Record<string, unknown>[]> {
  const res = await request(MANUFACTURING_URL).get(`/api/v1/tenants/${T1}/machines`).set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

export async function machineAction(
  auth: Auth,
  machineId: string,
  action: "failure" | "repair",
  body: Record<string, unknown> = {},
): Promise<request.Response> {
  return request(MANUFACTURING_URL)
    .post(`/api/v1/tenants/${T1}/machines/${machineId}/${action}`)
    .set(auth)
    .send(body);
}

/* Work orders ----------------------------------------------------------- */

export async function createWorkOrder(
  auth: Auth,
  opts: { itemId: string; qtyPlanned: number; warehouseId: string; machineId?: string },
): Promise<WorkOrder> {
  const res = await request(MANUFACTURING_URL)
    .post(`/api/v1/tenants/${T1}/work-orders`)
    .set(auth)
    .send(opts);
  expectOkStatus(res, [200, 201]);
  return asObject(res.body);
}

export async function getWorkOrder(auth: Auth, workOrderId: string): Promise<WorkOrder> {
  const res = await request(MANUFACTURING_URL)
    .get(`/api/v1/tenants/${T1}/work-orders/${workOrderId}`)
    .set(auth);
  expectStatus(res, 200);
  return asObject(res.body);
}

export async function listWorkOrders(auth: Auth): Promise<WorkOrder[]> {
  const res = await request(MANUFACTURING_URL).get(`/api/v1/tenants/${T1}/work-orders`).set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

/** Raw work-order action response, for suites asserting refusals. */
export async function workOrderAction(
  auth: Auth,
  workOrderId: string,
  action: string,
  body: Record<string, unknown> = {},
): Promise<request.Response> {
  return request(MANUFACTURING_URL)
    .post(`/api/v1/tenants/${T1}/work-orders/${workOrderId}/${action}`)
    .set(auth)
    .send(body);
}

/** Work-order action that must succeed; returns the fresh work order. */
export async function workOrderActionOk(
  auth: Auth,
  workOrderId: string,
  action: string,
  body: Record<string, unknown> = {},
): Promise<WorkOrder> {
  const res = await workOrderAction(auth, workOrderId, action, body);
  expectOkStatus(res, [200, 201]);
  const parsed = asObject(res.body);
  // Actions answer with the work order (possibly wrapped); always
  // re-read so materials/allocations are the persisted ones.
  void parsed;
  return getWorkOrder(auth, workOrderId);
}

export function woId(wo: WorkOrder): string {
  return String(pickField(wo, "id", "workOrderId") ?? "");
}

export function woStatus(wo: WorkOrder): string {
  return String(pickField(wo, "status") ?? "");
}

export function woQty(
  wo: WorkOrder,
  field: "qtyPlanned" | "qtyProduced" | "qtyCancelled" | "bomVersion",
): number {
  return numField(wo, field);
}

export function woMaterials(wo: WorkOrder): Record<string, unknown>[] {
  const materials = pickField(wo, "materials", "materialLines", "lines");
  if (!Array.isArray(materials)) {
    throw new Error(`work order has no materials array: ${JSON.stringify(wo)?.slice(0, 300)}`);
  }
  return materials as Record<string, unknown>[];
}

export function woAllocations(wo: WorkOrder): Record<string, unknown>[] {
  const allocations = pickField(wo, "allocations");
  if (!Array.isArray(allocations)) {
    throw new Error(`work order has no allocations array: ${JSON.stringify(wo)?.slice(0, 300)}`);
  }
  return allocations as Record<string, unknown>[];
}

export function allocationForLot(wo: WorkOrder, lotId: string): Record<string, unknown> {
  const found = woAllocations(wo).find((a) => String(a.lotId) === lotId);
  if (!found) {
    throw new Error(
      `no allocation for lot ${lotId} on work order ${woId(wo)}: ${JSON.stringify(woAllocations(wo))?.slice(0, 300)}`,
    );
  }
  return found;
}

/** Allocate materials; omit `lines` for the server's automatic pick. */
export async function allocate(
  auth: Auth,
  workOrderId: string,
  lines?: { itemId: string; lotId?: string; qty: number }[],
): Promise<WorkOrder> {
  return workOrderActionOk(auth, workOrderId, "allocate", {
    idempotencyKey: randomUUID(),
    ...(lines ? { lines } : {}),
  });
}

export interface MaterialEventLine {
  allocationId: string;
  kind: "consume" | "scrap" | "return";
  qty: number;
  reason?: string;
}

export async function materialEvents(
  auth: Auth,
  workOrderId: string,
  lines: MaterialEventLine[],
): Promise<WorkOrder> {
  return workOrderActionOk(auth, workOrderId, "material-events", {
    idempotencyKey: randomUUID(),
    lines,
  });
}

export interface ProducedSerial {
  serial: string;
  consumedLots: { itemId: string; lotId: string; lotCode: string; qty: number }[];
}

/** Produce `qty` units; returns the work order and the minted serials. */
export async function produce(
  auth: Auth,
  workOrderId: string,
  qty: number,
): Promise<{ workOrder: WorkOrder; serials: ProducedSerial[] }> {
  const res = await workOrderAction(auth, workOrderId, "produce", {
    qty,
    idempotencyKey: randomUUID(),
  });
  expectOkStatus(res, [200, 201]);
  const body = asObject(res.body);
  const serialsRaw = pickField(body, "serials");
  if (!Array.isArray(serialsRaw)) {
    throw new Error(
      `produce response has no serials array: ${JSON.stringify(body)?.slice(0, 300)}`,
    );
  }
  const serials = (serialsRaw as Record<string, unknown>[]).map((s) => ({
    serial: String(pickField(s, "serial", "serialNumber", "code") ?? ""),
    consumedLots: (
      (pickField(s, "consumedLots", "lots") as Record<string, unknown>[] | undefined) ?? []
    ).map((l) => ({
      itemId: String(l.itemId ?? ""),
      lotId: String(l.lotId ?? ""),
      lotCode: String(l.lotCode ?? ""),
      qty: Number(l.qty ?? 0),
    })),
  }));
  const embedded = pickField(body, "workOrder");
  const workOrder =
    embedded !== null && typeof embedded === "object"
      ? (embedded as WorkOrder)
      : await getWorkOrder(auth, workOrderId);
  return { workOrder, serials };
}

/** Serial codes recorded against one component lot. */
export async function serialsForLot(auth: Auth, lotId: string): Promise<string[]> {
  const res = await request(MANUFACTURING_URL)
    .get(`/api/v1/tenants/${T1}/lots/${lotId}/serials`)
    .set(auth);
  expectStatus(res, 200);
  return asList(res.body).map((entry) =>
    typeof entry === "string"
      ? entry
      : String(pickField(entry, "serial", "serialNumber", "code") ?? ""),
  );
}

export async function getSerial(auth: Auth, serial: string): Promise<Record<string, unknown>> {
  const res = await request(MANUFACTURING_URL)
    .get(`/api/v1/tenants/${T1}/serials/${encodeURIComponent(serial)}`)
    .set(auth);
  expectStatus(res, 200);
  return asObject(res.body);
}

/**
 * Poll finished-goods stock until onHand reaches `expected` (produce may
 * land in inventory asynchronously); returns the settled level.
 */
export async function waitForOnHand(
  auth: Auth,
  itemId: string,
  warehouseId: string,
  expected: number,
  timeoutMs = 60_000,
): Promise<StockLevel> {
  return pollStockLevel(
    T1,
    itemId,
    warehouseId,
    auth,
    (stock) => stock.onHand === expected,
    timeoutMs,
  );
}

export { pollUntil };
