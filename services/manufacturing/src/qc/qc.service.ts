import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  CreateInspectionSchema,
  DecideInspectionSchema,
  DispositionInspectionSchema,
  type AuditEntry,
  type DecideInspection,
  type DispositionInspection,
  type Inspection,
  type InspectionLine,
  type QcDecidedEventPayload,
  type QcDispositionedEventPayload,
} from "@factorymesh/contracts";
import type { EventEnvelope } from "@factorymesh/contracts";
import type { Pool, PoolClient } from "pg";
import {
  DEFAULT_PURCHASING_CLIENT,
  PURCHASING_CLIENT,
  PurchasingClientError,
  type PurchasingClient,
} from "./purchasing-client";

/** Injection token for the QC module's pg Pool (created from DATABASE_URL). */
export const QC_PG_POOL = "QC_PG_POOL";

/** The caller, as established by TenantAuthGuard (token subject + membership role). */
export interface QcActor {
  userId: string;
  role: string;
}

type Row = Record<string, unknown>;

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function validationFailed(message: string): HttpException {
  return new HttpException({ code: "VALIDATION_FAILED", message }, HttpStatus.BAD_REQUEST);
}

function notFound(): HttpException {
  return new HttpException(
    { code: "NOT_FOUND", message: "inspection not found" },
    HttpStatus.NOT_FOUND,
  );
}

function conflict(code: string, message: string): HttpException {
  return new HttpException({ code, message }, HttpStatus.CONFLICT);
}

function purchasingFailed(err: unknown): HttpException {
  if (err instanceof PurchasingClientError) {
    return new HttpException({ code: err.code, message: err.message }, HttpStatus.BAD_GATEWAY);
  }
  return new HttpException(
    { code: "PURCHASING_SYNC_FAILED", message: "purchasing notification failed" },
    HttpStatus.BAD_GATEWAY,
  );
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "23505"
  );
}

const DETAIL_COLUMNS = `i.id AS inspection_id, i.tenant_id, i.receipt_id, i.inspector_id,
  i.status, i.decided_by, i.decided_at, i.created_at AS inspection_created_at, i.updated_at,
  l.id AS line_id, l.receipt_line_id, l.result, l.reason, l.disposition,
  l.disposition_reason, l.disposition_decided_by, l.disposition_decided_at,
  l.decided_at AS line_decided_at, l.created_at AS line_created_at`;
const DETAIL_FROM = `FROM inspections i
  LEFT JOIN inspection_lines l ON l.inspection_id = i.id`;

function mapLine(row: Row): InspectionLine {
  return {
    id: row["line_id"] as string,
    inspectionId: row["inspection_id"] as string,
    receiptLineId: row["receipt_line_id"] as string,
    result: (row["result"] as InspectionLine["result"]) ?? null,
    reason: (row["reason"] as string | null) ?? null,
    disposition: (row["disposition"] as InspectionLine["disposition"]) ?? null,
    dispositionReason: (row["disposition_reason"] as string | null) ?? null,
    dispositionDecidedBy: (row["disposition_decided_by"] as string | null) ?? null,
    dispositionDecidedAt:
      row["disposition_decided_at"] == null ? null : toIso(row["disposition_decided_at"]),
    decidedAt: row["line_decided_at"] == null ? null : toIso(row["line_decided_at"]),
    createdAt: toIso(row["line_created_at"]),
  };
}

/** Groups the flat join rows (one row per inspection line) into an Inspection. */
function groupDetail(rows: Row[]): Inspection | null {
  const first = rows[0];
  if (!first) return null;
  const lines: InspectionLine[] = [];
  for (const row of rows) {
    if (row["line_id"] === null || row["line_id"] === undefined) continue;
    lines.push(mapLine(row));
  }
  return {
    id: first["inspection_id"] as string,
    tenantId: first["tenant_id"] as string,
    receiptId: first["receipt_id"] as string,
    inspectorId: first["inspector_id"] as string,
    status: first["status"] as Inspection["status"],
    decidedBy: (first["decided_by"] as string | null) ?? null,
    decidedAt: first["decided_at"] == null ? null : toIso(first["decided_at"]),
    createdAt: toIso(first["inspection_created_at"]),
    updatedAt: toIso(first["updated_at"]),
    lines,
  };
}

function buildEnvelope(
  eventType: string,
  tenantId: string,
  aggregateId: string,
  payload: QcDecidedEventPayload | QcDispositionedEventPayload,
): { eventType: string; aggregateId: string; envelope: EventEnvelope } {
  return {
    eventType,
    aggregateId,
    envelope: {
      eventId: randomUUID(),
      tenantId,
      aggregateId,
      aggregateVersion: 1,
      eventVersion: 1,
      occurredAt: new Date().toISOString(),
      payload,
    },
  };
}

/**
 * Incoming QC inspection (manufacturing service, M3).
 *
 * - One inspection per receipt per tenant (UNIQUE tenant_id, receipt_id);
 *   a second create -> 409 RECEIPT_ALREADY_INSPECTED.
 * - Decide moves draft -> decided and records one inspection_lines row
 *   per receipt line; deciding twice -> 409 INSPECTION_ALREADY_DECIDED.
 * - Disposition is only for lines already failed; a passed, undecided
 *   or already-dispositioned line -> 409 LINE_NOT_FAILED /
 *   LINE_ALREADY_DISPOSITIONED.
 * - Every decide/disposition writes one qc_audit_log row per line (who
 *   decided, what per line, why) AND one outbox event
 *   (manufacturing.qc.decided / manufacturing.qc.dispositioned) in the
 *   same transaction as the state change (ADR-002 audit-via-outbox).
 * - Purchasing is notified BEFORE the local commit: if Purchasing
 *   rejects or is unreachable the decision is not recorded locally, so
 *   the inspector can safely retry (fail-closed, no half-applied
 *   decision). The local transaction re-checks the draft/decided state
 *   under FOR UPDATE, so two concurrent decides cannot both win.
 * - Every query filters by tenant_id from the URL path. Receipts and
 *   stock live in the purchasing/inventory services; only receipt ids
 *   are stored here — no cross-service DB access.
 */
@Injectable()
export class QcService {
  constructor(
    @Inject(QC_PG_POOL) private readonly pool: Pool,
    @Inject(PURCHASING_CLIENT)
    private readonly purchasing: PurchasingClient = DEFAULT_PURCHASING_CLIENT,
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

  private async insertAudit(
    client: PoolClient,
    entry: {
      tenantId: string;
      actorUserId: string;
      actorRole: string;
      action: string;
      resourceId: string;
      reason: string | null;
    },
  ): Promise<void> {
    await client.query(
      `INSERT INTO qc_audit_log
         (tenant_id, actor_user_id, actor_role, action, resource_type,
          resource_id, reason, correlation_id)
       VALUES ($1, $2, $3, $4, 'qc_inspection', $5, $6, NULL)`,
      [
        entry.tenantId,
        entry.actorUserId,
        entry.actorRole,
        entry.action,
        entry.resourceId,
        entry.reason,
      ],
    );
  }

  private async insertOutbox(
    client: PoolClient,
    event: { eventType: string; aggregateId: string; envelope: EventEnvelope },
  ): Promise<void> {
    await client.query(
      `INSERT INTO outbox (event_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        event.envelope.eventId,
        "qc_inspection",
        event.aggregateId,
        event.eventType,
        JSON.stringify(event.envelope),
      ],
    );
  }

  private async detailOrThrow(tenantId: string, inspectionId: string): Promise<Inspection> {
    const result = await this.pool.query<Row>(
      `SELECT ${DETAIL_COLUMNS} ${DETAIL_FROM}
        WHERE i.tenant_id = $1 AND i.id = $2
        ORDER BY l.created_at ASC, l.id ASC`,
      [tenantId, inspectionId],
    );
    const detail = groupDetail(result.rows);
    if (!detail) throw notFound();
    return detail;
  }

  async create(tenantId: string, body: unknown, actor: QcActor): Promise<Inspection> {
    const parsed = CreateInspectionSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid inspection");
    }
    const input = parsed.data;
    let inspectionId: string;
    try {
      inspectionId = await this.withTransaction(async (client) => {
        const result = await client.query<Row>(
          `INSERT INTO inspections (tenant_id, receipt_id, inspector_id)
           VALUES ($1, $2, $3)
           RETURNING id`,
          [tenantId, input.receiptId, input.inspectorId],
        );
        const row = result.rows[0];
        if (!row) throw notFound();
        const id = row["id"] as string;
        await this.insertAudit(client, {
          tenantId,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: "qc.created",
          resourceId: id,
          reason: null,
        });
        return id;
      });
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        throw conflict("RECEIPT_ALREADY_INSPECTED", "receipt already has an inspection");
      }
      throw err;
    }
    return this.detailOrThrow(tenantId, inspectionId);
  }

  async get(tenantId: string, inspectionId: string): Promise<Inspection> {
    return this.detailOrThrow(tenantId, inspectionId);
  }

  async decide(
    tenantId: string,
    inspectionId: string,
    body: unknown,
    actor: QcActor,
    bearerToken: string,
  ): Promise<Inspection> {
    const parsed = DecideInspectionSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid decision");
    }
    const input: DecideInspection = parsed.data;
    const head = await this.pool.query<Row>(
      `SELECT id, tenant_id, receipt_id, inspector_id, status, decided_by, decided_at,
          created_at, updated_at
         FROM inspections WHERE tenant_id = $1 AND id = $2`,
      [tenantId, inspectionId],
    );
    const inspection = head.rows[0];
    if (!inspection) throw notFound();
    if (inspection["status"] !== "draft") {
      throw conflict("INSPECTION_ALREADY_DECIDED", "inspection is already decided");
    }
    const receiptId = inspection["receipt_id"] as string;
    // Notify Purchasing first (fail-closed): a rejected/unreachable call
    // leaves no local decision behind, so the inspector can retry.
    // The user's bearer token is forwarded so Purchasing can validate
    // the call the same way it validates a direct caller.
    try {
      await this.purchasing.notifyQc(
        tenantId,
        receiptId,
        input.decidedBy,
        input.lines,
        bearerToken,
      );
    } catch (err: unknown) {
      throw purchasingFailed(err);
    }
    await this.withTransaction(async (client) => {
      const locked = await client.query<Row>(
        `SELECT id, tenant_id, receipt_id, inspector_id, status, decided_by, decided_at,
            created_at, updated_at
           FROM inspections WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, inspectionId],
      );
      const lockedRow = locked.rows[0];
      if (!lockedRow) throw notFound();
      if (lockedRow["status"] !== "draft") {
        throw conflict("INSPECTION_ALREADY_DECIDED", "inspection is already decided");
      }
      for (const line of input.lines) {
        await client.query(
          `INSERT INTO inspection_lines
             (inspection_id, receipt_line_id, result, reason, decided_at)
           VALUES ($1, $2, $3, $4, now())`,
          [inspectionId, line.receiptLineId, line.result, line.reason ?? null],
        );
        await this.insertAudit(client, {
          tenantId,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: "qc.decided",
          resourceId: inspectionId,
          reason: line.reason ?? null,
        });
      }
      await client.query(
        `UPDATE inspections
            SET status = 'decided', decided_by = $2, decided_at = now(), updated_at = now()
          WHERE id = $1`,
        [inspectionId, input.decidedBy],
      );
      const occurredAt = new Date().toISOString();
      const payload: QcDecidedEventPayload = {
        tenantId,
        inspectionId,
        receiptId,
        decidedBy: input.decidedBy,
        actorUserId: actor.userId,
        actorRole: actor.role,
        lines: input.lines.map((l) => ({
          receiptLineId: l.receiptLineId,
          result: l.result,
          reason: l.reason ?? null,
        })),
        occurredAt,
      };
      await this.insertOutbox(
        client,
        buildEnvelope("manufacturing.qc.decided", tenantId, inspectionId, payload),
      );
    });
    return this.detailOrThrow(tenantId, inspectionId);
  }

  async disposition(
    tenantId: string,
    inspectionId: string,
    body: unknown,
    actor: QcActor,
    bearerToken: string,
  ): Promise<Inspection> {
    const parsed = DispositionInspectionSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid disposition");
    }
    const input: DispositionInspection = parsed.data;
    const head = await this.pool.query<Row>(
      `SELECT id, tenant_id, receipt_id, inspector_id, status, decided_by, decided_at,
          created_at, updated_at
         FROM inspections WHERE tenant_id = $1 AND id = $2`,
      [tenantId, inspectionId],
    );
    const inspection = head.rows[0];
    if (!inspection) throw notFound();
    if (inspection["status"] !== "decided") {
      throw conflict("INSPECTION_NOT_DECIDED", "inspection has not been decided yet");
    }
    const receiptId = inspection["receipt_id"] as string;
    const lineResult = await this.pool.query<Row>(
      `SELECT id, inspection_id, receipt_line_id, result, reason, disposition,
          disposition_reason, disposition_decided_by, disposition_decided_at,
          decided_at, created_at
         FROM inspection_lines WHERE inspection_id = $1
        ORDER BY created_at ASC, id ASC`,
      [inspectionId],
    );
    const byReceiptLine = new Map<string, Row>();
    for (const row of lineResult.rows) {
      byReceiptLine.set(row["receipt_line_id"] as string, row);
    }
    for (const line of input.lines) {
      const stored = byReceiptLine.get(line.receiptLineId);
      if (!stored || stored["result"] !== "fail") {
        throw conflict(
          "LINE_NOT_FAILED",
          `receipt line ${line.receiptLineId} was not failed by QC`,
        );
      }
      if (stored["disposition"] !== null && stored["disposition"] !== undefined) {
        throw conflict(
          "LINE_ALREADY_DISPOSITIONED",
          `receipt line ${line.receiptLineId} already has a disposition`,
        );
      }
    }
    // Notify Purchasing first (fail-closed, same as decide).
    try {
      await this.purchasing.notifyDisposition(
        tenantId,
        receiptId,
        input.decidedBy,
        input.lines,
        bearerToken,
      );
    } catch (err: unknown) {
      throw purchasingFailed(err);
    }
    await this.withTransaction(async (client) => {
      const locked = await client.query<Row>(
        `SELECT id, tenant_id, receipt_id, inspector_id, status, decided_by, decided_at,
            created_at, updated_at
           FROM inspections WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, inspectionId],
      );
      const lockedRow = locked.rows[0];
      if (!lockedRow) throw notFound();
      if (lockedRow["status"] !== "decided") {
        throw conflict("INSPECTION_NOT_DECIDED", "inspection has not been decided yet");
      }
      for (const line of input.lines) {
        const stored = byReceiptLine.get(line.receiptLineId);
        if (!stored) throw notFound();
        await client.query(
          `UPDATE inspection_lines
              SET disposition = $2, disposition_reason = $3,
                  disposition_decided_by = $4, disposition_decided_at = now()
            WHERE id = $1`,
          [stored["id"], line.disposition, line.reason, input.decidedBy],
        );
        await this.insertAudit(client, {
          tenantId,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: "qc.dispositioned",
          resourceId: inspectionId,
          reason: line.reason,
        });
      }
      const occurredAt = new Date().toISOString();
      const payload: QcDispositionedEventPayload = {
        tenantId,
        inspectionId,
        receiptId,
        decidedBy: input.decidedBy,
        actorUserId: actor.userId,
        actorRole: actor.role,
        lines: input.lines.map((l) => ({
          receiptLineId: l.receiptLineId,
          disposition: l.disposition,
          reason: l.reason,
        })),
        occurredAt,
      };
      await this.insertOutbox(
        client,
        buildEnvelope("manufacturing.qc.dispositioned", tenantId, inspectionId, payload),
      );
    });
    return this.detailOrThrow(tenantId, inspectionId);
  }

  /**
   * QC audit entries for a tenant (same shape as the platform audit log:
   * GET /tenants/:tenantId/audit). This is the locally retrievable audit
   * log for QC decisions until the platform ingests the outbox events.
   */
  async listAudit(tenantId: string, limit = 100): Promise<AuditEntry[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 500);
    const result = await this.pool.query<Row>(
      `SELECT * FROM qc_audit_log WHERE tenant_id = $1
        ORDER BY occurred_at DESC LIMIT $2`,
      [tenantId, safeLimit],
    );
    return result.rows.map((row) => ({
      id: row["id"] as string,
      tenantId: row["tenant_id"] as string,
      actorUserId: row["actor_user_id"] as string,
      actorRole: row["actor_role"] as string,
      action: row["action"] as string,
      resourceType: row["resource_type"] as string,
      resourceId: (row["resource_id"] as string | null) ?? null,
      reason: (row["reason"] as string | null) ?? null,
      correlationId: (row["correlation_id"] as string | null) ?? null,
      occurredAt: toIso(row["occurred_at"]),
    }));
  }
}
