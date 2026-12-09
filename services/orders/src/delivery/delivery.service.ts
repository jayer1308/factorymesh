import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable, Logger } from "@nestjs/common";
import {
  CreateOrderReturnSchema,
  CreateShipmentSchema,
  FailShipmentSchema,
  RecallBlockRequestSchema,
  RecordProofOfDeliverySchema,
  ReturnQcSchema,
  ShipmentDecisionSchema,
  remainingToShip,
  type OrderReturn,
  type RecallBlockResult,
  type RegisterWarrantyBatch,
  type SerialPlacement,
  type Shipment,
} from "@factorymesh/contracts";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { PG_POOL } from "../partners/partners.service";

/** Injection token for the delivery downstream client (stubbed in tests). */
export const DELIVERY_CLIENT = "DELIVERY_CLIENT";

export interface DownstreamResult {
  ok: boolean;
  status?: number;
  code?: string;
  message?: string;
  /** Warehouse a consume drew from / a serial was produced into. */
  warehouseId?: string;
  /** Item a serial belongs to (Manufacturing serial lookup). */
  itemId?: string;
}

/**
 * Downstream calls delivery makes, always forwarding the caller's
 * Bearer token: Inventory consume / shipment-restore / quarantine and
 * Manufacturing serial validation.
 */
export interface DeliveryClient {
  consume(
    tenantId: string,
    reservationId: string,
    qty: number,
    bearerToken: string,
  ): Promise<DownstreamResult>;
  shipmentRestore(
    tenantId: string,
    reservationId: string,
    qty: number,
    idempotencyKey: string,
    bearerToken: string,
  ): Promise<DownstreamResult>;
  quarantineReceive(
    tenantId: string,
    input: {
      serial: string;
      itemId: string;
      warehouseId: string;
      qty: number;
      idempotencyKey: string;
    },
    bearerToken: string,
  ): Promise<DownstreamResult>;
  quarantineRelease(
    tenantId: string,
    input: {
      serial: string;
      itemId: string;
      warehouseId: string;
      qty: number;
      idempotencyKey: string;
    },
    bearerToken: string,
  ): Promise<DownstreamResult>;
  quarantineDispose(
    tenantId: string,
    input: {
      serial: string;
      itemId: string;
      warehouseId: string;
      qty: number;
      disposition: "scrap" | "repair";
      idempotencyKey: string;
    },
    bearerToken: string,
  ): Promise<DownstreamResult>;
  getSerial(tenantId: string, serial: string, bearerToken: string): Promise<DownstreamResult>;
  /**
   * Register warranties for a delivered shipment's serials (M7 R-3).
   * Optional so older stubs keep working; the default client posts to
   * Manufacturing POST /warranty/register-batch.
   */
  registerWarrantyBatch?(
    tenantId: string,
    input: RegisterWarrantyBatch,
    bearerToken: string,
  ): Promise<DownstreamResult>;
  /**
   * Report the audited QC disposition of a returned recalled serial
   * to Manufacturing (M7 R-4), which marks it disposed in the recall
   * case synchronously. Required: a missing callback is exactly the
   * stale-case bug this prevents.
   */
  markRecallSerialDisposed(
    tenantId: string,
    input: {
      serial: string;
      returnId: string;
      disposition: "scrap" | "repair";
      reason?: string;
    },
    bearerToken: string,
  ): Promise<DownstreamResult>;
}

export type { RecallBlockResult, SerialPlacement };

const INVENTORY_URL = (): string => process.env.INVENTORY_URL ?? "http://localhost:3002";
const MANUFACTURING_URL = (): string => process.env.MANUFACTURING_URL ?? "http://localhost:3003";

async function callDownstream(
  url: string,
  init: { method: string; bearerToken: string; body?: unknown },
): Promise<DownstreamResult> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${init.bearerToken}`,
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    return { ok: false, message: "downstream unreachable" };
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return {
    ok: res.ok,
    status: res.status,
    code: typeof body["code"] === "string" ? body["code"] : undefined,
    message: typeof body["message"] === "string" ? body["message"] : undefined,
    warehouseId: typeof body["warehouseId"] === "string" ? body["warehouseId"] : undefined,
    itemId: typeof body["itemId"] === "string" ? body["itemId"] : undefined,
  };
}

/** Default client: synchronous REST, Bearer token forwarded. */
export const defaultDeliveryClient: DeliveryClient = {
  consume: (tenantId, reservationId, qty, bearerToken) =>
    callDownstream(
      `${INVENTORY_URL()}/api/v1/tenants/${tenantId}/reservations/${reservationId}/consume`,
      { method: "POST", bearerToken, body: { qty } },
    ),
  shipmentRestore: (tenantId, reservationId, qty, idempotencyKey, bearerToken) =>
    callDownstream(`${INVENTORY_URL()}/api/v1/tenants/${tenantId}/stock/shipment-restore`, {
      method: "POST",
      bearerToken,
      body: { reservationId, qty, idempotencyKey },
    }),
  quarantineReceive: (tenantId, input, bearerToken) =>
    callDownstream(`${INVENTORY_URL()}/api/v1/tenants/${tenantId}/stock/quarantine`, {
      method: "POST",
      bearerToken,
      body: input,
    }),
  quarantineRelease: (tenantId, input, bearerToken) =>
    callDownstream(`${INVENTORY_URL()}/api/v1/tenants/${tenantId}/stock/quarantine/release`, {
      method: "POST",
      bearerToken,
      body: input,
    }),
  quarantineDispose: (tenantId, input, bearerToken) =>
    callDownstream(`${INVENTORY_URL()}/api/v1/tenants/${tenantId}/stock/quarantine/dispose`, {
      method: "POST",
      bearerToken,
      body: input,
    }),
  getSerial: (tenantId, serial, bearerToken) =>
    callDownstream(
      `${MANUFACTURING_URL()}/api/v1/tenants/${tenantId}/serials/${encodeURIComponent(serial)}`,
      { method: "GET", bearerToken },
    ),
  registerWarrantyBatch: (tenantId, input, bearerToken) =>
    callDownstream(`${MANUFACTURING_URL()}/api/v1/tenants/${tenantId}/warranty/register-batch`, {
      method: "POST",
      bearerToken,
      body: input,
    }),
  markRecallSerialDisposed: (tenantId, input, bearerToken) =>
    callDownstream(`${MANUFACTURING_URL()}/api/v1/tenants/${tenantId}/recalls/dispositions`, {
      method: "POST",
      bearerToken,
      body: input,
    }),
};

/** Actor of a write: the authenticated user (guard) + their role. */
export interface DeliveryActor {
  userId: string;
  role: string;
}

const SYSTEM_ACTOR: DeliveryActor = { userId: "system", role: "system" };

type Row = QueryResultRow;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const toIso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const toNum = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));
const optString = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;

function httpError(code: string, message: string, status: HttpStatus): HttpException {
  return new HttpException({ code, message }, status);
}
function notFound(what: string): HttpException {
  return httpError("NOT_FOUND", `${what} not found`, HttpStatus.NOT_FOUND);
}
function validationFailed(message: string): HttpException {
  return httpError("VALIDATION_FAILED", message, HttpStatus.BAD_REQUEST);
}
function conflict(code: string, message: string): HttpException {
  return httpError(code, message, HttpStatus.CONFLICT);
}

/** Stable JSON for idempotency payload comparison (key order free). */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function mapShipment(row: Row, lineRows: Row[], serialRows: Row[]): Shipment {
  const serialsByLine = new Map<string, string[]>();
  for (const s of serialRows) {
    const key = s["shipment_line_id"] as string;
    const list = serialsByLine.get(key) ?? [];
    list.push(s["serial"] as string);
    serialsByLine.set(key, list);
  }
  const shipment: Shipment = {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    orderId: row["order_id"] as string,
    code: row["code"] as string,
    status: row["status"] as Shipment["status"],
    lines: lineRows.map((l) => ({
      id: l["id"] as string,
      lineId: l["order_line_id"] as string,
      itemId: l["item_id"] as string,
      qty: toNum(l["qty"]),
      serials: serialsByLine.get(l["id"] as string) ?? [],
    })),
    attempts: toNum(row["attempts"]),
    createdAt: toIso(row["created_at"]),
    updatedAt: toIso(row["updated_at"]),
  };
  const carrier = optString(row["carrier"]);
  if (carrier) shipment.carrier = carrier;
  const trackingCode = optString(row["tracking_code"]);
  if (trackingCode) shipment.trackingCode = trackingCode;
  const receiver = optString(row["pod_receiver_name"]);
  const evidence = optString(row["pod_evidence_ref"]);
  if (receiver && evidence && row["pod_delivered_at"]) {
    shipment.proofOfDelivery = {
      receiverName: receiver,
      deliveredAt: toIso(row["pod_delivered_at"]),
      evidenceRef: evidence,
    };
  }
  const failureReason = optString(row["failure_reason"]);
  if (failureReason) shipment.failureReason = failureReason;
  return shipment;
}

function mapReturn(row: Row): OrderReturn {
  const ret: OrderReturn = {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    orderId: row["order_id"] as string,
    shipmentId: row["shipment_id"] as string,
    lineId: row["order_line_id"] as string,
    itemId: row["item_id"] as string,
    warehouseId: row["warehouse_id"] as string,
    serial: row["serial"] as string,
    reason: row["reason"] as string,
    status: row["status"] as OrderReturn["status"],
    createdAt: toIso(row["created_at"]),
    updatedAt: toIso(row["updated_at"]),
  };
  const code = optString(row["code"]);
  if (code) ret.code = code;
  const qcOutcome = optString(row["qc_outcome"]);
  if (qcOutcome === "pass" || qcOutcome === "fail") ret.qcOutcome = qcOutcome;
  const disposition = optString(row["disposition"]);
  if (disposition === "scrap" || disposition === "repair") ret.disposition = disposition;
  // M7: recall linkage (contract field lands with Worker 1; the wire
  // shape already carries it when present).
  const recallId = optString(row["recall_id"]);
  if (recallId) (ret as OrderReturn & { recallId?: string }).recallId = recallId;
  return ret;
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
 * Delivery service (orders service, M5): multi-shipment orders with
 * serials + proof of delivery, failed-delivery waiting state with an
 * explicit reship/return-to-stock decision, and order returns into
 * quarantine with QC before reuse. Stock moves synchronously through
 * Inventory (consume / shipment-restore / quarantine) with the
 * caller's Bearer token forwarded; serials are validated against
 * Manufacturing. Every write audits in the same transaction.
 */
@Injectable()
export class DeliveryService {
  private readonly logger = new Logger(DeliveryService.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(DELIVERY_CLIENT)
    private readonly client: DeliveryClient = defaultDeliveryClient,
  ) {}

  // -- helpers -----------------------------------------------------------

  private async audit(
    client: PoolClient,
    entry: {
      tenantId: string;
      actor: DeliveryActor;
      action: string;
      resourceType: "shipment" | "order_return" | "recall";
      resourceId: string;
      reason?: string;
      details?: Record<string, unknown>;
    },
  ): Promise<void> {
    await client.query(
      `INSERT INTO audit_log
         (tenant_id, actor_user_id, actor_role, action, resource_type,
          resource_id, reason, correlation_id, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8)`,
      [
        entry.tenantId,
        entry.actor.userId,
        entry.actor.role,
        entry.action,
        entry.resourceType,
        entry.resourceId,
        entry.reason ?? null,
        entry.details ? JSON.stringify(entry.details) : null,
      ],
    );
  }

  /**
   * Allocate the next per-tenant code (GH-###### / RT-######). The
   * counter is the allocator, but rows inserted out of band (the demo
   * seed) can sit ahead of it; skip codes that already exist instead
   * of dying on UNIQUE (tenant_id, code) — the M4 WO-000001 lesson.
   */
  private async allocateCode(
    client: PoolClient,
    tenantId: string,
    name: "shipment" | "order_return",
    prefix: "GH" | "RT",
  ): Promise<string> {
    const existing =
      name === "shipment"
        ? await client.query<Row>(`SELECT code FROM shipments WHERE tenant_id = $1`, [tenantId])
        : await client.query<Row>(`SELECT code FROM order_returns WHERE tenant_id = $1`, [
            tenantId,
          ]);
    const taken = new Set(existing.rows.map((r) => r["code"] as string));
    for (let attempt = 0; attempt < 1000; attempt++) {
      const counter = await client.query<Row>(
        `INSERT INTO counters (tenant_id, name, value) VALUES ($1, $2, 1)
         ON CONFLICT (tenant_id, name) DO UPDATE SET value = counters.value + 1
         RETURNING value`,
        [tenantId, name],
      );
      const seq = toNum(counter.rows[0]?.["value"] ?? 1);
      const candidate = `${prefix}-${String(seq).padStart(6, "0")}`;
      if (!taken.has(candidate)) return candidate;
    }
    throw conflict("CODE_EXHAUSTED", `could not allocate a ${prefix} code`);
  }

  private async loadShipmentParts(
    client: Pool | PoolClient,
    shipmentId: string,
  ): Promise<{ lineRows: Row[]; serialRows: Row[] }> {
    const lines = await client.query<Row>(
      `SELECT * FROM shipment_lines WHERE shipment_id = $1
        ORDER BY position ASC, id ASC`,
      [shipmentId],
    );
    const serials = await client.query<Row>(
      `SELECT * FROM shipment_serials WHERE shipment_id = $1
        ORDER BY created_at ASC, id ASC`,
      [shipmentId],
    );
    return { lineRows: lines.rows, serialRows: serials.rows };
  }

  private async loadShipment(
    client: Pool | PoolClient,
    tenantId: string,
    shipmentId: string,
    forUpdate = false,
  ): Promise<{ row: Row; shipment: Shipment; lineRows: Row[] }> {
    if (!UUID_RE.test(shipmentId)) throw notFound("shipment");
    const { rows } = await client.query<Row>(
      `SELECT * FROM shipments WHERE tenant_id = $1 AND id = $2${forUpdate ? " FOR UPDATE" : ""}`,
      [tenantId, shipmentId],
    );
    const row = rows[0];
    if (!row) throw notFound("shipment");
    const { lineRows, serialRows } = await this.loadShipmentParts(client, shipmentId);
    return { row, shipment: mapShipment(row, lineRows, serialRows), lineRows };
  }

  /** Recompute order status from its lines after shipped qty changes. */
  private async recomputeOrderStatus(client: PoolClient, orderId: string): Promise<void> {
    const fresh = await client.query<Row>(
      `SELECT * FROM order_lines WHERE order_id = $1 ORDER BY position ASC, id ASC`,
      [orderId],
    );
    const allShipped = fresh.rows.every(
      (l) => toNum(l["qty_shipped"]) + toNum(l["qty_cancelled"]) >= toNum(l["qty_ordered"]),
    );
    const anyShipped = fresh.rows.some((l) => toNum(l["qty_shipped"]) > 0);
    const status = allShipped ? "shipped" : anyShipped ? "partially_shipped" : "reserved";
    await client.query(`UPDATE sales_orders SET status = $1, updated_at = now() WHERE id = $2`, [
      status,
      orderId,
    ]);
  }

  private downstreamError(
    result: DownstreamResult,
    conflictCode: string,
    what: string,
    unreachableCode = "INVENTORY_UNREACHABLE",
  ): HttpException {
    if (result.status === 409) {
      return conflict(conflictCode, result.message ?? `${what} refused`);
    }
    return httpError(unreachableCode, result.message ?? `${what} failed`, HttpStatus.BAD_GATEWAY);
  }

  /**
   * M7 R-4: after a recalled return is disposed (scrap/repair), tell
   * Manufacturing synchronously so the recall case marks the serial
   * disposed in the same request. A return counts as recalled via
   * its recall_id or an active serial block. Failure aborts the QC
   * transaction (the inventory dispose is idempotent, so the caller
   * can retry) rather than leaving the case stale.
   */
  private async notifyRecallDisposition(
    client: PoolClient,
    tenantId: string,
    row: Row,
    current: OrderReturn,
    disposition: "scrap" | "repair",
    reason: string | undefined,
    bearerToken: string,
  ): Promise<void> {
    let recalled = row["recall_id"] != null;
    if (!recalled) {
      const blocked = await client.query<Row>(
        `SELECT serial, recall_id FROM recall_blocked_serials
          WHERE tenant_id = $1 AND serial = $2 AND active = true`,
        [tenantId, current.serial],
      );
      recalled = blocked.rows.length > 0;
    }
    if (!recalled) return;
    const result = await this.client.markRecallSerialDisposed(
      tenantId,
      {
        serial: current.serial,
        returnId: current.id,
        disposition,
        ...(reason ? { reason } : {}),
      },
      bearerToken,
    );
    if (!result.ok) {
      throw this.downstreamError(
        result,
        "RETURN_CONFLICT",
        "manufacturing recall disposition",
        "MANUFACTURING_UNREACHABLE",
      );
    }
  }

  // -- shipments ---------------------------------------------------------

  async createShipment(
    tenantId: string,
    orderId: string,
    body: unknown,
    actor: DeliveryActor = SYSTEM_ACTOR,
    bearerToken = "",
  ): Promise<Shipment> {
    const parsed = CreateShipmentSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid shipment");
    }
    const input = parsed.data;
    if (!UUID_RE.test(orderId)) throw notFound("order");
    const lineIds = input.lines.map((l) => l.lineId);
    if (new Set(lineIds).size !== lineIds.length) {
      throw validationFailed("duplicate lineId in shipment lines");
    }
    const allSerials = input.lines.flatMap((l) => l.serials ?? []);
    if (new Set(allSerials).size !== allSerials.length) {
      throw validationFailed("duplicate serial in shipment lines");
    }
    for (const line of input.lines) {
      if (line.serials !== undefined && line.serials.length !== line.qty) {
        throw validationFailed(
          `line ${line.lineId}: serials count ${line.serials.length} must equal qty ${line.qty}`,
        );
      }
    }
    // The idempotent operation is order + lines; carrier/tracking are
    // shipment metadata, so a replay naming them differently still
    // returns the original shipment instead of conflicting.
    const canonical = {
      orderId,
      lines: [...input.lines]
        .sort((a, b) => a.lineId.localeCompare(b.lineId))
        .map((l) => ({
          lineId: l.lineId,
          qty: l.qty,
          serials: l.serials ? [...l.serials].sort() : null,
        })),
    };
    return withTx(this.pool, async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `shipment-create:${tenantId}:${input.idempotencyKey}`,
      ]);
      const replay = await client.query<Row>(
        `SELECT * FROM shipments WHERE tenant_id = $1 AND idempotency_key = $2`,
        [tenantId, input.idempotencyKey],
      );
      const replayRow = replay.rows[0];
      if (replayRow) {
        const stored =
          typeof replayRow["request_payload"] === "string"
            ? JSON.parse(replayRow["request_payload"] as string)
            : replayRow["request_payload"];
        if (stableStringify(stored) !== stableStringify(canonical)) {
          throw conflict(
            "IDEMPOTENCY_CONFLICT",
            `idempotency key ${input.idempotencyKey} already used for a different shipment`,
          );
        }
        const { shipment } = await this.loadShipment(client, tenantId, replayRow["id"] as string);
        return shipment;
      }
      const order = await client.query<Row>(
        `SELECT * FROM sales_orders WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, orderId],
      );
      const orderRow = order.rows[0];
      if (!orderRow) throw notFound("order");
      const orderLines = await client.query<Row>(
        `SELECT * FROM order_lines WHERE order_id = $1 ORDER BY position ASC, id ASC`,
        [orderId],
      );
      const byId = new Map(orderLines.rows.map((l) => [l["id"] as string, l]));
      interface Prepared {
        lineId: string;
        itemId: string;
        qty: number;
        serials: string[];
        reservationId: string;
        warehouseId?: string;
      }
      const prepared: Prepared[] = [];
      for (const line of input.lines) {
        const lineRow = byId.get(line.lineId);
        if (!lineRow) throw notFound("order line");
        const remaining = remainingToShip({
          qtyOrdered: toNum(lineRow["qty_ordered"]),
          qtyShipped: toNum(lineRow["qty_shipped"]),
          qtyCancelled: toNum(lineRow["qty_cancelled"]),
        });
        if (line.qty > remaining) {
          throw conflict(
            "SHIP_CONFLICT",
            `ship qty ${line.qty} exceeds remaining ${remaining} for line ${line.lineId}`,
          );
        }
        const reservationId = optString(lineRow["reservation_id"]) ?? "";
        prepared.push({
          lineId: line.lineId,
          itemId: lineRow["item_id"] as string,
          qty: line.qty,
          serials: line.serials ?? [],
          reservationId,
        });
      }
      // Remaining-quantity refusal above is 409 SHIP_CONFLICT even on a
      // fully shipped order; only an in-remaining ship on a wrong-state
      // order is ORDER_STATE_INVALID.
      const status = String(orderRow["status"]);
      if (status !== "reserved" && status !== "partially_shipped") {
        throw httpError(
          "ORDER_STATE_INVALID",
          `order is ${status}, only reserved orders can ship`,
          HttpStatus.BAD_REQUEST,
        );
      }
      for (const line of prepared) {
        if (!line.reservationId) {
          throw conflict("SHIP_CONFLICT", `line ${line.lineId} has no reservation to consume`);
        }
      }
      if (allSerials.length > 0) {
        // M7 resale guards, before any stock is consumed. Recall first
        // (clearest message), then returned-but-not-QC-passed units
        // (R-4: never resalable before physical receipt + QC pass),
        // then the existing already-shipped check.
        const recalled = await client.query<Row>(
          `SELECT serial FROM recall_blocked_serials
            WHERE tenant_id = $1 AND serial = ANY($2) AND active = true`,
          [tenantId, allSerials],
        );
        if (recalled.rows.length > 0) {
          throw conflict(
            "SERIAL_RECALLED",
            `serial ${String(recalled.rows[0]?.["serial"])} is under an active recall block and cannot ship`,
          );
        }
        const inReturnQuarantine = await client.query<Row>(
          `SELECT serial FROM order_returns
            WHERE tenant_id = $1 AND serial = ANY($2) AND status = 'quarantine'`,
          [tenantId, allSerials],
        );
        if (inReturnQuarantine.rows.length > 0) {
          throw conflict(
            "SERIAL_NOT_RESALABLE",
            `serial ${String(inReturnQuarantine.rows[0]?.["serial"])} is in return quarantine awaiting QC and cannot ship`,
          );
        }
        const active = await client.query<Row>(
          `SELECT serial FROM shipment_serials
            WHERE tenant_id = $1 AND serial = ANY($2) AND active = true`,
          [tenantId, allSerials],
        );
        if (active.rows.length > 0) {
          throw conflict(
            "SERIAL_ALREADY_SHIPPED",
            `serial ${String(active.rows[0]?.["serial"])} is already on a shipment`,
          );
        }
        for (const line of prepared) {
          for (const serial of line.serials) {
            const found = await this.client.getSerial(tenantId, serial, bearerToken);
            if (!found.ok) {
              if (found.status === 404) {
                throw conflict("SERIAL_INVALID", `serial ${serial} not found in manufacturing`);
              }
              throw httpError(
                "MANUFACTURING_UNREACHABLE",
                found.message ?? "manufacturing serial lookup failed",
                HttpStatus.BAD_GATEWAY,
              );
            }
            if (found.itemId !== line.itemId) {
              throw conflict(
                "SERIAL_INVALID",
                `serial ${serial} belongs to item ${found.itemId ?? "unknown"}, not ${line.itemId}`,
              );
            }
          }
        }
      }
      // Consume every line; if a later line fails, restore the ones
      // already consumed (idempotent keys) so stock never leaks.
      const consumed: Prepared[] = [];
      for (const line of prepared) {
        const result = await this.client.consume(
          tenantId,
          line.reservationId,
          line.qty,
          bearerToken,
        );
        if (!result.ok) {
          for (const done of consumed) {
            await this.client
              .shipmentRestore(
                tenantId,
                done.reservationId,
                done.qty,
                `shipment-create-rollback:${input.idempotencyKey}:${done.lineId}`,
                bearerToken,
              )
              .catch(() => undefined);
          }
          throw this.downstreamError(result, "SHIP_CONFLICT", "inventory consume");
        }
        line.warehouseId = result.warehouseId;
        consumed.push(line);
      }
      const code = await this.allocateCode(client, tenantId, "shipment", "GH");
      const inserted = await client.query<Row>(
        `INSERT INTO shipments
           (tenant_id, order_id, code, status, carrier, tracking_code,
            idempotency_key, request_payload)
         VALUES ($1, $2, $3, 'in_transit', $4, $5, $6, $7) RETURNING *`,
        [
          tenantId,
          orderId,
          code,
          input.carrier ?? null,
          input.trackingCode ?? null,
          input.idempotencyKey,
          JSON.stringify(canonical),
        ],
      );
      const shipmentRow = inserted.rows[0];
      if (!shipmentRow) throw notFound("shipment");
      const shipmentId = shipmentRow["id"] as string;
      const lineRows: Row[] = [];
      const serialRows: Row[] = [];
      for (const [index, line] of prepared.entries()) {
        const lineInserted = await client.query<Row>(
          `INSERT INTO shipment_lines
             (tenant_id, shipment_id, order_line_id, item_id, position, qty,
              reservation_id, warehouse_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
          [
            tenantId,
            shipmentId,
            line.lineId,
            line.itemId,
            index,
            line.qty,
            line.reservationId,
            line.warehouseId ?? null,
          ],
        );
        const lineRow = lineInserted.rows[0];
        if (!lineRow) throw notFound("shipment line");
        lineRows.push(lineRow);
        for (const serial of line.serials) {
          const serialInserted = await client.query<Row>(
            `INSERT INTO shipment_serials (tenant_id, shipment_id, shipment_line_id, serial)
             VALUES ($1, $2, $3, $4) RETURNING *`,
            [tenantId, shipmentId, lineRow["id"], serial],
          );
          if (serialInserted.rows[0]) serialRows.push(serialInserted.rows[0]);
        }
        await client.query(
          `UPDATE order_lines
              SET qty_shipped = qty_shipped + $1,
                  qty_reserved = GREATEST(qty_reserved - $1, 0)
            WHERE id = $2`,
          [line.qty, line.lineId],
        );
      }
      await this.recomputeOrderStatus(client, orderId);
      await this.audit(client, {
        tenantId,
        actor,
        action: "shipment.created",
        resourceType: "shipment",
        resourceId: shipmentId,
        details: {
          orderId,
          code,
          lines: prepared.map((l) => ({ lineId: l.lineId, qty: l.qty, serials: l.serials })),
        },
      });
      return mapShipment(shipmentRow, lineRows, serialRows);
    });
  }

  async listShipments(tenantId: string, orderId?: string): Promise<Shipment[]> {
    if (orderId !== undefined && !UUID_RE.test(orderId)) {
      throw validationFailed("orderId must be a uuid");
    }
    const { rows } =
      orderId === undefined
        ? await this.pool.query<Row>(
            `SELECT * FROM shipments WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
            [tenantId],
          )
        : await this.pool.query<Row>(
            `SELECT * FROM shipments WHERE tenant_id = $1 AND order_id = $2
              ORDER BY created_at ASC, id ASC`,
            [tenantId, orderId],
          );
    const out: Shipment[] = [];
    for (const row of rows) {
      const { lineRows, serialRows } = await this.loadShipmentParts(this.pool, row["id"] as string);
      out.push(mapShipment(row, lineRows, serialRows));
    }
    return out;
  }

  async getShipment(tenantId: string, shipmentId: string): Promise<Shipment> {
    const { shipment } = await this.loadShipment(this.pool, tenantId, shipmentId);
    return shipment;
  }

  async recordProofOfDelivery(
    tenantId: string,
    shipmentId: string,
    body: unknown,
    actor: DeliveryActor = SYSTEM_ACTOR,
    bearerToken = "",
  ): Promise<Shipment> {
    const parsed = RecordProofOfDeliverySchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid proof of delivery");
    }
    const input = parsed.data;
    const result = await withTx(this.pool, async (client) => {
      const { row, shipment } = await this.loadShipment(client, tenantId, shipmentId, true);
      const order = await client.query<Row>(
        `SELECT * FROM sales_orders WHERE tenant_id = $1 AND id = $2`,
        [tenantId, row["order_id"]],
      );
      const customerId = optString(order.rows[0]?.["partner_id"]);
      const serials = shipment.lines.flatMap((l) => l.serials);
      if (shipment.status === "delivered") {
        const pod = shipment.proofOfDelivery;
        const sameTime =
          input.deliveredAt === undefined ||
          (pod !== undefined &&
            new Date(input.deliveredAt).getTime() === new Date(pod.deliveredAt).getTime());
        if (
          pod &&
          pod.receiverName === input.receiverName &&
          pod.evidenceRef === input.evidenceRef &&
          sameTime
        ) {
          // Repeat-same replay: still (re)register warranties below —
          // registration is idempotent downstream and this heals a
          // first attempt that failed after the POD committed.
          return {
            shipment,
            serials,
            deliveredAt: pod.deliveredAt,
            orderId: shipment.orderId,
            customerId,
          };
        }
        throw conflict(
          "SHIPMENT_STATE_INVALID",
          `shipment ${shipment.code} is already delivered with different proof of delivery`,
        );
      }
      if (shipment.status !== "in_transit" && shipment.status !== "waiting") {
        throw conflict(
          "SHIPMENT_STATE_INVALID",
          `shipment ${shipment.code} is ${shipment.status} and cannot be delivered`,
        );
      }
      const deliveredAt = input.deliveredAt ?? new Date().toISOString();
      await client.query(
        `UPDATE shipments
            SET status = 'delivered', pod_receiver_name = $2, pod_delivered_at = $3,
                pod_evidence_ref = $4, failure_reason = NULL, updated_at = now()
          WHERE id = $1`,
        [shipmentId, input.receiverName, deliveredAt, input.evidenceRef],
      );
      await this.audit(client, {
        tenantId,
        actor,
        action: "shipment.proof_of_delivery",
        resourceType: "shipment",
        resourceId: shipmentId,
        details: {
          orderId: row["order_id"],
          code: shipment.code,
          receiverName: input.receiverName,
          deliveredAt,
          evidenceRef: input.evidenceRef,
        },
      });
      const { shipment: updated } = await this.loadShipment(client, tenantId, shipmentId);
      return { shipment: updated, serials, deliveredAt, orderId: shipment.orderId, customerId };
    });
    // M7 R-3: each shipped serial gets a warranty record starting at
    // POD. Best-effort AFTER the POD commits: a Manufacturing failure
    // must not fail the delivery (lazy materialization on warranty
    // read is the backstop), so log and return the POD as-is.
    if (result.serials.length > 0 && this.client.registerWarrantyBatch) {
      try {
        const registered = await this.client.registerWarrantyBatch(
          tenantId,
          {
            serials: result.serials,
            deliveredAt: result.deliveredAt,
            orderId: result.orderId,
            shipmentId,
            ...(result.customerId ? { customerId: result.customerId } : {}),
          },
          bearerToken,
        );
        if (!registered.ok) {
          this.logger.error(
            `warranty register-batch failed for shipment ${shipmentId}: ${registered.message ?? registered.status ?? "unknown"}`,
          );
        }
      } catch (err: unknown) {
        this.logger.error(
          `warranty register-batch failed for shipment ${shipmentId}: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
    return result.shipment;
  }

  async failShipment(
    tenantId: string,
    shipmentId: string,
    body: unknown,
    actor: DeliveryActor = SYSTEM_ACTOR,
  ): Promise<Shipment> {
    const parsed = FailShipmentSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid fail request");
    }
    return withTx(this.pool, async (client) => {
      const { shipment } = await this.loadShipment(client, tenantId, shipmentId, true);
      if (shipment.status !== "in_transit") {
        throw conflict(
          "SHIPMENT_STATE_INVALID",
          `shipment ${shipment.code} is ${shipment.status}, only in_transit can fail`,
        );
      }
      // Stock is untouched: no inventory call on failure (M5 R-2). The
      // shipment waits for an explicit reship / return-to-stock decision.
      await client.query(
        `UPDATE shipments
            SET status = 'waiting', failure_reason = $2, attempts = attempts + 1,
                updated_at = now()
          WHERE id = $1`,
        [shipmentId, parsed.data.reason],
      );
      await this.audit(client, {
        tenantId,
        actor,
        action: "shipment.failed",
        resourceType: "shipment",
        resourceId: shipmentId,
        reason: parsed.data.reason,
        details: {
          orderId: shipment.orderId,
          code: shipment.code,
          attempts: shipment.attempts + 1,
        },
      });
      const { shipment: updated } = await this.loadShipment(client, tenantId, shipmentId);
      return updated;
    });
  }

  async decideShipment(
    tenantId: string,
    shipmentId: string,
    body: unknown,
    actor: DeliveryActor = SYSTEM_ACTOR,
    bearerToken = "",
  ): Promise<Shipment> {
    const parsed = ShipmentDecisionSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid shipment decision");
    }
    const input = parsed.data;
    return withTx(this.pool, async (client) => {
      const { shipment, lineRows } = await this.loadShipment(client, tenantId, shipmentId, true);
      if (shipment.status !== "waiting") {
        throw conflict(
          "SHIPMENT_STATE_INVALID",
          `shipment ${shipment.code} is ${shipment.status}, only waiting shipments take a decision`,
        );
      }
      if (input.decision === "reship") {
        await client.query(
          `UPDATE shipments SET status = 'in_transit', failure_reason = NULL, updated_at = now()
            WHERE id = $1`,
          [shipmentId],
        );
        await this.audit(client, {
          tenantId,
          actor,
          action: "shipment.reshipped",
          resourceType: "shipment",
          resourceId: shipmentId,
          reason: input.reason,
          details: { orderId: shipment.orderId, code: shipment.code, decision: "reship" },
        });
      } else {
        for (const line of lineRows) {
          if (!optString(line["reservation_id"])) {
            throw conflict(
              "SHIP_CONFLICT",
              `shipment line ${String(line["id"])} has no reservation to restore`,
            );
          }
        }
        // Restore first (idempotent per line): a retry after a partial
        // failure replays finished lines and only then updates the
        // order quantities once, below.
        for (const line of lineRows) {
          const result = await this.client.shipmentRestore(
            tenantId,
            line["reservation_id"] as string,
            toNum(line["qty"]),
            `shipment-restore:${shipmentId}:${line["order_line_id"] as string}`,
            bearerToken,
          );
          if (!result.ok) {
            throw this.downstreamError(result, "SHIP_CONFLICT", "inventory shipment-restore");
          }
        }
        for (const line of lineRows) {
          await client.query(
            `UPDATE order_lines
                SET qty_shipped = GREATEST(qty_shipped - $1, 0),
                    qty_reserved = qty_reserved + $1
              WHERE id = $2`,
            [toNum(line["qty"]), line["order_line_id"]],
          );
        }
        await client.query(`UPDATE shipment_serials SET active = false WHERE shipment_id = $1`, [
          shipmentId,
        ]);
        await client.query(
          `UPDATE shipments SET status = 'returned_to_stock', updated_at = now() WHERE id = $1`,
          [shipmentId],
        );
        await this.recomputeOrderStatus(client, shipment.orderId);
        await this.audit(client, {
          tenantId,
          actor,
          action: "shipment.returned_to_stock",
          resourceType: "shipment",
          resourceId: shipmentId,
          reason: input.reason,
          details: {
            orderId: shipment.orderId,
            code: shipment.code,
            decision: "return_to_stock",
          },
        });
      }
      const { shipment: updated } = await this.loadShipment(client, tenantId, shipmentId);
      return updated;
    });
  }

  // -- returns -----------------------------------------------------------

  async createReturn(
    tenantId: string,
    orderId: string,
    body: unknown,
    actor: DeliveryActor = SYSTEM_ACTOR,
    bearerToken = "",
  ): Promise<OrderReturn> {
    const parsed = CreateOrderReturnSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid return");
    }
    const input = parsed.data;
    // M7: optional recall linkage, parsed at service level (the
    // contract schema strips unknown keys; coordinator may add the
    // field to CreateOrderReturnSchema later). A serial under an
    // active recall block may still be returned — that is the point.
    const rawRecallId = (body as Record<string, unknown> | null)?.["recallId"];
    if (rawRecallId !== undefined && rawRecallId !== null && !UUID_RE.test(String(rawRecallId))) {
      throw validationFailed("recallId must be a uuid");
    }
    const recallId = rawRecallId ? String(rawRecallId) : undefined;
    if (!UUID_RE.test(orderId)) throw notFound("order");
    return withTx(this.pool, async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `order-return:${tenantId}:${input.serial}`,
      ]);
      const order = await client.query<Row>(
        `SELECT * FROM sales_orders WHERE tenant_id = $1 AND id = $2`,
        [tenantId, orderId],
      );
      if (!order.rows[0]) throw notFound("order");
      const serialRows = await client.query<Row>(
        `SELECT * FROM shipment_serials WHERE tenant_id = $1 AND serial = $2
          ORDER BY created_at DESC, id DESC`,
        [tenantId, input.serial],
      );
      let picked: { serialRow: Row; shipmentRow: Row } | undefined;
      for (const serialRow of serialRows.rows) {
        const shipment = await client.query<Row>(
          `SELECT * FROM shipments WHERE tenant_id = $1 AND id = $2`,
          [tenantId, serialRow["shipment_id"]],
        );
        const shipmentRow = shipment.rows[0];
        if (
          shipmentRow &&
          shipmentRow["order_id"] === orderId &&
          shipmentRow["status"] === "delivered"
        ) {
          picked = { serialRow, shipmentRow };
          break;
        }
      }
      if (!picked) {
        throw conflict(
          "RETURN_SERIAL_NOT_DELIVERED",
          `serial ${input.serial} is not on a delivered shipment of order ${orderId}`,
        );
      }
      const existing = await client.query<Row>(
        `SELECT * FROM order_returns WHERE tenant_id = $1 AND serial = $2`,
        [tenantId, input.serial],
      );
      for (const row of existing.rows) {
        if (row["status"] === "quarantine" || row["shipment_id"] === picked.shipmentRow["id"]) {
          throw conflict(
            "RETURN_CONFLICT",
            `serial ${input.serial} already has a return (${String(row["status"])})`,
          );
        }
      }
      const line = await client.query<Row>(`SELECT * FROM shipment_lines WHERE id = $1`, [
        picked.serialRow["shipment_line_id"],
      ]);
      const lineRow = line.rows[0];
      if (!lineRow) throw notFound("shipment line");
      let warehouseId = input.warehouseId ?? optString(lineRow["warehouse_id"]);
      if (!warehouseId) {
        const found = await this.client.getSerial(tenantId, input.serial, bearerToken);
        if (found.ok) warehouseId = found.warehouseId;
      }
      if (!warehouseId) {
        throw validationFailed("warehouseId is required for this return");
      }
      const returnId = randomUUID();
      const code = await this.allocateCode(client, tenantId, "order_return", "RT");
      const inserted = await client.query<Row>(
        `INSERT INTO order_returns
           (id, tenant_id, order_id, shipment_id, shipment_line_id, order_line_id,
            item_id, warehouse_id, code, serial, reason, status, recall_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'quarantine', $12)
         RETURNING *`,
        [
          returnId,
          tenantId,
          orderId,
          picked.shipmentRow["id"],
          lineRow["id"],
          lineRow["order_line_id"],
          lineRow["item_id"],
          warehouseId,
          code,
          input.serial,
          input.reason,
          recallId ?? null,
        ],
      );
      const returnRow = inserted.rows[0];
      if (!returnRow) throw notFound("return");
      const received = await this.client.quarantineReceive(
        tenantId,
        {
          serial: input.serial,
          itemId: lineRow["item_id"] as string,
          warehouseId,
          qty: 1,
          idempotencyKey: `return-quarantine:${returnId}`,
        },
        bearerToken,
      );
      if (!received.ok) {
        throw this.downstreamError(received, "RETURN_CONFLICT", "inventory quarantine receive");
      }
      await this.audit(client, {
        tenantId,
        actor,
        action: "return.received",
        resourceType: "order_return",
        resourceId: returnId,
        reason: input.reason,
        details: {
          orderId,
          shipmentId: picked.shipmentRow["id"],
          code,
          serial: input.serial,
          warehouseId,
          ...(recallId ? { recallId } : {}),
        },
      });
      return mapReturn(returnRow);
    });
  }

  async listReturns(tenantId: string, orderId?: string): Promise<OrderReturn[]> {
    if (orderId !== undefined && !UUID_RE.test(orderId)) {
      throw validationFailed("orderId must be a uuid");
    }
    const { rows } =
      orderId === undefined
        ? await this.pool.query<Row>(
            `SELECT * FROM order_returns WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
            [tenantId],
          )
        : await this.pool.query<Row>(
            `SELECT * FROM order_returns WHERE tenant_id = $1 AND order_id = $2
              ORDER BY created_at ASC, id ASC`,
            [tenantId, orderId],
          );
    return rows.map(mapReturn);
  }

  async getReturn(tenantId: string, returnId: string): Promise<OrderReturn> {
    if (!UUID_RE.test(returnId)) throw notFound("return");
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM order_returns WHERE tenant_id = $1 AND id = $2`,
      [tenantId, returnId],
    );
    const row = rows[0];
    if (!row) throw notFound("return");
    return mapReturn(row);
  }

  async qcReturn(
    tenantId: string,
    returnId: string,
    body: unknown,
    actor: DeliveryActor = SYSTEM_ACTOR,
    bearerToken = "",
  ): Promise<OrderReturn> {
    const parsed = ReturnQcSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid return QC");
    }
    const input = parsed.data;
    if (!UUID_RE.test(returnId)) throw notFound("return");
    const disposition = input.outcome === "fail" ? (input.disposition ?? "scrap") : undefined;
    return withTx(this.pool, async (client) => {
      const { rows } = await client.query<Row>(
        `SELECT * FROM order_returns WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, returnId],
      );
      const row = rows[0];
      if (!row) throw notFound("return");
      const current = mapReturn(row);
      if (current.status !== "quarantine") {
        const sameOutcome = current.qcOutcome === input.outcome;
        const sameDisposition = input.outcome === "pass" || current.disposition === disposition;
        if (sameOutcome && sameDisposition) {
          // Replay of a disposition: re-assert the recall marking so
          // a case left stale by an earlier failure heals here.
          if (input.outcome === "fail" && disposition) {
            await this.notifyRecallDisposition(
              client,
              tenantId,
              row,
              current,
              disposition,
              input.reason,
              bearerToken,
            );
          }
          return current;
        }
        throw conflict(
          "RETURN_CONFLICT",
          `return ${current.code ?? returnId} already QC ${current.qcOutcome ?? current.status}`,
        );
      }
      if (input.outcome === "pass") {
        // M7 R-4: a recalled faulty unit never re-enters usable stock
        // via QC pass alone — disposition must be scrap/repair (the
        // fail path below), with the audited decision.
        let recalled = row["recall_id"] != null;
        if (!recalled) {
          const blocked = await client.query<Row>(
            `SELECT serial FROM recall_blocked_serials
              WHERE tenant_id = $1 AND serial = $2 AND active = true`,
            [tenantId, current.serial],
          );
          recalled = blocked.rows.length > 0;
        }
        if (recalled) {
          throw conflict(
            "RECALL_DISPOSITION_REQUIRED",
            `serial ${current.serial} is under recall; QC pass cannot return it to usable stock — disposition scrap or repair is required`,
          );
        }
      }
      const base = {
        serial: current.serial,
        itemId: current.itemId,
        warehouseId: current.warehouseId,
        qty: 1,
      };
      const result =
        input.outcome === "pass"
          ? await this.client.quarantineRelease(
              tenantId,
              { ...base, idempotencyKey: `return-release:${returnId}` },
              bearerToken,
            )
          : await this.client.quarantineDispose(
              tenantId,
              {
                ...base,
                disposition: disposition as "scrap" | "repair",
                idempotencyKey: `return-dispose:${returnId}`,
              },
              bearerToken,
            );
      if (!result.ok) {
        throw this.downstreamError(result, "RETURN_CONFLICT", "inventory quarantine QC");
      }
      if (input.outcome === "fail" && disposition) {
        await this.notifyRecallDisposition(
          client,
          tenantId,
          row,
          current,
          disposition,
          input.reason,
          bearerToken,
        );
      }
      const updated = await client.query<Row>(
        `UPDATE order_returns
            SET status = $2, qc_outcome = $3, disposition = $4, updated_at = now()
          WHERE id = $1 RETURNING *`,
        [
          returnId,
          input.outcome === "pass" ? "qc_passed" : "qc_failed",
          input.outcome,
          disposition ?? null,
        ],
      );
      if (input.outcome === "pass") {
        // Back in usable stock: the serial may ship again.
        await client.query(
          `UPDATE shipment_serials SET active = false
            WHERE tenant_id = $1 AND serial = $2 AND shipment_id = $3`,
          [tenantId, current.serial, current.shipmentId],
        );
      }
      await this.audit(client, {
        tenantId,
        actor,
        action: input.outcome === "pass" ? "return.qc_passed" : "return.qc_failed",
        resourceType: "order_return",
        resourceId: returnId,
        reason: input.reason,
        details: {
          orderId: current.orderId,
          code: current.code,
          serial: current.serial,
          outcome: input.outcome,
          ...(disposition ? { disposition } : {}),
        },
      });
      const updatedRow = updated.rows[0];
      if (!updatedRow) throw notFound("return");
      return mapReturn(updatedRow);
    });
  }

  // -- recall (M7) -------------------------------------------------------

  /**
   * Where each serial was delivered (M7 R-1 grouping): the active /
   * latest shipment placement per serial, with order, customer and
   * delivery reference. Unknown serials are omitted; result order
   * follows the request order.
   */
  async serialPlacements(tenantId: string, body: unknown): Promise<SerialPlacement[]> {
    const serials = parseSerialList(body);
    if (serials.length === 0) return [];
    const { rows } = await this.pool.query<Row>(
      `SELECT ss.serial, ss.active, ss.created_at AS serial_created_at,
              sh.id AS shipment_id, sh.code AS shipment_code,
              sh.status AS shipment_status, sh.pod_delivered_at,
              o.id AS order_id, o.code AS order_code,
              o.partner_id AS customer_id, p.name AS customer_name,
              sl.item_id
         FROM shipment_serials ss
         JOIN shipments sh ON sh.id = ss.shipment_id AND sh.tenant_id = ss.tenant_id
         JOIN shipment_lines sl ON sl.id = ss.shipment_line_id
         JOIN sales_orders o ON o.id = sh.order_id AND o.tenant_id = ss.tenant_id
         LEFT JOIN partners p ON p.id = o.partner_id AND p.tenant_id = ss.tenant_id
        WHERE ss.tenant_id = $1 AND ss.serial = ANY($2)
        ORDER BY ss.active DESC, ss.created_at DESC, ss.id DESC`,
      [tenantId, serials],
    );
    const bySerial = new Map<string, SerialPlacement>();
    for (const row of rows) {
      const serial = row["serial"] as string;
      // Rows arrive active-first, newest-first: first row per serial
      // is its current placement (returned + reshipped serials report
      // the reshipment, not the original delivery).
      if (bySerial.has(serial)) continue;
      const placement: SerialPlacement = {
        serial,
        orderId: row["order_id"] as string,
        orderCode: row["order_code"] as string,
        shipmentId: row["shipment_id"] as string,
        shipmentCode: row["shipment_code"] as string,
        shipmentStatus: row["shipment_status"] as string,
        itemId: row["item_id"] as string,
        active: row["active"] === true,
      };
      const customerId = optString(row["customer_id"]);
      if (customerId) placement.customerId = customerId;
      const customerName = optString(row["customer_name"]);
      if (customerName) placement.customerName = customerName;
      if (row["pod_delivered_at"]) placement.deliveredAt = toIso(row["pod_delivered_at"]);
      bySerial.set(serial, placement);
    }
    return serials.flatMap((serial) => {
      const placement = bySerial.get(serial);
      return placement ? [placement] : [];
    });
  }

  /**
   * Block serials under a recall case (M7 R-2): upsert active blocks
   * so shipping any of them is refused immediately. Idempotent — a
   * replay re-asserts the same blocks and returns the same count.
   */
  async recallBlocks(
    tenantId: string,
    body: unknown,
    actor: DeliveryActor = SYSTEM_ACTOR,
  ): Promise<RecallBlockResult> {
    const parsed = RecallBlockRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid recall-block request");
    }
    const { recallId, reason } = parsed.data;
    const serials = parseSerialList(body);
    if (serials.length === 0) throw validationFailed("serials must be a non-empty list");
    return withTx(this.pool, async (client) => {
      for (const serial of serials) {
        await client.query(
          `INSERT INTO recall_blocked_serials (tenant_id, serial, recall_id, reason, active)
           VALUES ($1, $2, $3, $4, true)
           ON CONFLICT (tenant_id, serial)
           DO UPDATE SET recall_id = EXCLUDED.recall_id, reason = EXCLUDED.reason,
                         active = true, updated_at = now()`,
          [tenantId, serial, recallId, reason],
        );
      }
      await this.audit(client, {
        tenantId,
        actor,
        action: "recall.serials_blocked",
        resourceType: "recall",
        resourceId: recallId,
        reason,
        details: { serials, blocked: serials.length },
      });
      return { blocked: serials.length };
    });
  }
}

/** Parse + dedupe a {serials: string[]} body (request order kept). */
function parseSerialList(body: unknown): string[] {
  const raw = (body as Record<string, unknown> | null)?.["serials"];
  if (!Array.isArray(raw) || raw.length > 5000) {
    throw validationFailed("serials must be a list of at most 5000 serials");
  }
  const serials: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string" || entry.length === 0 || entry.length > 200) {
      throw validationFailed("each serial must be a string of 1..200 chars");
    }
    if (!serials.includes(entry)) serials.push(entry);
  }
  return serials;
}
