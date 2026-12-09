// Intervention 3 (GOAL-008) shared helpers: BOM version reads, raw BOM
// PATCH (for role refusals), and the production audit list. Everything
// else (items, BOM create/patch, lots, machines, work orders,
// allocate/material-events/produce, serials, stock) is reused from
// m4-flow.ts.
//
// FROZEN INTERFACE (GOAL-008, implemented in parallel):
// - PATCH /boms/:bomId (company_admin) creates version N+1;
//   GET /boms/:bomId/versions/:version returns the old version exactly;
//   a sales PATCH is refused 403 and creates nothing.
// - GET /production/audit entries include `details` (object|null). A BOM
//   change entry: action `bom.version_created`, resourceType `bom`,
//   resourceId = bomId, actorRole company_admin, details { itemId,
//   fromVersion, toVersion, before: [{ componentItemId, qty, uom }],
//   after: [...] }. The create entry: action `bom.created`,
//   details.fromVersion null, details.before [].
//
// ISOLATION: as in m4-flow, every suite creates its own finished item,
// components, BOM, machines and work orders with unique codes and reads
// stock baselines at runtime, so suites tolerate a shared stack and a
// fresh stack alike. Audit assertions always filter by the suite's own
// unique bomId / work-order id; the list is requested with a large
// limit because a shared stack's audit trail is long.
import {
  asList,
  asObject,
  expectStatus,
  MANUFACTURING_URL,
  pickField,
  pollUntil,
  request,
  T1,
} from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import { createBom, createItem, woMaterials, type WorkOrder } from "./m4-flow.js";

export interface BomLineSnapshot {
  componentItemId: string;
  qty: number;
  uom: string;
}

/**
 * A self-contained finished item + two components + BOM v1
 * ([A x qtyPerUnit]); component B exists so a later BOM change can add
 * a material, not just change a quantity.
 */
export async function setupFinishedWithTwoComponents(
  auth: Auth,
  qtyPerUnit = 1,
): Promise<{ finishedId: string; componentAId: string; componentBId: string; bomId: string }> {
  const finished = await createItem(auth, "I3FG");
  const componentA = await createItem(auth, "I3CA");
  const componentB = await createItem(auth, "I3CB");
  const bomId = await createBom(auth, finished.id, [
    { componentItemId: componentA.id, qty: qtyPerUnit },
  ]);
  return {
    finishedId: finished.id,
    componentAId: componentA.id,
    componentBId: componentB.id,
    bomId,
  };
}

/** Latest BOM version detail. */
export async function getBom(auth: Auth, bomId: string): Promise<Record<string, unknown>> {
  const res = await request(MANUFACTURING_URL).get(`/api/v1/tenants/${T1}/boms/${bomId}`).set(auth);
  expectStatus(res, 200);
  return asObject(res.body);
}

/** One issued BOM version, exactly as issued. */
export async function getBomVersion(
  auth: Auth,
  bomId: string,
  version: number,
): Promise<Record<string, unknown>> {
  const res = await request(MANUFACTURING_URL)
    .get(`/api/v1/tenants/${T1}/boms/${bomId}/versions/${version}`)
    .set(auth);
  expectStatus(res, 200);
  return asObject(res.body);
}

/** Raw BOM PATCH response, for suites asserting refusals. */
export async function patchBomRaw(
  auth: Auth,
  bomId: string,
  lines: { componentItemId: string; qty: number }[],
): Promise<request.Response> {
  return request(MANUFACTURING_URL)
    .patch(`/api/v1/tenants/${T1}/boms/${bomId}`)
    .set(auth)
    .send({ lines: lines.map((l) => ({ ...l, uom: "cai" })) });
}

function normalizeLines(raw: unknown): BomLineSnapshot[] {
  if (!Array.isArray(raw)) {
    throw new Error(`expected BOM lines array, got: ${JSON.stringify(raw)?.slice(0, 300)}`);
  }
  return (raw as Record<string, unknown>[])
    .map((line) => ({
      componentItemId: String(pickField(line, "componentItemId", "component_item_id") ?? ""),
      qty: Number(pickField(line, "qty", "qtyPerUnit") ?? NaN),
      uom: String(pickField(line, "uom") ?? ""),
    }))
    .sort((a, b) => a.componentItemId.localeCompare(b.componentItemId));
}

/** BOM detail lines as a sorted snapshot (line ids excluded). */
export function bomLines(detail: Record<string, unknown>): BomLineSnapshot[] {
  return normalizeLines(pickField(detail, "lines", "bomLines"));
}

/** Audit details before/after lines as a sorted snapshot. */
export function auditLines(
  details: Record<string, unknown>,
  field: "before" | "after",
): BomLineSnapshot[] {
  return normalizeLines(details[field]);
}

export interface MaterialSnapshot {
  componentItemId: string;
  qtyPerUnit: number;
  qtyRequired: number;
}

/** A work order's pinned material snapshot, sorted by component. */
export function materialSnapshot(wo: WorkOrder): MaterialSnapshot[] {
  return woMaterials(wo)
    .map((line) => ({
      componentItemId: String(line.componentItemId ?? ""),
      qtyPerUnit: Number(line.qtyPerUnit ?? NaN),
      qtyRequired: Number(line.qtyRequired ?? NaN),
    }))
    .sort((a, b) => a.componentItemId.localeCompare(b.componentItemId));
}

/* Production audit ------------------------------------------------------ */

/** Production audit entries, newest window first as the API returns them. */
export async function listProductionAudit(
  auth: Auth,
  limit = 500,
): Promise<Record<string, unknown>[]> {
  const res = await request(MANUFACTURING_URL)
    .get(`/api/v1/tenants/${T1}/production/audit?limit=${limit}`)
    .set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

/** Audit entries for one resource (and optionally one action). */
export function auditEntriesFor(
  entries: Record<string, unknown>[],
  resourceId: string,
  action?: string,
): Record<string, unknown>[] {
  return entries.filter(
    (entry) =>
      String(pickField(entry, "resourceId", "resource_id") ?? "") === resourceId &&
      (action === undefined || String(pickField(entry, "action") ?? "") === action),
  );
}

/** The entry's details object (frozen shape: object|null, never absent). */
export function auditDetails(entry: Record<string, unknown>): Record<string, unknown> {
  const details = entry.details;
  if (details !== null && typeof details === "object" && !Array.isArray(details)) {
    return details as Record<string, unknown>;
  }
  throw new Error(`audit entry has no details object: ${JSON.stringify(entry)?.slice(0, 300)}`);
}

/**
 * Poll the audit list until an entry for `resourceId` + `action`
 * appears (the write is expected synchronous, but a shared stack's
 * list is long and the entry must not be missed on a slow read).
 */
export async function waitForAuditEntry(
  auth: Auth,
  resourceId: string,
  action: string,
  timeoutMs = 30_000,
): Promise<Record<string, unknown>> {
  let found: Record<string, unknown> | undefined;
  await pollUntil(
    `production audit entry ${action} for ${resourceId}`,
    async () => {
      const entries = await listProductionAudit(auth);
      found = auditEntriesFor(entries, resourceId, action)[0];
      return found !== undefined;
    },
    timeoutMs,
  );
  if (!found) throw new Error(`audit entry ${action} for ${resourceId} never appeared`);
  return found;
}
