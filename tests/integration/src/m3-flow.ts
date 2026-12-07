// M3 shared flow helpers for the purchasing / QC integration suites.
//
// The suites assume the core compose stack is already up and the demo seed
// has run (the gate scripts bring the stack up and seed it first). They
// never boot compose themselves.
//
// SHAPES (landed contracts — read from the tree, not assumed):
// - Purchasing service :3009 owns PRs, POs and receipts:
//   POST /api/v1/tenants/:id/prs { supplierId, requestedBy, lines:
//     [{ itemId, qty, unitPrice }] } -> 201 { id, code, status: "draft",
//     lines, totalAmount }; POST /prs/:id/approve { approvedBy } -> 200
//     (status "approved"); POST /pos { prId } -> 201 { id, code, status:
//     "open", lines: [{ qtyOrdered, qtyReceived, qtyQcPassed,
//     qtyQcFailed, qtyCancelled }] }; POST /pos/:id/receive
//     { lines: [{ itemId, qty, warehouseId }] } -> 201 (the receipt;
//     goods land in QC-hold); over-receipt -> 400; POST /pos/:id/cancel
//     { lines: [{ itemId, qty }] } -> 200 (unreceived quantity only).
//   PR statuses: draft -> approved -> converted. PO statuses: open,
//   partially_received, fully_received, cancelled.
//   (packages/contracts/src/purchasing.ts; services/purchasing/drizzle/0001_init.sql)
// - Manufacturing & Quality :3003 owns incoming QC inspections:
//   POST /api/v1/tenants/:id/qc/inspections { receiptId, inspectorId }
//     -> 201 (draft); POST /qc/inspections/:id/decide
//     { lines: [{ receiptLineId, result: pass|fail, reason? }],
//       decidedBy } -> 200; POST /qc/inspections/:id/disposition
//     { lines: [{ receiptLineId, disposition: return|scrap, reason }],
//       decidedBy } -> 200. One inspection per receipt; a decide notifies
//     Purchasing, which moves the hold (pass -> usable, fail -> stays
//     held until disposition). QC write roles: quality | company_admin.
//   Every decide/disposition writes qc_audit_log rows (action
//   "qc.decided" / "qc.dispositioned", resourceType "qc_inspection",
//   resourceId = inspection id, reason = the given reason), retrievable
//   via GET /api/v1/tenants/:id/qc/audit. AUDIT BOUNDARY (coordinator,
//   2026-12-07; ADR-002): the platform service has no POST audit
//   endpoint and cross-service DB writes are forbidden, so the QC
//   audit does NOT land in the platform audit store — it lives in
//   Manufacturing only (qc_audit_log + outbox events, the latter
//   written but not published in M3: Manufacturing has no outbox
//   relay yet, so no suite asserts on event delivery from
//   Manufacturing). The inspection detail (GET /qc/inspections/:id)
//   carries the same decisions per line.
//   (packages/contracts/src/manufacturing.ts;
//    services/manufacturing/src/qc/qc.controller.ts + qc.service.ts)
// - Inventory :3002 stock rows carry qcHold: onHand counts USABLE units
//   only; received goods sit in qcHold and can never be reserved
//   (the reserve conditional UPDATE draws on on_hand - reserved only).
//   GET /stock returns { onHand, reserved, qcHold, available }.
//   (packages/contracts/src/inventory.ts StockLevelSchema;
//    services/inventory/drizzle/0004_m3.sql)
//
// ROLES: no purchasing / quality / approver demo user exists in the
// realm (7 users only, M1 contract), so the suites drive mutations as
// ownerT1 (company_admin — allowed everywhere) and use execT1
// (executive, read-only) for the forbidden-role checks. If W1 adds
// purchasing/quality demo users, switch the create/approve calls to
// the purchasing user and the QC calls to the quality user.
//
// SETUP-STEP FAILURES (M2 lesson): every helper below throws with the
// response body (first 500 chars) in the message via expectStatus /
// expectOkStatus, so a gate failure names the failing step and the
// server's reason instead of just a status code.
import { randomUUID } from "node:crypto";
import {
  asList,
  asObject,
  expectForbidden,
  expectStatus,
  INVENTORY_URL,
  MANUFACTURING_URL,
  pickField,
  pollUntil,
  request,
  T1,
} from "./helpers.js";
import { expectOkStatus, getItemId, getPartnerId, getWarehouseId, type Auth } from "./m2-flow.js";

export type { Auth } from "./m2-flow.js";

export const PURCHASING_URL = process.env.PURCHASING_URL ?? "http://localhost:3009";

/** Fixed Keycloak user ids (seed-demo.mjs USERS — do not change). */
export const OWNER_T1_USER_ID = "00000000-0000-4000-8000-000000000002";
export const EXEC_T1_USER_ID = "00000000-0000-4000-8000-000000000004";

export { expectForbidden, expectOkStatus };

/** One stock row, with the M3 QC-hold quantity (0 when the field is absent). */
export interface StockLevel {
  onHand: number;
  reserved: number;
  qcHold: number;
  available: number;
}

function numField(obj: Record<string, unknown>, ...names: string[]): number {
  const value = pickField(obj, ...names);
  if (typeof value !== "number") {
    throw new Error(`expected numeric ${names[0]}, got: ${JSON.stringify(obj)?.slice(0, 300)}`);
  }
  return value;
}

export function parseStockLevel(body: unknown): StockLevel {
  const row = Array.isArray(body) ? body[0] : body;
  if (row === null || typeof row !== "object") {
    throw new Error(`expected a stock object, got: ${JSON.stringify(body)?.slice(0, 300)}`);
  }
  const obj = row as Record<string, unknown>;
  const qcHold = pickField(obj, "qcHold", "qc_hold");
  const onHand = numField(obj, "onHand", "on_hand");
  const reserved = numField(obj, "reserved");
  const available = pickField(obj, "available");
  return {
    onHand,
    reserved,
    qcHold: typeof qcHold === "number" ? qcHold : 0,
    available: typeof available === "number" ? available : onHand - reserved,
  };
}

/**
 * Usable stock: on-hand minus reserved. onHand counts USABLE units only
 * (M3 contract) — QC-hold units live in the separate qcHold field and
 * are never counted in onHand, so they are not subtracted again here.
 */
export function usableOf(stock: StockLevel): number {
  return stock.onHand - stock.reserved;
}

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
  return parseStockLevel(res.body);
}

/** Poll stock until `predicate` holds; returns the last row. */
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
    `stock ${itemId} in ${warehouseId} to satisfy the expected state ` +
      `(last: onHand=${last.onHand} reserved=${last.reserved} qcHold=${last.qcHold})`,
    async () => {
      last = await getStockLevel(tenantId, itemId, warehouseId, auth);
      return predicate(last);
    },
    timeoutMs,
  );
  return last;
}

/** PO lines, tolerating `lines` / `poLines` / `items`. */
export function poLines(po: Record<string, unknown>): Record<string, unknown>[] {
  const lines = pickField(po, "lines", "poLines", "items");
  if (!Array.isArray(lines)) {
    throw new Error(`PO has no lines array: ${JSON.stringify(po)?.slice(0, 300)}`);
  }
  return lines as Record<string, unknown>[];
}

export function poStatus(po: Record<string, unknown>): string {
  return String(pickField(po, "status") ?? "");
}

export function poIdOf(po: Record<string, unknown>): string {
  return String(pickField(po, "id", "poId") ?? "");
}

export function prIdOf(pr: Record<string, unknown>): string {
  return String(pickField(pr, "id", "prId") ?? "");
}

export function prStatus(pr: Record<string, unknown>): string {
  return String(pickField(pr, "status") ?? "");
}

/** Per-line PO quantities (camelCase or snake_case). */
export function poLineQty(
  line: Record<string, unknown>,
  field: "ordered" | "received" | "qcPassed" | "qcFailed" | "cancelled",
): number {
  const cap = field[0].toUpperCase() + field.slice(1);
  const value = pickField(line, `qty${cap}`, `qty_${field}`, field);
  if (typeof value !== "number") {
    throw new Error(`line ${JSON.stringify(line)?.slice(0, 200)} has no numeric ${field} quantity`);
  }
  return value;
}

export function poLineIdOf(line: Record<string, unknown>): string {
  return String(pickField(line, "id", "lineId") ?? "");
}

export function poLineItemIdOf(line: Record<string, unknown>): string {
  return String(pickField(line, "itemId", "item_id") ?? "");
}

/** Receipt lines. */
export function receiptLines(receipt: Record<string, unknown>): Record<string, unknown>[] {
  const lines = pickField(receipt, "lines", "receiptLines", "items");
  if (!Array.isArray(lines)) {
    throw new Error(`receipt has no lines array: ${JSON.stringify(receipt)?.slice(0, 300)}`);
  }
  return lines as Record<string, unknown>[];
}

export function receiptIdOf(receipt: Record<string, unknown>): string {
  return String(pickField(receipt, "id", "receiptId") ?? "");
}

export function receiptLineIdOf(line: Record<string, unknown>): string {
  return String(pickField(line, "id", "receiptLineId") ?? "");
}

export function receiptStatus(receipt: Record<string, unknown>): string {
  return String(pickField(receipt, "status") ?? "");
}

/** Inspection lines. */
export function inspectionLines(inspection: Record<string, unknown>): Record<string, unknown>[] {
  const lines = pickField(inspection, "lines", "inspectionLines", "items");
  if (!Array.isArray(lines)) {
    throw new Error(`inspection has no lines array: ${JSON.stringify(inspection)?.slice(0, 300)}`);
  }
  return lines as Record<string, unknown>[];
}

export function inspectionIdOf(inspection: Record<string, unknown>): string {
  return String(pickField(inspection, "id", "inspectionId") ?? "");
}

export function inspectionStatus(inspection: Record<string, unknown>): string {
  return String(pickField(inspection, "status") ?? "");
}

/* Purchasing ------------------------------------------------------------ */

export async function createPr(
  tenantId: string,
  auth: Auth,
  supplierId: string,
  lines: { itemId: string; qty: number; unitPrice: number }[],
  requestedBy: string = OWNER_T1_USER_ID,
): Promise<Record<string, unknown>> {
  const res = await request(PURCHASING_URL)
    .post(`/api/v1/tenants/${tenantId}/prs`)
    .set(auth)
    .send({ supplierId, requestedBy, lines });
  expectStatus(res, 201);
  return asObject(res.body);
}

export async function approvePr(
  tenantId: string,
  auth: Auth,
  prId: string,
  approvedBy: string = OWNER_T1_USER_ID,
): Promise<Record<string, unknown>> {
  const res = await request(PURCHASING_URL)
    .post(`/api/v1/tenants/${tenantId}/prs/${prId}/approve`)
    .set(auth)
    .send({ approvedBy });
  expectOkStatus(res, [200]);
  return asObject(res.body);
}

export async function createPo(
  tenantId: string,
  auth: Auth,
  prId: string,
): Promise<Record<string, unknown>> {
  const res = await request(PURCHASING_URL)
    .post(`/api/v1/tenants/${tenantId}/pos`)
    .set(auth)
    .send({ prId });
  expectStatus(res, 201);
  return asObject(res.body);
}

export async function getPo(
  tenantId: string,
  auth: Auth,
  poId: string,
): Promise<Record<string, unknown>> {
  const res = await request(PURCHASING_URL)
    .get(`/api/v1/tenants/${tenantId}/pos/${poId}`)
    .set(auth);
  expectStatus(res, 200);
  return asObject(res.body);
}

/** Receive goods on a PO; returns the receipt (201). */
export async function receivePo(
  tenantId: string,
  auth: Auth,
  poId: string,
  lines: { itemId: string; qty: number; warehouseId: string }[],
): Promise<Record<string, unknown>> {
  const res = await request(PURCHASING_URL)
    .post(`/api/v1/tenants/${tenantId}/pos/${poId}/receive`)
    .set(auth)
    .send({ lines });
  expectStatus(res, 201);
  return asObject(res.body);
}

/** Raw receive call (for asserting the 400 over-receipt refusal). */
export async function receivePoRaw(
  tenantId: string,
  auth: Auth,
  poId: string,
  lines: { itemId: string; qty: number; warehouseId: string }[],
): Promise<request.Response> {
  return request(PURCHASING_URL)
    .post(`/api/v1/tenants/${tenantId}/pos/${poId}/receive`)
    .set(auth)
    .send({ lines });
}

export async function cancelPo(
  tenantId: string,
  auth: Auth,
  poId: string,
  lines: { itemId: string; qty: number }[],
): Promise<Record<string, unknown>> {
  const res = await request(PURCHASING_URL)
    .post(`/api/v1/tenants/${tenantId}/pos/${poId}/cancel`)
    .set(auth)
    .send({ lines });
  expectOkStatus(res, [200]);
  return asObject(res.body);
}

/** PR -> approve -> PO in one call; returns the open PO. */
export async function createApprovedPo(
  tenantId: string,
  auth: Auth,
  supplierId: string,
  lines: { itemId: string; qty: number; unitPrice: number }[],
): Promise<{ pr: Record<string, unknown>; po: Record<string, unknown> }> {
  const pr = await createPr(tenantId, auth, supplierId, lines);
  const approved = await approvePr(tenantId, auth, prIdOf(pr));
  if (prStatus(approved) !== "approved") {
    throw new Error(`expected approved PR, got status ${prStatus(approved)}`);
  }
  const po = await createPo(tenantId, auth, prIdOf(pr));
  if (poStatus(po) !== "open") {
    throw new Error(`expected open PO, got status ${poStatus(po)}`);
  }
  return { pr: approved, po };
}

/** Receipts of a PO (GET /receipts?poId=). */
export async function listReceipts(
  tenantId: string,
  auth: Auth,
  poId?: string,
): Promise<Record<string, unknown>[]> {
  const query = poId ? `?poId=${encodeURIComponent(poId)}` : "";
  const res = await request(PURCHASING_URL)
    .get(`/api/v1/tenants/${tenantId}/receipts${query}`)
    .set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

/* Incoming QC (manufacturing) ------------------------------------------- */

export async function createQcInspection(
  tenantId: string,
  auth: Auth,
  receiptId: string,
  inspectorId: string = OWNER_T1_USER_ID,
): Promise<Record<string, unknown>> {
  const res = await request(MANUFACTURING_URL)
    .post(`/api/v1/tenants/${tenantId}/qc/inspections`)
    .set(auth)
    .send({ receiptId, inspectorId });
  expectStatus(res, 201);
  return asObject(res.body);
}

export async function getQcInspection(
  tenantId: string,
  auth: Auth,
  inspectionId: string,
): Promise<Record<string, unknown>> {
  const res = await request(MANUFACTURING_URL)
    .get(`/api/v1/tenants/${tenantId}/qc/inspections/${inspectionId}`)
    .set(auth);
  expectStatus(res, 200);
  return asObject(res.body);
}

export async function decideQcInspection(
  tenantId: string,
  auth: Auth,
  inspectionId: string,
  lines: { receiptLineId: string; result: "pass" | "fail"; reason?: string }[],
  decidedBy: string = OWNER_T1_USER_ID,
): Promise<Record<string, unknown>> {
  const res = await request(MANUFACTURING_URL)
    .post(`/api/v1/tenants/${tenantId}/qc/inspections/${inspectionId}/decide`)
    .set(auth)
    .send({ lines, decidedBy });
  expectOkStatus(res, [200]);
  return asObject(res.body);
}

export async function dispositionQcInspection(
  tenantId: string,
  auth: Auth,
  inspectionId: string,
  lines: { receiptLineId: string; disposition: "return" | "scrap"; reason: string }[],
  decidedBy: string = OWNER_T1_USER_ID,
): Promise<Record<string, unknown>> {
  const res = await request(MANUFACTURING_URL)
    .post(`/api/v1/tenants/${tenantId}/qc/inspections/${inspectionId}/disposition`)
    .set(auth)
    .send({ lines, decidedBy });
  expectOkStatus(res, [200]);
  return asObject(res.body);
}

/** QC audit entries for a tenant, newest first. */
export async function listQcAudit(
  tenantId: string,
  auth: Auth,
): Promise<Record<string, unknown>[]> {
  const res = await request(MANUFACTURING_URL)
    .get(`/api/v1/tenants/${tenantId}/qc/audit`)
    .set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

/* Inventory allocation attempts ---------------------------------------- */

/**
 * Try to reserve `qty` units of an item (the M2 reservation shape).
 * Returns the raw response so the caller can assert the refusal.
 * A reservation draws on usable stock only (on_hand - reserved);
 * QC-hold units can never satisfy it.
 */
export async function tryReserve(
  tenantId: string,
  auth: Auth,
  itemId: string,
  warehouseId: string,
  qty: number,
): Promise<request.Response> {
  return request(INVENTORY_URL).post(`/api/v1/tenants/${tenantId}/reservations`).set(auth).send({
    orderId: randomUUID(),
    lineId: randomUUID(),
    itemId,
    warehouseId,
    qty,
    expiresInSec: 10,
    correlationId: randomUUID(),
  });
}

/** T1 ids + the seeded FM-01/FM-02 items, KHO-01 warehouse and NCC-01 supplier. */
export async function resolveT1Purchasing(auth: Auth): Promise<{
  fm01Id: string;
  fm02Id: string;
  kho01Id: string;
  ncc01Id: string;
  ncc02Id: string;
}> {
  const [fm01Id, fm02Id, kho01Id, ncc01Id, ncc02Id] = await Promise.all([
    getItemId(T1, "FM-01", auth),
    getItemId(T1, "FM-02", auth),
    getWarehouseId(T1, "KHO-01", auth),
    getPartnerId(T1, "NCC-01", auth),
    getPartnerId(T1, "NCC-02", auth),
  ]);
  return { fm01Id, fm02Id, kho01Id, ncc01Id, ncc02Id };
}
