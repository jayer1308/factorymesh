import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable, Logger } from "@nestjs/common";
import {
  ConsumeReservationSchema,
  CreateReservationSchema,
  QcDisposeRequestSchema,
  QcHoldRequestSchema,
  QcReleaseRequestSchema,
  ReservationCreatedPayloadSchema,
  ReservationFailedPayloadSchema,
  ReservationReleasedPayloadSchema,
  StockShippedPayloadSchema,
  type OrderConfirmedLine,
  type QcHoldReceipt,
  type QcHoldStatus,
  type Reservation,
  type StockLevel,
  type StockMovement,
} from "@factorymesh/contracts";
import type { Pool, PoolClient } from "pg";
import { PG_POOL } from "../items/items.service";

/** Injection token for the service's pg Pool (created from DATABASE_URL). */
export { PG_POOL };

type Row = Record<string, unknown>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function toInt(value: unknown): number {
  return typeof value === "number" ? value : Number(value);
}

function mapReservation(row: Row): Reservation {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    itemId: row["item_id"] as string,
    warehouseId: row["warehouse_id"] as string,
    orderId: row["order_id"] as string,
    orderLineId: row["order_line_id"] as string,
    qty: toInt(row["qty"]),
    consumedQty: toInt(row["consumed_qty"]),
    status: row["status"] as Reservation["status"],
    expiresAt: toIso(row["expires_at"]),
    correlationId: row["correlation_id"] as string,
    createdAt: toIso(row["created_at"]),
  };
}

function mapStockLevel(row: Row): StockLevel {
  const onHand = toInt(row["on_hand"]);
  const reserved = toInt(row["reserved"]);
  // qc_hold defaults to 0 for rows read without the column (e.g. the
  // pre-M3 fake-DB specs); on real rows the migration backfills 0.
  return {
    tenantId: row["tenant_id"] as string,
    itemId: row["item_id"] as string,
    warehouseId: row["warehouse_id"] as string,
    onHand,
    reserved,
    qcHold: toInt(row["qc_hold"] ?? 0),
    // Usable only: QC-hold units are not in onHand, so they are not in
    // available either. A receipt still in hold leaves this unchanged.
    available: onHand - reserved,
  };
}

/** One qc_hold_receipts row -> contract shape. */
function mapQcHoldReceipt(row: Row): QcHoldReceipt {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    receiptLineId: row["receipt_line_id"] as string,
    itemId: row["item_id"] as string,
    warehouseId: row["warehouse_id"] as string,
    qtyReceived: toInt(row["qty_received"]),
    qtyReleased: toInt(row["qty_released"]),
    qtyReturned: toInt(row["qty_returned"]),
    qtyScrapped: toInt(row["qty_scrapped"]),
    status: row["status"] as QcHoldStatus,
    createdAt: toIso(row["created_at"]),
    updatedAt: toIso(row["updated_at"]),
  };
}

/** Units of a hold receipt still sitting in QC-hold. */
function qcHoldRemaining(receipt: QcHoldReceipt): number {
  return (
    receipt.qtyReceived - receipt.qtyReleased - receipt.qtyReturned - receipt.qtyScrapped
  );
}

/** Status after a release/dispose moves qty out of the hold. */
function qcHoldStatusAfter(receipt: QcHoldReceipt): QcHoldStatus {
  if (qcHoldRemaining(receipt) === 0) return "closed";
  if (
    receipt.qtyReleased > 0 ||
    receipt.qtyReturned > 0 ||
    receipt.qtyScrapped > 0
  ) {
    return "partial";
  }
  return "held";
}

function mapMovement(row: Row): StockMovement {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    itemId: row["item_id"] as string,
    warehouseId: row["warehouse_id"] as string,
    kind: row["kind"] as StockMovement["kind"],
    qty: toInt(row["qty"]),
    refType: row["ref_type"] as string,
    refId: row["ref_id"] as string,
    correlationId: row["correlation_id"] as string,
    occurredAt: toIso(row["occurred_at"]),
  };
}

function validationFailed(message: string): HttpException {
  return new HttpException({ code: "VALIDATION_FAILED", message }, HttpStatus.BAD_REQUEST);
}

function insufficientStock(message: string): HttpException {
  return new HttpException({ code: "INSUFFICIENT_STOCK", message }, HttpStatus.CONFLICT);
}

function reservationExpired(message: string): HttpException {
  return new HttpException({ code: "RESERVATION_EXPIRED", message }, HttpStatus.CONFLICT);
}

function reservationNotActive(message: string): HttpException {
  return new HttpException({ code: "RESERVATION_NOT_ACTIVE", message }, HttpStatus.CONFLICT);
}

function qcHoldNotFound(receiptLineId: string): HttpException {
  return new HttpException(
    { code: "QC_HOLD_NOT_FOUND", message: `no QC-hold receipt for line ${receiptLineId}` },
    HttpStatus.NOT_FOUND,
  );
}

function qcHoldInsufficient(message: string): HttpException {
  return new HttpException({ code: "QC_HOLD_INSUFFICIENT", message }, HttpStatus.CONFLICT);
}

function qcHoldConflict(message: string): HttpException {
  return new HttpException({ code: "QC_HOLD_CONFLICT", message }, HttpStatus.CONFLICT);
}

function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** Default reservation TTL (seconds) from env, clamped to the 10..86400 range. */
export function defaultReservationTtlSeconds(): number {
  const raw = Number(process.env.RESERVATION_TTL_SECONDS ?? 3600);
  if (!Number.isFinite(raw)) return 3600;
  return Math.min(86400, Math.max(10, Math.floor(raw)));
}

export interface Shortfall {
  itemId: string;
  requested: number;
  available: number;
}

export type ReserveForOrderResult =
  { ok: true; reservations: Reservation[] } | { ok: false; reason: string; shortfall: Shortfall[] };

const RESERVATION_COLUMNS =
  "id, tenant_id, item_id, warehouse_id, order_id, order_line_id, qty, consumed_qty, status, expires_at, correlation_id, created_at";
const STOCK_COLUMNS = "tenant_id, item_id, warehouse_id, on_hand, reserved, qc_hold";
const QC_HOLD_COLUMNS =
  "id, tenant_id, receipt_line_id, item_id, warehouse_id, qty_received, qty_released, qty_returned, qty_scrapped, status, created_at, updated_at";
const MOVEMENT_COLUMNS =
  "id, tenant_id, item_id, warehouse_id, kind, qty, ref_type, ref_id, correlation_id, occurred_at";

export const INVENTORY_EVENT_TYPES = [
  "orders.order.confirmed",
  "orders.saga.compensate",
  "inventory.reservation.created",
  "inventory.reservation.failed",
  "inventory.reservation.released",
  "inventory.stock.shipped",
] as const;

/**
 * Stock + reservations (inventory service, M2).
 *
 * Contention safety: reserve is ONE conditional UPDATE inside a
 * transaction — `UPDATE stock SET reserved = reserved + $qty ... AND
 * (on_hand - reserved) >= $qty RETURNING ...`. The row lock serialises
 * concurrent reservers and the condition rejects the 11th concurrent
 * request on 10 units; there is no read-then-write anywhere on this
 * path. The DB CHECKs (on_hand >= 0, reserved >= 0,
 * reserved <= on_hand) are the last line of defence.
 *
 * Every state change writes its stock_movements row and (where the
 * contract requires it) its outbox row in the SAME transaction, so an
 * event is never published for a change that did not commit.
 */
@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  // ---------------------------------------------------------------- REST

  /**
   * Direct REST reserve. Writes the reservation + reserve movement, but
   * publishes NO event: the inventory.reservation.created event belongs
   * to the saga path (reserveForOrder), where the orders service turns
   * it into a payment request — a direct REST reserve must not trigger
   * that. 409 INSUFFICIENT_STOCK when the conditional UPDATE matches
   * no row (no stock row, or not enough available).
   */
  async createReservation(tenantId: string, body: unknown): Promise<Reservation> {
    const parsed = CreateReservationSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid reservation");
    }
    const input = parsed.data;
    const ttlSeconds = input.expiresInSec ?? defaultReservationTtlSeconds();
    const correlationId = input.correlationId ?? randomUUID();
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

    return this.withTx(async (client) => {
      // QC-hold guard (M3, R-2 / AC-3): this UPDATE draws ONLY on usable
      // stock. on_hand counts usable units only; QC-hold units live in
      // the separate qc_hold column and are never part of
      // (on_hand - reserved). A receipt still in QC-hold therefore
      // cannot be reserved: with on_hand 0 the UPDATE matches no row
      // and the caller gets 409 INSUFFICIENT_STOCK, with usable stock
      // unchanged. Do not add qc_hold to this condition.
      const updated = await client.query<Row>(
        `UPDATE stock SET reserved = reserved + $4, updated_at = now()
          WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3
            AND (on_hand - reserved) >= $4
          RETURNING ${STOCK_COLUMNS}`,
        [tenantId, input.itemId, input.warehouseId, input.qty],
      );
      if ((updated.rowCount ?? 0) === 0) {
        // Roll back (nothing was written yet) and report how much is
        // actually available, best effort, for a useful error message.
        // NOTE: the lookup MUST run on this transaction's client: a
        // pool.query here would wait for a free pool client while this
        // request already holds one, and under contention (pool max 5)
        // five simultaneous failures deadlock the whole pool forever
        // (found by the native 20-parallel-reserve repro, 2026-12-04).
        throw insufficientStock(await this.insufficientMessage(client, tenantId, input.itemId));
      }
      const inserted = await client.query<Row>(
        `INSERT INTO reservations
           (tenant_id, item_id, warehouse_id, order_id, order_line_id, qty, status, expires_at, correlation_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8)
         RETURNING ${RESERVATION_COLUMNS}`,
        [
          tenantId,
          input.itemId,
          input.warehouseId,
          input.orderId,
          input.lineId,
          input.qty,
          expiresAt,
          correlationId,
        ],
      );
      const reservation = mapReservation(inserted.rows[0] as Row);
      await this.insertMovement(client, {
        tenantId,
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        kind: "reserve",
        qty: input.qty,
        refType: "reservation",
        refId: reservation.id,
        correlationId,
      });
      return reservation;
    });
  }

  async getReservation(tenantId: string, reservationId: string): Promise<Reservation> {
    const result = await this.pool.query<Row>(
      `SELECT ${RESERVATION_COLUMNS} FROM reservations WHERE tenant_id = $1 AND id = $2`,
      [tenantId, reservationId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new HttpException(
        { code: "NOT_FOUND", message: "reservation not found" },
        HttpStatus.NOT_FOUND,
      );
    }
    return mapReservation(row);
  }

  /** Release the still-held remainder of an active reservation. */
  async releaseReservation(tenantId: string, reservationId: string): Promise<Reservation> {
    if (await this.expireIfPastDue(tenantId, reservationId)) {
      throw reservationExpired(`reservation ${reservationId} has expired`);
    }
    return this.withTx(async (client) => {
      const row = await this.lockReservation(client, tenantId, reservationId);
      const released = await this.releaseLocked(client, row, "released");
      return released;
    });
  }

  /**
   * Consume qty units: reserved -> shipped (reserved -= qty,
   * on_hand -= qty, movement kind ship, outbox inventory.stock.shipped).
   * Partial consume keeps the reservation active with consumedQty
   * advanced; consuming the remainder marks it consumed. Over-consume
   * (qty above the remaining held qty) -> 409 INSUFFICIENT_STOCK.
   */
  async consumeReservation(
    tenantId: string,
    reservationId: string,
    body: unknown,
  ): Promise<Reservation> {
    const parsed = ConsumeReservationSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid consume request");
    }
    const qty = parsed.data.qty;
    // A past-due hold is expired in its own transaction first (committed),
    // so the expiry survives the 409 below; expiring inside the consume
    // transaction and then throwing would roll the expiry back.
    if (await this.expireIfPastDue(tenantId, reservationId)) {
      throw reservationExpired(`reservation ${reservationId} has expired`);
    }
    return this.withTx(async (client) => {
      const row = await this.lockReservation(client, tenantId, reservationId);
      const reservation = mapReservation(row);
      const remaining = reservation.qty - reservation.consumedQty;
      if (qty > remaining) {
        throw insufficientStock(
          `cannot consume ${qty} units: only ${remaining} still reserved on reservation ${reservationId}`,
        );
      }
      const updated = await client.query<Row>(
        `UPDATE stock SET reserved = reserved - $4, on_hand = on_hand - $4, updated_at = now()
          WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3
            AND reserved >= $4 AND on_hand >= $4
          RETURNING ${STOCK_COLUMNS}`,
        [tenantId, reservation.itemId, reservation.warehouseId, qty],
      );
      if ((updated.rowCount ?? 0) === 0) {
        // Unreachable while the CHECKs and the locked reservation hold,
        // but fail closed rather than shipping phantom stock.
        throw insufficientStock("stock row cannot cover the consume");
      }
      const consumedQty = reservation.consumedQty + qty;
      const status = consumedQty === reservation.qty ? "consumed" : "active";
      const saved = await client.query<Row>(
        `UPDATE reservations SET consumed_qty = $2, status = $3 WHERE id = $1
         RETURNING ${RESERVATION_COLUMNS}`,
        [reservationId, consumedQty, status],
      );
      const result = mapReservation(saved.rows[0] as Row);
      await this.insertMovement(client, {
        tenantId,
        itemId: reservation.itemId,
        warehouseId: reservation.warehouseId,
        kind: "ship",
        qty: -qty,
        refType: "reservation",
        refId: reservationId,
        correlationId: reservation.correlationId,
      });
      await this.insertOutbox(
        client,
        "inventory.stock.shipped",
        "reservation",
        reservationId,
        StockShippedPayloadSchema.parse({
          tenantId,
          orderId: reservation.orderId,
          lineId: reservation.orderLineId,
          itemId: reservation.itemId,
          qty,
          correlationId: reservation.correlationId,
        }),
      );
      return result;
    });
  }

  async listStock(
    tenantId: string,
    filters: { itemId?: string; warehouseId?: string },
  ): Promise<StockLevel[]> {
    const conditions: string[] = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];
    if (filters.itemId !== undefined) {
      if (!isUuid(filters.itemId)) throw validationFailed("itemId must be a uuid");
      params.push(filters.itemId);
      conditions.push(`item_id = $${params.length}`);
    }
    if (filters.warehouseId !== undefined) {
      if (!isUuid(filters.warehouseId)) throw validationFailed("warehouseId must be a uuid");
      params.push(filters.warehouseId);
      conditions.push(`warehouse_id = $${params.length}`);
    }
    const result = await this.pool.query<Row>(
      `SELECT ${STOCK_COLUMNS} FROM stock WHERE ${conditions.join(" AND ")}
       ORDER BY item_id ASC, warehouse_id ASC`,
      params,
    );
    return result.rows.map(mapStockLevel);
  }

  async listMovements(
    tenantId: string,
    filters: { itemId?: string; warehouseId?: string; kind?: string; limit?: number },
  ): Promise<StockMovement[]> {
    const conditions: string[] = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];
    if (filters.itemId !== undefined) {
      if (!isUuid(filters.itemId)) throw validationFailed("itemId must be a uuid");
      params.push(filters.itemId);
      conditions.push(`item_id = $${params.length}`);
    }
    if (filters.warehouseId !== undefined) {
      if (!isUuid(filters.warehouseId)) throw validationFailed("warehouseId must be a uuid");
      params.push(filters.warehouseId);
      conditions.push(`warehouse_id = $${params.length}`);
    }
    if (filters.kind !== undefined) {
      const kinds = [
        "receive",
        "reserve",
        "release",
        "ship",
        "adjust",
        "expire",
        "qc_hold",
        "qc_release",
        "qc_dispose",
      ];
      if (!kinds.includes(filters.kind)) throw validationFailed("unknown movement kind");
      params.push(filters.kind);
      conditions.push(`kind = $${params.length}`);
    }
    const limit = Math.min(500, Math.max(1, filters.limit ?? 100));
    const result = await this.pool.query<Row>(
      `SELECT ${MOVEMENT_COLUMNS} FROM stock_movements
        WHERE ${conditions.join(" AND ")}
        ORDER BY occurred_at DESC, id DESC LIMIT ${limit}`,
      params,
    );
    return result.rows.map(mapMovement);
  }

  // ------------------------------------------------------------- QC-hold

  /**
   * Record a receipt into QC-hold (M3, R-2): the received qty goes to
   * stock.qc_hold, NOT to on_hand, so it is unusable until QC passes.
   * Idempotent on receiptLineId: a replay with the same item /
   * warehouse / qty returns the existing receipt and changes nothing
   * (no double-count, no second movement); a replay with different
   * values is 409 QC_HOLD_CONFLICT. A concurrent duplicate insert
   * (unique-violation race) is re-read and returned the same way.
   * Writes the qc_hold movement (+qty, ref receipt_line) in the same TX.
   */
  async qcHoldReceipt(tenantId: string, body: unknown): Promise<QcHoldReceipt> {
    const parsed = QcHoldRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid QC-hold request");
    }
    const input = parsed.data;
    const correlationId = input.correlationId ?? randomUUID();
    try {
      return await this.withTx(async (client) => {
        const existing = await this.lockQcHoldReceipt(client, tenantId, input.receiptLineId);
        if (existing) {
          const receipt = mapQcHoldReceipt(existing);
          if (
            receipt.itemId !== input.itemId ||
            receipt.warehouseId !== input.warehouseId ||
            receipt.qtyReceived !== input.qty
          ) {
            throw qcHoldConflict(
              `receipt line ${input.receiptLineId} already held with different item, warehouse or qty`,
            );
          }
          return receipt;
        }
        // Upsert the stock row: qc_hold grows, on_hand is untouched —
        // a receipt still in hold leaves usable stock unchanged.
        const stock = await client.query<Row>(
          `INSERT INTO stock (tenant_id, item_id, warehouse_id, on_hand, reserved, qc_hold)
           VALUES ($1, $2, $3, 0, 0, $4)
           ON CONFLICT (tenant_id, item_id, warehouse_id)
           DO UPDATE SET qc_hold = stock.qc_hold + EXCLUDED.qc_hold, updated_at = now()
           RETURNING ${STOCK_COLUMNS}`,
          [tenantId, input.itemId, input.warehouseId, input.qty],
        );
        if ((stock.rowCount ?? 0) === 0) {
          throw new HttpException(
            { code: "STOCK_UPDATE_FAILED", message: "stock row could not be updated" },
            HttpStatus.INTERNAL_SERVER_ERROR,
          );
        }
        const inserted = await client.query<Row>(
          `INSERT INTO qc_hold_receipts
             (tenant_id, receipt_line_id, item_id, warehouse_id, qty_received)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING ${QC_HOLD_COLUMNS}`,
          [tenantId, input.receiptLineId, input.itemId, input.warehouseId, input.qty],
        );
        const receipt = mapQcHoldReceipt(inserted.rows[0] as Row);
        await this.insertMovement(client, {
          tenantId,
          itemId: input.itemId,
          warehouseId: input.warehouseId,
          kind: "qc_hold",
          qty: input.qty,
          refType: "receipt_line",
          refId: input.receiptLineId,
          correlationId,
        });
        return receipt;
      });
    } catch (err: unknown) {
      // Unique-violation race: another request committed the same
      // receipt line first. Re-read it (outside the rolled-back TX)
      // and return it when it matches, exactly like a plain replay.
      if ((err as { code?: unknown })?.code === "23505") {
        const found = await this.pool.query<Row>(
          `SELECT ${QC_HOLD_COLUMNS} FROM qc_hold_receipts
            WHERE tenant_id = $1 AND receipt_line_id = $2`,
          [tenantId, input.receiptLineId],
        );
        const row = found.rows[0];
        if (row) {
          const receipt = mapQcHoldReceipt(row);
          if (
            receipt.itemId === input.itemId &&
            receipt.warehouseId === input.warehouseId &&
            receipt.qtyReceived === input.qty
          ) {
            return receipt;
          }
          throw qcHoldConflict(
            `receipt line ${input.receiptLineId} already held with different item, warehouse or qty`,
          );
        }
      }
      throw err;
    }
  }

  /**
   * QC pass (M3, R-1): move qty from hold to usable stock — qc_hold
   * down, on_hand up by the same qty, in ONE conditional UPDATE so the
   * hold can never go negative. Over-release (qty above the remaining
   * hold) is 409 QC_HOLD_INSUFFICIENT with no stock change. Writes the
   * qc_release movement (+qty, ref receipt_line) in the same TX.
   */
  async qcReleaseReceipt(tenantId: string, body: unknown): Promise<QcHoldReceipt> {
    const parsed = QcReleaseRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid QC-release request");
    }
    const input = parsed.data;
    const correlationId = input.correlationId ?? randomUUID();
    return this.withTx(async (client) => {
      const row = await this.lockQcHoldReceipt(client, tenantId, input.receiptLineId);
      if (!row) throw qcHoldNotFound(input.receiptLineId);
      const receipt = mapQcHoldReceipt(row);
      const remaining = qcHoldRemaining(receipt);
      if (input.qty > remaining) {
        throw qcHoldInsufficient(
          `cannot release ${input.qty} units: only ${remaining} still in QC-hold for receipt line ${input.receiptLineId}`,
        );
      }
      const updated = await client.query<Row>(
        `UPDATE stock SET qc_hold = qc_hold - $4, on_hand = on_hand + $4, updated_at = now()
          WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3 AND qc_hold >= $4
          RETURNING ${STOCK_COLUMNS}`,
        [tenantId, receipt.itemId, receipt.warehouseId, input.qty],
      );
      if ((updated.rowCount ?? 0) === 0) {
        // Unreachable while the ledger and the CHECK hold, but fail
        // closed rather than releasing phantom stock.
        throw qcHoldInsufficient("QC-hold stock cannot cover the release");
      }
      const after: QcHoldReceipt = {
        ...receipt,
        qtyReleased: receipt.qtyReleased + input.qty,
      };
      const saved = await client.query<Row>(
        `UPDATE qc_hold_receipts SET qty_released = $2, status = $3, updated_at = now()
          WHERE id = $1 RETURNING ${QC_HOLD_COLUMNS}`,
        [receipt.id, after.qtyReleased, qcHoldStatusAfter(after)],
      );
      await this.insertMovement(client, {
        tenantId,
        itemId: receipt.itemId,
        warehouseId: receipt.warehouseId,
        kind: "qc_release",
        qty: input.qty,
        refType: "receipt_line",
        refId: input.receiptLineId,
        correlationId,
      });
      return mapQcHoldReceipt(saved.rows[0] as Row);
    });
  }

  /**
   * QC rejection disposition (M3, R-3): move qty from hold OUT of stock
   * — qc_hold down, on_hand untouched. Returned/scrapped units never
   * re-enter usable or QC-hold stock: the ledger only ever decreases
   * the hold, and the qty_returned / qty_scrapped split records which
   * disposition each unit got (the audited who/what/why decision itself
   * lives in Manufacturing & Quality). Over-dispose is 409
   * QC_HOLD_INSUFFICIENT with no stock change. Writes the qc_dispose
   * movement (-qty, ref receipt_line) in the same TX.
   */
  async qcDisposeReceipt(tenantId: string, body: unknown): Promise<QcHoldReceipt> {
    const parsed = QcDisposeRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid QC-dispose request");
    }
    const input = parsed.data;
    const correlationId = input.correlationId ?? randomUUID();
    return this.withTx(async (client) => {
      const row = await this.lockQcHoldReceipt(client, tenantId, input.receiptLineId);
      if (!row) throw qcHoldNotFound(input.receiptLineId);
      const receipt = mapQcHoldReceipt(row);
      const remaining = qcHoldRemaining(receipt);
      if (input.qty > remaining) {
        throw qcHoldInsufficient(
          `cannot dispose ${input.qty} units: only ${remaining} still in QC-hold for receipt line ${input.receiptLineId}`,
        );
      }
      const updated = await client.query<Row>(
        `UPDATE stock SET qc_hold = qc_hold - $4, updated_at = now()
          WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3 AND qc_hold >= $4
          RETURNING ${STOCK_COLUMNS}`,
        [tenantId, receipt.itemId, receipt.warehouseId, input.qty],
      );
      if ((updated.rowCount ?? 0) === 0) {
        throw qcHoldInsufficient("QC-hold stock cannot cover the disposal");
      }
      const after: QcHoldReceipt =
        input.disposition === "return"
          ? { ...receipt, qtyReturned: receipt.qtyReturned + input.qty }
          : { ...receipt, qtyScrapped: receipt.qtyScrapped + input.qty };
      const saved = await client.query<Row>(
        input.disposition === "return"
          ? `UPDATE qc_hold_receipts SET qty_returned = $2, status = $3, updated_at = now()
              WHERE id = $1 RETURNING ${QC_HOLD_COLUMNS}`
          : `UPDATE qc_hold_receipts SET qty_scrapped = $2, status = $3, updated_at = now()
              WHERE id = $1 RETURNING ${QC_HOLD_COLUMNS}`,
        [
          receipt.id,
          input.disposition === "return" ? after.qtyReturned : after.qtyScrapped,
          qcHoldStatusAfter(after),
        ],
      );
      await this.insertMovement(client, {
        tenantId,
        itemId: receipt.itemId,
        warehouseId: receipt.warehouseId,
        kind: "qc_dispose",
        qty: -input.qty,
        refType: "receipt_line",
        refId: input.receiptLineId,
        correlationId,
      });
      return mapQcHoldReceipt(saved.rows[0] as Row);
    });
  }

  /** List QC-hold receipts, newest first, optionally filtered. */
  async listQcHolds(
    tenantId: string,
    filters: { receiptLineId?: string; itemId?: string; warehouseId?: string; status?: string },
  ): Promise<QcHoldReceipt[]> {
    const conditions: string[] = ["tenant_id = $1"];
    const params: unknown[] = [tenantId];
    if (filters.receiptLineId !== undefined) {
      if (!isUuid(filters.receiptLineId)) throw validationFailed("receiptLineId must be a uuid");
      params.push(filters.receiptLineId);
      conditions.push(`receipt_line_id = $${params.length}`);
    }
    if (filters.itemId !== undefined) {
      if (!isUuid(filters.itemId)) throw validationFailed("itemId must be a uuid");
      params.push(filters.itemId);
      conditions.push(`item_id = $${params.length}`);
    }
    if (filters.warehouseId !== undefined) {
      if (!isUuid(filters.warehouseId)) throw validationFailed("warehouseId must be a uuid");
      params.push(filters.warehouseId);
      conditions.push(`warehouse_id = $${params.length}`);
    }
    if (filters.status !== undefined) {
      const statuses = ["held", "partial", "closed"];
      if (!statuses.includes(filters.status)) throw validationFailed("unknown QC-hold status");
      params.push(filters.status);
      conditions.push(`status = $${params.length}`);
    }
    const result = await this.pool.query<Row>(
      `SELECT ${QC_HOLD_COLUMNS} FROM qc_hold_receipts
        WHERE ${conditions.join(" AND ")}
        ORDER BY created_at DESC, id DESC LIMIT 500`,
      params,
    );
    return result.rows.map(mapQcHoldReceipt);
  }

  /**
   * Lock one qc_hold_receipts row for a write path. Returns undefined
   * when the receipt line has no hold (the caller turns that into 404).
   */
  private async lockQcHoldReceipt(
    client: PoolClient,
    tenantId: string,
    receiptLineId: string,
  ): Promise<Row | undefined> {
    const found = await client.query<Row>(
      `SELECT ${QC_HOLD_COLUMNS} FROM qc_hold_receipts
        WHERE tenant_id = $1 AND receipt_line_id = $2 FOR UPDATE`,
      [tenantId, receiptLineId],
    );
    return found.rows[0];
  }

  // ------------------------------------------------------- saga consumer

  /**
   * Reserve every line of a confirmed order, all-or-nothing, in ONE
   * transaction. On success for ALL lines the created event (one event
   * per order, listing reservationIds) is written to the outbox in the
   * same transaction. On ANY line short the transaction is rolled back
   * — no reservation row and no movement survives, on-hand stock is
   * unchanged — and a reservation.failed event is written instead.
   * Warehouse per line: the line's warehouseId when present, else the
   * tenant's default warehouse (first warehouse_id with a stock row
   * for the tenant); when the tenant has no stock row at all the line
   * is short with available 0.
   */
  async reserveForOrder(
    tenantId: string,
    orderId: string,
    lines: OrderConfirmedLine[],
    correlationId: string,
  ): Promise<ReserveForOrderResult> {
    const shortfall: Shortfall[] = [];
    let reservations: Reservation[] = [];
    let failed = false;
    try {
      reservations = await this.withTx(async (client) => {
        const made: Reservation[] = [];
        for (const line of lines) {
          const warehouseId =
            line.warehouseId ?? (await this.defaultWarehouse(client, tenantId, line.itemId));
          if (!warehouseId) {
            shortfall.push({ itemId: line.itemId, requested: line.qty, available: 0 });
            failed = true;
            continue;
          }
          // QC-hold guard (M3, R-2 / AC-3): same as the REST reserve —
          // this UPDATE draws only on usable on_hand, never on qc_hold,
          // so a line whose stock is still in QC-hold shorts here and
          // the whole order rolls back with no reservation surviving.
          const updated = await client.query<Row>(
            `UPDATE stock SET reserved = reserved + $4, updated_at = now()
              WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3
                AND (on_hand - reserved) >= $4
              RETURNING ${STOCK_COLUMNS}`,
            [tenantId, line.itemId, warehouseId, line.qty],
          );
          if ((updated.rowCount ?? 0) === 0) {
            shortfall.push({
              itemId: line.itemId,
              requested: line.qty,
              available: await this.availableIn(client, tenantId, line.itemId, warehouseId),
            });
            failed = true;
            continue;
          }
          const expiresAt = new Date(Date.now() + defaultReservationTtlSeconds() * 1000);
          const inserted = await client.query<Row>(
            `INSERT INTO reservations
               (tenant_id, item_id, warehouse_id, order_id, order_line_id, qty, status, expires_at, correlation_id)
             VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8)
             RETURNING ${RESERVATION_COLUMNS}`,
            [
              tenantId,
              line.itemId,
              warehouseId,
              orderId,
              line.lineId,
              line.qty,
              expiresAt,
              correlationId,
            ],
          );
          const reservation = mapReservation(inserted.rows[0] as Row);
          await this.insertMovement(client, {
            tenantId,
            itemId: line.itemId,
            warehouseId,
            kind: "reserve",
            qty: line.qty,
            refType: "reservation",
            refId: reservation.id,
            correlationId,
          });
          made.push(reservation);
        }
        if (failed) {
          // Roll the whole order back: partial reservations must not
          // survive a failed reserve (R-4: stock unchanged, no phantom
          // stock). Throwing inside withTx rolls back.
          throw new ReserveShortfallError();
        }
        const first = made[0] as Reservation;
        await this.insertOutbox(
          client,
          "inventory.reservation.created",
          "order",
          orderId,
          ReservationCreatedPayloadSchema.parse({
            tenantId,
            orderId,
            reservationId: first.id,
            reservationIds: made.map((r) => r.id),
            itemId: first.itemId,
            qty: first.qty,
            lines: made.map((r) => ({
              reservationId: r.id,
              lineId: r.orderLineId,
              itemId: r.itemId,
              qty: r.qty,
            })),
            correlationId,
          }),
        );
        return made;
      });
    } catch (err: unknown) {
      if (!(err instanceof ReserveShortfallError)) throw err;
      failed = true;
    }
    if (failed) {
      const reason =
        shortfall.some((s) => s.available === 0 && s.requested > 0) &&
        shortfall.every((s) => s.available === 0)
          ? "no_stock_available"
          : "insufficient_stock";
      await this.insertOutboxDirect(
        "inventory.reservation.failed",
        "order",
        orderId,
        ReservationFailedPayloadSchema.parse({
          tenantId,
          orderId,
          correlationId,
          reason,
          shortfall,
        }),
      );
      return { ok: false, reason, shortfall };
    }
    return { ok: true, reservations };
  }

  /**
   * Saga compensation: release the named reservation(s) of an order.
   * Idempotent — already released/expired/consumed reservations are
   * skipped, never double-released. When no reservation ids are given,
   * every active reservation of the order is released. Returns the ids
   * actually released.
   */
  async releaseReservationsForOrder(
    tenantId: string,
    orderId: string,
    reservationIds: string[] | undefined,
    correlationId: string,
    reason: string,
  ): Promise<string[]> {
    let ids = reservationIds ?? [];
    if (ids.length === 0) {
      const result = await this.pool.query<Row>(
        `SELECT id FROM reservations
          WHERE tenant_id = $1 AND order_id = $2 AND status = 'active'`,
        [tenantId, orderId],
      );
      ids = result.rows.map((r) => r["id"] as string);
    }
    const released: string[] = [];
    for (const id of ids) {
      const done = await this.withTx(async (client) => {
        const found = await client.query<Row>(
          `SELECT ${RESERVATION_COLUMNS} FROM reservations
            WHERE tenant_id = $1 AND id = $2 AND order_id = $3 FOR UPDATE`,
          [tenantId, id, orderId],
        );
        const row = found.rows[0];
        if (!row) return false;
        const reservation = mapReservation(row);
        if (reservation.status !== "active") return false;
        if (new Date(reservation.expiresAt).getTime() <= Date.now()) {
          await this.expireLocked(client, row, "expired");
          return false;
        }
        await this.releaseLocked(client, row, reason);
        return true;
      });
      if (done) released.push(id);
    }
    return released;
  }

  // ------------------------------------------------------------- sweeper

  /**
   * Expire every past-due active reservation: status expired, the held
   * remainder released to stock, an expire movement, and a
   * inventory.reservation.released event (reason 'expired') per
   * reservation. Each reservation is expired in its own transaction so
   * one bad row cannot block the rest. Returns the expired reservations.
   */
  async expireDue(): Promise<Reservation[]> {
    const found = await this.pool.query<Row>(
      `SELECT ${RESERVATION_COLUMNS} FROM reservations
        WHERE status = 'active' AND expires_at <= now()
        ORDER BY expires_at ASC LIMIT 100`,
    );
    const expired: Reservation[] = [];
    for (const row of found.rows) {
      const done = await this.withTx(async (client) => {
        const locked = await client.query<Row>(
          `SELECT ${RESERVATION_COLUMNS} FROM reservations WHERE id = $1 FOR UPDATE`,
          [row["id"]],
        );
        const current = locked.rows[0];
        if (!current) return null;
        const reservation = mapReservation(current);
        if (reservation.status !== "active") return null;
        if (new Date(reservation.expiresAt).getTime() > Date.now()) return null;
        return this.expireLocked(client, current, "expired");
      });
      if (done) expired.push(done);
    }
    return expired;
  }

  // ------------------------------------------------------------- helpers

  /**
   * Durable inbox audit trail for a consumed event (the Redis
   * processed-events SET is the live dedup; this is the record).
   * Best effort: a conflict (already recorded) is not an error.
   */
  async recordInboxEvent(eventId: string, eventType: string, aggregateId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO inbox (event_id, event_type, aggregate_id)
       VALUES ($1, $2, $3) ON CONFLICT (event_id) DO NOTHING`,
      [eventId, eventType, aggregateId],
    );
  }

  /** Run fn inside a transaction; any throw rolls back. */
  private async withTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err: unknown) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Lock a reservation row for a write path. 404 when missing; 409 when
   * not active. A row that turned past-due between the pre-check and
   * this lock is refused as expired (the sweeper, or the pre-check on
   * the next call, commits the expiry — expiring here and throwing
   * would roll the expiry back with the transaction).
   */
  private async lockReservation(
    client: PoolClient,
    tenantId: string,
    reservationId: string,
  ): Promise<Row> {
    const found = await client.query<Row>(
      `SELECT ${RESERVATION_COLUMNS} FROM reservations
        WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [tenantId, reservationId],
    );
    const row = found.rows[0];
    if (!row) {
      throw new HttpException(
        { code: "NOT_FOUND", message: "reservation not found" },
        HttpStatus.NOT_FOUND,
      );
    }
    const reservation = mapReservation(row);
    if (reservation.status === "expired") {
      throw reservationExpired(`reservation ${reservationId} has expired`);
    }
    if (reservation.status !== "active") {
      throw reservationNotActive(
        `reservation ${reservationId} is ${reservation.status} and cannot be changed`,
      );
    }
    if (new Date(reservation.expiresAt).getTime() <= Date.now()) {
      throw reservationExpired(`reservation ${reservationId} has expired`);
    }
    return row;
  }

  /**
   * Expire one reservation when it is past due, in its own transaction
   * (committed). Returns true when it expired the reservation.
   */
  private async expireIfPastDue(tenantId: string, reservationId: string): Promise<boolean> {
    return this.withTx(async (client) => {
      const found = await client.query<Row>(
        `SELECT ${RESERVATION_COLUMNS} FROM reservations
          WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, reservationId],
      );
      const row = found.rows[0];
      if (!row) return false;
      const reservation = mapReservation(row);
      if (reservation.status !== "active") return false;
      if (new Date(reservation.expiresAt).getTime() > Date.now()) return false;
      await this.expireLocked(client, row, "expired");
      return true;
    });
  }

  /**
   * Expire a locked, active reservation row: release the held remainder,
   * write the expire movement, mark expired, publish released. The
   * caller owns the transaction. Returns the expired reservation.
   */
  private async expireLocked(client: PoolClient, row: Row, reason: string): Promise<Reservation> {
    const reservation = mapReservation(row);
    const remaining = reservation.qty - reservation.consumedQty;
    await client.query(
      `UPDATE stock SET reserved = reserved - $4, updated_at = now()
        WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3 AND reserved >= $4`,
      [reservation.tenantId, reservation.itemId, reservation.warehouseId, remaining],
    );
    await this.insertMovement(client, {
      tenantId: reservation.tenantId,
      itemId: reservation.itemId,
      warehouseId: reservation.warehouseId,
      kind: "expire",
      qty: -remaining,
      refType: "reservation",
      refId: reservation.id,
      correlationId: reservation.correlationId,
    });
    const saved = await client.query<Row>(
      `UPDATE reservations SET status = 'expired' WHERE id = $1 RETURNING ${RESERVATION_COLUMNS}`,
      [reservation.id],
    );
    await this.insertOutbox(
      client,
      "inventory.reservation.released",
      "reservation",
      reservation.id,
      ReservationReleasedPayloadSchema.parse({
        tenantId: reservation.tenantId,
        orderId: reservation.orderId,
        reservationId: reservation.id,
        correlationId: reservation.correlationId,
        reason,
      }),
    );
    return mapReservation(saved.rows[0] as Row);
  }

  /**
   * Release a locked, active reservation row (explicit release or saga
   * compensation): release the held remainder, write the release
   * movement, mark released, publish released with the given reason.
   * The caller owns the transaction. Returns the released reservation.
   */
  private async releaseLocked(client: PoolClient, row: Row, reason: string): Promise<Reservation> {
    const reservation = mapReservation(row);
    const remaining = reservation.qty - reservation.consumedQty;
    await client.query(
      `UPDATE stock SET reserved = reserved - $4, updated_at = now()
        WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3 AND reserved >= $4`,
      [reservation.tenantId, reservation.itemId, reservation.warehouseId, remaining],
    );
    await this.insertMovement(client, {
      tenantId: reservation.tenantId,
      itemId: reservation.itemId,
      warehouseId: reservation.warehouseId,
      kind: "release",
      qty: -remaining,
      refType: "reservation",
      refId: reservation.id,
      correlationId: reservation.correlationId,
    });
    const saved = await client.query<Row>(
      `UPDATE reservations SET status = 'released' WHERE id = $1 RETURNING ${RESERVATION_COLUMNS}`,
      [reservation.id],
    );
    await this.insertOutbox(
      client,
      "inventory.reservation.released",
      "reservation",
      reservation.id,
      ReservationReleasedPayloadSchema.parse({
        tenantId: reservation.tenantId,
        orderId: reservation.orderId,
        reservationId: reservation.id,
        correlationId: reservation.correlationId,
        reason,
      }),
    );
    return mapReservation(saved.rows[0] as Row);
  }

  /**
   * Tenant default warehouse for an item: the first warehouse_id that has
   * a stock row FOR THAT ITEM. (Per-item, not per-tenant: a tenant-wide
   * "first warehouse with any stock" can point at a warehouse that does
   * not stock this item, which reads as a false shortage — caught live
   * 04/12 when a second run's order resolved to the first run's warehouse.)
   */
  private async defaultWarehouse(
    client: PoolClient,
    tenantId: string,
    itemId: string,
  ): Promise<string | null> {
    const result = await client.query<Row>(
      `SELECT warehouse_id FROM stock WHERE tenant_id = $1 AND item_id = $2 ORDER BY warehouse_id ASC LIMIT 1`,
      [tenantId, itemId],
    );
    const row = result.rows[0];
    return row ? (row["warehouse_id"] as string) : null;
  }

  private async availableIn(
    client: PoolClient,
    tenantId: string,
    itemId: string,
    warehouseId: string,
  ): Promise<number> {
    const result = await client.query<Row>(
      `SELECT on_hand, reserved FROM stock
        WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3`,
      [tenantId, itemId, warehouseId],
    );
    const row = result.rows[0];
    if (!row) return 0;
    return Math.max(0, toInt(row["on_hand"]) - toInt(row["reserved"]));
  }

  /** Best-effort "available" for the REST 409 message (same TX client). */
  private async insufficientMessage(
    client: PoolClient,
    tenantId: string,
    itemId: string,
  ): Promise<string> {
    try {
      const result = await client.query<Row>(
        `SELECT COALESCE(SUM(on_hand - reserved), 0) AS available
          FROM stock WHERE tenant_id = $1 AND item_id = $2`,
        [tenantId, itemId],
      );
      const available = toInt(result.rows[0]?.["available"] ?? 0);
      return `insufficient stock: ${available} units available`;
    } catch {
      return "insufficient stock";
    }
  }

  private async insertMovement(
    client: PoolClient,
    movement: {
      tenantId: string;
      itemId: string;
      warehouseId: string;
      kind: string;
      qty: number;
      refType: string;
      refId: string;
      correlationId: string;
    },
  ): Promise<void> {
    await client.query(
      `INSERT INTO stock_movements
         (tenant_id, item_id, warehouse_id, kind, qty, ref_type, ref_id, correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        movement.tenantId,
        movement.itemId,
        movement.warehouseId,
        movement.kind,
        movement.qty,
        movement.refType,
        movement.refId,
        movement.correlationId,
      ],
    );
  }

  private newEnvelope(
    tenantId: string,
    aggregateId: string,
    payload: unknown,
  ): Record<string, unknown> {
    return {
      eventId: randomUUID(),
      tenantId,
      aggregateId,
      aggregateVersion: 1,
      eventVersion: 1,
      occurredAt: new Date().toISOString(),
      payload,
    };
  }

  private async insertOutbox(
    client: PoolClient,
    eventType: string,
    aggregateType: string,
    aggregateId: string,
    payload: unknown,
  ): Promise<void> {
    const envelope = this.newEnvelope(
      (payload as { tenantId: string }).tenantId,
      aggregateId,
      payload,
    );
    await client.query(
      `INSERT INTO outbox (event_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [envelope.eventId, aggregateType, aggregateId, eventType, JSON.stringify(envelope)],
    );
  }

  /** Outbox write outside any transaction (failed-event path: the reserve TX rolled back). */
  private async insertOutboxDirect(
    eventType: string,
    aggregateType: string,
    aggregateId: string,
    payload: unknown,
  ): Promise<void> {
    try {
      await this.pool.query(
        `INSERT INTO outbox (event_id, aggregate_type, aggregate_id, event_type, payload)
         VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [
          randomUUID(),
          aggregateType,
          aggregateId,
          eventType,
          JSON.stringify(
            this.newEnvelope((payload as { tenantId: string }).tenantId, aggregateId, payload),
          ),
        ],
      );
    } catch (err: unknown) {
      this.logger.error(
        `failed to write ${eventType} outbox event for ${aggregateId}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
}

/** Internal control-flow error: aborts the reserveForOrder TX on shortfall. */
class ReserveShortfallError extends Error {
  constructor() {
    super("reservation shortfall");
  }
}
