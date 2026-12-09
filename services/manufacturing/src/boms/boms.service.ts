import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  CreateBomSchema,
  UpdateBomSchema,
  type BomDetail,
  type BomLine,
  type BomLineInput,
  type CreateBom,
  type EventEnvelope,
  type UpdateBom,
} from "@factorymesh/contracts";
import type { Pool, PoolClient } from "pg";

/** Injection token for the service's pg Pool (created from DATABASE_URL). */
export const PG_POOL = "PG_POOL";

/** Who performs a BOM write (from the tenant membership, guard-set). */
export interface BomActor {
  userId: string;
  role: string;
}

/** One material line as recorded in audit details (before/after). */
interface AuditLine {
  componentItemId: string;
  qty: number;
  uom: string;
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
  return new HttpException({ code: "NOT_FOUND", message: "bom not found" }, HttpStatus.NOT_FOUND);
}

/**
 * Groups the flat join rows (one row per BOM line) of one BOM version
 * into a BomDetail. Rows are ordered so all rows of one version are
 * contiguous; a version always has >= 1 line.
 */
function groupDetail(rows: Row[]): BomDetail | null {
  const first = rows[0];
  if (!first) return null;
  const lines: BomLine[] = [];
  for (const row of rows) {
    if (row["line_id"] === null || row["line_id"] === undefined) continue;
    lines.push({
      id: row["line_id"] as string,
      bomVersionId: row["version_id"] as string,
      componentItemId: row["component_item_id"] as string,
      qty: Number(row["qty"]),
      uom: row["uom"] as BomLine["uom"],
    });
  }
  return {
    id: first["bom_id"] as string,
    tenantId: first["tenant_id"] as string,
    itemId: first["item_id"] as string,
    createdAt: toIso(first["bom_created_at"]),
    version: first["version"] as number,
    versionId: first["version_id"] as string,
    versionCreatedAt: toIso(first["version_created_at"]),
    lines,
  };
}

const DETAIL_COLUMNS = `b.id AS bom_id, b.tenant_id, b.item_id, b.created_at AS bom_created_at,
  v.id AS version_id, v.version, v.created_at AS version_created_at,
  l.id AS line_id, l.component_item_id, l.qty, l.uom`;
const DETAIL_JOINS = `FROM boms b
  JOIN bom_versions v ON v.bom_id = b.id
  LEFT JOIN bom_lines l ON l.bom_version_id = v.id`;

/**
 * BOM versions (manufacturing service).
 *
 * IMMUTABILITY INVARIANT: old versions are never changed. This file
 * contains no UPDATE or DELETE statement against bom_versions or
 * bom_lines — an edit inserts a new bom_versions row (version N+1) plus
 * new bom_lines rows, in the same transaction as the version bump.
 * Every query filters by tenant_id from the URL path. There is no
 * cross-service DB access: item_id / component_item_id are plain UUIDs
 * (items live in the inventory service's database).
 *
 * Intervention 3: every write also records who changed what — a
 * production_audit_log row (bom.created / bom.version_created) with
 * before/after material lines in details, plus a mirroring outbox
 * event, in the SAME transaction as the version insert. Lines carry a
 * 0-based position (input order); reads order by position NULLS LAST
 * then id, so legacy NULL-position rows keep deterministic id order.
 */
@Injectable()
export class BomsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  private async withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (err: unknown) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  private async insertLines(
    client: PoolClient,
    versionId: string,
    lines: BomLineInput[],
  ): Promise<Row[]> {
    const inserted: Row[] = [];
    for (const [position, line] of lines.entries()) {
      const result = await client.query<Row>(
        `INSERT INTO bom_lines (bom_version_id, component_item_id, qty, uom, position)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, bom_version_id, component_item_id, qty, uom, position`,
        [versionId, line.componentItemId, line.qty, line.uom, position],
      );
      const row = result.rows[0];
      if (row) inserted.push(row);
    }
    return inserted;
  }

  /**
   * Audit + outbox for a BOM write, mirroring ProductionService.audit:
   * same envelope shape, event_type manufacturing.<action>, and the
   * details object spread into the payload. Runs on the caller's
   * transaction client, so a failed version insert leaves no audit.
   */
  private async auditBomChange(
    client: PoolClient,
    tenantId: string,
    actor: BomActor,
    action: "bom.created" | "bom.version_created",
    bomId: string,
    details: {
      itemId: string;
      fromVersion: number | null;
      toVersion: number;
      before: AuditLine[];
      after: AuditLine[];
    },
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
        "bom",
        bomId,
        null,
        null,
        JSON.stringify(details),
      ],
    );
    const occurredAt = new Date().toISOString();
    const envelope: EventEnvelope = {
      eventId: randomUUID(),
      tenantId,
      aggregateId: bomId,
      aggregateVersion: 1,
      eventVersion: 1,
      occurredAt,
      payload: {
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action,
        resourceType: "bom",
        resourceId: bomId,
        reason: null,
        ...details,
        occurredAt,
      },
    };
    await client.query(
      `INSERT INTO outbox (event_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, $2, $3, $4, $5)`,
      [envelope.eventId, "bom", bomId, `manufacturing.${action}`, JSON.stringify(envelope)],
    );
  }

  private detailFromVersion(
    bom: { id: string; tenantId: string; itemId: string; createdAt: unknown },
    version: { id: string; version: number; createdAt: unknown },
    lineRows: Row[],
  ): BomDetail {
    return {
      id: bom.id,
      tenantId: bom.tenantId,
      itemId: bom.itemId,
      createdAt: toIso(bom.createdAt),
      version: version.version,
      versionId: version.id,
      versionCreatedAt: toIso(version.createdAt),
      lines: lineRows.map((row) => ({
        id: row["id"] as string,
        bomVersionId: row["bom_version_id"] as string,
        componentItemId: row["component_item_id"] as string,
        qty: Number(row["qty"]),
        uom: row["uom"] as BomLine["uom"],
      })),
    };
  }

  async create(tenantId: string, body: unknown, actor: BomActor): Promise<BomDetail> {
    const parsed = CreateBomSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid bom");
    }
    const input: CreateBom = parsed.data;
    return this.withTransaction(async (client) => {
      const bomResult = await client.query<Row>(
        `INSERT INTO boms (tenant_id, item_id) VALUES ($1, $2)
         RETURNING id, tenant_id, item_id, created_at`,
        [tenantId, input.itemId],
      );
      const bomRow = bomResult.rows[0];
      if (!bomRow) throw notFound();
      const versionResult = await client.query<Row>(
        `INSERT INTO bom_versions (bom_id, version) VALUES ($1, 1)
         RETURNING id, version, created_at`,
        [bomRow["id"]],
      );
      const versionRow = versionResult.rows[0];
      if (!versionRow) throw notFound();
      const lineRows = await this.insertLines(client, versionRow["id"] as string, input.lines);
      await this.auditBomChange(client, tenantId, actor, "bom.created", bomRow["id"] as string, {
        itemId: input.itemId,
        fromVersion: null,
        toVersion: versionRow["version"] as number,
        before: [],
        after: input.lines.map((line) => ({
          componentItemId: line.componentItemId,
          qty: Number(line.qty),
          uom: line.uom,
        })),
      });
      return this.detailFromVersion(
        {
          id: bomRow["id"] as string,
          tenantId: bomRow["tenant_id"] as string,
          itemId: bomRow["item_id"] as string,
          createdAt: bomRow["created_at"],
        },
        {
          id: versionRow["id"] as string,
          version: versionRow["version"] as number,
          createdAt: versionRow["created_at"],
        },
        lineRows,
      );
    });
  }

  async list(tenantId: string): Promise<BomDetail[]> {
    const result = await this.pool.query<Row>(
      `SELECT ${DETAIL_COLUMNS} ${DETAIL_JOINS}
        WHERE b.tenant_id = $1
          AND v.version = (SELECT MAX(version) FROM bom_versions WHERE bom_id = b.id)
        ORDER BY b.created_at ASC, b.id ASC, l.position ASC NULLS LAST, l.id ASC`,
      [tenantId],
    );
    const byBom = new Map<string, Row[]>();
    for (const row of result.rows) {
      const key = row["bom_id"] as string;
      const group = byBom.get(key) ?? [];
      group.push(row);
      byBom.set(key, group);
    }
    const details: BomDetail[] = [];
    for (const group of byBom.values()) {
      const detail = groupDetail(group);
      if (detail) details.push(detail);
    }
    return details;
  }

  async get(tenantId: string, bomId: string): Promise<BomDetail> {
    const result = await this.pool.query<Row>(
      `SELECT ${DETAIL_COLUMNS} ${DETAIL_JOINS}
        WHERE b.tenant_id = $1 AND b.id = $2
          AND v.version = (SELECT MAX(version) FROM bom_versions WHERE bom_id = b.id)
        ORDER BY l.position ASC NULLS LAST, l.id ASC`,
      [tenantId, bomId],
    );
    const detail = groupDetail(result.rows);
    if (!detail) throw notFound();
    return detail;
  }

  async getVersion(tenantId: string, bomId: string, version: number): Promise<BomDetail> {
    const result = await this.pool.query<Row>(
      `SELECT ${DETAIL_COLUMNS} ${DETAIL_JOINS}
        WHERE b.tenant_id = $1 AND b.id = $2 AND v.version = $3
        ORDER BY l.position ASC NULLS LAST, l.id ASC`,
      [tenantId, bomId, version],
    );
    const detail = groupDetail(result.rows);
    if (!detail) throw notFound();
    return detail;
  }

  /**
   * Editing a BOM creates version N+1 (new bom_versions row + new lines).
   * The old versions and their lines are left untouched.
   */
  async update(
    tenantId: string,
    bomId: string,
    body: unknown,
    actor: BomActor,
  ): Promise<BomDetail> {
    const parsed = UpdateBomSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid bom");
    }
    const input: UpdateBom = parsed.data;
    return this.withTransaction(async (client) => {
      const bomResult = await client.query<Row>(
        `SELECT id, tenant_id, item_id, created_at FROM boms
          WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, bomId],
      );
      const bomRow = bomResult.rows[0];
      if (!bomRow) throw notFound();
      const maxResult = await client.query<Row>(
        `SELECT COALESCE(MAX(version), 0) AS max_version FROM bom_versions WHERE bom_id = $1`,
        [bomId],
      );
      const fromVersion = Number(maxResult.rows[0]?.["max_version"] ?? 0);
      const nextVersion = fromVersion + 1;
      // Previous latest version's lines, in position/input order, for
      // the audit before/after. Empty when the BOM has no version yet.
      let before: AuditLine[] = [];
      if (fromVersion > 0) {
        const beforeResult = await client.query<Row>(
          `SELECT l.component_item_id, l.qty, l.uom FROM bom_lines l
             JOIN bom_versions v ON v.id = l.bom_version_id
            WHERE v.bom_id = $1 AND v.version = $2
            ORDER BY l.position ASC NULLS LAST, l.id ASC`,
          [bomId, fromVersion],
        );
        before = beforeResult.rows.map((row) => ({
          componentItemId: row["component_item_id"] as string,
          qty: Number(row["qty"]),
          uom: row["uom"] as string,
        }));
      }
      const versionResult = await client.query<Row>(
        `INSERT INTO bom_versions (bom_id, version) VALUES ($1, $2)
         RETURNING id, version, created_at`,
        [bomId, nextVersion],
      );
      const versionRow = versionResult.rows[0];
      if (!versionRow) throw notFound();
      const lineRows = await this.insertLines(client, versionRow["id"] as string, input.lines);
      await this.auditBomChange(client, tenantId, actor, "bom.version_created", bomId, {
        itemId: bomRow["item_id"] as string,
        fromVersion: fromVersion > 0 ? fromVersion : null,
        toVersion: versionRow["version"] as number,
        before,
        after: input.lines.map((line) => ({
          componentItemId: line.componentItemId,
          qty: Number(line.qty),
          uom: line.uom,
        })),
      });
      return this.detailFromVersion(
        {
          id: bomRow["id"] as string,
          tenantId: bomRow["tenant_id"] as string,
          itemId: bomRow["item_id"] as string,
          createdAt: bomRow["created_at"],
        },
        {
          id: versionRow["id"] as string,
          version: versionRow["version"] as number,
          createdAt: versionRow["created_at"],
        },
        lineRows,
      );
    });
  }
}
