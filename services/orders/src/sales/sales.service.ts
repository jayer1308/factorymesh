import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  CreateOrderSchema,
  CreateQuoteSchema,
  FinancePaymentRequestedPayloadSchema,
  InventoryReservationCreatedPayloadSchema,
  InventoryReservationFailedPayloadSchema,
  InventoryReservationReleasedPayloadSchema,
  isLegalOrderTransition,
  remainingToShip,
  resolveLineQuantity,
  ReservationCreatedPayloadSchema,
  SagaCompensatePayloadSchema,
  ShipOrderSchema,
  UpdateOrderSchema,
  type Demand,
  type DemandKind,
  type FinancePaymentPaidPayload,
  type FinancePaymentFailedPayload,
  type InventoryReservationCreatedPayload,
  type InventoryReservationFailedPayload,
  type InventoryReservationReleasedPayload,
  type AuditEntry,
  type OrderRevision,
  type Quote,
  type ResolvedLineQuantity,
  type ReservationCreatedPayload,
  type SalesOrder,
} from "@factorymesh/contracts";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { PG_POOL } from "../partners/partners.service";
import { buildEnvelope, insertOutbox } from "../events/outbox";

/** Injection token for the inventory consume client (stubbed in tests). */
export const INVENTORY_CLIENT = "INVENTORY_CLIENT";

export interface InventoryConsumeResult {
  ok: boolean;
  status?: number;
  code?: string;
  message?: string;
}

/** Consume a reservation in Inventory (synchronous REST, ADR-004 sync path). */
export type InventoryClient = (
  tenantId: string,
  reservationId: string,
  qty: number,
  bearerToken: string,
) => Promise<InventoryConsumeResult>;

const INVENTORY_URL = (): string => process.env.INVENTORY_URL ?? "http://localhost:3002";

/** Default client: POST /tenants/:id/reservations/:rid/consume, Bearer forwarded. */
export async function defaultInventoryClient(
  tenantId: string,
  reservationId: string,
  qty: number,
  bearerToken: string,
): Promise<InventoryConsumeResult> {
  let res: Response;
  try {
    res = await fetch(
      `${INVENTORY_URL()}/api/v1/tenants/${tenantId}/reservations/${reservationId}/consume`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bearerToken}`,
        },
        body: JSON.stringify({ qty }),
        signal: AbortSignal.timeout(10000),
      },
    );
  } catch {
    return { ok: false, message: "inventory unreachable" };
  }
  if (res.ok) return { ok: true, status: res.status };
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return {
    ok: false,
    status: res.status,
    code: typeof body["code"] === "string" ? body["code"] : undefined,
    message: typeof body["message"] === "string" ? body["message"] : undefined,
  };
}

/** Actor of a write: the authenticated user (guard) + their role. */
export interface Actor {
  userId: string;
  role: string;
}

const SYSTEM_ACTOR: Actor = { userId: "system", role: "system" };

/** Audit entry as returned by GET /audit: platform shape + details. */
export type SalesAuditEntry = AuditEntry & { details: Record<string, unknown> | null };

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

function stateInvalid(message: string): HttpException {
  return httpError("ORDER_STATE_INVALID", message, HttpStatus.BAD_REQUEST);
}

function randomCode(prefix: string): string {
  return `${prefix}-${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

function optUuid(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function optString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Box-of-10 conversion fields for a stored line row (GOAL-005). Present
 * only when the row's uom is non-null; base-unit and pre-GOAL-005 rows
 * (all four columns NULL) map to no fields at all, so their JSON is
 * unchanged.
 */
function conversionFields(row: Row): {
  uom?: "box-of-10";
  conversionFactor?: 10;
  uomQty?: number;
  baseQty?: number;
} {
  if (row["uom"] !== "box-of-10") return {};
  return {
    uom: "box-of-10",
    conversionFactor: toNum(row["conversion_factor"]) as 10,
    uomQty: toNum(row["uom_qty"]),
    baseQty: toNum(row["base_qty"]),
  };
}

/**
 * Column values for a resolved line quantity, in SQL parameter order
 * (uom, conversion_factor, uom_qty, base_qty). Base-unit lines persist
 * four NULLs; base_qty is recorded only on box lines.
 */
function conversionColumns(resolved: ResolvedLineQuantity): [unknown, unknown, unknown, unknown] {
  if (!resolved.uom) return [null, null, null, null];
  return [resolved.uom, resolved.conversionFactor, resolved.uomQty, resolved.baseQty];
}

function mapQuote(row: Row, lines: Row[]): Quote {
  // Fallback total is the sum of line totals: on a box line qty is the
  // base quantity while unit_price is per box, so qty * unit_price
  // would overstate it.
  const total = lines.reduce((sum, l) => sum + toNum(l["line_total"]), 0);
  const quote: Quote = {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    code: row["code"] as string,
    status: row["status"] as Quote["status"],
    currency: row["currency"] as string,
    totalAmount: toNum(row["total_amount"] ?? total),
    createdAt: toIso(row["created_at"] as Date),
    updatedAt: toIso(row["updated_at"] as Date),
    lines: lines.map((l) => ({
      id: l["id"] as string,
      quoteId: l["quote_id"] as string,
      itemId: l["item_id"] as string,
      qty: toNum(l["qty"]),
      unitPrice: toNum(l["unit_price"]),
      lineTotal: toNum(l["line_total"]),
      ...conversionFields(l),
      ...(optString(l["item_code"]) ? { itemCode: l["item_code"] as string } : {}),
    })),
  };
  const partnerId = optUuid(row["partner_id"]);
  if (partnerId) quote.partnerId = partnerId;
  return quote;
}

function mapOrderLine(row: Row): SalesOrder["lines"][number] {
  const line: SalesOrder["lines"][number] = {
    id: row["id"] as string,
    orderId: row["order_id"] as string,
    itemId: row["item_id"] as string,
    qtyOrdered: toNum(row["qty_ordered"]),
    qtyReserved: toNum(row["qty_reserved"]),
    qtyShipped: toNum(row["qty_shipped"]),
    qtyReturned: toNum(row["qty_returned"]),
    qtyCancelled: toNum(row["qty_cancelled"]),
    unitPrice: toNum(row["unit_price"]),
    lineTotal: toNum(row["line_total"]),
    ...conversionFields(row),
  };
  const itemCode = optString(row["item_code"]);
  if (itemCode) line.itemCode = itemCode;
  const reservationId = optUuid(row["reservation_id"]);
  line.reservationId = reservationId ?? null;
  return line;
}

function mapOrder(row: Row, lines: Row[], sagaStatus: string | null): SalesOrder {
  const order: SalesOrder = {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    code: row["code"] as string,
    status: row["status"] as SalesOrder["status"],
    currency: row["currency"] as string,
    totalAmount: toNum(row["total_amount"]),
    currentRevision: toNum(row["current_revision"]),
    shortage: Boolean(row["shortage"]),
    createdAt: toIso(row["created_at"] as Date),
    updatedAt: toIso(row["updated_at"] as Date),
    lines: lines.map(mapOrderLine),
  };
  const partnerId = optUuid(row["partner_id"]);
  if (partnerId) order.partnerId = partnerId;
  const quoteId = optUuid(row["quote_id"]);
  if (quoteId) order.quoteId = quoteId;
  if (sagaStatus) {
    order.sagaStatus = sagaStatus as SalesOrder["sagaStatus"];
  }
  return order;
}

function mapDemand(row: Row): Demand {
  const demand: Demand = {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    orderId: row["order_id"] as string,
    itemId: row["item_id"] as string,
    qty: toNum(row["qty"]),
    kind: row["kind"] as Demand["kind"],
    status: row["status"] as Demand["status"],
    createdAt: toIso(row["created_at"] as Date),
  };
  const orderLineId = optUuid(row["order_line_id"]);
  if (orderLineId) demand.orderLineId = orderLineId;
  const reason = optString(row["reason"]);
  if (reason) demand.reason = reason;
  return demand;
}

function mapAudit(row: Row): SalesAuditEntry {
  const details = row["details"];
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    actorUserId: row["actor_user_id"] as string,
    actorRole: row["actor_role"] as string,
    action: row["action"] as string,
    resourceType: row["resource_type"] as string,
    resourceId: (row["resource_id"] as string | null) ?? null,
    reason: (row["reason"] as string | null) ?? null,
    correlationId: (row["correlation_id"] as string | null) ?? null,
    details:
      typeof details === "object" && details !== null ? (details as Record<string, unknown>) : null,
    occurredAt: toIso(row["occurred_at"] as Date),
  };
}

function mapRevision(row: Row): OrderRevision {
  const lines = (row["lines"] as unknown[]).map((l) => {
    const rec = l as Record<string, unknown>;
    return {
      id: String(rec["id"]),
      orderId: String(rec["orderId"]),
      itemId: String(rec["itemId"]),
      qtyOrdered: Number(rec["qtyOrdered"]),
      qtyReserved: Number(rec["qtyReserved"]),
      qtyShipped: Number(rec["qtyShipped"]),
      qtyReturned: Number(rec["qtyReturned"]),
      qtyCancelled: Number(rec["qtyCancelled"]),
      unitPrice: Number(rec["unitPrice"]),
      lineTotal: Number(rec["lineTotal"]),
      // Box-of-10 conversion fields ride along in the snapshot JSON;
      // snapshots taken before GOAL-005 simply have none.
      ...(rec["uom"] === "box-of-10"
        ? {
            uom: "box-of-10" as const,
            conversionFactor: Number(rec["conversionFactor"]) as 10,
            uomQty: Number(rec["uomQty"]),
            baseQty: Number(rec["baseQty"]),
          }
        : {}),
      ...(typeof rec["itemCode"] === "string" ? { itemCode: rec["itemCode"] } : {}),
      ...(typeof rec["reservationId"] === "string" ? { reservationId: rec["reservationId"] } : {}),
    } as SalesOrder["lines"][number];
  });
  return {
    orderId: row["order_id"] as string,
    revision: toNum(row["revision"]),
    lines,
    totalAmount: toNum(row["total_amount"]),
    createdAt: toIso(row["created_at"] as Date),
  };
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
 * Sales service (orders service): quotes, sales orders, revisions,
 * demands, ship (synchronous REST consume against Inventory) and the
 * saga event handlers (called by the BullMQ consumer).
 *
 * Every query filters by the tenant_id from the URL path. State changes
 * go through the order state machine (contracts ORDER_TRANSITIONS);
 * illegal transitions are 400 ORDER_STATE_INVALID.
 */
@Injectable()
export class SalesService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(INVENTORY_CLIENT)
    private readonly inventoryClient: InventoryClient = defaultInventoryClient,
  ) {}

  // -- audit -------------------------------------------------------------

  /**
   * Record a box-of-10 conversion in audit_log, in the SAME transaction
   * as the document write (GOAL-005): every created/revised box line
   * leaves an explicit, retrievable conversion record. Base-unit lines
   * convert nothing and write no row.
   */
  private async insertConversionAudit(
    client: PoolClient,
    entry: {
      tenantId: string;
      actor: Actor;
      resourceType: "quote" | "sales_order";
      resourceId: string;
      itemId: string;
      lineId?: string;
      resolved: ResolvedLineQuantity;
    },
  ): Promise<void> {
    if (!entry.resolved.uom) return;
    const details = {
      itemId: entry.itemId,
      ...(entry.lineId ? { lineId: entry.lineId } : {}),
      uom: entry.resolved.uom,
      conversionFactor: entry.resolved.conversionFactor,
      uomQty: entry.resolved.uomQty,
      baseQty: entry.resolved.baseQty,
    };
    await client.query(
      `INSERT INTO audit_log
         (tenant_id, actor_user_id, actor_role, action, resource_type,
          resource_id, reason, correlation_id, details)
       VALUES ($1, $2, $3, 'unit_conversion.recorded', $4, $5, NULL, NULL, $6)`,
      [
        entry.tenantId,
        entry.actor.userId,
        entry.actor.role,
        entry.resourceType,
        entry.resourceId,
        JSON.stringify(details),
      ],
    );
  }

  async listAudit(tenantId: string, resourceId?: string, limit = 100): Promise<SalesAuditEntry[]> {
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

  // -- quotes ------------------------------------------------------------

  async listQuotes(tenantId: string): Promise<Quote[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM quotes WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    const out: Quote[] = [];
    for (const row of rows) {
      const lines = await this.pool.query<Row>(
        `SELECT * FROM quote_lines WHERE quote_id = $1 ORDER BY position ASC NULLS LAST, id ASC`,
        [row["id"]],
      );
      out.push(mapQuote(row, lines.rows));
    }
    return out;
  }

  async createQuote(tenantId: string, body: unknown, actor: Actor = SYSTEM_ACTOR): Promise<Quote> {
    const parsed = CreateQuoteSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid quote");
    }
    const input = parsed.data;
    const code = input.code ?? randomCode("QT");
    const total = input.lines.reduce((sum, l) => sum + l.qty * l.unitPrice, 0);
    const quote = await withTx(this.pool, async (client) => {
      const { rows } = await client.query<Row>(
        `INSERT INTO quotes (tenant_id, partner_id, code, currency, total_amount)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [tenantId, input.partnerId ?? null, code, input.currency ?? "VND", total],
      );
      const row = rows[0];
      if (!row) throw notFound("quote");
      const lineRows: Row[] = [];
      for (const [index, line] of input.lines.entries()) {
        // qty is stored in base units; unitPrice is per stated unit
        // (per box on a box-of-10 line), so line_total uses input qty.
        const resolved = resolveLineQuantity(line);
        const inserted = await client.query<Row>(
          `INSERT INTO quote_lines
             (quote_id, item_id, item_code, position, qty, unit_price, line_total,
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
            ...conversionColumns(resolved),
          ],
        );
        const lineRow = inserted.rows[0];
        if (lineRow) {
          lineRows.push(lineRow);
          await this.insertConversionAudit(client, {
            tenantId,
            actor,
            resourceType: "quote",
            resourceId: row["id"] as string,
            itemId: line.itemId,
            lineId: lineRow["id"] as string,
            resolved,
          });
        }
      }
      return mapQuote(row, lineRows);
    });
    return quote;
  }

  async getQuote(tenantId: string, quoteId: string): Promise<Quote> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM quotes WHERE tenant_id = $1 AND id = $2`,
      [tenantId, quoteId],
    );
    const row = rows[0];
    if (!row) throw notFound("quote");
    const lines = await this.pool.query<Row>(
      `SELECT * FROM quote_lines WHERE quote_id = $1 ORDER BY position ASC NULLS LAST, id ASC`,
      [quoteId],
    );
    return mapQuote(row, lines.rows);
  }

  async confirmQuote(tenantId: string, quoteId: string): Promise<Quote> {
    return withTx(this.pool, async (client) => {
      const { rows } = await client.query<Row>(
        `SELECT * FROM quotes WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, quoteId],
      );
      const row = rows[0];
      if (!row) throw notFound("quote");
      if (row["status"] !== "draft") {
        throw stateInvalid(`quote is ${String(row["status"])}, only draft can be confirmed`);
      }
      const updated = await client.query<Row>(
        `UPDATE quotes SET status = 'confirmed', updated_at = now()
          WHERE id = $1 RETURNING *`,
        [quoteId],
      );
      const lines = await client.query<Row>(
        `SELECT * FROM quote_lines WHERE quote_id = $1 ORDER BY position ASC NULLS LAST, id ASC`,
        [quoteId],
      );
      const updatedRow = updated.rows[0];
      if (!updatedRow) throw notFound("quote");
      return mapQuote(updatedRow, lines.rows);
    });
  }

  // -- orders ------------------------------------------------------------

  async listOrders(tenantId: string): Promise<SalesOrder[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM sales_orders WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    const out: SalesOrder[] = [];
    for (const row of rows) {
      const lines = await this.pool.query<Row>(
        `SELECT * FROM order_lines WHERE order_id = $1 ORDER BY position ASC, id ASC`,
        [row["id"]],
      );
      const saga = await this.pool.query<Row>(
        `SELECT status FROM saga_instances WHERE order_id = $1 ORDER BY step_started_at DESC, id DESC LIMIT 1`,
        [row["id"]],
      );
      out.push(mapOrder(row, lines.rows, (saga.rows[0]?.["status"] as string) ?? null));
    }
    return out;
  }

  /**
   * Create an order, either directly from explicit lines or from a
   * quote. Explicit lines are resolved through resolveLineQuantity
   * (box-of-10 lines store the base quantity plus the recorded
   * conversion). A body of { quoteId } with no lines derives the order
   * lines from the quote, copying each quote line verbatim — quantity,
   * price, line total and the conversion fields — so a box line on the
   * quote stays a box line on the order, never re-converted.
   */
  async createOrder(
    tenantId: string,
    body: unknown,
    actor: Actor = SYSTEM_ACTOR,
  ): Promise<SalesOrder> {
    const raw = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    const fromQuoteOnly =
      typeof raw["quoteId"] === "string" &&
      (raw["lines"] === undefined || (Array.isArray(raw["lines"]) && raw["lines"].length === 0));
    let quoteId: string | undefined;
    let partnerId: string | undefined;
    let code: string | undefined;
    let currency: string | undefined;
    let explicitLines: {
      itemId: string;
      itemCode?: string;
      qty: number;
      uom?: "box-of-10";
      unitPrice: number;
    }[] = [];
    if (fromQuoteOnly) {
      quoteId = raw["quoteId"] as string;
      partnerId = typeof raw["partnerId"] === "string" ? raw["partnerId"] : undefined;
      code = typeof raw["code"] === "string" ? raw["code"] : undefined;
      currency = typeof raw["currency"] === "string" ? raw["currency"] : undefined;
    } else {
      const parsed = CreateOrderSchema.safeParse(body);
      if (!parsed.success) {
        throw validationFailed(parsed.error.issues[0]?.message ?? "invalid order");
      }
      quoteId = parsed.data.quoteId;
      partnerId = parsed.data.partnerId;
      code = parsed.data.code;
      currency = parsed.data.currency;
      explicitLines = parsed.data.lines;
    }
    const orderCode = code ?? randomCode("SO");
    return withTx(this.pool, async (client) => {
      // Normalize both sources to prepared lines before inserting, so
      // the order total is known up front. qtyOrdered is always the
      // base quantity; lineTotal uses the stated quantity (per box on
      // box lines).
      interface PreparedLine {
        itemId: string;
        itemCode: string | null;
        qtyOrdered: number;
        unitPrice: number;
        lineTotal: number;
        columns: [unknown, unknown, unknown, unknown];
        resolved: ResolvedLineQuantity;
      }
      const prepared: PreparedLine[] = [];
      let quoteRow: Row | undefined;
      if (quoteId) {
        const quote = await client.query<Row>(
          `SELECT * FROM quotes WHERE tenant_id = $1 AND id = $2`,
          [tenantId, quoteId],
        );
        quoteRow = quote.rows[0];
        if (!quoteRow) throw notFound("quote");
      }
      if (fromQuoteOnly && quoteRow) {
        const quoteLines = await client.query<Row>(
          `SELECT * FROM quote_lines WHERE quote_id = $1 ORDER BY position ASC NULLS LAST, id ASC`,
          [quoteId],
        );
        if (quoteLines.rows.length === 0) throw validationFailed("quote has no lines");
        for (const l of quoteLines.rows) {
          const isBox = l["uom"] === "box-of-10";
          prepared.push({
            itemId: l["item_id"] as string,
            itemCode: optString(l["item_code"]) ?? null,
            qtyOrdered: toNum(l["qty"]),
            unitPrice: toNum(l["unit_price"]),
            lineTotal: toNum(l["line_total"]),
            columns: isBox
              ? [l["uom"], l["conversion_factor"], l["uom_qty"], l["base_qty"]]
              : [null, null, null, null],
            resolved: isBox
              ? {
                  baseQty: toNum(l["base_qty"]),
                  uom: "box-of-10",
                  conversionFactor: 10,
                  uomQty: toNum(l["uom_qty"]),
                }
              : { baseQty: toNum(l["qty"]) },
          });
        }
      } else {
        for (const line of explicitLines) {
          const resolved = resolveLineQuantity(line);
          prepared.push({
            itemId: line.itemId,
            itemCode: line.itemCode ?? null,
            qtyOrdered: resolved.baseQty,
            unitPrice: line.unitPrice,
            lineTotal: line.qty * line.unitPrice,
            columns: conversionColumns(resolved),
            resolved,
          });
        }
      }
      const total = prepared.reduce((sum, l) => sum + l.lineTotal, 0);
      const { rows } = await client.query<Row>(
        `INSERT INTO sales_orders (tenant_id, partner_id, quote_id, code, currency, total_amount)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [
          tenantId,
          partnerId ?? (fromQuoteOnly ? (optUuid(quoteRow?.["partner_id"]) ?? null) : null),
          quoteId ?? null,
          orderCode,
          currency ?? (fromQuoteOnly ? String(quoteRow?.["currency"] ?? "VND") : "VND"),
          total,
        ],
      );
      const row = rows[0];
      if (!row) throw notFound("order");
      const lineRows: Row[] = [];
      for (const [index, line] of prepared.entries()) {
        const inserted = await client.query<Row>(
          `INSERT INTO order_lines
             (order_id, item_id, item_code, position, qty_ordered, unit_price, line_total,
              uom, conversion_factor, uom_qty, base_qty)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
          [
            row["id"],
            line.itemId,
            line.itemCode,
            index,
            line.qtyOrdered,
            line.unitPrice,
            line.lineTotal,
            ...line.columns,
          ],
        );
        const lineRow = inserted.rows[0];
        if (lineRow) {
          lineRows.push(lineRow);
          await this.insertConversionAudit(client, {
            tenantId,
            actor,
            resourceType: "sales_order",
            resourceId: row["id"] as string,
            itemId: line.itemId,
            lineId: lineRow["id"] as string,
            resolved: line.resolved,
          });
        }
      }
      // Revision 1 snapshot: the order as created.
      await client.query(
        `INSERT INTO order_revisions (order_id, revision, lines, total_amount)
         VALUES ($1, 1, $2, $3)`,
        [row["id"], JSON.stringify(lineRows.map(mapOrderLine)), total],
      );
      return mapOrder(row, lineRows, null);
    });
  }

  /** Load an order row + its lines + latest saga status (null when locked by caller). */
  private async loadOrder(
    client: Pool | PoolClient,
    tenantId: string,
    orderId: string,
    forUpdate = false,
  ): Promise<{ row: Row; lines: Row[]; sagaStatus: string | null }> {
    const { rows } = await client.query<Row>(
      `SELECT * FROM sales_orders WHERE tenant_id = $1 AND id = $2${forUpdate ? " FOR UPDATE" : ""}`,
      [tenantId, orderId],
    );
    const row = rows[0];
    if (!row) throw notFound("order");
    const lines = await client.query<Row>(
      `SELECT * FROM order_lines WHERE order_id = $1 ORDER BY position ASC, id ASC`,
      [orderId],
    );
    const saga = await client.query<Row>(
      `SELECT status FROM saga_instances WHERE order_id = $1 ORDER BY step_started_at DESC, id DESC LIMIT 1`,
      [orderId],
    );
    return { row, lines: lines.rows, sagaStatus: (saga.rows[0]?.["status"] as string) ?? null };
  }

  async getOrder(tenantId: string, orderId: string): Promise<SalesOrder> {
    const { row, lines, sagaStatus } = await this.loadOrder(this.pool, tenantId, orderId);
    return mapOrder(row, lines, sagaStatus);
  }

  /**
   * Confirm an order: draft -> confirmed, creates the saga row and
   * publishes orders.order.confirmed (outbox, same transaction).
   */
  async confirmOrder(tenantId: string, orderId: string): Promise<SalesOrder> {
    return withTx(this.pool, async (client) => {
      const { row, lines } = await this.loadOrder(client, tenantId, orderId, true);
      if (row["status"] !== "draft") {
        throw stateInvalid(`order is ${String(row["status"])}, only draft can be confirmed`);
      }
      if (lines.length === 0) {
        throw validationFailed("order has no lines");
      }
      const correlationId = randomUUID();
      const updated = await client.query<Row>(
        `UPDATE sales_orders SET status = 'confirmed', updated_at = now()
          WHERE id = $1 RETURNING *`,
        [orderId],
      );
      const updatedRow = updated.rows[0];
      if (!updatedRow) throw notFound("order");
      await client.query(
        `INSERT INTO saga_instances (tenant_id, order_id, correlation_id, status, current_step)
         VALUES ($1, $2, $3, 'in_progress', 'reserve')`,
        [tenantId, orderId, correlationId],
      );
      const total = toNum(updatedRow["total_amount"]);
      const event = buildEnvelope("orders.order.confirmed", tenantId, orderId, {
        tenantId,
        orderId,
        correlationId,
        lines: lines.map((l) => ({
          lineId: l["id"] as string,
          itemId: l["item_id"] as string,
          qty: toNum(l["qty_ordered"]),
          unitPrice: toNum(l["unit_price"]),
        })),
        totalAmount: total,
      });
      await insertOutbox(client, event);
      return mapOrder(updatedRow, lines, "in_progress");
    });
  }

  /**
   * PATCH an order: full line replacement, new revision, recomputed
   * totals / reserved / remaining. Old revisions stay untouched.
   * company_admin only (enforced by the controller's role decorator).
   */
  async reviseOrder(
    tenantId: string,
    orderId: string,
    body: unknown,
    actor: Actor = SYSTEM_ACTOR,
  ): Promise<SalesOrder> {
    const parsed = UpdateOrderSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid revision");
    }
    const input = parsed.data;
    return withTx(this.pool, async (client) => {
      const { row, lines } = await this.loadOrder(client, tenantId, orderId, true);
      const status = String(row["status"]);
      if (status === "closed" || status === "cancelled") {
        throw stateInvalid(`order is ${status}, closed/cancelled orders cannot be revised`);
      }
      const byId = new Map<string, Row>(lines.map((l) => [l["id"] as string, l]));
      const seen = new Set<string>();
      const newLines: Row[] = [];
      let position = 0;
      for (const inputLine of input.lines) {
        // Resolve first: every quantity comparison and stored quantity
        // below is in base units; line_total uses the stated quantity
        // (unitPrice is per box on a box-of-10 line).
        const resolved = resolveLineQuantity(inputLine);
        const lineTotal = inputLine.qty * inputLine.unitPrice;
        if (inputLine.lineId) {
          const existing = byId.get(inputLine.lineId);
          if (!existing) throw notFound("order line");
          seen.add(inputLine.lineId);
          const shipped = toNum(existing["qty_shipped"]);
          const cancelled = toNum(existing["qty_cancelled"]);
          if (resolved.baseQty < shipped + cancelled) {
            throw validationFailed(
              `line ${inputLine.lineId}: qty ${resolved.baseQty} is below shipped+cancelled (${shipped + cancelled})`,
            );
          }
          // Reserved quantity is recomputed from the current revision
          // (M2 R-5): the full remaining quantity is reserved. When the
          // qty grows, the reservation grows with it; when it shrinks,
          // the excess is released. (The inventory hold itself is not
          // re-reserved here — a later ship is still bounded by the
          // inventory reservation; see repair notes.)
          const reserved = resolved.baseQty - shipped - cancelled;
          const updated = await client.query<Row>(
            `UPDATE order_lines
                SET item_id = $1, item_code = $2, position = $3, qty_ordered = $4,
                    qty_reserved = $5, unit_price = $6, line_total = $7,
                    uom = $8, conversion_factor = $9, uom_qty = $10, base_qty = $11
              WHERE id = $12 RETURNING *`,
            [
              inputLine.itemId,
              inputLine.itemCode ?? null,
              position,
              resolved.baseQty,
              reserved,
              inputLine.unitPrice,
              lineTotal,
              ...conversionColumns(resolved),
              inputLine.lineId,
            ],
          );
          if (updated.rows[0]) {
            newLines.push(updated.rows[0]);
            await this.insertConversionAudit(client, {
              tenantId,
              actor,
              resourceType: "sales_order",
              resourceId: orderId,
              itemId: inputLine.itemId,
              lineId: inputLine.lineId,
              resolved,
            });
          }
        } else {
          const inserted = await client.query<Row>(
            `INSERT INTO order_lines
               (order_id, item_id, item_code, position, qty_ordered, unit_price, line_total,
                uom, conversion_factor, uom_qty, base_qty)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
            [
              orderId,
              inputLine.itemId,
              inputLine.itemCode ?? null,
              position,
              resolved.baseQty,
              inputLine.unitPrice,
              lineTotal,
              ...conversionColumns(resolved),
            ],
          );
          if (inserted.rows[0]) {
            newLines.push(inserted.rows[0]);
            await this.insertConversionAudit(client, {
              tenantId,
              actor,
              resourceType: "sales_order",
              resourceId: orderId,
              itemId: inputLine.itemId,
              lineId: inserted.rows[0]["id"] as string,
              resolved,
            });
          }
        }
        position += 1;
      }
      for (const existing of lines) {
        if (seen.has(existing["id"] as string)) continue;
        if (toNum(existing["qty_shipped"]) > 0 || toNum(existing["qty_reserved"]) > 0) {
          throw validationFailed(
            `line ${String(existing["id"])} has shipped/reserved quantity and cannot be removed`,
          );
        }
        await client.query(`DELETE FROM order_lines WHERE id = $1`, [existing["id"]]);
      }
      const total = newLines.reduce((sum, l) => sum + toNum(l["line_total"]), 0);
      const newRevision = toNum(row["current_revision"]) + 1;
      const updated = await client.query<Row>(
        `UPDATE sales_orders
            SET total_amount = $1, current_revision = $2, updated_at = now()
          WHERE id = $3 RETURNING *`,
        [total, newRevision, orderId],
      );
      const updatedRow = updated.rows[0];
      if (!updatedRow) throw notFound("order");
      await client.query(
        `INSERT INTO order_revisions (order_id, revision, lines, total_amount)
         VALUES ($1, $2, $3, $4)`,
        [orderId, newRevision, JSON.stringify(newLines.map(mapOrderLine)), total],
      );
      const saga = await client.query<Row>(
        `SELECT status FROM saga_instances WHERE order_id = $1 ORDER BY step_started_at DESC, id DESC LIMIT 1`,
        [orderId],
      );
      return mapOrder(updatedRow, newLines, (saga.rows[0]?.["status"] as string) ?? null);
    });
  }

  /**
   * Ship one line. Synchronous REST consume against Inventory with the
   * USER's Bearer token forwarded; only after Inventory confirms does
   * the line become shipped. Idempotent on clientMutationId (header
   * X-Idempotency-Key or body field): a retry returns the original
   * result verbatim. A ship past the remaining quantity is 409
   * SHIP_CONFLICT. Inventory unreachable -> 502, order unchanged.
   */
  async shipOrder(
    tenantId: string,
    orderId: string,
    body: unknown,
    bearerToken: string,
    idempotencyKey?: string,
  ): Promise<SalesOrder> {
    const parsed = ShipOrderSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid ship request");
    }
    const input = parsed.data;
    const key = idempotencyKey ?? input.clientMutationId;
    if (!key) {
      throw validationFailed("clientMutationId (X-Idempotency-Key) is required");
    }
    const eventId = `ship:${tenantId}:${orderId}:${key}`;
    return withTx(this.pool, async (client) => {
      // Serialize concurrent retries of the same mutation so Inventory
      // is consumed at most once for it.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [eventId]);
      const replay = await client.query<Row>(`SELECT payload FROM inbox WHERE event_id = $1`, [
        eventId,
      ]);
      if (replay.rows[0]) {
        return replay.rows[0]["payload"] as SalesOrder;
      }
      const { row, lines } = await this.loadOrder(client, tenantId, orderId, true);
      const status = String(row["status"]);
      if (status !== "reserved" && status !== "partially_shipped") {
        throw stateInvalid(`order is ${status}, only reserved orders can ship`);
      }
      const lineRow = lines.find((l) => l["id"] === input.lineId);
      if (!lineRow) throw notFound("order line");
      const remaining = remainingToShip({
        qtyOrdered: toNum(lineRow["qty_ordered"]),
        qtyShipped: toNum(lineRow["qty_shipped"]),
        qtyCancelled: toNum(lineRow["qty_cancelled"]),
      });
      if (input.qty > remaining) {
        throw httpError(
          "SHIP_CONFLICT",
          `ship qty ${input.qty} exceeds remaining ${remaining} for line ${input.lineId}`,
          HttpStatus.CONFLICT,
        );
      }
      const reservationId = optUuid(lineRow["reservation_id"]);
      if (!reservationId) {
        throw httpError(
          "SHIP_CONFLICT",
          `line ${input.lineId} has no reservation to consume`,
          HttpStatus.CONFLICT,
        );
      }
      const consumed = await this.inventoryClient(tenantId, reservationId, input.qty, bearerToken);
      if (!consumed.ok) {
        if (consumed.status === 409 || consumed.code === "RESERVATION_EXPIRED") {
          throw httpError(
            "SHIP_CONFLICT",
            consumed.message ?? "inventory refused the consume",
            HttpStatus.CONFLICT,
          );
        }
        throw httpError(
          "INVENTORY_UNREACHABLE",
          consumed.message ?? "inventory consume failed",
          HttpStatus.BAD_GATEWAY,
        );
      }
      const updatedLine = await client.query<Row>(
        `UPDATE order_lines
            SET qty_shipped = qty_shipped + $1,
                qty_reserved = GREATEST(qty_reserved - $1, 0)
          WHERE id = $2 RETURNING *`,
        [input.qty, input.lineId],
      );
      if (!updatedLine.rows[0]) throw notFound("order line");
      // Recompute the order status from the lines as now stored.
      const fresh = await client.query<Row>(
        `SELECT * FROM order_lines WHERE order_id = $1 ORDER BY position ASC, id ASC`,
        [orderId],
      );
      const allShipped = fresh.rows.every(
        (l) => toNum(l["qty_shipped"]) + toNum(l["qty_cancelled"]) >= toNum(l["qty_ordered"]),
      );
      const newStatus = allShipped ? "shipped" : "partially_shipped";
      const updated = await client.query<Row>(
        `UPDATE sales_orders SET status = $1, updated_at = now() WHERE id = $2 RETURNING *`,
        [newStatus, orderId],
      );
      const updatedRow = updated.rows[0];
      if (!updatedRow) throw notFound("order");
      const saga = await client.query<Row>(
        `SELECT status FROM saga_instances WHERE order_id = $1 ORDER BY step_started_at DESC, id DESC LIMIT 1`,
        [orderId],
      );
      const result = mapOrder(updatedRow, fresh.rows, (saga.rows[0]?.["status"] as string) ?? null);
      await client.query(
        `INSERT INTO inbox (event_id, event_type, payload) VALUES ($1, 'ship', $2)`,
        [eventId, JSON.stringify(result)],
      );
      return result;
    });
  }

  async closeOrder(tenantId: string, orderId: string): Promise<SalesOrder> {
    return this.transitionOrder(tenantId, orderId, "closed");
  }

  async cancelOrder(tenantId: string, orderId: string): Promise<SalesOrder> {
    return this.transitionOrder(tenantId, orderId, "cancelled");
  }

  private async transitionOrder(
    tenantId: string,
    orderId: string,
    target: "closed" | "cancelled",
  ): Promise<SalesOrder> {
    return withTx(this.pool, async (client) => {
      const { row, lines } = await this.loadOrder(client, tenantId, orderId, true);
      const from = row["status"] as SalesOrder["status"];
      if (!isLegalOrderTransition(from, target)) {
        throw stateInvalid(`order is ${from}, cannot move to ${target}`);
      }
      if (target === "cancelled") {
        // Cancelling releases the open quantity of every line and fails
        // any saga still in progress, so no late event can resurrect
        // the order. Held reservations are released via one
        // orders.saga.compensate outbox event (Inventory is its only
        // handler; it releases the hold when it returns) — whether the
        // saga is still in progress or already completed. The lines are
        // reconciled locally here (qty_reserved zeroed), so the order
        // never keeps phantom reserved stock.
        await client.query(
          `UPDATE order_lines
              SET qty_cancelled = qty_ordered - qty_shipped - qty_returned,
                  qty_reserved = 0
            WHERE order_id = $1`,
          [orderId],
        );
        const saga = await client.query<Row>(
          `SELECT * FROM saga_instances
            WHERE order_id = $1 ORDER BY step_started_at ASC LIMIT 1`,
          [orderId],
        );
        const sagaRow = saga.rows[0];
        const correlationId = sagaRow ? String(sagaRow["correlation_id"]) : randomUUID();
        if (sagaRow && sagaRow["status"] === "in_progress") {
          await client.query(
            `UPDATE saga_instances SET status = 'failed', failure_reason = 'order cancelled'
              WHERE id = $1`,
            [sagaRow["id"]],
          );
        }
        const reservationIds: string[] = [];
        for (const line of lines) {
          const reservationId = optUuid(line["reservation_id"]);
          if (!reservationId) continue;
          reservationIds.push(reservationId);
        }
        if (reservationIds.length > 0) {
          const compensate = {
            tenantId,
            orderId,
            correlationId,
            reservationIds,
            reason: "order cancelled",
          };
          const checked = SagaCompensatePayloadSchema.safeParse(compensate);
          if (!checked.success) {
            throw new Error(`cannot build compensate event: ${checked.error.message}`);
          }
          await insertOutbox(
            client,
            buildEnvelope("orders.saga.compensate", tenantId, orderId, checked.data),
          );
        }
      }
      const updated = await client.query<Row>(
        `UPDATE sales_orders SET status = $1, updated_at = now() WHERE id = $2 RETURNING *`,
        [target, orderId],
      );
      const updatedRow = updated.rows[0];
      if (!updatedRow) throw notFound("order");
      const fresh = await client.query<Row>(
        `SELECT * FROM order_lines WHERE order_id = $1 ORDER BY position ASC, id ASC`,
        [orderId],
      );
      const saga = await client.query<Row>(
        `SELECT status FROM saga_instances WHERE order_id = $1 ORDER BY step_started_at DESC, id DESC LIMIT 1`,
        [orderId],
      );
      return mapOrder(updatedRow, fresh.rows, (saga.rows[0]?.["status"] as string) ?? null);
    });
  }

  // -- revisions ---------------------------------------------------------

  async listRevisions(tenantId: string, orderId: string): Promise<OrderRevision[]> {
    const order = await this.pool.query(
      `SELECT id FROM sales_orders WHERE tenant_id = $1 AND id = $2`,
      [tenantId, orderId],
    );
    if ((order.rowCount ?? 0) === 0) throw notFound("order");
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM order_revisions WHERE order_id = $1 ORDER BY revision ASC`,
      [orderId],
    );
    return rows.map(mapRevision);
  }

  async getRevision(tenantId: string, orderId: string, revision: number): Promise<OrderRevision> {
    const order = await this.pool.query(
      `SELECT id FROM sales_orders WHERE tenant_id = $1 AND id = $2`,
      [tenantId, orderId],
    );
    if ((order.rowCount ?? 0) === 0) throw notFound("order");
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM order_revisions WHERE order_id = $1 AND revision = $2`,
      [orderId, revision],
    );
    const row = rows[0];
    if (!row) throw notFound("order revision");
    return mapRevision(row);
  }

  // -- demands -----------------------------------------------------------

  async listDemands(tenantId: string, orderId?: string): Promise<Demand[]> {
    const params: unknown[] = [tenantId];
    let sql = `SELECT * FROM demands WHERE tenant_id = $1`;
    if (orderId) {
      sql += ` AND order_id = $2`;
      params.push(orderId);
    }
    sql += ` ORDER BY created_at ASC, id ASC`;
    const { rows } = await this.pool.query<Row>(sql, params);
    return rows.map(mapDemand);
  }

  // -- saga event handlers (called by the BullMQ consumer) --------------

  /**
   * inventory.reservation.created: attach the reservation(s) to their
   * lines, bump qty_reserved; when every line is reserved, publish
   * finance.payment.requested and move the saga to step `pay`.
   * Two payload shapes are accepted: the canonical one (inventory.ts)
   * carries ALL of the order's reservations in `lines[]` — one event
   * per order — and each entry is attached to its line; the singular
   * shape (saga.ts) carries one reservation and is attached the same
   * way, so a per-line publisher still works. Idempotent: a
   * reservation already attached to a line is a no-op.
   */
  async applyReservationCreated(
    tenantId: string,
    payload: ReservationCreatedPayload | InventoryReservationCreatedPayload,
  ): Promise<void> {
    const canonical = ReservationCreatedPayloadSchema.safeParse(payload);
    let event: ReservationCreatedPayload | InventoryReservationCreatedPayload;
    let entries: { reservationId: string; lineId?: string; itemId: string; qty: number }[];
    if (canonical.success) {
      event = canonical.data;
      entries = canonical.data.lines.map((l) => ({
        reservationId: l.reservationId,
        lineId: l.lineId,
        itemId: l.itemId,
        qty: l.qty,
      }));
    } else {
      const singular = InventoryReservationCreatedPayloadSchema.safeParse(payload);
      if (!singular.success) {
        throw new Error(
          `invalid reservation.created payload: ${canonical.error.message} / ${singular.error.message}`,
        );
      }
      event = singular.data;
      entries = [
        {
          reservationId: singular.data.reservationId,
          lineId: singular.data.lineId,
          itemId: singular.data.itemId,
          qty: singular.data.qty,
        },
      ];
    }
    const correlationId = event.correlationId;
    const orderId = event.orderId;
    await withTx(this.pool, async (client) => {
      const saga = await this.findSagaForUpdate(client, correlationId, orderId);
      if (!saga) throw new Error(`no saga for correlation ${correlationId}`);
      if (saga["status"] !== "in_progress") return;
      const { rows: lines } = await client.query<Row>(
        `SELECT * FROM order_lines WHERE order_id = $1 ORDER BY position ASC, id ASC`,
        [orderId],
      );
      // Attach every entry; remember whether anything actually changed:
      // a full replay (every reservation already attached) must NOT
      // re-publish the payment request below.
      let attached = false;
      for (const entry of entries) {
        const line =
          lines.find((l) => optUuid(l["reservation_id"]) === entry.reservationId) ??
          (entry.lineId ? lines.find((l) => l["id"] === entry.lineId) : undefined) ??
          lines.find((l) => l["item_id"] === entry.itemId && !optUuid(l["reservation_id"]));
        if (!line) {
          throw new Error(`no open line for item ${entry.itemId} on order ${orderId}`);
        }
        if (optUuid(line["reservation_id"]) === entry.reservationId) continue;
        await client.query(
          `UPDATE order_lines
            SET qty_reserved = LEAST(qty_reserved + $1, qty_ordered - qty_shipped - qty_cancelled),
                reservation_id = $2
          WHERE id = $3`,
          [entry.qty, entry.reservationId, line["id"]],
        );
        await client.query(`UPDATE saga_instances SET reservation_id = $1 WHERE id = $2`, [
          entry.reservationId,
          saga["id"],
        ]);
        attached = true;
      }
      if (!attached) return;
      const fresh = await client.query<Row>(
        `SELECT reservation_id FROM order_lines WHERE order_id = $1`,
        [event.orderId],
      );
      const allReserved = fresh.rows.every((l) => optUuid(l["reservation_id"]));
      if (!allReserved) return;
      const order = await client.query<Row>(`SELECT * FROM sales_orders WHERE id = $1`, [
        event.orderId,
      ]);
      const orderRow = order.rows[0];
      if (!orderRow) throw notFound("order");
      const total = toNum(orderRow["total_amount"]);
      if (total <= 0) {
        // Nothing to pay: complete the saga and mark the order reserved
        // without publishing a payment request (amount must be > 0).
        await client.query(
          `UPDATE saga_instances SET status = 'completed', current_step = 'done' WHERE id = $1`,
          [saga["id"]],
        );
        await client.query(
          `UPDATE sales_orders SET status = 'reserved', updated_at = now() WHERE id = $1`,
          [event.orderId],
        );
        return;
      }
      const requested = {
        tenantId,
        orderId: event.orderId,
        amount: total,
        currency: String(orderRow["currency"]),
        correlationId: event.correlationId,
      };
      const checked = FinancePaymentRequestedPayloadSchema.safeParse(requested);
      if (!checked.success) {
        throw new Error(`cannot request payment: ${checked.error.message}`);
      }
      await insertOutbox(
        client,
        buildEnvelope("finance.payment.requested", tenantId, event.orderId, checked.data),
      );
      await client.query(
        `UPDATE saga_instances SET current_step = 'pay', step_started_at = now() WHERE id = $1`,
        [saga["id"]],
      );
    });
  }

  /**
   * inventory.reservation.failed: create one demand per shortfall line
   * (purchase for bought items, production for made items), flag the
   * order shortage, saga -> shortage. Stock is untouched (Inventory
   * never reserved it). Item kind comes from the Inventory item when a
   * lookup is possible; the events consumer has no user token, so the
   * lookup is unavailable there and the demand defaults to purchase
   * with the reason recorded.
   */
  async applyReservationFailed(
    tenantId: string,
    payload: InventoryReservationFailedPayload,
  ): Promise<void> {
    const parsed = InventoryReservationFailedPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(`invalid reservation.failed payload: ${parsed.error.message}`);
    }
    const event = parsed.data;
    await withTx(this.pool, async (client) => {
      const saga = await this.findSagaForUpdate(client, event.correlationId, event.orderId);
      if (!saga) throw new Error(`no saga for correlation ${event.correlationId}`);
      if (saga["status"] !== "in_progress") return;
      const { rows: lines } = await client.query<Row>(
        `SELECT * FROM order_lines WHERE order_id = $1 ORDER BY position ASC, id ASC`,
        [event.orderId],
      );
      for (const short of event.shortfall) {
        const shortfallQty = short.requested - short.available;
        if (shortfallQty <= 0) continue;
        const line = lines.find((l) => l["item_id"] === short.itemId);
        const existing = await client.query(
          `SELECT id FROM demands
            WHERE order_id = $1 AND item_id = $2 AND status = 'open'`,
          [event.orderId, short.itemId],
        );
        if ((existing.rowCount ?? 0) > 0) continue;
        const { kind, reason } = await this.resolveDemandKind();
        await client.query(
          `INSERT INTO demands (tenant_id, order_id, order_line_id, item_id, qty, kind, reason)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            tenantId,
            event.orderId,
            (line?.["id"] as string) ?? null,
            short.itemId,
            shortfallQty,
            kind,
            reason,
          ],
        );
      }
      await client.query(
        `UPDATE saga_instances SET status = 'shortage', failure_reason = $1 WHERE id = $2`,
        [event.reason, saga["id"]],
      );
      await client.query(
        `UPDATE sales_orders SET shortage = true, updated_at = now() WHERE id = $1`,
        [event.orderId],
      );
    });
  }

  /**
   * Resolve a demand kind from the Inventory item. The events consumer
   * has no user Bearer token, so it cannot call Inventory's guarded
   * item endpoint — in that case (and when the item carries no kind)
   * the demand defaults to purchase and the reason is recorded.
   * Subclasses/tests may override this with a token-aware lookup.
   */
  protected async resolveDemandKind(): Promise<{ kind: DemandKind; reason: string }> {
    return {
      kind: "purchase",
      reason: "item kind unavailable to the events consumer (no user token); defaulted to purchase",
    };
  }

  /** finance.payment.paid: saga completed, order confirmed -> reserved. */
  async applyPaymentPaid(tenantId: string, payload: FinancePaymentPaidPayload): Promise<void> {
    await withTx(this.pool, async (client) => {
      const saga = await this.findSagaForUpdate(client, payload.correlationId, payload.orderId);
      if (!saga) throw new Error(`no saga for correlation ${payload.correlationId}`);
      if (saga["status"] !== "in_progress") return;
      await client.query(
        `UPDATE saga_instances
            SET status = 'completed', current_step = 'done', payment_id = $1, updated_at = now()
          WHERE id = $2`,
        [payload.paymentId, saga["id"]],
      );
      await client.query(
        `UPDATE sales_orders SET status = 'reserved', updated_at = now()
          WHERE id = $1 AND status = 'confirmed'`,
        [payload.orderId],
      );
    });
  }

  /** finance.payment.failed: saga failed, order shows waiting/failed. */
  async applyPaymentFailed(tenantId: string, payload: FinancePaymentFailedPayload): Promise<void> {
    await withTx(this.pool, async (client) => {
      const saga = await this.findSagaForUpdate(client, payload.correlationId, payload.orderId);
      if (!saga) throw new Error(`no saga for correlation ${payload.correlationId}`);
      if (saga["status"] !== "in_progress") return;
      await client.query(
        `UPDATE saga_instances SET status = 'failed', failure_reason = $1 WHERE id = $2`,
        [payload.reason, saga["id"]],
      );
    });
  }

  /**
   * inventory.reservation.released: the hold is gone (expiry or
   * compensation) — reconcile the line so reserved never counts stock
   * that is no longer held. No-op when the line has no such reservation.
   */
  async applyReservationReleased(
    tenantId: string,
    payload: InventoryReservationReleasedPayload,
  ): Promise<void> {
    const parsed = InventoryReservationReleasedPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(`invalid reservation.released payload: ${parsed.error.message}`);
    }
    const event = parsed.data;
    await this.pool.query(
      `UPDATE order_lines SET qty_reserved = 0, reservation_id = NULL
        WHERE order_id = $1 AND reservation_id = $2`,
      [event.orderId, event.reservationId],
    );
  }

  private async findSagaForUpdate(
    client: PoolClient,
    correlationId: string,
    orderId: string,
  ): Promise<Row | null> {
    const { rows } = await client.query<Row>(
      `SELECT * FROM saga_instances WHERE correlation_id = $1 FOR UPDATE`,
      [correlationId],
    );
    if (rows[0]) {
      // The correlation id is the saga key, but the event's order must
      // agree with it: a mismatch means a forged or mis-routed event,
      // which must fail (failed set) instead of mutating the wrong order.
      if (String(rows[0]["order_id"]) !== orderId) {
        throw new Error(
          `saga ${correlationId} belongs to order ${String(rows[0]["order_id"])}, not ${orderId}`,
        );
      }
      return rows[0];
    }
    // Fallback: the in-progress saga of the order (older events may
    // predate the correlation id on the saga row).
    const fallback = await client.query<Row>(
      `SELECT * FROM saga_instances
        WHERE order_id = $1 AND status = 'in_progress' ORDER BY step_started_at ASC, id ASC LIMIT 1 FOR UPDATE`,
      [orderId],
    );
    return fallback.rows[0] ?? null;
  }
}
