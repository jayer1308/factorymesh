import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import type { EventEnvelope } from "@factorymesh/contracts";
import type { Pool, PoolClient } from "pg";
import {
  DEFAULT_WARRANTY_CLIENT,
  WARRANTY_CLIENT,
  WarrantyClientError,
  type SerialPlacement,
  type WarrantyClient,
} from "./warranty-client";

/**
 * Warranty by serial (manufacturing service, M7 brief R-3).
 *
 * A warranty record starts at delivery/POD time: the orders service
 * registers a batch at POD (register-batch, idempotent — existing
 * records are never touched), and any serial missed there is
 * materialized lazily on first read/claim from its delivery
 * placement. Eligibility is computed, never stored: active and not
 * past expires_at. A claim inside term is repaired (parts history
 * recorded) or replaced (old serial -> new serial linkage preserved,
 * the replacement inherits the remaining term: same expires_at).
 * Out-of-term / voided / replaced claims are refused with a reason.
 * Every write writes production_audit_log + an outbox event
 * (manufacturing.warranty.*) in the same TX, mirroring production.
 *
 * NOTE (M7 parallel build): contract types/schemas live in
 * packages/contracts (recall.ts: WarrantyRecord, WarrantyClaim,
 * WarrantyPart, RegisterWarranty, RegisterWarrantyBatch,
 * CreateWarrantyClaim, ResolveWarrantyClaim, VoidWarranty). They are
 * mirrored structurally below and bodies are validated by local
 * validators mirroring those schemas, so this module compiles and
 * behaves identically regardless of contract-build timing (zod is
 * not a manufacturing dependency). Swap for the contract imports
 * once recall.ts is built — shapes are identical.
 */

export const WARRANTY_PG_POOL = "WARRANTY_PG_POOL";

export interface WarrantyActor {
  userId: string;
  role: string;
}

/** Mirror of contracts WarrantyPart. */
export interface WarrantyPart {
  id?: string;
  itemId: string;
  itemCode?: string;
  lotId?: string;
  lotCode?: string;
  qty: number;
  recordedBy: string;
  recordedAt: string;
}

/** Mirror of contracts WarrantyClaim. */
export interface WarrantyClaim {
  id: string;
  warrantyId: string;
  serial: string;
  issue: string;
  status: "open" | "repaired" | "replaced" | "rejected";
  claimedAt: string;
  resolvedAt?: string;
  outcome?: "repair" | "replace";
  resolutionNote?: string;
  replacementSerial?: string;
  parts: WarrantyPart[];
}

/** Mirror of contracts WarrantyRecord. */
export interface WarrantyRecord {
  id: string;
  tenantId: string;
  serial: string;
  itemId: string;
  orderId?: string;
  shipmentId?: string;
  customerId?: string;
  deliveredAt: string;
  termMonths: number;
  expiresAt: string;
  status: "active" | "voided" | "replaced";
  eligible: boolean;
  eligibilityReason?: string;
  replacedBySerial?: string;
  replacesSerial?: string;
  claims: WarrantyClaim[];
}

type Row = Record<string, unknown>;
type Querier = Pick<Pool, "query"> | Pick<PoolClient, "query">;

interface RecordRow {
  id: string;
  tenantId: string;
  serial: string;
  itemId: string;
  orderId: string | null;
  shipmentId: string | null;
  customerId: string | null;
  deliveredAt: string;
  termMonths: number;
  expiresAt: string;
  status: WarrantyRecord["status"];
  voidReason: string | null;
  replacedBySerial: string | null;
  replacesSerial: string | null;
  createdAt: string;
  updatedAt: string;
}

interface ClaimRow {
  id: string;
  tenantId: string;
  warrantyId: string;
  serial: string;
  issue: string;
  status: WarrantyClaim["status"];
  claimedAt: string;
  resolvedAt: string | null;
  outcome: "repair" | "replace" | null;
  resolutionNote: string | null;
  replacementSerial: string | null;
  createdBy: string;
  resolvedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

interface PartRow extends WarrantyPart {
  id: string;
  tenantId: string;
  claimId: string;
  position: number | null;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}
function toIsoOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : toIso(value);
}
function nowIso(): string {
  return new Date().toISOString();
}
function badRequest(message: string): HttpException {
  return new HttpException({ code: "VALIDATION_FAILED", message }, HttpStatus.BAD_REQUEST);
}
function notFound(code: string, message: string): HttpException {
  return new HttpException({ code, message }, HttpStatus.NOT_FOUND);
}
function conflict(code: string, message: string): HttpException {
  return new HttpException({ code, message }, HttpStatus.CONFLICT);
}
function upstreamFailed(err: unknown): HttpException {
  if (err instanceof WarrantyClientError) {
    const status =
      err.status === 400 || err.status === 404 || err.status === 409
        ? (err.status as HttpStatus)
        : HttpStatus.BAD_GATEWAY;
    return new HttpException({ code: err.code, message: err.message }, status);
  }
  return new HttpException(
    { code: "UPSTREAM_SYNC_FAILED", message: "upstream service call failed" },
    HttpStatus.BAD_GATEWAY,
  );
}

/** Default warranty term: env WARRANTY_TERM_MONTHS, else 12. */
export function defaultTermMonths(): number {
  const raw = Number.parseInt(process.env.WARRANTY_TERM_MONTHS ?? "", 10);
  return Number.isInteger(raw) && raw > 0 ? raw : 12;
}

/**
 * Add calendar months in UTC, clamping the day to the target
 * month's last day (Jan 31 + 1 month -> Feb 28/29, never Mar 3).
 * Time of day is preserved.
 */
export function addMonthsClamped(iso: string, months: number): string {
  const d = new Date(iso);
  const day = d.getUTCDate();
  const target = new Date(
    Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth() + months,
      1,
      d.getUTCHours(),
      d.getUTCMinutes(),
      d.getUTCSeconds(),
      d.getUTCMilliseconds(),
    ),
  );
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.toISOString();
}

// --- Local body validation (mirrors the recall.ts schemas) ---------

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw badRequest("request body must be an object");
  }
  return body as Record<string, unknown>;
}
function reqString(obj: Record<string, unknown>, field: string, max = 1000): string {
  const value = obj[field];
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max) {
    throw badRequest(`${field} is required`);
  }
  return value;
}
function optString(obj: Record<string, unknown>, field: string, max = 1000): string | undefined {
  const value = obj[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw badRequest(`${field} must be a non-empty string`);
  }
  return value;
}
function optTermMonths(obj: Record<string, unknown>): number | undefined {
  const value = obj["termMonths"];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 120) {
    throw badRequest("termMonths must be a positive integer");
  }
  return value;
}
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function optUuid(obj: Record<string, unknown>, field: string): string | undefined {
  const value = optString(obj, field, 100);
  if (value !== undefined && !UUID_RE.test(value)) throw badRequest(`${field} must be a uuid`);
  return value;
}
function optIso(obj: Record<string, unknown>, field: string): string | undefined {
  const value = optString(obj, field, 100);
  if (value === undefined) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw badRequest(`${field} must be an ISO timestamp`);
  return parsed.toISOString();
}

interface PartInput {
  itemId: string;
  itemCode?: string;
  lotId?: string;
  lotCode?: string;
  qty: number;
}

function parseParts(obj: Record<string, unknown>): PartInput[] {
  const value = obj["parts"];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw badRequest("parts must be an array");
  return value.map((entry, i) => {
    const part = asObject(entry);
    const qty = part["qty"];
    if (typeof qty !== "number" || !Number.isInteger(qty) || qty <= 0) {
      throw badRequest(`parts[${i}].qty must be a positive integer`);
    }
    const itemId = reqString(part, "itemId", 100);
    if (!UUID_RE.test(itemId)) throw badRequest(`parts[${i}].itemId must be a uuid`);
    return {
      itemId,
      itemCode: optString(part, "itemCode", 200),
      lotId: optUuid(part, "lotId"),
      lotCode: optString(part, "lotCode", 200),
      qty,
    };
  });
}

// --- Row mapping -----------------------------------------------------

function mapRecordRow(row: Row): RecordRow {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    serial: row["serial"] as string,
    itemId: row["item_id"] as string,
    orderId: (row["order_id"] as string | null) ?? null,
    shipmentId: (row["shipment_id"] as string | null) ?? null,
    customerId: (row["customer_id"] as string | null) ?? null,
    deliveredAt: toIso(row["delivered_at"]),
    termMonths: Number(row["term_months"]),
    expiresAt: toIso(row["expires_at"]),
    status: row["status"] as RecordRow["status"],
    voidReason: (row["void_reason"] as string | null) ?? null,
    replacedBySerial: (row["replaced_by_serial"] as string | null) ?? null,
    replacesSerial: (row["replaces_serial"] as string | null) ?? null,
    createdAt: toIso(row["created_at"]),
    updatedAt: toIso(row["updated_at"]),
  };
}

function mapClaimRow(row: Row): ClaimRow {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    warrantyId: row["warranty_id"] as string,
    serial: row["serial"] as string,
    issue: row["issue"] as string,
    status: row["status"] as ClaimRow["status"],
    claimedAt: toIso(row["claimed_at"]),
    resolvedAt: toIsoOrNull(row["resolved_at"]),
    outcome: (row["outcome"] as "repair" | "replace" | null) ?? null,
    resolutionNote: (row["resolution_note"] as string | null) ?? null,
    replacementSerial: (row["replacement_serial"] as string | null) ?? null,
    createdBy: row["created_by"] as string,
    resolvedBy: (row["resolved_by"] as string | null) ?? null,
    createdAt: toIso(row["created_at"]),
    updatedAt: toIso(row["updated_at"]),
  };
}

function mapPartRow(row: Row): PartRow {
  const part: PartRow = {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    claimId: row["claim_id"] as string,
    itemId: row["item_id"] as string,
    qty: Number(row["qty"]),
    recordedBy: row["recorded_by"] as string,
    recordedAt: toIso(row["created_at"]),
    position:
      row["position"] === null || row["position"] === undefined ? null : Number(row["position"]),
  };
  if (row["item_code"]) part.itemCode = row["item_code"] as string;
  if (row["lot_id"]) part.lotId = row["lot_id"] as string;
  if (row["lot_code"]) part.lotCode = row["lot_code"] as string;
  return part;
}

function claimView(claim: ClaimRow, parts: PartRow[]): WarrantyClaim {
  const view: WarrantyClaim = {
    id: claim.id,
    warrantyId: claim.warrantyId,
    serial: claim.serial,
    issue: claim.issue,
    status: claim.status,
    claimedAt: claim.claimedAt,
    parts: parts
      .filter((p) => p.claimId === claim.id)
      .sort(
        (a, b) =>
          (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER) ||
          a.recordedAt.localeCompare(b.recordedAt),
      )
      .map((p) => {
        const part: WarrantyPart = {
          id: p.id,
          itemId: p.itemId,
          qty: p.qty,
          recordedBy: p.recordedBy,
          recordedAt: p.recordedAt,
        };
        if (p.itemCode) part.itemCode = p.itemCode;
        if (p.lotId) part.lotId = p.lotId;
        if (p.lotCode) part.lotCode = p.lotCode;
        return part;
      }),
  };
  if (claim.resolvedAt) view.resolvedAt = claim.resolvedAt;
  if (claim.outcome) view.outcome = claim.outcome;
  if (claim.resolutionNote) view.resolutionNote = claim.resolutionNote;
  if (claim.replacementSerial) view.replacementSerial = claim.replacementSerial;
  return view;
}

/** Eligibility at a moment: active and not past expiry. */
function eligibility(record: RecordRow, at: Date): { eligible: boolean; reason?: string } {
  if (record.status === "voided") {
    return {
      eligible: false,
      reason: record.voidReason ? `warranty voided: ${record.voidReason}` : "warranty voided",
    };
  }
  if (record.status === "replaced") {
    return {
      eligible: false,
      reason: record.replacedBySerial
        ? `unit replaced by serial ${record.replacedBySerial}`
        : "unit replaced",
    };
  }
  if (at.getTime() > new Date(record.expiresAt).getTime()) {
    return { eligible: false, reason: `warranty expired at ${record.expiresAt}` };
  }
  return { eligible: true };
}

function recordView(
  record: RecordRow,
  claims: ClaimRow[],
  parts: PartRow[],
  at: Date,
): WarrantyRecord {
  const { eligible, reason } = eligibility(record, at);
  const view: WarrantyRecord = {
    id: record.id,
    tenantId: record.tenantId,
    serial: record.serial,
    itemId: record.itemId,
    deliveredAt: record.deliveredAt,
    termMonths: record.termMonths,
    expiresAt: record.expiresAt,
    status: record.status,
    eligible,
    claims: claims
      .filter((c) => c.warrantyId === record.id)
      .sort(
        (a, b) => a.claimedAt.localeCompare(b.claimedAt) || a.createdAt.localeCompare(b.createdAt),
      )
      .map((c) => claimView(c, parts)),
  };
  if (record.orderId) view.orderId = record.orderId;
  if (record.shipmentId) view.shipmentId = record.shipmentId;
  if (record.customerId) view.customerId = record.customerId;
  if (reason) view.eligibilityReason = reason;
  if (record.replacedBySerial) view.replacedBySerial = record.replacedBySerial;
  if (record.replacesSerial) view.replacesSerial = record.replacesSerial;
  return view;
}

@Injectable()
export class WarrantyService {
  constructor(
    @Inject(WARRANTY_PG_POOL) private readonly pool: Pool,
    @Inject(WARRANTY_CLIENT)
    private readonly client: WarrantyClient = DEFAULT_WARRANTY_CLIENT,
  ) {}

  private async withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (err: unknown) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async audit(
    client: PoolClient,
    tenantId: string,
    actor: WarrantyActor,
    action: string,
    resourceType: string,
    resourceId: string | null,
    reason: string | null,
    payload: Record<string, unknown> = {},
  ): Promise<void> {
    await client.query(
      `INSERT INTO production_audit_log
         (tenant_id, actor_user_id, actor_role, action, resource_type,
          resource_id, reason, correlation_id, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        tenantId,
        actor.userId,
        actor.role,
        action,
        resourceType,
        resourceId,
        reason,
        null,
        JSON.stringify(payload),
      ],
    );
    const envelope: EventEnvelope = {
      eventId: randomUUID(),
      tenantId,
      aggregateId: resourceId ?? tenantId,
      aggregateVersion: 1,
      eventVersion: 1,
      occurredAt: nowIso(),
      payload: {
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action,
        resourceType,
        resourceId,
        reason,
        ...payload,
        occurredAt: nowIso(),
      },
    };
    await client.query(
      `INSERT INTO outbox (event_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        envelope.eventId,
        resourceType,
        envelope.aggregateId,
        `manufacturing.${action}`,
        JSON.stringify(envelope),
      ],
    );
  }

  private async loadAll(
    q: Querier,
    tenantId: string,
  ): Promise<{ records: RecordRow[]; claims: ClaimRow[]; parts: PartRow[] }> {
    const records = await q.query<Row>(
      `SELECT * FROM warranty_records WHERE tenant_id = $1
        ORDER BY created_at ASC, serial ASC`,
      [tenantId],
    );
    const claims = await q.query<Row>(
      `SELECT * FROM warranty_claims WHERE tenant_id = $1
        ORDER BY claimed_at ASC, created_at ASC, id ASC`,
      [tenantId],
    );
    const parts = await q.query<Row>(
      `SELECT * FROM warranty_claim_parts WHERE tenant_id = $1
        ORDER BY position ASC NULLS LAST, created_at ASC, id ASC`,
      [tenantId],
    );
    return {
      records: records.rows.map(mapRecordRow),
      claims: claims.rows.map(mapClaimRow),
      parts: parts.rows.map(mapPartRow),
    };
  }

  private async recordBySerial(
    q: Querier,
    tenantId: string,
    serial: string,
  ): Promise<RecordRow | null> {
    const { rows } = await q.query<Row>(
      `SELECT * FROM warranty_records WHERE tenant_id = $1 AND serial = $2`,
      [tenantId, serial],
    );
    return rows[0] ? mapRecordRow(rows[0]) : null;
  }

  private async serialRow(
    q: Querier,
    tenantId: string,
    serial: string,
  ): Promise<{ serial: string; itemId: string } | null> {
    const { rows } = await q.query<Row>(
      `SELECT * FROM serials WHERE tenant_id = $1 AND serial = $2`,
      [tenantId, serial],
    );
    return rows[0]
      ? { serial: rows[0]["serial"] as string, itemId: rows[0]["item_id"] as string }
      : null;
  }

  /** Insert if missing (UNIQUE tenant+serial); existing row untouched. */
  private async insertRecord(
    client: PoolClient,
    input: {
      tenantId: string;
      serial: string;
      itemId: string;
      orderId?: string | null;
      shipmentId?: string | null;
      customerId?: string | null;
      deliveredAt: string;
      termMonths: number;
      expiresAt: string;
      replacesSerial?: string | null;
    },
  ): Promise<{ record: RecordRow; inserted: boolean }> {
    const now = nowIso();
    const { rows } = await client.query<Row>(
      `INSERT INTO warranty_records
         (id, tenant_id, serial, item_id, order_id, shipment_id, customer_id,
          delivered_at, term_months, expires_at, status, void_reason,
          replaced_by_serial, replaces_serial, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
       ON CONFLICT (tenant_id, serial) DO NOTHING
       RETURNING *`,
      [
        randomUUID(),
        input.tenantId,
        input.serial,
        input.itemId,
        input.orderId ?? null,
        input.shipmentId ?? null,
        input.customerId ?? null,
        input.deliveredAt,
        input.termMonths,
        input.expiresAt,
        "active",
        null,
        null,
        input.replacesSerial ?? null,
        now,
        now,
      ],
    );
    if (rows[0]) return { record: mapRecordRow(rows[0]), inserted: true };
    const existing = await this.recordBySerial(client, input.tenantId, input.serial);
    if (!existing) throw new Error("warranty insert conflicted but no existing row found");
    return { record: existing, inserted: false };
  }

  private async updateRecord(
    client: PoolClient,
    tenantId: string,
    id: string,
    fields: Record<string, unknown>,
  ): Promise<RecordRow> {
    const entries = Object.entries({ ...fields, updated_at: nowIso() });
    const set = entries.map(([col], i) => `${col} = $${i + 3}`).join(", ");
    const { rows } = await client.query<Row>(
      `UPDATE warranty_records SET ${set} WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      [tenantId, id, ...entries.map(([, v]) => v)],
    );
    if (!rows[0]) throw notFound("WARRANTY_NOT_FOUND", "warranty record not found");
    return mapRecordRow(rows[0]);
  }

  private async viewOf(q: Querier, tenantId: string, record: RecordRow): Promise<WarrantyRecord> {
    const { claims, parts } = await this.loadAll(q, tenantId);
    return recordView(record, claims, parts, new Date());
  }

  /**
   * POD batch registration (orders service calls this on delivery).
   * Idempotent: serials already registered keep their original
   * record; unknown serials (not produced here) are skipped. Counts
   * only newly inserted records as registered.
   */
  async registerBatch(
    tenantId: string,
    body: unknown,
    actor: WarrantyActor,
  ): Promise<{ registered: number; skipped: number }> {
    const obj = asObject(body);
    const rawSerials = obj["serials"];
    if (
      !Array.isArray(rawSerials) ||
      rawSerials.length === 0 ||
      rawSerials.some((s) => typeof s !== "string" || s.length === 0 || s.length > 200)
    ) {
      throw badRequest("serials must be a non-empty array of strings");
    }
    const serials = [...new Set(rawSerials as string[])];
    const deliveredAt = optIso(obj, "deliveredAt");
    if (!deliveredAt) throw badRequest("deliveredAt is required");
    const termMonths = optTermMonths(obj) ?? defaultTermMonths();
    const orderId = optUuid(obj, "orderId");
    const shipmentId = optUuid(obj, "shipmentId");
    const customerId = optUuid(obj, "customerId");
    const expiresAt = addMonthsClamped(deliveredAt, termMonths);

    return this.withTransaction(async (client) => {
      const { rows } = await client.query<Row>(
        `SELECT * FROM serials WHERE tenant_id = $1 AND serial = ANY($2)`,
        [tenantId, serials],
      );
      const itemBySerial = new Map(
        rows.map((r) => [r["serial"] as string, r["item_id"] as string]),
      );
      let registered = 0;
      let skipped = 0;
      for (const serial of serials) {
        const itemId = itemBySerial.get(serial);
        if (!itemId) {
          skipped += 1;
          continue;
        }
        const { inserted } = await this.insertRecord(client, {
          tenantId,
          serial,
          itemId,
          orderId,
          shipmentId,
          customerId,
          deliveredAt,
          termMonths,
          expiresAt,
        });
        if (inserted) registered += 1;
        else skipped += 1;
      }
      if (registered > 0) {
        await this.audit(client, tenantId, actor, "warranty.registered", "warranty", null, null, {
          serials,
          registered,
          skipped,
          deliveredAt,
          termMonths,
          expiresAt,
          ...(orderId ? { orderId } : {}),
          ...(shipmentId ? { shipmentId } : {}),
          ...(customerId ? { customerId } : {}),
        });
      }
      return { registered, skipped };
    });
  }

  /**
   * Register one serial. deliveredAt: body, else the delivery
   * placement's POD time (orders lookup, bearer forwarded), else
   * now. An existing record is returned untouched (idempotent).
   */
  async register(
    tenantId: string,
    body: unknown,
    actor: WarrantyActor,
    bearerToken: string,
  ): Promise<WarrantyRecord> {
    const obj = asObject(body);
    const serial = reqString(obj, "serial", 200);
    const termMonths = optTermMonths(obj) ?? defaultTermMonths();
    const bodyDeliveredAt = optIso(obj, "deliveredAt");

    const existing = await this.recordBySerial(this.pool, tenantId, serial);
    if (existing) return this.viewOf(this.pool, tenantId, existing);

    const produced = await this.serialRow(this.pool, tenantId, serial);
    if (!produced) throw notFound("SERIAL_NOT_FOUND", `serial ${serial} not found`);

    let placement: SerialPlacement | undefined;
    if (!bodyDeliveredAt && bearerToken) {
      try {
        const placements = await this.client.serialPlacements(tenantId, [serial], bearerToken);
        placement = placements.find((p) => p.serial === serial);
      } catch (err) {
        throw upstreamFailed(err);
      }
    }
    const deliveredAt = bodyDeliveredAt ?? placement?.deliveredAt ?? nowIso();
    const expiresAt = addMonthsClamped(deliveredAt, termMonths);

    return this.withTransaction(async (client) => {
      const { record, inserted } = await this.insertRecord(client, {
        tenantId,
        serial,
        itemId: produced.itemId,
        orderId: placement?.orderId ?? null,
        shipmentId: placement?.shipmentId ?? null,
        customerId: placement?.customerId ?? null,
        deliveredAt,
        termMonths,
        expiresAt,
      });
      if (inserted) {
        await this.audit(
          client,
          tenantId,
          actor,
          "warranty.registered",
          "warranty",
          record.id,
          null,
          { serial, deliveredAt, termMonths, expiresAt },
        );
      }
      return this.viewOf(client, tenantId, record);
    });
  }

  async list(tenantId: string): Promise<WarrantyRecord[]> {
    const { records, claims, parts } = await this.loadAll(this.pool, tenantId);
    const now = new Date();
    return records.map((r) => recordView(r, claims, parts, now));
  }

  /**
   * Existing record, or lazy-materialize from the delivery placement
   * (backstop for a missed POD registration): no token, no placement
   * or placement not yet delivered -> 404 WARRANTY_NOT_FOUND. An
   * upstream failure is surfaced, not masked as not-found.
   */
  private async ensureRecord(
    tenantId: string,
    serial: string,
    actor: WarrantyActor,
    bearerToken: string,
  ): Promise<RecordRow> {
    const existing = await this.recordBySerial(this.pool, tenantId, serial);
    if (existing) return existing;
    if (!bearerToken) {
      throw notFound("WARRANTY_NOT_FOUND", `no warranty record for serial ${serial}`);
    }
    let placement: SerialPlacement | undefined;
    try {
      const placements = await this.client.serialPlacements(tenantId, [serial], bearerToken);
      placement = placements.find((p) => p.serial === serial);
    } catch (err) {
      throw upstreamFailed(err);
    }
    if (!placement?.deliveredAt) {
      throw notFound("WARRANTY_NOT_FOUND", `no warranty record for serial ${serial}`);
    }
    const produced = await this.serialRow(this.pool, tenantId, serial);
    const termMonths = defaultTermMonths();
    const deliveredAt = new Date(placement.deliveredAt).toISOString();
    return this.withTransaction(async (client) => {
      const { record, inserted } = await this.insertRecord(client, {
        tenantId,
        serial,
        itemId: produced?.itemId ?? placement.itemId,
        orderId: placement.orderId,
        shipmentId: placement.shipmentId,
        customerId: placement.customerId ?? null,
        deliveredAt,
        termMonths,
        expiresAt: addMonthsClamped(deliveredAt, termMonths),
      });
      if (inserted) {
        await this.audit(
          client,
          tenantId,
          actor,
          "warranty.registered",
          "warranty",
          record.id,
          "lazy materialization from delivery placement",
          { serial, deliveredAt, termMonths, lazy: true },
        );
      }
      return record;
    });
  }

  async get(
    tenantId: string,
    serial: string,
    actor: WarrantyActor,
    bearerToken: string,
  ): Promise<WarrantyRecord> {
    const record = await this.ensureRecord(tenantId, serial, actor, bearerToken);
    return this.viewOf(this.pool, tenantId, record);
  }

  async createClaim(
    tenantId: string,
    serial: string,
    body: unknown,
    actor: WarrantyActor,
    bearerToken: string,
  ): Promise<WarrantyClaim> {
    const obj = asObject(body);
    const issue = reqString(obj, "issue");
    const claimedAt = optIso(obj, "claimedAt") ?? nowIso();
    const record = await this.ensureRecord(tenantId, serial, actor, bearerToken);

    if (record.status === "voided") {
      throw conflict(
        "WARRANTY_VOIDED",
        record.voidReason
          ? `warranty for serial ${serial} is voided: ${record.voidReason}`
          : `warranty for serial ${serial} is voided`,
      );
    }
    if (record.status === "replaced") {
      throw conflict(
        "WARRANTY_REPLACED",
        record.replacedBySerial
          ? `serial ${serial} was replaced by ${record.replacedBySerial}; claim on the replacement`
          : `serial ${serial} was replaced`,
      );
    }
    if (new Date(claimedAt).getTime() > new Date(record.expiresAt).getTime()) {
      throw conflict(
        "WARRANTY_EXPIRED",
        `warranty for serial ${serial} expired at ${record.expiresAt}; claimed at ${claimedAt}`,
      );
    }

    return this.withTransaction(async (client) => {
      const now = nowIso();
      const { rows } = await client.query<Row>(
        `INSERT INTO warranty_claims
           (id, tenant_id, warranty_id, serial, issue, status, claimed_at,
            resolved_at, outcome, resolution_note, replacement_serial,
            created_by, resolved_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING *`,
        [
          randomUUID(),
          tenantId,
          record.id,
          serial,
          issue,
          "open",
          claimedAt,
          null,
          null,
          null,
          null,
          actor.userId,
          null,
          now,
          now,
        ],
      );
      const claim = mapClaimRow(rows[0] as Row);
      await this.audit(
        client,
        tenantId,
        actor,
        "warranty.claim_created",
        "warranty_claim",
        claim.id,
        null,
        { serial, warrantyId: record.id, issue, claimedAt },
      );
      return claimView(claim, []);
    });
  }

  private async insertParts(
    client: PoolClient,
    tenantId: string,
    claimId: string,
    parts: PartInput[],
    actor: WarrantyActor,
  ): Promise<void> {
    for (const [position, part] of parts.entries()) {
      await client.query(
        `INSERT INTO warranty_claim_parts
           (id, tenant_id, claim_id, item_id, item_code, lot_id, lot_code,
            qty, recorded_by, position, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          randomUUID(),
          tenantId,
          claimId,
          part.itemId,
          part.itemCode ?? null,
          part.lotId ?? null,
          part.lotCode ?? null,
          part.qty,
          actor.userId,
          position,
          nowIso(),
        ],
      );
    }
  }

  /**
   * Resolve an open claim by repair (parts history recorded) or
   * replace (replacement serial linked old -> new and inheriting the
   * remaining term: delivered now, same expires_at). Repeating the
   * same outcome returns the claim; any other repeat is 409.
   */
  async resolveClaim(
    tenantId: string,
    claimId: string,
    body: unknown,
    actor: WarrantyActor,
  ): Promise<WarrantyClaim> {
    const obj = asObject(body);
    const outcome = reqString(obj, "outcome", 20);
    if (outcome !== "repair" && outcome !== "replace") {
      throw badRequest("outcome must be repair or replace");
    }
    const note = optString(obj, "note");
    const replacementSerial = optString(obj, "replacementSerial", 200);
    const parts = parseParts(obj);

    return this.withTransaction(async (client) => {
      const { rows } = await client.query<Row>(
        `SELECT * FROM warranty_claims WHERE tenant_id = $1 AND id = $2`,
        [tenantId, claimId],
      );
      if (!rows[0]) throw notFound("CLAIM_NOT_FOUND", `warranty claim ${claimId} not found`);
      const claim = mapClaimRow(rows[0]);

      if (claim.status !== "open") {
        const sameOutcome =
          (claim.status === "repaired" && outcome === "repair") ||
          (claim.status === "replaced" && outcome === "replace");
        if (sameOutcome) {
          const { parts: allParts } = await this.loadAll(client, tenantId);
          return claimView(claim, allParts);
        }
        throw conflict("CLAIM_NOT_OPEN", `warranty claim is ${claim.status}, not open`);
      }

      const record = await this.recordBySerial(client, tenantId, claim.serial);
      if (!record) throw notFound("WARRANTY_NOT_FOUND", `no warranty for ${claim.serial}`);
      const now = nowIso();

      if (outcome === "replace") {
        if (!replacementSerial) {
          throw badRequest("replacementSerial is required for a replace outcome");
        }
        if (replacementSerial === claim.serial) {
          throw badRequest("replacementSerial must differ from the claimed serial");
        }
        const produced = await this.serialRow(client, tenantId, replacementSerial);
        if (!produced) {
          throw notFound("SERIAL_NOT_FOUND", `serial ${replacementSerial} not found`);
        }
        const existingReplacement = await this.recordBySerial(client, tenantId, replacementSerial);
        if (existingReplacement && existingReplacement.replacesSerial !== claim.serial) {
          if (existingReplacement.status === "replaced") {
            throw conflict(
              "WARRANTY_REPLACED",
              `replacement serial ${replacementSerial} was itself replaced`,
            );
          }
          if (existingReplacement.status === "voided") {
            throw conflict(
              "WARRANTY_VOIDED",
              `replacement serial ${replacementSerial} has a voided warranty`,
            );
          }
          throw conflict(
            "REPLACEMENT_HAS_WARRANTY",
            `replacement serial ${replacementSerial} already has its own warranty record`,
          );
        }
        // Replacement inherits the remaining term: starts now, ends
        // at the original expiry, order/customer copied across.
        const { record: replacement, inserted } = await this.insertRecord(client, {
          tenantId,
          serial: replacementSerial,
          itemId: produced.itemId,
          orderId: record.orderId,
          shipmentId: record.shipmentId,
          customerId: record.customerId,
          deliveredAt: now,
          termMonths: record.termMonths,
          expiresAt: record.expiresAt,
          replacesSerial: claim.serial,
        });
        if (!inserted) {
          await this.updateRecord(client, tenantId, replacement.id, {
            status: "active",
            delivered_at: now,
            expires_at: record.expiresAt,
            term_months: record.termMonths,
            replaces_serial: claim.serial,
            order_id: record.orderId,
            shipment_id: record.shipmentId,
            customer_id: record.customerId,
          });
        }
        await this.updateRecord(client, tenantId, record.id, {
          status: "replaced",
          replaced_by_serial: replacementSerial,
        });
      }

      await this.insertParts(client, tenantId, claim.id, parts, actor);
      const updated = await client.query<Row>(
        `UPDATE warranty_claims
            SET status = $3, resolved_at = $4, outcome = $5,
                resolution_note = $6, replacement_serial = $7,
                resolved_by = $8, updated_at = $9
          WHERE tenant_id = $1 AND id = $2 RETURNING *`,
        [
          tenantId,
          claim.id,
          outcome === "repair" ? "repaired" : "replaced",
          now,
          outcome,
          note ?? null,
          outcome === "replace" ? replacementSerial : null,
          actor.userId,
          now,
        ],
      );
      const resolved = mapClaimRow(updated.rows[0] as Row);
      await this.audit(
        client,
        tenantId,
        actor,
        "warranty.claim_resolved",
        "warranty_claim",
        claim.id,
        note ?? null,
        {
          serial: claim.serial,
          warrantyId: record.id,
          outcome,
          ...(outcome === "replace" ? { replacementSerial } : {}),
          parts: parts.map((p) => ({ itemId: p.itemId, lotId: p.lotId ?? null, qty: p.qty })),
        },
      );
      const { parts: allParts } = await this.loadAll(client, tenantId);
      return claimView(resolved, allParts);
    });
  }

  /** Void a warranty (admin). Already voided returns as-is. */
  async void(
    tenantId: string,
    serial: string,
    body: unknown,
    actor: WarrantyActor,
  ): Promise<WarrantyRecord> {
    const obj = asObject(body);
    const reason = reqString(obj, "reason");
    return this.withTransaction(async (client) => {
      const record = await this.recordBySerial(client, tenantId, serial);
      if (!record) {
        throw notFound("WARRANTY_NOT_FOUND", `no warranty record for serial ${serial}`);
      }
      if (record.status === "voided") return this.viewOf(client, tenantId, record);
      if (record.status === "replaced") {
        throw conflict(
          "WARRANTY_REPLACED",
          `serial ${serial} was replaced by ${record.replacedBySerial ?? "another unit"}`,
        );
      }
      const updated = await this.updateRecord(client, tenantId, record.id, {
        status: "voided",
        void_reason: reason,
      });
      await this.audit(client, tenantId, actor, "warranty.voided", "warranty", record.id, reason, {
        serial,
      });
      return this.viewOf(client, tenantId, updated);
    });
  }
}
