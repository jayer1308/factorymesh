// Intervention 2 (GOAL-006) shared helpers for the over-receipt
// tolerance suites.
//
// FROZEN API (purchasing service direct, tenant-scoped
// /api/v1/tenants/:tenantId, Bearer token — like m3/int1, not the BFF):
// - PUT over-receipt-policy { tolerancePercent: 0..100,
//   maxOverQty?: int|null } (roles company_admin + approver)
//   -> 200 { tenantId, tolerancePercent, maxOverQty, version,
//   updatedBy, createdAt, updatedAt }; version starts at 1 and
//   increments on every change.
// - GET over-receipt-policy -> 200 policy, or 404 when none is set.
//   The demo seed configures NO policy (deliberate), so every seeded
//   tenant starts at M3 zero-tolerance; suites set policies themselves.
// - POST pos/:poId/receive { lines: [{ itemId, qty, uom?,
//   warehouseId }], overReceiptReason? } — an over-receipt within
//   tolerance is accepted ONLY with overReceiptReason; the receipt
//   line then carries qtyOrdered, qtyOverReceived,
//   overReceiptReason, tolerancePolicyVersion, tolerancePercent, and
//   the full quantity lands in QC-hold. Refusals are 400 with code
//   OVER_RECEIPT (beyond tolerance, or no policy) or
//   OVER_RECEIPT_REASON_REQUIRED (within tolerance, no reason); no
//   stock or receipt is created on refusal. Allowance: cumulative
//   over-received per PO line <= min(floor(qtyOrdered *
//   tolerancePercent / 100), maxOverQty when set).
// - GET audit?resourceId=<receiptId> (roles company_admin /
//   purchasing / quality) includes action
//   purchasing.receipt.over_received with details { itemId, poId,
//   poLineId, qtyOrdered, qtyReceivedBefore, qtyReceived,
//   qtyOverReceived, tolerancePercent, maxOverQty, allowedOverQty,
//   policyVersion, reason } and actor = the receiver.
//
// ISOLATION (shared-stack runs): CI `pnpm integration` runs
// check-m3-integration.sh and check-int1-integration.sh BEFORE
// check-int2-integration.sh, and each of those scripts brings its own
// stack up and tears it down with `down -v`, so int2's policies can
// never leak into the m3-over-receipt zero-tolerance expectations
// (m3-over-receipt.spec.ts drives T1 and assumes no policy). Within
// check-int2-integration.sh the four suites share ONE stack in the
// order tolerance -> refusal -> audit -> policy, so tenant use is
// partitioned to keep every literal version assertion true on both a
// fresh per-check stack and the shared stack:
// - T1: tolerance runs first and creates the policy (version 1);
//   refusal and audit re-PUT the same 10% (version bumps, never
//   asserted literally — audit compares against the returned version).
// - T2: only the policy suite touches it, so its first PUT is
//   version 1 and the change is version 2 in both run modes.
// - T3: no suite ever sets a policy on it, so it stays the
//   no-policy / cross-tenant tenant in both run modes.
// Stock baselines are always read fresh (never assumed), as in int1.
//
// Setup-step failures throw with the response body (first 500 chars),
// per the M2 lesson, via expectStatus.
import {
  asList,
  asObject,
  expectStatus,
  INVENTORY_URL,
  pickField,
  pollUntil,
  request,
} from "./helpers.js";
import { getItemId, getPartnerId, getWarehouseId, type Auth } from "./m2-flow.js";
import {
  approvePr,
  createPo,
  createPr,
  parseStockLevel,
  poIdOf,
  poStatus,
  prIdOf,
  prStatus,
  PURCHASING_URL,
  type StockLevel,
} from "./m3-flow.js";

export type { Auth } from "./m2-flow.js";
export { PURCHASING_URL };

/** Fixed Keycloak user ids (seed-demo.mjs USERS — do not change). */
export const OWNER_T2_USER_ID = "00000000-0000-4000-8000-000000000005";
export const OWNER_T3_USER_ID = "00000000-0000-4000-8000-000000000006";

/** Numeric field of a response object (camelCase or snake_case). */
export function numOf(obj: Record<string, unknown>, ...names: string[]): number {
  const value = pickField(obj, ...names);
  if (typeof value !== "number") {
    throw new Error(`expected numeric ${names[0]}, got: ${JSON.stringify(obj)?.slice(0, 300)}`);
  }
  return value;
}

/** String field of a response object ("" when absent). */
export function strOf(obj: Record<string, unknown>, ...names: string[]): string {
  const value = pickField(obj, ...names);
  return value === undefined ? "" : String(value);
}

/* Over-receipt policy --------------------------------------------------- */

export interface PolicyInput {
  tolerancePercent: number;
  maxOverQty?: number | null;
}

/** PUT the tenant's over-receipt policy; returns it (200). */
export async function putPolicy(
  tenantId: string,
  auth: Auth,
  policy: PolicyInput,
): Promise<Record<string, unknown>> {
  const res = await putPolicyRaw(tenantId, auth, policy);
  expectStatus(res, 200);
  return asObject(res.body);
}

/** Raw policy PUT (for asserting the wrong-role 403 refusal). */
export async function putPolicyRaw(
  tenantId: string,
  auth: Auth,
  policy: PolicyInput,
): Promise<request.Response> {
  return request(PURCHASING_URL)
    .put(`/api/v1/tenants/${tenantId}/over-receipt-policy`)
    .set(auth)
    .send(policy);
}

/** GET the tenant's over-receipt policy; returns it (200). */
export async function getPolicy(tenantId: string, auth: Auth): Promise<Record<string, unknown>> {
  const res = await getPolicyRaw(tenantId, auth);
  expectStatus(res, 200);
  return asObject(res.body);
}

/** Raw policy GET (404 when the tenant has no policy). */
export async function getPolicyRaw(tenantId: string, auth: Auth): Promise<request.Response> {
  return request(PURCHASING_URL).get(`/api/v1/tenants/${tenantId}/over-receipt-policy`).set(auth);
}

/** Assert the tenant has no policy yet (seeded zero-tolerance state). */
export async function expectNoPolicy(tenantId: string, auth: Auth): Promise<void> {
  const res = await getPolicyRaw(tenantId, auth);
  expectStatus(res, 404);
}

/* Receiving ------------------------------------------------------------- */

export interface ReceiveLineInput {
  itemId: string;
  qty: number;
  warehouseId: string;
  uom?: string;
}

/** Receive on a PO with an over-receipt reason; returns the receipt (201). */
export async function receiveWithReason(
  tenantId: string,
  auth: Auth,
  poId: string,
  lines: ReceiveLineInput[],
  overReceiptReason: string,
): Promise<Record<string, unknown>> {
  const res = await receiveRaw(tenantId, auth, poId, lines, overReceiptReason);
  expectStatus(res, 201);
  return asObject(res.body);
}

/** Raw receive call (for asserting the 400 over-receipt refusals). */
export async function receiveRaw(
  tenantId: string,
  auth: Auth,
  poId: string,
  lines: ReceiveLineInput[],
  overReceiptReason?: string,
): Promise<request.Response> {
  const body: Record<string, unknown> = { lines };
  if (overReceiptReason !== undefined) body.overReceiptReason = overReceiptReason;
  return request(PURCHASING_URL)
    .post(`/api/v1/tenants/${tenantId}/pos/${poId}/receive`)
    .set(auth)
    .send(body);
}

/* Audit ----------------------------------------------------------------- */

function auditDetailsOf(entry: Record<string, unknown>): Record<string, unknown> {
  const raw = pickField(entry, "details");
  if (raw !== null && typeof raw === "object") return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === "object") {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Not JSON details; fall through to the entry itself.
    }
  }
  return entry;
}

/** Purchasing audit entries for one resource (e.g. a receipt id). */
export async function listReceiptAudit(
  tenantId: string,
  auth: Auth,
  receiptId: string,
): Promise<Record<string, unknown>[]> {
  const res = await request(PURCHASING_URL)
    .get(`/api/v1/tenants/${tenantId}/audit?resourceId=${encodeURIComponent(receiptId)}`)
    .set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

/**
 * Poll the receipt's audit until the purchasing.receipt.over_received
 * entry appears (the write should be synchronous with the receive,
 * but polling keeps the suite robust if it lands via an async path).
 */
export async function waitForOverReceiptAudit(
  tenantId: string,
  auth: Auth,
  receiptId: string,
  timeoutMs = 60_000,
): Promise<{ entry: Record<string, unknown>; details: Record<string, unknown> }> {
  let found: { entry: Record<string, unknown>; details: Record<string, unknown> } | undefined;
  let lastActions = "";
  await pollUntil(
    `purchasing audit for receipt ${receiptId} to record ` +
      `purchasing.receipt.over_received (last actions: ${lastActions})`,
    async () => {
      const entries = await listReceiptAudit(tenantId, auth, receiptId);
      lastActions = entries.map((e) => String(pickField(e, "action") ?? "?")).join(",");
      const entry = entries.find(
        (e) => pickField(e, "action") === "purchasing.receipt.over_received",
      );
      if (!entry) return false;
      found = { entry, details: auditDetailsOf(entry) };
      return true;
    },
    timeoutMs,
  );
  if (!found) throw new Error(`over-receipt audit entry not found for receipt ${receiptId}`);
  return found;
}

/* Stock + tenant fixtures ------------------------------------------------ */

/**
 * Stock level, treating "no stock row yet" as all zeros. T2/T3 have no
 * seeded FM-01 stock row (GET /stock returns an empty list there),
 * unlike T1/KHO-01; m3-flow's getStockLevel would throw on the empty
 * list, so the int2 suites read stock through this helper.
 */
export async function getStockOrZero(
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

/** FM-01 item, the tenant's warehouse and its NCC-01 supplier ids. */
export async function resolveTenantPurchasing(
  tenantId: string,
  auth: Auth,
  warehouseCode: string,
): Promise<{ fm01Id: string; warehouseId: string; ncc01Id: string }> {
  const [fm01Id, warehouseId, ncc01Id] = await Promise.all([
    getItemId(tenantId, "FM-01", auth),
    getWarehouseId(tenantId, warehouseCode, auth),
    getPartnerId(tenantId, "NCC-01", auth),
  ]);
  return { fm01Id, warehouseId, ncc01Id };
}

/**
 * PR -> approve -> PO for any tenant (m3-flow's createApprovedPo
 * defaults requestedBy/approvedBy to the T1 owner; T2/T3 flows must
 * name their own owner).
 */
export async function createApprovedPoFor(
  tenantId: string,
  auth: Auth,
  supplierId: string,
  userId: string,
  lines: { itemId: string; qty: number; unitPrice: number }[],
): Promise<{ pr: Record<string, unknown>; po: Record<string, unknown> }> {
  const pr = await createPr(tenantId, auth, supplierId, lines, userId);
  const approved = await approvePr(tenantId, auth, prIdOf(pr), userId);
  if (prStatus(approved) !== "approved") {
    throw new Error(`expected approved PR, got status ${prStatus(approved)}`);
  }
  const po = await createPo(tenantId, auth, prIdOf(pr));
  if (poStatus(po) !== "open") {
    throw new Error(`expected open PO, got status ${poStatus(po)}`);
  }
  if (poIdOf(po) === "") {
    throw new Error(`PO has no id: ${JSON.stringify(po)?.slice(0, 300)}`);
  }
  return { pr: approved, po };
}
