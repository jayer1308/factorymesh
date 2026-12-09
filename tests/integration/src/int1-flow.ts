// Intervention 1 (GOAL-005) shared helpers for the box-of-10 suites.
//
// FIXED CONTRACT (packages/contracts catalog.ts/orders.ts/purchasing.ts):
// - Line input: optional uom: "box-of-10" (qty = boxes, unitPrice per
//   box); any other explicit unit -> 400. Omitting uom = base unit.
// - Line output: qty/qtyOrdered/qtyReceived are BASE quantities; box
//   lines also carry uom/conversionFactor=10/uomQty/baseQty; base lines
//   carry none of those four fields.
// - Receive line input also accepts optional uom.
// - Audit: GET /api/v1/tenants/:id/audit on the orders service (new)
//   and on purchasing (existing), action "unit_conversion.recorded",
//   details { itemId, uom, conversionFactor, uomQty, baseQty }.
//   (Via the BFF that bare path routes to PLATFORM, so these suites
//   call the orders/purchasing services directly, like m2/m3; the BFF
//   surface is unchanged and the UI shows no audit.)
//
// Setup-step failures throw with the response body (first 500 chars),
// per the M2 lesson, via expectStatus/expectOkStatus.
import {
  asList,
  asObject,
  expectStatus,
  ORDERS_URL,
  pickField,
  pollUntil,
  request,
} from "./helpers.js";
import { expectOkStatus, type Auth } from "./m2-flow.js";
import { PURCHASING_URL } from "./m3-flow.js";

export type { Auth } from "./m2-flow.js";
export { PURCHASING_URL };

export const BOX_UOM = "box-of-10";
export const BOX_FACTOR = 10;

export interface BoxLineInput {
  itemId: string;
  qty: number;
  unitPrice: number;
  uom?: string;
}

/** Create a draft sales order directly (partner + lines). */
export async function createOrderDirect(
  tenantId: string,
  auth: Auth,
  partnerId: string,
  lines: BoxLineInput[],
): Promise<Record<string, unknown>> {
  const res = await request(ORDERS_URL)
    .post(`/api/v1/tenants/${tenantId}/orders`)
    .set(auth)
    .send({ partnerId, lines });
  expectStatus(res, 201);
  return asObject(res.body);
}

/** Raw order create (for asserting the 400 unknown-unit refusal). */
export async function createOrderRaw(
  tenantId: string,
  auth: Auth,
  partnerId: string,
  lines: BoxLineInput[],
): Promise<request.Response> {
  return request(ORDERS_URL)
    .post(`/api/v1/tenants/${tenantId}/orders`)
    .set(auth)
    .send({ partnerId, lines });
}

/** Create a PR whose lines may carry uom (m3-flow's type has no uom). */
export async function createPrBox(
  tenantId: string,
  auth: Auth,
  supplierId: string,
  requestedBy: string,
  lines: BoxLineInput[],
): Promise<Record<string, unknown>> {
  const res = await request(PURCHASING_URL)
    .post(`/api/v1/tenants/${tenantId}/prs`)
    .set(auth)
    .send({ supplierId, requestedBy, lines });
  expectStatus(res, 201);
  return asObject(res.body);
}

/** Raw PR create (for asserting the 400 unknown-unit refusal). */
export async function createPrRaw(
  tenantId: string,
  auth: Auth,
  supplierId: string,
  requestedBy: string,
  lines: BoxLineInput[],
): Promise<request.Response> {
  return request(PURCHASING_URL)
    .post(`/api/v1/tenants/${tenantId}/prs`)
    .set(auth)
    .send({ supplierId, requestedBy, lines });
}

export async function getPr(
  tenantId: string,
  auth: Auth,
  prId: string,
): Promise<Record<string, unknown>> {
  const res = await request(PURCHASING_URL)
    .get(`/api/v1/tenants/${tenantId}/prs/${prId}`)
    .set(auth);
  expectStatus(res, 200);
  return asObject(res.body);
}

/** Receive on a PO; lines may carry uom (qty = boxes when box-of-10). */
export async function receivePoBox(
  tenantId: string,
  auth: Auth,
  poId: string,
  lines: { itemId: string; qty: number; warehouseId: string; uom?: string }[],
): Promise<Record<string, unknown>> {
  const res = await request(PURCHASING_URL)
    .post(`/api/v1/tenants/${tenantId}/pos/${poId}/receive`)
    .set(auth)
    .send({ lines });
  expectStatus(res, 201);
  return asObject(res.body);
}

/** The four recorded-conversion fields of a line, as numbers/strings. */
export function conversionOf(line: Record<string, unknown>): {
  uom: unknown;
  conversionFactor: unknown;
  uomQty: unknown;
  baseQty: unknown;
} {
  return {
    uom: pickField(line, "uom"),
    conversionFactor: pickField(line, "conversionFactor", "conversion_factor"),
    uomQty: pickField(line, "uomQty", "uom_qty"),
    baseQty: pickField(line, "baseQty", "base_qty"),
  };
}

/** True when a line carries none of the conversion fields (base line). */
export function hasNoConversion(line: Record<string, unknown>): boolean {
  return ["uom", "conversionFactor", "uomQty", "baseQty"].every(
    (field) => !(field in line) || line[field] === undefined,
  );
}

/** Canonical JSON (recursively sorted keys) for byte-identical snapshots. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/* Audit ----------------------------------------------------------------- */

export interface ConversionAudit {
  entry: Record<string, unknown>;
  details: Record<string, unknown>;
}

function detailsOf(entry: Record<string, unknown>): Record<string, unknown> {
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

/** Audit entries of one service ("orders" | "purchasing"), newest first. */
export async function listServiceAudit(
  service: "orders" | "purchasing",
  tenantId: string,
  auth: Auth,
): Promise<Record<string, unknown>[]> {
  const base = service === "orders" ? ORDERS_URL : PURCHASING_URL;
  const res = await request(base).get(`/api/v1/tenants/${tenantId}/audit`).set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

/**
 * Poll a service's audit until a unit_conversion.recorded entry with the
 * expected details appears (the write should be synchronous with the
 * document create, but polling keeps the suite robust if it lands via
 * an async path). Matching is on itemId + uomQty + baseQty so entries
 * from earlier suites/documents cannot satisfy it by accident when the
 * caller picks a distinctive quantity.
 */
/** How many matching conversion entries a service audit already holds. */
export async function countConversionAudits(
  service: "orders" | "purchasing",
  tenantId: string,
  auth: Auth,
  expected: { itemId: string; uomQty: number; baseQty: number },
): Promise<number> {
  const entries = await listServiceAudit(service, tenantId, auth);
  return entries.filter((entry) => {
    if (pickField(entry, "action") !== "unit_conversion.recorded") return false;
    const details = detailsOf(entry);
    return (
      String(pickField(details, "itemId", "item_id") ?? "") === expected.itemId &&
      Number(pickField(details, "uomQty", "uom_qty")) === expected.uomQty &&
      Number(pickField(details, "baseQty", "base_qty")) === expected.baseQty
    );
  }).length;
}

export async function waitForConversionAudit(
  service: "orders" | "purchasing",
  tenantId: string,
  auth: Auth,
  expected: { itemId: string; uomQty: number; baseQty: number },
  timeoutMs = 60_000,
  /** Require strictly more matching entries than this (shared-stack runs). */
  afterCount = 0,
): Promise<ConversionAudit> {
  let found: ConversionAudit | undefined;
  let lastActions = "";
  await pollUntil(
    `${service} audit to record unit_conversion for item ${expected.itemId} ` +
      `${expected.uomQty} boxes = ${expected.baseQty} base (last actions: ${lastActions})`,
    async () => {
      const entries = await listServiceAudit(service, tenantId, auth);
      lastActions = entries
        .slice(0, 5)
        .map((e) => String(pickField(e, "action") ?? "?"))
        .join(",");
      let matches = 0;
      for (const entry of entries) {
        if (pickField(entry, "action") !== "unit_conversion.recorded") continue;
        const details = detailsOf(entry);
        if (
          String(pickField(details, "itemId", "item_id") ?? "") === expected.itemId &&
          Number(pickField(details, "uomQty", "uom_qty")) === expected.uomQty &&
          Number(pickField(details, "baseQty", "base_qty")) === expected.baseQty
        ) {
          matches += 1;
          found = { entry, details };
          if (matches > afterCount) return true;
        }
      }
      return false;
    },
    timeoutMs,
  );
  if (!found) throw new Error(`${service} conversion audit not found`);
  return found;
}

export { expectOkStatus };
