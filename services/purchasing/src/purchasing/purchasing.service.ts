import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  ApprovePrSchema,
  CancelPoSchema,
  CreatePoSchema,
  CreatePrSchema,
  DispositionReceiptSchema,
  QcReceiptSchema,
  overReceiptAllowance,
  ReceivePoSchema,
  remainingToReceive,
  UpsertOverReceiptPolicySchema,
  resolveLineQuantity,
  type AuditEntry,
  type OverReceiptPolicy,
  type ResolvedLineQuantity,
  type PoLine,
  type PurchaseOrder,
  type PurchaseRequisition,
  type Receipt,
} from "@factorymesh/contracts";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { buildEnvelope, insertOutbox } from "../events/outbox";

/** Injection token for the service's pg Pool (created from DATABASE_URL). */
export const PG_POOL = "PG_POOL";

/** Injection token for the Inventory QC-hold client (stubbed in tests). */
export const INVENTORY_CLIENT = "INVENTORY_CLIENT";

/** Actor of a transition: the authenticated user (guard) + their role. */
export interface Actor {
  userId: string;
  role: string;
}

export interface InventoryQcResult {
  ok: boolean;
  status?: number;
  code?: string;
  message?: string;
}

/**
 * One synchronous Inventory QC-hold call (ADR-004 sync path).
 * The request shapes are W3's fixed shapes from packages/contracts
 * (inventory.ts): QcHoldRequest / QcReleaseRequest / QcDisposeRequest —
 * one receipt line per call, receiptLineId as the idempotency key.
 */
export interface InventoryQcCall {
  op: "qc-hold" | "qc-release" | "qc-dispose";
  receiptLineId: string;
  itemId?: string;
  warehouseId?: string;
  qty: number;
  disposition?: "return" | "scrap";
  correlationId: string;
}

export type InventoryClient = (
  tenantId: string,
  call: InventoryQcCall,
  bearerToken: string,
) => Promise<InventoryQcResult>;

/**
 * Details recorded on a `unit_conversion.recorded` audit row (GOAL-005):
 * the explicit box-of-10 conversion applied to one document line.
 */
export interface UnitConversionDetails {
  itemId: string;
  uom: "box-of-10";
  conversionFactor: 10;
  uomQty: number;
  baseQty: number;
}

/**
 * Details recorded on a `purchasing.receipt.over_received` audit row
 * (GOAL-006): one per over-received receipt line, quantities in base
 * units. qtyReceived is the quantity on this receipt line;
 * qtyReceivedBefore is the PO line's received total before it.
 */
export interface OverReceiptDetails {
  itemId: string;
  poId: string;
  poLineId: string;
  qtyOrdered: number;
  qtyReceivedBefore: number;
  qtyReceived: number;
  qtyOverReceived: number;
  tolerancePercent: number;
  maxOverQty: number | null;
  allowedOverQty: number;
  policyVersion: number;
  reason: string;
}

/**
 * Details recorded on a `purchasing.over_receipt_policy.updated`
 * audit row (GOAL-006).
 */
export interface PolicyDetails {
  tolerancePercent: number;
  maxOverQty: number | null;
  version: number;
}

/**
 * Audit entry as listed by Purchasing: the shared AuditEntry shape plus
 * structured `details`, present only on rows that recorded them
 * (unit conversions, over-receipts, policy changes); omitted otherwise.
 */
export interface PurchasingAuditEntry extends Omit<AuditEntry, "details"> {
  details?: UnitConversionDetails | OverReceiptDetails | PolicyDetails;
}

const INVENTORY_URL = (): string => process.env.INVENTORY_URL ?? "http://localhost:3002";

const QC_PATH: Record<InventoryQcCall["op"], string> = {
  "qc-hold": "stock/qc-hold",
  "qc-release": "stock/qc-release",
  "qc-dispose": "stock/qc-dispose",
};

/**
 * Default client: POST /api/v1/tenants/:tenantId/stock/<op> (the
 * tenant-scoped prefix every Inventory route uses), Bearer token
 * forwarded from the caller, exactly W3's request body shape.
 */
export async function defaultInventoryClient(
  tenantId: string,
  call: InventoryQcCall,
  bearerToken: string,
): Promise<InventoryQcResult> {
  const body: Record<string, unknown> = {
    receiptLineId: call.receiptLineId,
    qty: call.qty,
    correlationId: call.correlationId,
  };
  if (call.op === "qc-hold") {
    body["itemId"] = call.itemId;
    body["warehouseId"] = call.warehouseId;
  }
  if (call.op === "qc-dispose") {
    body["disposition"] = call.disposition;
  }
  let res: Response;
  try {
    res = await fetch(`${INVENTORY_URL()}/api/v1/tenants/${tenantId}/${QC_PATH[call.op]}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    return { ok: false, message: "inventory unreachable" };
  }
  if (res.ok) return { ok: true, status: res.status };
  const parsed = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return {
    ok: false,
    status: res.status,
    code: typeof parsed["code"] === "string" ? parsed["code"] : undefined,
    message: typeof parsed["message"] === "string" ? parsed["message"] : undefined,
  };
}

type Row = QueryResultRow;

const toIso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : String(v));
const toNum = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));

function httpError(code: string, message: string, status: HttpStatus): HttpException {
  return new HttpException({ code, message }, status);
}

function notFound(what: string): HttpException {
  return httpError("NOT_FOUND", `${what} not found`, HttpStatus.NOT_FOUND);
}

function validationFailed(message: string): HttpException {
  return httpError("VALIDATION_FAILED", message, HttpStatus.BAD_REQUEST);
}

function stateInvalid(code: string, message: string): HttpException {
  return httpError(code, message, HttpStatus.BAD_REQUEST);
}

function randomCode(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

function optString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Attach the recorded box-of-10 conversion to a mapped line. The four
 * fields appear only when the stored uom is non-null; base-unit lines
 * (including every pre-GOAL-005 document) carry none of them.
 */
function withConversion<
  T extends {
    uom?: "box-of-10";
    conversionFactor?: 10;
    uomQty?: number;
    baseQty?: number;
  },
>(line: T, row: Row): T {
  if (row["uom"] != null) {
    line.uom = row["uom"] as "box-of-10";
    line.conversionFactor = toNum(row["conversion_factor"]) as 10;
    line.uomQty = toNum(row["uom_qty"]);
    line.baseQty = toNum(row["base_qty"]);
  }
  return line;
}

function mapPrLine(row: Row): PurchaseRequisition["lines"][number] {
  const line: PurchaseRequisition["lines"][number] = {
    id: row["id"] as string,
    prId: row["pr_id"] as string,
    itemId: row["item_id"] as string,
    qty: toNum(row["qty"]),
    unitPrice: toNum(row["unit_price"]),
    lineTotal: toNum(row["line_total"]),
  };
  const itemCode = optString(row["item_code"]);
  if (itemCode) line.itemCode = itemCode;
  return withConversion(line, row);
}

function mapPr(row: Row, lines: Row[]): PurchaseRequisition {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    supplierId: row["supplier_id"] as string,
    code: row["code"] as string,
    status: row["status"] as PurchaseRequisition["status"],
    requestedBy: row["requested_by"] as string,
    approvedBy: (row["approved_by"] as string | null) ?? null,
    totalAmount: toNum(row["total_amount"]),
    createdAt: toIso(row["created_at"] as Date),
    updatedAt: toIso(row["updated_at"] as Date),
    lines: lines.map(mapPrLine),
  };
}

function mapPoLine(row: Row): PoLine {
  const line: PoLine = {
    id: row["id"] as string,
    poId: row["po_id"] as string,
    prLineId: (row["pr_line_id"] as string | null) ?? null,
    itemId: row["item_id"] as string,
    qtyOrdered: toNum(row["qty_ordered"]),
    qtyReceived: toNum(row["qty_received"]),
    qtyQcPassed: toNum(row["qty_qc_passed"]),
    qtyQcFailed: toNum(row["qty_qc_failed"]),
    qtyCancelled: toNum(row["qty_cancelled"]),
    unitPrice: toNum(row["unit_price"]),
    lineTotal: toNum(row["line_total"]),
  };
  const itemCode = optString(row["item_code"]);
  if (itemCode) line.itemCode = itemCode;
  return withConversion(line, row);
}

function mapPo(row: Row, lines: Row[]): PurchaseOrder {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    prId: row["pr_id"] as string,
    supplierId: row["supplier_id"] as string,
    code: row["code"] as string,
    status: row["status"] as PurchaseOrder["status"],
    totalAmount: toNum(row["total_amount"]),
    createdAt: toIso(row["created_at"] as Date),
    updatedAt: toIso(row["updated_at"] as Date),
    lines: lines.map(mapPoLine),
  };
}

function mapReceiptLine(row: Row): Receipt["lines"][number] {
  const line: Receipt["lines"][number] = {
    id: row["id"] as string,
    receiptId: row["receipt_id"] as string,
    poLineId: row["po_line_id"] as string,
    itemId: row["item_id"] as string,
    warehouseId: row["warehouse_id"] as string,
    qtyReceived: toNum(row["qty_received"]),
    qtyQcPassed: toNum(row["qty_qc_passed"]),
    qtyQcFailed: toNum(row["qty_qc_failed"]),
    qtyDisposed: toNum(row["qty_disposed"]),
    qcResult: row["qc_result"] as Receipt["lines"][number]["qcResult"],
    disposition: (row["disposition"] as Receipt["lines"][number]["disposition"]) ?? null,
    decidedBy: (row["decided_by"] as string | null) ?? null,
    reason: (row["reason"] as string | null) ?? null,
    createdAt: toIso(row["created_at"] as Date),
    updatedAt: toIso(row["updated_at"] as Date),
  };
  // Over-receipt record (GOAL-006): attached only when the line
  // over-received; ordinary and pre-GOAL-006 lines carry none of it.
  if (row["qty_over_received"] != null) {
    line.qtyOrdered = toNum(row["qty_ordered"]);
    line.qtyOverReceived = toNum(row["qty_over_received"]);
    line.overReceiptReason = row["over_receipt_reason"] as string;
    line.tolerancePolicyVersion = toNum(row["tolerance_policy_version"]);
    line.tolerancePercent = toNum(row["tolerance_percent"]);
  }
  return withConversion(line, row);
}

function mapOverReceiptPolicy(row: Row): OverReceiptPolicy {
  return {
    tenantId: row["tenant_id"] as string,
    tolerancePercent: toNum(row["tolerance_percent"]),
    maxOverQty: row["max_over_qty"] == null ? null : toNum(row["max_over_qty"]),
    version: toNum(row["version"]),
    updatedBy: row["updated_by"] as string,
    createdAt: toIso(row["created_at"] as Date),
    updatedAt: toIso(row["updated_at"] as Date),
  };
}

function mapReceipt(row: Row, lines: Row[]): Receipt {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    poId: row["po_id"] as string,
    code: row["code"] as string,
    status: row["status"] as Receipt["status"],
    createdAt: toIso(row["created_at"] as Date),
    updatedAt: toIso(row["updated_at"] as Date),
    lines: lines.map(mapReceiptLine),
  };
}

function mapAudit(row: Row): PurchasingAuditEntry {
  const entry: PurchasingAuditEntry = {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    actorUserId: row["actor_user_id"] as string,
    actorRole: row["actor_role"] as string,
    action: row["action"] as string,
    resourceType: row["resource_type"] as string,
    resourceId: (row["resource_id"] as string | null) ?? null,
    reason: (row["reason"] as string | null) ?? null,
    correlationId: (row["correlation_id"] as string | null) ?? null,
    occurredAt: toIso(row["occurred_at"] as Date),
  };
  const details = row["details"];
  if (details != null) {
    entry.details =
      typeof details === "string"
        ? (JSON.parse(details) as PurchasingAuditEntry["details"])
        : (details as PurchasingAuditEntry["details"]);
  }
  return entry;
}

async function withTx<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Purchasing service: PRs, POs, receipts + incoming QC.
 *
 * Every query filters by the tenant_id from the URL path. State changes
 * go through the PR/PO state machines; illegal transitions are 400
 * PR_STATE_INVALID / PO_STATE_INVALID / RECEIPT_STATE_INVALID.
 * Over-receipt beyond the tenant's tolerance policy (GOAL-006; no
 * policy = zero tolerance, the exact M3 behaviour) is refused with
 * 400 OVER_RECEIPT before any write, so no receipt and no stock is
 * created (R-4). Within tolerance it needs a reason
 * (OVER_RECEIPT_REASON_REQUIRED otherwise) and is recorded on the
 * receipt line + audited per line.
 *
 * Audit: every transition writes an audit_log row IN THE SAME
 * TRANSACTION as the state change (same columns as the platform
 * audit_log; the platform service exposes no ingest endpoint, so the
 * purchasing store is the retrievable audit trail for these
 * transitions). Receipt transitions also write an outbox event in the
 * same transaction (orders outbox pattern).
 *
 * Inventory calls happen INSIDE the transaction (orders shipOrder
 * pattern): if the QC-hold / release / dispose call fails, the whole
 * transition rolls back — no receipt without stock, no stock without
 * a receipt.
 */
@Injectable()
export class PurchasingService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(INVENTORY_CLIENT)
    private readonly inventoryClient: InventoryClient = defaultInventoryClient,
  ) {}

  // -- audit ---------------------------------------------------------------

  private async insertAudit(
    client: PoolClient,
    entry: {
      tenantId: string;
      actor: Actor;
      action: string;
      resourceType: string;
      resourceId: string;
      reason?: string | null;
      correlationId?: string | null;
      details?: UnitConversionDetails | OverReceiptDetails | PolicyDetails | null;
    },
  ): Promise<void> {
    await client.query(
      `INSERT INTO audit_log
         (tenant_id, actor_user_id, actor_role, action, resource_type,
          resource_id, reason, correlation_id, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        entry.tenantId,
        entry.actor.userId,
        entry.actor.role,
        entry.action,
        entry.resourceType,
        entry.resourceId,
        entry.reason ?? null,
        entry.correlationId ?? null,
        entry.details ? JSON.stringify(entry.details) : null,
      ],
    );
  }

  /**
   * Record one box-of-10 conversion in the audit log, in the same
   * transaction as the document that carries it (GOAL-005). No-op for
   * base-unit lines (resolved quantity without a uom).
   */
  private async insertConversionAudit(
    client: PoolClient,
    entry: {
      tenantId: string;
      actor: Actor;
      resourceType: "purchase_requisition" | "purchase_order" | "receipt";
      resourceId: string;
      itemId: string;
      resolved: ResolvedLineQuantity;
      correlationId: string;
    },
  ): Promise<void> {
    const { resolved } = entry;
    if (!resolved.uom || !resolved.conversionFactor || resolved.uomQty === undefined) return;
    await this.insertAudit(client, {
      tenantId: entry.tenantId,
      actor: entry.actor,
      action: "unit_conversion.recorded",
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      correlationId: entry.correlationId,
      details: {
        itemId: entry.itemId,
        uom: resolved.uom,
        conversionFactor: resolved.conversionFactor,
        uomQty: resolved.uomQty,
        baseQty: resolved.baseQty,
      },
    });
  }

  async listAudit(
    tenantId: string,
    resourceId?: string,
    limit = 100,
  ): Promise<PurchasingAuditEntry[]> {
    const { rows } =
      resourceId === undefined
        ? await this.pool.query<Row>(
            `SELECT * FROM audit_log WHERE tenant_id = $1
              ORDER BY occurred_at DESC, id DESC LIMIT $2`,
            [tenantId, limit],
          )
        : await this.pool.query<Row>(
            `SELECT * FROM audit_log WHERE tenant_id = $1 AND resource_id = $2
              ORDER BY occurred_at DESC, id DESC LIMIT $3`,
            [tenantId, resourceId, limit],
          );
    return rows.map(mapAudit);
  }

  // -- over-receipt tolerance policy (GOAL-006) -----------------------------

  private async loadOverReceiptPolicy(
    client: Pool | PoolClient,
    tenantId: string,
  ): Promise<OverReceiptPolicy | null> {
    const { rows } = await client.query<Row>(
      `SELECT * FROM over_receipt_policies WHERE tenant_id = $1`,
      [tenantId],
    );
    const row = rows[0];
    return row ? mapOverReceiptPolicy(row) : null;
  }

  /** The tenant's policy, or 404 NOT_FOUND when none is configured. */
  async getOverReceiptPolicy(tenantId: string): Promise<OverReceiptPolicy> {
    const policy = await this.loadOverReceiptPolicy(this.pool, tenantId);
    if (!policy) throw notFound("over-receipt policy");
    return policy;
  }

  /**
   * Create/replace the tenant's policy (company_admin + approver at
   * the controller). Version starts at 1 and increments on every
   * change; the change is audited in the same transaction.
   */
  async upsertOverReceiptPolicy(
    tenantId: string,
    body: unknown,
    actor: Actor,
  ): Promise<OverReceiptPolicy> {
    const parsed = UpsertOverReceiptPolicySchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid over-receipt policy");
    }
    const maxOverQty = parsed.data.maxOverQty ?? null;
    const correlationId = randomUUID();
    return withTx(this.pool, async (client) => {
      const { rows } = await client.query<Row>(
        `INSERT INTO over_receipt_policies
           (tenant_id, tolerance_percent, max_over_qty, version, updated_by)
         VALUES ($1, $2, $3, 1, $4)
         ON CONFLICT (tenant_id) DO UPDATE SET
           tolerance_percent = EXCLUDED.tolerance_percent,
           max_over_qty = EXCLUDED.max_over_qty,
           version = over_receipt_policies.version + 1,
           updated_by = EXCLUDED.updated_by,
           updated_at = now()
         RETURNING *`,
        [tenantId, parsed.data.tolerancePercent, maxOverQty, actor.userId],
      );
      const row = rows[0];
      if (!row) throw notFound("over-receipt policy");
      const policy = mapOverReceiptPolicy(row);
      await this.insertAudit(client, {
        tenantId,
        actor,
        action: "purchasing.over_receipt_policy.updated",
        resourceType: "over_receipt_policy",
        resourceId: tenantId,
        correlationId,
        details: {
          tolerancePercent: policy.tolerancePercent,
          maxOverQty: policy.maxOverQty,
          version: policy.version,
        },
      });
      return policy;
    });
  }

  // -- purchase requisitions ----------------------------------------------

  async listPrs(tenantId: string): Promise<PurchaseRequisition[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM purchase_requisitions WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    const out: PurchaseRequisition[] = [];
    for (const row of rows) {
      const lines = await this.pool.query<Row>(
        `SELECT * FROM pr_lines WHERE pr_id = $1 ORDER BY position ASC NULLS LAST, id ASC`,
        [row["id"]],
      );
      out.push(mapPr(row, lines.rows));
    }
    return out;
  }

  async createPr(tenantId: string, body: unknown, actor: Actor): Promise<PurchaseRequisition> {
    const parsed = CreatePrSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid PR");
    }
    const input = parsed.data;
    const seen = new Set<string>();
    for (const line of input.lines) {
      if (seen.has(line.itemId)) {
        throw validationFailed(`duplicate itemId ${line.itemId} in PR lines`);
      }
      seen.add(line.itemId);
    }
    const code = randomCode("PR");
    const total = input.lines.reduce((sum, l) => sum + l.qty * l.unitPrice, 0);
    const correlationId = randomUUID();
    return withTx(this.pool, async (client) => {
      const { rows } = await client.query<Row>(
        `INSERT INTO purchase_requisitions (tenant_id, supplier_id, code, requested_by, total_amount)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [tenantId, input.supplierId, code, input.requestedBy, total],
      );
      const row = rows[0];
      if (!row) throw notFound("purchase requisition");
      const lineRows: Row[] = [];
      for (const [index, line] of input.lines.entries()) {
        // Box-of-10 line: qty is boxes and unitPrice is per box, so
        // line_total stays input qty x unitPrice while the stored qty
        // is the base quantity (boxes x 10) with the conversion
        // recorded alongside. Base lines store NULL conversion columns.
        const resolved = resolveLineQuantity({ qty: line.qty, uom: line.uom });
        const inserted = await client.query<Row>(
          `INSERT INTO pr_lines (pr_id, item_id, item_code, position, qty, unit_price, line_total,
                                 uom, conversion_factor, uom_qty, base_qty)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
          [
            row["id"],
            line.itemId,
            line.itemCode ?? null,
            index,
            resolved.baseQty,
            line.unitPrice,
            line.qty * line.unitPrice,
            resolved.uom ?? null,
            resolved.conversionFactor ?? null,
            resolved.uomQty ?? null,
            resolved.uom ? resolved.baseQty : null,
          ],
        );
        if (inserted.rows[0]) lineRows.push(inserted.rows[0]);
        await this.insertConversionAudit(client, {
          tenantId,
          actor,
          resourceType: "purchase_requisition",
          resourceId: String(row["id"]),
          itemId: line.itemId,
          resolved,
          correlationId,
        });
      }
      await this.insertAudit(client, {
        tenantId,
        actor,
        action: "purchasing.pr.created",
        resourceType: "purchase_requisition",
        resourceId: String(row["id"]),
        correlationId,
      });
      return mapPr(row, lineRows);
    });
  }

  async getPr(tenantId: string, prId: string): Promise<PurchaseRequisition> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM purchase_requisitions WHERE tenant_id = $1 AND id = $2`,
      [tenantId, prId],
    );
    const row = rows[0];
    if (!row) throw notFound("purchase requisition");
    const lines = await this.pool.query<Row>(
      `SELECT * FROM pr_lines WHERE pr_id = $1 ORDER BY position ASC NULLS LAST, id ASC`,
      [prId],
    );
    return mapPr(row, lines.rows);
  }

  async approvePr(
    tenantId: string,
    prId: string,
    body: unknown,
    actor: Actor,
  ): Promise<PurchaseRequisition> {
    const parsed = ApprovePrSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid approve request");
    }
    const correlationId = randomUUID();
    return withTx(this.pool, async (client) => {
      const { rows } = await client.query<Row>(
        `SELECT * FROM purchase_requisitions WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, prId],
      );
      const row = rows[0];
      if (!row) throw notFound("purchase requisition");
      if (row["status"] !== "draft") {
        throw stateInvalid(
          "PR_STATE_INVALID",
          `PR is ${String(row["status"])}, only draft can be approved`,
        );
      }
      const updated = await client.query<Row>(
        `UPDATE purchase_requisitions SET status = 'approved', approved_by = $2, updated_at = now()
          WHERE id = $1 RETURNING *`,
        [prId, parsed.data.approvedBy],
      );
      const updatedRow = updated.rows[0];
      if (!updatedRow) throw notFound("purchase requisition");
      const lines = await client.query<Row>(
        `SELECT * FROM pr_lines WHERE pr_id = $1 ORDER BY position ASC NULLS LAST, id ASC`,
        [prId],
      );
      await this.insertAudit(client, {
        tenantId,
        actor,
        action: "purchasing.pr.approved",
        resourceType: "purchase_requisition",
        resourceId: prId,
        reason: `approvedBy=${parsed.data.approvedBy}`,
        correlationId,
      });
      return mapPr(updatedRow, lines.rows);
    });
  }

  // -- purchase orders -----------------------------------------------------

  private async loadPo(
    client: Pool | PoolClient,
    tenantId: string,
    poId: string,
    forUpdate = false,
  ): Promise<{ row: Row; lines: Row[] }> {
    const { rows } = await client.query<Row>(
      `SELECT * FROM purchase_orders WHERE tenant_id = $1 AND id = $2${forUpdate ? " FOR UPDATE" : ""}`,
      [tenantId, poId],
    );
    const row = rows[0];
    if (!row) throw notFound("purchase order");
    const lines = await client.query<Row>(
      `SELECT * FROM po_lines WHERE po_id = $1 ORDER BY position ASC NULLS LAST, id ASC`,
      [poId],
    );
    return { row, lines: lines.rows };
  }

  async listPos(tenantId: string): Promise<PurchaseOrder[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM purchase_orders WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    const out: PurchaseOrder[] = [];
    for (const row of rows) {
      const lines = await this.pool.query<Row>(
        `SELECT * FROM po_lines WHERE po_id = $1 ORDER BY position ASC NULLS LAST, id ASC`,
        [row["id"]],
      );
      out.push(mapPo(row, lines.rows));
    }
    return out;
  }

  async createPo(tenantId: string, body: unknown, actor: Actor): Promise<PurchaseOrder> {
    const parsed = CreatePoSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid PO");
    }
    const correlationId = randomUUID();
    return withTx(this.pool, async (client) => {
      const { rows } = await client.query<Row>(
        `SELECT * FROM purchase_requisitions WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, parsed.data.prId],
      );
      const prRow = rows[0];
      if (!prRow) throw notFound("purchase requisition");
      if (prRow["status"] !== "approved") {
        throw stateInvalid(
          "PR_STATE_INVALID",
          `PR is ${String(prRow["status"])}, only approved PRs can become a PO`,
        );
      }
      const prLines = await client.query<Row>(
        `SELECT * FROM pr_lines WHERE pr_id = $1 ORDER BY position ASC NULLS LAST, id ASC`,
        [parsed.data.prId],
      );
      if (prLines.rows.length === 0) {
        throw validationFailed("PR has no lines");
      }
      // Sum the recorded line totals: on a box line qty is the base
      // quantity while unit_price is per box, so qty x unit_price
      // would overstate the total tenfold.
      const total = prLines.rows.reduce((sum, l) => sum + toNum(l["line_total"]), 0);
      const { rows: poRows } = await client.query<Row>(
        `INSERT INTO purchase_orders (tenant_id, pr_id, supplier_id, code, total_amount)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [tenantId, parsed.data.prId, prRow["supplier_id"], randomCode("PO"), total],
      );
      const poRow = poRows[0];
      if (!poRow) throw notFound("purchase order");
      const lineRows: Row[] = [];
      for (const [index, prLine] of prLines.rows.entries()) {
        // qty_ordered is the PR line's base quantity; the recorded
        // box-of-10 conversion (NULLs on base lines) copies across so
        // the PO line states the same explicit conversion.
        const inserted = await client.query<Row>(
          `INSERT INTO po_lines (po_id, pr_line_id, item_id, item_code, position, qty_ordered, unit_price, line_total,
                                 uom, conversion_factor, uom_qty, base_qty)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
          [
            poRow["id"],
            prLine["id"],
            prLine["item_id"],
            prLine["item_code"] ?? null,
            index,
            prLine["qty"],
            prLine["unit_price"],
            prLine["line_total"],
            prLine["uom"] ?? null,
            prLine["conversion_factor"] ?? null,
            prLine["uom_qty"] ?? null,
            prLine["base_qty"] ?? null,
          ],
        );
        if (inserted.rows[0]) lineRows.push(inserted.rows[0]);
        if (prLine["uom"] != null) {
          await this.insertConversionAudit(client, {
            tenantId,
            actor,
            resourceType: "purchase_order",
            resourceId: String(poRow["id"]),
            itemId: String(prLine["item_id"]),
            resolved: {
              baseQty: toNum(prLine["base_qty"]),
              uom: prLine["uom"] as "box-of-10",
              conversionFactor: toNum(prLine["conversion_factor"]) as 10,
              uomQty: toNum(prLine["uom_qty"]),
            },
            correlationId,
          });
        }
      }
      await client.query(
        `UPDATE purchase_requisitions SET status = 'converted', updated_at = now()
          WHERE id = $1`,
        [parsed.data.prId],
      );
      await this.insertAudit(client, {
        tenantId,
        actor,
        action: "purchasing.po.created",
        resourceType: "purchase_order",
        resourceId: String(poRow["id"]),
        reason: `prId=${parsed.data.prId}`,
        correlationId,
      });
      await this.insertAudit(client, {
        tenantId,
        actor,
        action: "purchasing.pr.converted",
        resourceType: "purchase_requisition",
        resourceId: parsed.data.prId,
        reason: `poId=${String(poRow["id"])}`,
        correlationId,
      });
      return mapPo(poRow, lineRows);
    });
  }

  async getPo(tenantId: string, poId: string): Promise<PurchaseOrder> {
    const { row, lines } = await this.loadPo(this.pool, tenantId, poId);
    return mapPo(row, lines);
  }

  /**
   * Receive goods against a PO: validates over-receipt BEFORE any write
   * (400 OVER_RECEIPT / OVER_RECEIPT_REASON_REQUIRED, no receipt, no
   * stock), then creates the receipt, bumps qty_received, and lands
   * every line — the full quantity, over-received portion included —
   * in Inventory QC-hold (synchronous REST, inside the transaction —
   * an Inventory failure rolls the whole receipt back).
   *
   * Over-receipt (GOAL-006): a line over-receives by the portion of
   * this receipt beyond remaining ordered-cancelled (base units after
   * box-of-10 conversion). It is accepted only within the tenant
   * policy's allowance on the CUMULATIVE overage and with an
   * overReceiptReason; no policy = zero tolerance (exact M3 refusal).
   * A fully_received PO may still receive under a policy (same
   * checks); without a policy it stays PO_STATE_INVALID as in M3.
   */
  async receivePo(
    tenantId: string,
    poId: string,
    body: unknown,
    actor: Actor,
    bearerToken: string,
  ): Promise<Receipt> {
    // A blank reason is "missing" for the OVER_RECEIPT_REASON_REQUIRED
    // check below, not a schema failure: strip it before parsing (the
    // contract keeps min(1) for any reason actually recorded).
    let effectiveBody = body;
    if (
      body !== null &&
      typeof body === "object" &&
      typeof (body as Record<string, unknown>)["overReceiptReason"] === "string" &&
      ((body as Record<string, unknown>)["overReceiptReason"] as string).trim() === ""
    ) {
      const rest = { ...(body as Record<string, unknown>) };
      delete rest["overReceiptReason"];
      effectiveBody = rest;
    }
    const parsed = ReceivePoSchema.safeParse(effectiveBody);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid receipt");
    }
    const overReceiptReason = parsed.data.overReceiptReason?.trim();
    const correlationId = randomUUID();
    return withTx(this.pool, async (client) => {
      const { row, lines } = await this.loadPo(client, tenantId, poId, true);
      const status = String(row["status"]);
      if (status !== "open" && status !== "partially_received" && status !== "fully_received") {
        throw stateInvalid("PO_STATE_INVALID", `PO is ${status}, only open POs can be received`);
      }
      const policy = await this.loadOverReceiptPolicy(client, tenantId);
      if (status === "fully_received" && !policy) {
        throw stateInvalid("PO_STATE_INVALID", `PO is ${status}, only open POs can be received`);
      }
      // Validate every line before writing anything.
      const seenItems = new Set<string>();
      for (const input of parsed.data.lines) {
        if (seenItems.has(input.itemId)) {
          throw validationFailed(`duplicate itemId ${input.itemId} in receipt lines`);
        }
        seenItems.add(input.itemId);
      }
      // A box-of-10 receipt line states boxes; everything downstream
      // (over-receipt check, qty_received, QC-hold) is in base units.
      const matched: {
        poLine: Row;
        qty: number;
        warehouseId: string;
        resolved: ResolvedLineQuantity;
        qtyOrdered: number;
        qtyReceivedBefore: number;
        qtyOverReceived: number;
        allowedOverQty: number;
      }[] = [];
      for (const input of parsed.data.lines) {
        const poLine = lines.find((l) => l["item_id"] === input.itemId);
        if (!poLine) throw notFound(`PO line for item ${input.itemId}`);
        const resolved = resolveLineQuantity({ qty: input.qty, uom: input.uom });
        const qtyOrdered = toNum(poLine["qty_ordered"]);
        const qtyReceivedBefore = toNum(poLine["qty_received"]);
        const qtyCancelled = toNum(poLine["qty_cancelled"]);
        const remaining = remainingToReceive({
          qtyOrdered,
          qtyReceived: qtyReceivedBefore,
          qtyCancelled,
        });
        // Portion of THIS receipt beyond remaining (all of it when
        // the line is already over-received, remaining < 0).
        const qtyOverReceived = Math.min(
          resolved.baseQty,
          Math.max(0, resolved.baseQty - remaining),
        );
        const allowedOverQty = overReceiptAllowance(qtyOrdered, policy);
        const cumulativeOver = qtyReceivedBefore + resolved.baseQty - (qtyOrdered - qtyCancelled);
        if (cumulativeOver > allowedOverQty) {
          throw httpError(
            "OVER_RECEIPT",
            `receive qty ${resolved.baseQty} exceeds remaining ${remaining} for item ${input.itemId} (ordered ${qtyOrdered}, received ${qtyReceivedBefore}, cancelled ${qtyCancelled})`,
            HttpStatus.BAD_REQUEST,
          );
        }
        matched.push({
          poLine,
          qty: resolved.baseQty,
          warehouseId: input.warehouseId,
          resolved,
          qtyOrdered,
          qtyReceivedBefore,
          qtyOverReceived,
          allowedOverQty,
        });
      }
      // Within tolerance but no reason: refuse before any write.
      // (Beyond tolerance already threw OVER_RECEIPT above, and a
      // missing policy means allowance 0, so any overage threw too.)
      if (matched.some((m) => m.qtyOverReceived > 0) && !overReceiptReason) {
        throw httpError(
          "OVER_RECEIPT_REASON_REQUIRED",
          "overReceiptReason is required when a receipt line over-receives",
          HttpStatus.BAD_REQUEST,
        );
      }
      const { rows: receiptRows } = await client.query<Row>(
        `INSERT INTO receipts (tenant_id, po_id, code) VALUES ($1, $2, $3) RETURNING *`,
        [tenantId, poId, randomCode("RC")],
      );
      const receiptRow = receiptRows[0];
      if (!receiptRow) throw notFound("receipt");
      const receiptLineRows: Row[] = [];
      for (const [index, match] of matched.entries()) {
        const { poLine, qty, warehouseId, resolved } = match;
        const overReceived = match.qtyOverReceived > 0;
        const inserted = await client.query<Row>(
          `INSERT INTO receipt_lines (receipt_id, po_line_id, item_id, warehouse_id, position, qty_received,
                                      uom, conversion_factor, uom_qty, base_qty,
                                      qty_ordered, qty_over_received, over_receipt_reason,
                                      tolerance_policy_version, tolerance_percent)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`,
          [
            receiptRow["id"],
            poLine["id"],
            poLine["item_id"],
            warehouseId,
            index,
            qty,
            resolved.uom ?? null,
            resolved.conversionFactor ?? null,
            resolved.uomQty ?? null,
            resolved.uom ? resolved.baseQty : null,
            // Over-receipt record only on over-received lines; NULLs
            // otherwise so ordinary lines stay byte-identical.
            overReceived ? match.qtyOrdered : null,
            overReceived ? match.qtyOverReceived : null,
            overReceived ? overReceiptReason : null,
            overReceived ? policy?.version : null,
            overReceived ? policy?.tolerancePercent : null,
          ],
        );
        if (inserted.rows[0]) receiptLineRows.push(inserted.rows[0]);
        await this.insertConversionAudit(client, {
          tenantId,
          actor,
          resourceType: "receipt",
          resourceId: String(receiptRow["id"]),
          itemId: String(poLine["item_id"]),
          resolved,
          correlationId,
        });
        if (overReceived && policy && overReceiptReason) {
          await this.insertAudit(client, {
            tenantId,
            actor,
            action: "purchasing.receipt.over_received",
            resourceType: "receipt",
            resourceId: String(receiptRow["id"]),
            reason: overReceiptReason,
            correlationId,
            details: {
              itemId: String(poLine["item_id"]),
              poId,
              poLineId: String(poLine["id"]),
              qtyOrdered: match.qtyOrdered,
              qtyReceivedBefore: match.qtyReceivedBefore,
              qtyReceived: qty,
              qtyOverReceived: match.qtyOverReceived,
              tolerancePercent: policy.tolerancePercent,
              maxOverQty: policy.maxOverQty,
              allowedOverQty: match.allowedOverQty,
              policyVersion: policy.version,
              reason: overReceiptReason,
            },
          });
        }
      }
      // Land each line in Inventory QC-hold before committing.
      for (const receiptLine of receiptLineRows) {
        const held = await this.inventoryClient(
          tenantId,
          {
            op: "qc-hold",
            receiptLineId: String(receiptLine["id"]),
            itemId: String(receiptLine["item_id"]),
            warehouseId: String(receiptLine["warehouse_id"]),
            qty: toNum(receiptLine["qty_received"]),
            correlationId,
          },
          bearerToken,
        );
        if (!held.ok) {
          throw httpError(
            "INVENTORY_UNAVAILABLE",
            held.message ?? "inventory refused the QC-hold",
            HttpStatus.BAD_GATEWAY,
          );
        }
      }
      // Bump received quantities and recompute the PO status.
      let fullyReceived = true;
      for (const { poLine, qty } of matched) {
        const next = toNum(poLine["qty_received"]) + qty;
        await client.query(`UPDATE po_lines SET qty_received = $2 WHERE id = $1 RETURNING *`, [
          poLine["id"],
          next,
        ]);
        const remainingAfter = toNum(poLine["qty_ordered"]) - next - toNum(poLine["qty_cancelled"]);
        if (remainingAfter > 0) fullyReceived = false;
        poLine["qty_received"] = next;
      }
      // Lines not in this receipt may still have remaining quantity.
      for (const line of lines) {
        if (matched.some((m) => m.poLine["id"] === line["id"])) continue;
        if (
          remainingToReceive({
            qtyOrdered: toNum(line["qty_ordered"]),
            qtyReceived: toNum(line["qty_received"]),
            qtyCancelled: toNum(line["qty_cancelled"]),
          }) > 0
        ) {
          fullyReceived = false;
        }
      }
      const nextStatus = fullyReceived ? "fully_received" : "partially_received";
      const updatedPo = await client.query<Row>(
        `UPDATE purchase_orders SET status = $2, updated_at = now() WHERE id = $1 RETURNING *`,
        [poId, nextStatus],
      );
      if (!updatedPo.rows[0]) throw notFound("purchase order");
      const event = buildEnvelope(
        "purchasing.receipt.created",
        tenantId,
        String(receiptRow["id"]),
        {
          tenantId,
          poId,
          receiptId: String(receiptRow["id"]),
          correlationId,
          lines: receiptLineRows.map((l) => ({
            receiptLineId: String(l["id"]),
            itemId: String(l["item_id"]),
            warehouseId: String(l["warehouse_id"]),
            qty: toNum(l["qty_received"]),
          })),
        },
      );
      await insertOutbox(client, event, "receipt");
      await this.insertAudit(client, {
        tenantId,
        actor,
        action: "purchasing.receipt.created",
        resourceType: "receipt",
        resourceId: String(receiptRow["id"]),
        reason: `poId=${poId}`,
        correlationId,
      });
      return mapReceipt(receiptRow, receiptLineRows);
    });
  }

  /**
   * Cancel unreceived quantity only. Received / inspected / stocked
   * history is never touched: receipts, receipt lines and their QC
   * outcomes stay exactly as they are (R-5). Cancel quantities are
   * base units (the contract has no uom on a cancel line), matching
   * qty_ordered / qty_received even on box-of-10 PO lines.
   */
  async cancelPo(
    tenantId: string,
    poId: string,
    body: unknown,
    actor: Actor,
  ): Promise<PurchaseOrder> {
    const parsed = CancelPoSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid cancel request");
    }
    const correlationId = randomUUID();
    return withTx(this.pool, async (client) => {
      const { row, lines } = await this.loadPo(client, tenantId, poId, true);
      const status = String(row["status"]);
      if (status !== "open" && status !== "partially_received") {
        throw stateInvalid("PO_STATE_INVALID", `PO is ${status}, only open POs can be cancelled`);
      }
      // Validate every line before writing anything.
      const seenItems = new Set<string>();
      for (const input of parsed.data.lines) {
        if (seenItems.has(input.itemId)) {
          throw validationFailed(`duplicate itemId ${input.itemId} in cancel lines`);
        }
        seenItems.add(input.itemId);
      }
      const matched: { poLine: Row; qty: number }[] = [];
      for (const input of parsed.data.lines) {
        const poLine = lines.find((l) => l["item_id"] === input.itemId);
        if (!poLine) throw notFound(`PO line for item ${input.itemId}`);
        const remaining = remainingToReceive({
          qtyOrdered: toNum(poLine["qty_ordered"]),
          qtyReceived: toNum(poLine["qty_received"]),
          qtyCancelled: toNum(poLine["qty_cancelled"]),
        });
        if (input.qty > remaining) {
          throw validationFailed(
            `cancel qty ${input.qty} exceeds unreceived ${remaining} for item ${input.itemId}`,
          );
        }
        matched.push({ poLine, qty: input.qty });
      }
      const updatedLines: Row[] = [];
      for (const line of lines) {
        const hit = matched.find((m) => m.poLine["id"] === line["id"]);
        if (!hit) {
          updatedLines.push(line);
          continue;
        }
        const next = toNum(line["qty_cancelled"]) + hit.qty;
        const updated = await client.query<Row>(
          `UPDATE po_lines SET qty_cancelled = $2 WHERE id = $1 RETURNING *`,
          [line["id"], next],
        );
        updatedLines.push(updated.rows[0] ?? { ...line, qty_cancelled: next });
      }
      const anyRemaining = updatedLines.some(
        (l) =>
          remainingToReceive({
            qtyOrdered: toNum(l["qty_ordered"]),
            qtyReceived: toNum(l["qty_received"]),
            qtyCancelled: toNum(l["qty_cancelled"]),
          }) > 0,
      );
      const nextStatus = anyRemaining ? status : "cancelled";
      const updatedPo = await client.query<Row>(
        `UPDATE purchase_orders SET status = $2, updated_at = now() WHERE id = $1 RETURNING *`,
        [poId, nextStatus],
      );
      if (!updatedPo.rows[0]) throw notFound("purchase order");
      await this.insertAudit(client, {
        tenantId,
        actor,
        action: "purchasing.po.cancelled",
        resourceType: "purchase_order",
        resourceId: poId,
        reason: matched.map((m) => `${String(m.poLine["item_id"])}:${m.qty}`).join(","),
        correlationId,
      });
      return mapPo(updatedPo.rows[0], updatedLines);
    });
  }

  // -- receipts + incoming QC ----------------------------------------------

  private async loadReceipt(
    client: Pool | PoolClient,
    tenantId: string,
    receiptId: string,
    forUpdate = false,
  ): Promise<{ row: Row; lines: Row[] }> {
    const { rows } = await client.query<Row>(
      `SELECT * FROM receipts WHERE tenant_id = $1 AND id = $2${forUpdate ? " FOR UPDATE" : ""}`,
      [tenantId, receiptId],
    );
    const row = rows[0];
    if (!row) throw notFound("receipt");
    const lines = await client.query<Row>(
      `SELECT * FROM receipt_lines WHERE receipt_id = $1 ORDER BY position ASC NULLS LAST, id ASC`,
      [receiptId],
    );
    return { row, lines: lines.rows };
  }

  async listReceipts(tenantId: string, poId?: string): Promise<Receipt[]> {
    const { rows } =
      poId === undefined
        ? await this.pool.query<Row>(
            `SELECT * FROM receipts WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
            [tenantId],
          )
        : await this.pool.query<Row>(
            `SELECT * FROM receipts WHERE tenant_id = $1 AND po_id = $2 ORDER BY created_at ASC, id ASC`,
            [tenantId, poId],
          );
    const out: Receipt[] = [];
    for (const row of rows) {
      const lines = await this.pool.query<Row>(
        `SELECT * FROM receipt_lines WHERE receipt_id = $1 ORDER BY position ASC NULLS LAST, id ASC`,
        [row["id"]],
      );
      out.push(mapReceipt(row, lines.rows));
    }
    return out;
  }

  async getReceipt(tenantId: string, receiptId: string): Promise<Receipt> {
    const { row, lines } = await this.loadReceipt(this.pool, tenantId, receiptId);
    return mapReceipt(row, lines);
  }

  /**
   * Apply a QC outcome to receipt lines (called by Manufacturing's QC
   * endpoints). One decision per receipt line, covering its whole
   * received quantity. A pass releases the line from QC-hold into
   * usable stock (Inventory qc-release, inside the transaction); a
   * fail leaves the line in hold pending disposition. Re-applying the
   * same outcome to an already-decided line is a no-op (idempotent
   * replay); a different outcome on a decided line is 400.
   */
  async qcReceipt(
    tenantId: string,
    receiptId: string,
    body: unknown,
    actor: Actor,
    bearerToken: string,
  ): Promise<Receipt> {
    const parsed = QcReceiptSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid QC request");
    }
    const correlationId = randomUUID();
    return withTx(this.pool, async (client) => {
      const { row, lines } = await this.loadReceipt(client, tenantId, receiptId, true);
      const status = String(row["status"]);
      if (status !== "pending_qc" && status !== "partially_inspected" && status !== "inspected") {
        throw stateInvalid(
          "RECEIPT_STATE_INVALID",
          `receipt is ${status}, only pending QC receipts can be inspected`,
        );
      }
      const decidedBy = parsed.data.decidedBy;
      // Pure replay on a fully inspected receipt: every named line is
      // already decided with the same outcome — return the current
      // state without a second release, event or audit row.
      if (status === "inspected") {
        for (const input of parsed.data.lines) {
          const line = lines.find((l) => l["id"] === input.receiptLineId);
          if (!line) throw notFound(`receipt line ${input.receiptLineId}`);
          if (String(line["qc_result"]) !== input.result) {
            throw stateInvalid(
              "RECEIPT_STATE_INVALID",
              `receipt line ${input.receiptLineId} already decided ${String(line["qc_result"])}`,
            );
          }
        }
        return mapReceipt(row, lines);
      }
      const passed: { line: Row; qty: number }[] = [];
      const failed: { line: Row; qty: number }[] = [];
      const updatedLines: Row[] = [...lines];
      for (const input of parsed.data.lines) {
        const line = lines.find((l) => l["id"] === input.receiptLineId);
        if (!line) throw notFound(`receipt line ${input.receiptLineId}`);
        const current = String(line["qc_result"]);
        if (current !== "pending") {
          if (current !== input.result) {
            throw stateInvalid(
              "RECEIPT_STATE_INVALID",
              `receipt line ${input.receiptLineId} already decided ${current}`,
            );
          }
          continue; // idempotent replay of the same outcome
        }
        const qty = toNum(line["qty_received"]);
        const updated = await client.query<Row>(
          `UPDATE receipt_lines SET qc_result = $2, qty_qc_passed = $3, qty_qc_failed = $4, decided_by = $5, reason = $6, updated_at = now()
            WHERE id = $1 RETURNING *`,
          [
            line["id"],
            input.result,
            input.result === "pass" ? qty : 0,
            input.result === "fail" ? qty : 0,
            decidedBy,
            input.reason ?? null,
          ],
        );
        const updatedRow = updated.rows[0];
        if (!updatedRow) throw notFound("receipt line");
        updatedLines[updatedLines.indexOf(line)] = updatedRow;
        line["qc_result"] = input.result;
        line["qty_qc_passed"] = input.result === "pass" ? qty : 0;
        line["qty_qc_failed"] = input.result === "fail" ? qty : 0;
        if (input.result === "pass") passed.push({ line: updatedRow, qty });
        else failed.push({ line: updatedRow, qty });
      }
      // Release passed lines from QC-hold into usable stock.
      for (const { line, qty } of passed) {
        const released = await this.inventoryClient(
          tenantId,
          {
            op: "qc-release",
            receiptLineId: String(line["id"]),
            qty,
            correlationId,
          },
          bearerToken,
        );
        if (!released.ok) {
          throw httpError(
            "INVENTORY_UNAVAILABLE",
            released.message ?? "inventory refused the QC release",
            HttpStatus.BAD_GATEWAY,
          );
        }
      }
      // Roll the QC outcome up to the PO lines (only newly decided
      // lines: a replayed outcome must not double-count). Track the
      // running totals locally: the fake pool returns stored rows by
      // reference, so mutating poLine after the UPDATE would count
      // the same quantity twice (real Postgres returns a new row).
      const poId = String(row["po_id"]);
      const { lines: poLines } = await this.loadPo(client, tenantId, poId);
      const qcTotals = new Map<string, { passed: number; failed: number }>();
      for (const l of poLines) {
        qcTotals.set(String(l["id"]), {
          passed: toNum(l["qty_qc_passed"]),
          failed: toNum(l["qty_qc_failed"]),
        });
      }
      for (const { line } of [...passed, ...failed]) {
        const poLine = poLines.find((l) => l["id"] === line["po_line_id"]);
        if (!poLine) continue;
        const totals = qcTotals.get(String(poLine["id"]));
        if (!totals) continue;
        totals.passed += toNum(line["qty_qc_passed"]);
        totals.failed += toNum(line["qty_qc_failed"]);
        await client.query(
          `UPDATE po_lines SET qty_qc_passed = $2, qty_qc_failed = $3 WHERE id = $1 RETURNING *`,
          [poLine["id"], totals.passed, totals.failed],
        );
      }
      const allDecided = updatedLines.every((l) => String(l["qc_result"]) !== "pending");
      const nextStatus = allDecided ? "inspected" : "partially_inspected";
      const updatedReceipt = await client.query<Row>(
        `UPDATE receipts SET status = $2, updated_at = now() WHERE id = $1 RETURNING *`,
        [receiptId, nextStatus],
      );
      if (!updatedReceipt.rows[0]) throw notFound("receipt");
      if (passed.length > 0) {
        const event = buildEnvelope("purchasing.receipt.qc_passed", tenantId, receiptId, {
          tenantId,
          poId,
          receiptId,
          correlationId,
          decidedBy,
          lines: passed.map(({ line, qty }) => ({
            receiptLineId: String(line["id"]),
            itemId: String(line["item_id"]),
            qty,
          })),
        });
        await insertOutbox(client, event, "receipt");
      }
      const passCount = parsed.data.lines.filter((l) => l.result === "pass").length;
      const failCount = parsed.data.lines.length - passCount;
      await this.insertAudit(client, {
        tenantId,
        actor: { userId: decidedBy, role: actor.role },
        action: "purchasing.receipt.qc",
        resourceType: "receipt",
        resourceId: receiptId,
        reason: `decidedBy=${decidedBy} pass=${passCount} fail=${failCount}`,
        correlationId,
      });
      return mapReceipt(updatedReceipt.rows[0], updatedLines);
    });
  }

  /**
   * Apply a return/scrap disposition to failed receipt lines (called
   * by Manufacturing). The line must have failed QC and have no
   * disposition yet. The disposed quantity leaves QC-hold via
   * Inventory qc-dispose (inside the transaction). Re-applying the
   * same disposition is a no-op; a different one is 400.
   */
  async disposeReceipt(
    tenantId: string,
    receiptId: string,
    body: unknown,
    actor: Actor,
    bearerToken: string,
  ): Promise<Receipt> {
    const parsed = DispositionReceiptSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid disposition request");
    }
    const correlationId = randomUUID();
    return withTx(this.pool, async (client) => {
      const { row, lines } = await this.loadReceipt(client, tenantId, receiptId, true);
      const status = String(row["status"]);
      if (status !== "partially_inspected" && status !== "inspected") {
        throw stateInvalid(
          "RECEIPT_STATE_INVALID",
          `receipt is ${status}, only inspected receipts can be dispositioned`,
        );
      }
      const decidedBy = parsed.data.decidedBy;
      // Pure replay: every named line already carries the same
      // disposition — return the current state without a second
      // dispose call, event or audit row.
      const allReplayed = parsed.data.lines.every((input) => {
        const line = lines.find((l) => l["id"] === input.receiptLineId);
        return line !== undefined && line["disposition"] === input.disposition;
      });
      if (allReplayed && parsed.data.lines.length > 0) {
        return mapReceipt(row, lines);
      }
      const disposed: {
        line: Row;
        qty: number;
        disposition: "return" | "scrap";
        reason: string;
      }[] = [];
      const updatedLines: Row[] = [...lines];
      for (const input of parsed.data.lines) {
        const line = lines.find((l) => l["id"] === input.receiptLineId);
        if (!line) throw notFound(`receipt line ${input.receiptLineId}`);
        if (String(line["qc_result"]) !== "fail") {
          throw stateInvalid(
            "RECEIPT_STATE_INVALID",
            `receipt line ${input.receiptLineId} did not fail QC (qc_result=${String(line["qc_result"])})`,
          );
        }
        const current = line["disposition"] as string | null;
        if (current !== null) {
          if (current !== input.disposition) {
            throw stateInvalid(
              "RECEIPT_STATE_INVALID",
              `receipt line ${input.receiptLineId} already dispositioned ${current}`,
            );
          }
          continue; // idempotent replay
        }
        const qty = toNum(line["qty_qc_failed"]);
        const updated = await client.query<Row>(
          `UPDATE receipt_lines SET disposition = $2, qty_disposed = $3, decided_by = $4, reason = $5, updated_at = now()
            WHERE id = $1 RETURNING *`,
          [line["id"], input.disposition, qty, decidedBy, input.reason],
        );
        const updatedRow = updated.rows[0];
        if (!updatedRow) throw notFound("receipt line");
        updatedLines[updatedLines.indexOf(line)] = updatedRow;
        line["disposition"] = input.disposition;
        line["qty_disposed"] = qty;
        disposed.push({
          line: updatedRow,
          qty,
          disposition: input.disposition,
          reason: input.reason,
        });
      }
      for (const { line, qty, disposition } of disposed) {
        const done = await this.inventoryClient(
          tenantId,
          {
            op: "qc-dispose",
            receiptLineId: String(line["id"]),
            qty,
            disposition,
            correlationId,
          },
          bearerToken,
        );
        if (!done.ok) {
          throw httpError(
            "INVENTORY_UNAVAILABLE",
            done.message ?? "inventory refused the QC dispose",
            HttpStatus.BAD_GATEWAY,
          );
        }
      }
      if (disposed.length > 0) {
        const event = buildEnvelope("purchasing.receipt.disposed", tenantId, receiptId, {
          tenantId,
          poId: String(row["po_id"]),
          receiptId,
          correlationId,
          decidedBy,
          lines: disposed.map((d) => ({
            receiptLineId: String(d.line["id"]),
            itemId: String(d.line["item_id"]),
            qty: d.qty,
            disposition: d.disposition,
            reason: d.reason,
          })),
        });
        await insertOutbox(client, event, "receipt");
      }
      await this.insertAudit(client, {
        tenantId,
        actor: { userId: decidedBy, role: actor.role },
        action: "purchasing.receipt.disposed",
        resourceType: "receipt",
        resourceId: receiptId,
        reason:
          `decidedBy=${decidedBy} ` +
          disposed.map((d) => `${d.disposition}:${d.qty} (${d.reason})`).join(", "),
        correlationId,
      });
      return mapReceipt(row, updatedLines);
    });
  }
}
