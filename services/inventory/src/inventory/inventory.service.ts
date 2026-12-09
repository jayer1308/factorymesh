import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable, Logger } from "@nestjs/common";
import {
  AllocateStockLotsSchema,
  FaultyLotRequestSchema,
  ConsumeReservationSchema,
  CreateReservationSchema,
  QcDisposeRequestSchema,
  QcHoldRequestSchema,
  ProductionOutputSchema,
  QcReleaseRequestSchema,
  QuarantineDisposeRequestSchema,
  QuarantineReceiveRequestSchema,
  QuarantineReleaseRequestSchema,
  ShipmentRestoreRequestSchema,
  ReservationCreatedPayloadSchema,
  ReservationFailedPayloadSchema,
  ReservationReleasedPayloadSchema,
  SettleStockLotsSchema,
  StockShippedPayloadSchema,
  type OrderConfirmedLine,
  type QcHoldReceipt,
  type QcHoldStatus,
  type AllocateStockLotsResult,
  type FaultyLotResult,
  type ProductionOutputResult,
  type QuarantineLevel,
  type QuarantineRecordResult,
  type Reservation,
  type SettleStockLotsLine,
  type StockLevel,
  type StockLot,
  type StockLotAllocation,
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
  return receipt.qtyReceived - receipt.qtyReleased - receipt.qtyReturned - receipt.qtyScrapped;
}

/** Status after a release/dispose moves qty out of the hold. */
function qcHoldStatusAfter(receipt: QcHoldReceipt): QcHoldStatus {
  if (qcHoldRemaining(receipt) === 0) return "closed";
  if (receipt.qtyReleased > 0 || receipt.qtyReturned > 0 || receipt.qtyScrapped > 0) {
    return "partial";
  }
  return "held";
}

// --- Stock lots (M4, GOAL-007) ---
// Shapes come from @factorymesh/contracts (StockLot, StockLotAllocation,
// Allocate/Settle/ProductionOutput schemas); this service owns the tables.

export type { StockLot, StockLotAllocation };
export type LotSettleKind = SettleStockLotsLine["kind"];

/** StockLot including the M7 faulty fields (faultyAt/faultyReason/recallId). */
export type StockLotWithFaulty = StockLot;
export type { FaultyLotResult };

function mapStockLot(row: Row): StockLotWithFaulty {
  const lot: StockLotWithFaulty = {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    itemId: row["item_id"] as string,
    warehouseId: row["warehouse_id"] as string,
    lotCode: row["lot_code"] as string,
    sourceType: row["source_type"] as string,
    sourceId: (row["source_id"] as string | null) ?? null,
    qtyOnHand: toInt(row["qty_on_hand"]),
    qtyAllocated: toInt(row["qty_allocated"]),
    qtyQcHold: toInt(row["qty_qc_hold"]),
    createdAt: toIso(row["created_at"]),
    updatedAt: toIso(row["updated_at"]),
  };
  // Faulty fields are optional: absent on healthy lots and on rows from
  // unit fakes that predate the M7 columns.
  if (row["faulty_at"]) lot.faultyAt = toIso(row["faulty_at"]);
  if (typeof row["faulty_reason"] === "string" && row["faulty_reason"]) {
    lot.faultyReason = row["faulty_reason"];
  }
  if (typeof row["recall_id"] === "string" && row["recall_id"]) {
    lot.recallId = row["recall_id"];
  }
  return lot;
}

function faultyLotBlocked(lotCode: string): HttpException {
  return new HttpException(
    {
      code: "FAULTY_LOT_BLOCKED",
      message: `lot ${lotCode} is declared faulty (recall) and cannot be used`,
    },
    HttpStatus.CONFLICT,
  );
}

function mapLotAllocation(row: Row): StockLotAllocation {
  return {
    id: row["id"] as string,
    lotId: row["lot_id"] as string,
    lotCode: row["lot_code"] as string,
    itemId: row["item_id"] as string,
    warehouseId: row["warehouse_id"] as string,
    qtyAllocated: toInt(row["qty_allocated"]),
    qtyConsumed: toInt(row["qty_consumed"]),
    qtyReturned: toInt(row["qty_returned"]),
    qtyScrapped: toInt(row["qty_scrapped"]),
  };
}

/** Deterministic receipt lot code for a receipt line. */
function receiptLotCode(receiptLineId: string): string {
  return `LOT-${receiptLineId.slice(0, 8).toUpperCase()}`;
}

/** Deterministic finished-goods lot code for a work order (one lot per WO). */
function finishedLotCode(workOrderId: string): string {
  return `FG-${workOrderId.slice(0, 8).toUpperCase()}`;
}

function idempotencyConflict(message: string): HttpException {
  return new HttpException({ code: "IDEMPOTENCY_CONFLICT", message }, HttpStatus.CONFLICT);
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
const LOT_COLUMNS =
  "id, tenant_id, item_id, warehouse_id, lot_code, source_type, source_id, qty_on_hand, qty_allocated, qty_qc_hold, faulty_at, faulty_reason, recall_id, faulty_quarantined_qty, created_at, updated_at";
/** Allocation columns qualified with alias a, plus lot code + faulty flag. */
const ALLOCATION_COLUMNS =
  "a.id, a.tenant_id, a.work_order_id, a.lot_id, a.item_id, a.warehouse_id, a.qty_allocated, a.qty_consumed, a.qty_returned, a.qty_scrapped, a.idempotency_key, a.created_at, a.updated_at, l.lot_code, l.faulty_at AS lot_faulty_at";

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
      // Lot ledger (M4): shipping draws lot qty_on_hand down FIFO
      // (oldest lot first) in the same TX, so finished-goods / material
      // lots track what actually left. Legacy aggregate-only stock (no
      // lot rows, e.g. seeded before M4) may not cover the shipped qty:
      // decrement what lots exist and proceed — shipping must not break
      // because the lot ledger is incomplete.
      await this.decrementLotsFifo(
        client,
        tenantId,
        reservation.itemId,
        reservation.warehouseId,
        qty,
      );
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
        "production_allocate",
        "production_consume",
        "production_return",
        "production_scrap",
        "production_output",
        "shipment_restore",
        "return_quarantine",
        "return_release",
        "return_scrap",
        "return_repair",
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
        // Lot ledger (M4): the receipt is born as a lot in QC-hold.
        // This runs only for a NEW hold (replays return above), so the
        // upsert increment cannot double-count a replay; it only covers
        // a lot_code collision with an existing lot.
        await client.query(
          `INSERT INTO stock_lots
             (tenant_id, item_id, warehouse_id, lot_code, source_type, source_id, qty_qc_hold)
           VALUES ($1, $2, $3, $4, 'receipt', $5, $6)
           ON CONFLICT (tenant_id, lot_code)
           DO UPDATE SET qty_qc_hold = stock_lots.qty_qc_hold + EXCLUDED.qty_qc_hold,
                         updated_at = now()`,
          [
            tenantId,
            input.itemId,
            input.warehouseId,
            receiptLotCode(input.receiptLineId),
            input.receiptLineId,
            input.qty,
          ],
        );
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
      // Lot ledger (M4): qty_qc_hold -> qty_on_hand on the receipt lot
      // (created on the spot for a legacy pre-M4 hold).
      await this.moveQcLot(client, receipt, remaining, input.qty, "release");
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
      // Lot ledger (M4): qty_qc_hold down on the receipt lot (created
      // on the spot for a legacy pre-M4 hold); usable lot qty untouched.
      await this.moveQcLot(client, receipt, remaining, input.qty, "dispose");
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

  // ---------------------------------------------------------- stock lots

  /**
   * Stock lots (M4). Aggregate semantics: stock.on_hand is usable,
   * UNALLOCATED stock. Allocation decrements on_hand (only from
   * available = on_hand - reserved, so reserved units are never
   * allocated) and moves lot qty_on_hand -> qty_allocated. Consume /
   * scrap settle out of qty_allocated with the aggregate unchanged
   * (those units already left usable stock at allocation); return
   * settles lot qty_allocated -> qty_on_hand and increments the
   * aggregate. Production output increments the aggregate and the
   * work order's finished-goods lot. QC-hold lot quantity
   * (qty_qc_hold) is never allocatable: only qty_on_hand counts.
   *
   * Movement sign convention: production_allocate -qty (usable stock
   * leaves into allocation), production_consume -qty and
   * production_scrap -qty (allocated stock leaves for good — the
   * ledger records the allocated quantity leaving, even though usable
   * stock already dropped at allocation), production_return +qty
   * (allocated stock returns to usable), production_output +qty
   * (finished goods enter usable stock). ref_type 'work_order',
   * correlation_id = the request idempotency key.
   */

  /** List lots, oldest first, optionally filtered by item/warehouse. */
  async listStockLots(
    tenantId: string,
    filters: { itemId?: string; warehouseId?: string },
  ): Promise<StockLot[]> {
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
      `SELECT ${LOT_COLUMNS} FROM stock_lots WHERE ${conditions.join(" AND ")}
       ORDER BY created_at ASC, id ASC LIMIT 500`,
      params,
    );
    return result.rows.map(mapStockLot);
  }

  /**
   * Declare a lot faulty (M7 R-1/R-2, recall): mark faulty_at/reason/
   * recall_id and move its remaining usable qty_on_hand into aggregate
   * quarantine (stock.quarantine += qty, stock.on_hand -= qty, lot
   * qty_on_hand -> 0), movement faulty_lot_quarantine +qty. From this
   * moment allocation (explicit + FIFO), shipping draw-down and QC
   * release of the lot are refused; qty_qc_hold stays (dispose still
   * allowed) and qty_allocated stays out (a later settle-return of
   * this lot lands in quarantine, see settleLots).
   *
   * Idempotent: re-declaring moves only what is still on the lot
   * (normally 0) and returns quarantinedQty as the exact total moved
   * for the lot (faulty_quarantined_qty), so a replayed recall declare
   * reports the same number. The first declaration's faulty_at/reason
   * win; a recall_id is filled in when the first call had none.
   *
   * Reservation cap: the move never takes on_hand below reserved (the
   * reserved <= on_hand CHECK); if reservations currently cover part
   * of the lot qty, only the available part moves now and the rest
   * stays on the (blocked) lot until a re-declare after the
   * reservations clear. qtyOnHand in the result reports the remainder.
   */
  async quarantineFaultyLot(
    tenantId: string,
    lotId: string,
    body: unknown,
  ): Promise<FaultyLotResult> {
    const parsed = FaultyLotRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid faulty-lot request");
    }
    const { reason, recallId } = parsed.data;
    if (!isUuid(lotId)) {
      throw new HttpException(
        { code: "LOT_NOT_FOUND", message: `stock lot ${lotId} not found` },
        HttpStatus.NOT_FOUND,
      );
    }
    return this.withTx(async (client) => {
      const preRead = await client.query<Row>(
        `SELECT ${LOT_COLUMNS} FROM stock_lots
          WHERE tenant_id = $1 AND id = $2`,
        [tenantId, lotId],
      );
      const preRow = preRead.rows[0];
      if (!preRow) {
        throw new HttpException(
          { code: "LOT_NOT_FOUND", message: `stock lot ${lotId} not found` },
          HttpStatus.NOT_FOUND,
        );
      }
      // Stock row before lot row: the same lock order as allocate /
      // consume / QC, so concurrent paths cannot deadlock.
      const stockFound = await client.query<Row>(
        `SELECT ${STOCK_COLUMNS} FROM stock
          WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3 FOR UPDATE`,
        [tenantId, preRow["item_id"], preRow["warehouse_id"]],
      );
      const locked = await client.query<Row>(
        `SELECT ${LOT_COLUMNS} FROM stock_lots
          WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, lotId],
      );
      const row = locked.rows[0];
      if (!row) {
        throw new HttpException(
          { code: "LOT_NOT_FOUND", message: `stock lot ${lotId} not found` },
          HttpStatus.NOT_FOUND,
        );
      }
      const lot = mapStockLot(row);
      const alreadyQuarantined = toInt(row["faulty_quarantined_qty"] ?? 0);
      const stockRow = stockFound.rows[0];
      const available = stockRow
        ? Math.max(0, toInt(stockRow["on_hand"]) - toInt(stockRow["reserved"]))
        : 0;
      // No aggregate row at all (legacy drift): nothing to move from,
      // but the lot is still marked faulty below.
      const moveQty = stockRow ? Math.min(lot.qtyOnHand, available) : 0;
      if (moveQty > 0) {
        const updated = await client.query<Row>(
          `UPDATE stock SET on_hand = on_hand - $4,
                  quarantine = COALESCE(quarantine, 0) + $4,
                  updated_at = now()
            WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3
              AND (on_hand - reserved) >= $4
            RETURNING ${STOCK_COLUMNS}`,
          [tenantId, lot.itemId, lot.warehouseId, moveQty],
        );
        if ((updated.rowCount ?? 0) === 0) {
          throw insufficientStock(
            `aggregate stock cannot cover quarantining ${moveQty} units of lot ${lot.lotCode}`,
          );
        }
      }
      const saved = await client.query<Row>(
        `UPDATE stock_lots
            SET qty_on_hand = qty_on_hand - $2,
                faulty_at = COALESCE(faulty_at, now()),
                faulty_reason = COALESCE(faulty_reason, $3),
                recall_id = COALESCE(recall_id, $4),
                faulty_quarantined_qty = COALESCE(faulty_quarantined_qty, 0) + $2,
                updated_at = now()
          WHERE id = $1 AND qty_on_hand >= $2
          RETURNING ${LOT_COLUMNS}`,
        [lotId, moveQty, reason, recallId ?? null],
      );
      if ((saved.rowCount ?? 0) === 0) {
        throw insufficientStock(`lot ${lot.lotCode} qty cannot cover the quarantine move`);
      }
      if (moveQty > 0) {
        await this.insertMovement(client, {
          tenantId,
          itemId: lot.itemId,
          warehouseId: lot.warehouseId,
          kind: "faulty_lot_quarantine",
          qty: moveQty,
          refType: "stock_lot",
          refId: lotId,
          correlationId: recallId ? String(recallId) : lotId,
        });
      }
      const after = mapStockLot(saved.rows[0] as Row);
      return {
        lotId: lot.id,
        lotCode: lot.lotCode,
        itemId: lot.itemId,
        warehouseId: lot.warehouseId,
        quarantinedQty: alreadyQuarantined + moveQty,
        qtyOnHand: after.qtyOnHand,
      };
    });
  }

  /**
   * Allocate lot quantities to a work order, all lines in one TX.
   * Explicit lotId draws only from that lot (must match item/warehouse
   * and cover the qty from qty_on_hand — QC-hold never counts);
   * otherwise FIFO across lots (oldest first). The aggregate guard is
   * a conditional UPDATE per item/warehouse: (on_hand - reserved) must
   * cover the total, and on_hand drops by the allocated total.
   * Idempotent on (tenant, idempotencyKey): a replay returns the
   * existing allocations unchanged.
   */
  async allocateLots(tenantId: string, body: unknown): Promise<AllocateStockLotsResult> {
    const parsed = AllocateStockLotsSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid allocate request");
    }
    const { workOrderId, idempotencyKey, lines } = parsed.data;
    return this.withTx(async (client) => {
      await this.advisoryLock(client, `${tenantId}:allocate:${idempotencyKey}`);
      const existing = await client.query<Row>(
        `SELECT ${ALLOCATION_COLUMNS} FROM stock_lot_allocations a
          JOIN stock_lots l ON l.id = a.lot_id
          WHERE a.tenant_id = $1 AND a.idempotency_key = $2
          ORDER BY a.created_at ASC, a.id ASC`,
        [tenantId, idempotencyKey],
      );
      if (existing.rows.length > 0) {
        if (existing.rows.some((row) => row["work_order_id"] !== workOrderId)) {
          throw idempotencyConflict(
            `idempotencyKey ${idempotencyKey} was already used for another work order`,
          );
        }
        return { allocations: existing.rows.map(mapLotAllocation) };
      }

      // Faulty-lot block (M7 R-2): an explicitly named faulty lot is
      // refused before anything moves. This unlocked pre-read only
      // decides the error code; the locked re-read below re-checks, so
      // a lot declared faulty mid-request is still never allocated.
      for (const line of lines) {
        if (line.lotId === undefined) continue;
        const found = await client.query<Row>(
          `SELECT ${LOT_COLUMNS} FROM stock_lots
            WHERE tenant_id = $1 AND id = $2`,
          [tenantId, line.lotId],
        );
        const row = found.rows[0];
        if (row && row["faulty_at"]) throw faultyLotBlocked(String(row["lot_code"]));
      }

      // Aggregate guard first (also locks the stock rows before the lot
      // rows, the same lock order as consume / QC / output).
      const totals = new Map<string, { itemId: string; warehouseId: string; qty: number }>();
      for (const line of lines) {
        const key = `${line.itemId}|${line.warehouseId}`;
        const total = totals.get(key) ?? {
          itemId: line.itemId,
          warehouseId: line.warehouseId,
          qty: 0,
        };
        total.qty += line.qty;
        totals.set(key, total);
      }
      const sortedTotals = [...totals.values()].sort((a, b) =>
        `${a.itemId}|${a.warehouseId}`.localeCompare(`${b.itemId}|${b.warehouseId}`),
      );
      for (const total of sortedTotals) {
        const updated = await client.query<Row>(
          `UPDATE stock SET on_hand = on_hand - $4, updated_at = now()
            WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3
              AND (on_hand - reserved) >= $4
            RETURNING ${STOCK_COLUMNS}`,
          [tenantId, total.itemId, total.warehouseId, total.qty],
        );
        if ((updated.rowCount ?? 0) === 0) {
          throw insufficientStock(
            `insufficient available stock to allocate ${total.qty} units of item ${total.itemId}`,
          );
        }
      }

      // Plan lot chunks, merging repeated draws on the same lot (the
      // allocation unique key is per lot). Planned quantities reduce
      // what later lines in this request may take from a lot.
      const planned = new Map<string, { lot: StockLotWithFaulty; qty: number }>();
      const plannedQty = (lotId: string): number => planned.get(lotId)?.qty ?? 0;
      const planChunk = (lot: StockLotWithFaulty, qty: number): void => {
        const entry = planned.get(lot.id) ?? { lot, qty: 0 };
        entry.qty += qty;
        planned.set(lot.id, entry);
      };
      for (const line of lines) {
        if (line.lotId !== undefined) {
          const found = await client.query<Row>(
            `SELECT ${LOT_COLUMNS} FROM stock_lots
              WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
            [tenantId, line.lotId],
          );
          const row = found.rows[0];
          if (!row) {
            throw new HttpException(
              { code: "NOT_FOUND", message: `stock lot ${line.lotId} not found` },
              HttpStatus.NOT_FOUND,
            );
          }
          const lot = mapStockLot(row);
          if (lot.faultyAt) throw faultyLotBlocked(lot.lotCode);
          if (
            lot.itemId !== line.itemId ||
            lot.warehouseId !== line.warehouseId ||
            lot.qtyOnHand - plannedQty(lot.id) < line.qty
          ) {
            throw insufficientStock(
              `lot ${lot.lotCode} cannot cover ${line.qty} units for this allocation`,
            );
          }
          planChunk(lot, line.qty);
          continue;
        }
        const found = await client.query<Row>(
          `SELECT ${LOT_COLUMNS} FROM stock_lots
            WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3
              AND qty_on_hand > 0 AND faulty_at IS NULL
            ORDER BY created_at ASC, id ASC FOR UPDATE`,
          [tenantId, line.itemId, line.warehouseId],
        );
        let remaining = line.qty;
        for (const row of found.rows) {
          if (remaining === 0) break;
          const lot = mapStockLot(row);
          // Belt and braces (M7 R-2): FIFO never draws a faulty lot,
          // even if a row somehow carries faulty_at past the WHERE.
          if (lot.faultyAt) continue;
          const take = Math.min(lot.qtyOnHand - plannedQty(lot.id), remaining);
          if (take <= 0) continue;
          planChunk(lot, take);
          remaining -= take;
        }
        if (remaining > 0) {
          throw insufficientStock(
            `insufficient lot stock to allocate ${line.qty} units of item ${line.itemId}`,
          );
        }
      }

      const allocations: StockLotAllocation[] = [];
      for (const { lot, qty } of planned.values()) {
        const updated = await client.query<Row>(
          `UPDATE stock_lots
              SET qty_on_hand = qty_on_hand - $2, qty_allocated = qty_allocated + $2,
                  updated_at = now()
            WHERE id = $1 AND qty_on_hand >= $2
            RETURNING ${LOT_COLUMNS}`,
          [lot.id, qty],
        );
        if ((updated.rowCount ?? 0) === 0) {
          throw insufficientStock(`lot ${lot.lotCode} cannot cover ${qty} units`);
        }
        const inserted = await client.query<Row>(
          `INSERT INTO stock_lot_allocations
             (tenant_id, work_order_id, lot_id, item_id, warehouse_id, qty_allocated, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, tenant_id, work_order_id, lot_id, item_id, warehouse_id,
                     qty_allocated, qty_consumed, qty_returned, qty_scrapped,
                     idempotency_key, created_at, updated_at`,
          [tenantId, workOrderId, lot.id, lot.itemId, lot.warehouseId, qty, idempotencyKey],
        );
        allocations.push(mapLotAllocation({ ...(inserted.rows[0] as Row), lot_code: lot.lotCode }));
      }
      for (const total of sortedTotals) {
        await this.insertMovement(client, {
          tenantId,
          itemId: total.itemId,
          warehouseId: total.warehouseId,
          kind: "production_allocate",
          qty: -total.qty,
          refType: "work_order",
          refId: workOrderId,
          correlationId: idempotencyKey,
        });
      }
      return { allocations };
    });
  }

  /**
   * Settle allocated quantities: consume / scrap (lot qty_allocated
   * down, aggregate unchanged) or return (lot qty_allocated ->
   * qty_on_hand, aggregate on_hand up). Cumulative
   * consumed + returned + scrapped may never exceed allocated (409).
   * Idempotent per (tenant, idempotencyKey, allocation, kind): a
   * replay returns the current allocations without double-applying.
   */
  async settleLots(tenantId: string, body: unknown): Promise<AllocateStockLotsResult> {
    const parsed = SettleStockLotsSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid settle request");
    }
    const { workOrderId, idempotencyKey, lines } = parsed.data;
    const settleColumn: Record<LotSettleKind, string> = {
      consume: "qty_consumed",
      scrap: "qty_scrapped",
      return: "qty_returned",
    };
    const movementKind: Record<LotSettleKind, string> = {
      consume: "production_consume",
      scrap: "production_scrap",
      return: "production_return",
    };
    return this.withTx(async (client) => {
      await this.advisoryLock(client, `${tenantId}:settle:${idempotencyKey}`);
      // Pre-read the allocations (404 for unknown / other work order),
      // then lock return-settle stock rows before allocation/lot rows
      // (same stock-before-lot lock order as allocate / consume).
      const known = new Map<string, StockLotAllocation>();
      for (const line of lines) {
        if (known.has(line.allocationId)) continue;
        const found = await client.query<Row>(
          `SELECT ${ALLOCATION_COLUMNS} FROM stock_lot_allocations a
            JOIN stock_lots l ON l.id = a.lot_id
            WHERE a.tenant_id = $1 AND a.id = $2 AND a.work_order_id = $3`,
          [tenantId, line.allocationId, workOrderId],
        );
        const row = found.rows[0];
        if (!row) {
          throw new HttpException(
            { code: "NOT_FOUND", message: `lot allocation ${line.allocationId} not found` },
            HttpStatus.NOT_FOUND,
          );
        }
        known.set(line.allocationId, mapLotAllocation(row));
      }
      const stockKeys = new Map<string, { itemId: string; warehouseId: string }>();
      for (const line of lines) {
        if (line.kind !== "return") continue;
        const allocation = known.get(line.allocationId) as StockLotAllocation;
        stockKeys.set(`${allocation.itemId}|${allocation.warehouseId}`, {
          itemId: allocation.itemId,
          warehouseId: allocation.warehouseId,
        });
      }
      for (const key of [...stockKeys.keys()].sort()) {
        const { itemId, warehouseId } = stockKeys.get(key) as {
          itemId: string;
          warehouseId: string;
        };
        await client.query(
          `SELECT ${STOCK_COLUMNS} FROM stock
            WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3 FOR UPDATE`,
          [tenantId, itemId, warehouseId],
        );
      }

      const result = new Map<string, StockLotAllocation>();
      for (const line of lines) {
        const locked = await client.query<Row>(
          `SELECT ${ALLOCATION_COLUMNS} FROM stock_lot_allocations a
            JOIN stock_lots l ON l.id = a.lot_id
            WHERE a.tenant_id = $1 AND a.id = $2 AND a.work_order_id = $3
            FOR UPDATE OF a`,
          [tenantId, line.allocationId, workOrderId],
        );
        const row = locked.rows[0];
        if (!row) {
          throw new HttpException(
            { code: "NOT_FOUND", message: `lot allocation ${line.allocationId} not found` },
            HttpStatus.NOT_FOUND,
          );
        }
        const allocation = mapLotAllocation(row);
        const settled = await client.query<Row>(
          `SELECT id FROM stock_lot_settlements
            WHERE tenant_id = $1 AND idempotency_key = $2 AND allocation_id = $3 AND kind = $4`,
          [tenantId, idempotencyKey, line.allocationId, line.kind],
        );
        if (settled.rows.length > 0) {
          // Replay of an already-applied settlement: no double-apply.
          result.set(line.allocationId, allocation);
          continue;
        }
        const alreadySettled =
          allocation.qtyConsumed + allocation.qtyReturned + allocation.qtyScrapped;
        if (alreadySettled + line.qty > allocation.qtyAllocated) {
          throw new HttpException(
            {
              code: "ALLOCATION_OVER_SETTLED",
              message:
                `cannot ${line.kind} ${line.qty} units: allocation ${line.allocationId} ` +
                `has ${allocation.qtyAllocated - alreadySettled} of ${allocation.qtyAllocated} unsettled`,
            },
            HttpStatus.CONFLICT,
          );
        }
        // M7: units returned from a faulty lot never re-enter usable
        // stock — they land in quarantine (aggregate + lot total),
        // exactly like the lot's remaining on-hand qty at declare time.
        const faultyReturn = line.kind === "return" && row["lot_faulty_at"] != null;
        const lotUpdated = await client.query<Row>(
          faultyReturn
            ? `UPDATE stock_lots
                  SET qty_allocated = qty_allocated - $2,
                      faulty_quarantined_qty = COALESCE(faulty_quarantined_qty, 0) + $2,
                      updated_at = now()
                WHERE id = $1 AND qty_allocated >= $2
                RETURNING ${LOT_COLUMNS}`
            : line.kind === "return"
              ? `UPDATE stock_lots
                  SET qty_allocated = qty_allocated - $2, qty_on_hand = qty_on_hand + $2,
                      updated_at = now()
                WHERE id = $1 AND qty_allocated >= $2
                RETURNING ${LOT_COLUMNS}`
              : `UPDATE stock_lots
                  SET qty_allocated = qty_allocated - $2, updated_at = now()
                WHERE id = $1 AND qty_allocated >= $2
                RETURNING ${LOT_COLUMNS}`,
          [allocation.lotId, line.qty],
        );
        if ((lotUpdated.rowCount ?? 0) === 0) {
          throw insufficientStock(`lot ${allocation.lotCode} allocated qty cannot cover settle`);
        }
        if (faultyReturn) {
          await client.query(
            `INSERT INTO stock (tenant_id, item_id, warehouse_id, on_hand, reserved, qc_hold, quarantine)
             VALUES ($1, $2, $3, 0, 0, 0, $4)
             ON CONFLICT (tenant_id, item_id, warehouse_id)
             DO UPDATE SET quarantine = COALESCE(stock.quarantine, 0) + EXCLUDED.quarantine,
                           updated_at = now()`,
            [tenantId, allocation.itemId, allocation.warehouseId, line.qty],
          );
        } else if (line.kind === "return") {
          await client.query(
            `INSERT INTO stock (tenant_id, item_id, warehouse_id, on_hand, reserved, qc_hold)
             VALUES ($1, $2, $3, $4, 0, 0)
             ON CONFLICT (tenant_id, item_id, warehouse_id)
             DO UPDATE SET on_hand = stock.on_hand + EXCLUDED.on_hand, updated_at = now()`,
            [tenantId, allocation.itemId, allocation.warehouseId, line.qty],
          );
        }
        const saved = await client.query<Row>(
          `UPDATE stock_lot_allocations
              SET ${settleColumn[line.kind]} = ${settleColumn[line.kind]} + $2, updated_at = now()
            WHERE id = $1
            RETURNING id, tenant_id, work_order_id, lot_id, item_id, warehouse_id,
                      qty_allocated, qty_consumed, qty_returned, qty_scrapped,
                      idempotency_key, created_at, updated_at`,
          [line.allocationId, line.qty],
        );
        await client.query(
          `INSERT INTO stock_lot_settlements
             (tenant_id, idempotency_key, allocation_id, kind, qty, reason)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [tenantId, idempotencyKey, line.allocationId, line.kind, line.qty, line.reason ?? null],
        );
        await this.insertMovement(client, {
          tenantId,
          itemId: allocation.itemId,
          warehouseId: allocation.warehouseId,
          kind: faultyReturn ? "faulty_lot_quarantine" : movementKind[line.kind],
          qty: line.kind === "return" ? line.qty : -line.qty,
          refType: "work_order",
          refId: workOrderId,
          correlationId: idempotencyKey,
        });
        result.set(
          line.allocationId,
          mapLotAllocation({ ...(saved.rows[0] as Row), lot_code: allocation.lotCode }),
        );
      }
      return { allocations: [...result.values()] };
    });
  }

  /**
   * Record finished-goods output of a work order: aggregate on_hand up
   * and the work order's FG lot (one lot per work order, incremented)
   * up by the same qty, in one TX. Idempotent on
   * (tenant, idempotencyKey): a replay returns the lot and current
   * stock without double-counting.
   */
  async productionOutput(tenantId: string, body: unknown): Promise<ProductionOutputResult> {
    const parsed = ProductionOutputSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(
        parsed.error.issues[0]?.message ?? "invalid production-output request",
      );
    }
    const { workOrderId, itemId, warehouseId, qty, idempotencyKey } = parsed.data;
    return this.withTx(async (client) => {
      await this.advisoryLock(client, `${tenantId}:output-wo:${workOrderId}`);
      await this.advisoryLock(client, `${tenantId}:output:${idempotencyKey}`);
      const existing = await client.query<Row>(
        `SELECT id, tenant_id, work_order_id, item_id, warehouse_id, lot_id, qty,
                idempotency_key, created_at
           FROM production_outputs
          WHERE tenant_id = $1 AND idempotency_key = $2`,
        [tenantId, idempotencyKey],
      );
      const prior = existing.rows[0];
      if (prior) {
        if (
          prior["work_order_id"] !== workOrderId ||
          prior["item_id"] !== itemId ||
          prior["warehouse_id"] !== warehouseId ||
          toInt(prior["qty"]) !== qty
        ) {
          throw idempotencyConflict(
            `idempotencyKey ${idempotencyKey} was already used for a different production output`,
          );
        }
        const lot = await this.lotById(client, tenantId, prior["lot_id"] as string);
        const stock = await this.stockLevel(client, tenantId, itemId, warehouseId);
        return { lot, stock };
      }

      const stockUpdated = await client.query<Row>(
        `INSERT INTO stock (tenant_id, item_id, warehouse_id, on_hand, reserved, qc_hold)
         VALUES ($1, $2, $3, $4, 0, 0)
         ON CONFLICT (tenant_id, item_id, warehouse_id)
         DO UPDATE SET on_hand = stock.on_hand + EXCLUDED.on_hand, updated_at = now()
         RETURNING ${STOCK_COLUMNS}`,
        [tenantId, itemId, warehouseId, qty],
      );
      let stock = mapStockLevel(stockUpdated.rows[0] as Row);
      let movementKind = "production_output";

      const lotCode = finishedLotCode(workOrderId);
      const foundLot = await client.query<Row>(
        `SELECT ${LOT_COLUMNS} FROM stock_lots
          WHERE tenant_id = $1 AND lot_code = $2 FOR UPDATE`,
        [tenantId, lotCode],
      );
      let lot: StockLot;
      const lotRow = foundLot.rows[0];
      if (lotRow) {
        const current = mapStockLot(lotRow);
        if (
          current.itemId !== itemId ||
          current.warehouseId !== warehouseId ||
          current.sourceType !== "work_order" ||
          current.sourceId !== workOrderId
        ) {
          throw idempotencyConflict(
            `finished-goods lot ${lotCode} already exists for a different item, warehouse or work order`,
          );
        }
        if (current.faultyAt) {
          // M7: output into an already-faulty FG lot (recall declared
          // mid-production) never becomes usable stock — the qty just
          // added to aggregate on_hand moves straight to quarantine
          // and the lot's quarantined total grows instead of qty_on_hand.
          const moved = await client.query<Row>(
            `UPDATE stock
                SET on_hand = on_hand - $4,
                    quarantine = COALESCE(quarantine, 0) + $4,
                    updated_at = now()
              WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3
              RETURNING ${STOCK_COLUMNS}`,
            [tenantId, itemId, warehouseId, qty],
          );
          stock = mapStockLevel(moved.rows[0] as Row);
          const updated = await client.query<Row>(
            `UPDATE stock_lots
                SET faulty_quarantined_qty = COALESCE(faulty_quarantined_qty, 0) + $2,
                    updated_at = now()
              WHERE id = $1 RETURNING ${LOT_COLUMNS}`,
            [current.id, qty],
          );
          lot = mapStockLot(updated.rows[0] as Row);
          movementKind = "faulty_lot_quarantine";
        } else {
          const updated = await client.query<Row>(
            `UPDATE stock_lots SET qty_on_hand = qty_on_hand + $2, updated_at = now()
              WHERE id = $1 RETURNING ${LOT_COLUMNS}`,
            [current.id, qty],
          );
          lot = mapStockLot(updated.rows[0] as Row);
        }
      } else {
        const inserted = await client.query<Row>(
          `INSERT INTO stock_lots
             (tenant_id, item_id, warehouse_id, lot_code, source_type, source_id, qty_on_hand)
           VALUES ($1, $2, $3, $4, 'work_order', $5, $6)
           RETURNING ${LOT_COLUMNS}`,
          [tenantId, itemId, warehouseId, lotCode, workOrderId, qty],
        );
        lot = mapStockLot(inserted.rows[0] as Row);
      }
      await client.query(
        `INSERT INTO production_outputs
           (tenant_id, work_order_id, item_id, warehouse_id, lot_id, qty, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [tenantId, workOrderId, itemId, warehouseId, lot.id, qty, idempotencyKey],
      );
      await this.insertMovement(client, {
        tenantId,
        itemId,
        warehouseId,
        kind: movementKind,
        qty,
        refType: "work_order",
        refId: workOrderId,
        correlationId: idempotencyKey,
      });
      return { lot, stock };
    });
  }

  /** Serialize same-key idempotent requests inside their transactions. */
  private async advisoryLock(client: PoolClient, key: string): Promise<void> {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [key]);
  }

  private async lotById(client: PoolClient, tenantId: string, lotId: string): Promise<StockLot> {
    const found = await client.query<Row>(
      `SELECT ${LOT_COLUMNS} FROM stock_lots WHERE tenant_id = $1 AND id = $2`,
      [tenantId, lotId],
    );
    const row = found.rows[0];
    if (!row) {
      throw new HttpException(
        { code: "NOT_FOUND", message: `stock lot ${lotId} not found` },
        HttpStatus.NOT_FOUND,
      );
    }
    return mapStockLot(row);
  }

  private async stockLevel(
    client: PoolClient,
    tenantId: string,
    itemId: string,
    warehouseId: string,
  ): Promise<StockLevel> {
    const found = await client.query<Row>(
      `SELECT ${STOCK_COLUMNS} FROM stock
        WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3`,
      [tenantId, itemId, warehouseId],
    );
    const row = found.rows[0];
    if (!row) {
      return { tenantId, itemId, warehouseId, onHand: 0, reserved: 0, qcHold: 0, available: 0 };
    }
    return mapStockLevel(row);
  }

  /**
   * Shipping lot draw-down (M4): decrement lot qty_on_hand FIFO
   * (oldest created_at first), skipping faulty lots (M7 R-2: a faulty
   * lot's qty never ships). If lots cover less than qty (legacy
   * aggregate-only stock), decrement what exists and proceed — the
   * aggregate stock row, already updated by the caller, is the
   * shipping authority; the lot ledger must not break shipping.
   */
  private async decrementLotsFifo(
    client: PoolClient,
    tenantId: string,
    itemId: string,
    warehouseId: string,
    qty: number,
  ): Promise<void> {
    const found = await client.query<Row>(
      `SELECT id, qty_on_hand FROM stock_lots
        WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3
          AND qty_on_hand > 0 AND faulty_at IS NULL
        ORDER BY created_at ASC, id ASC FOR UPDATE`,
      [tenantId, itemId, warehouseId],
    );
    let remaining = qty;
    for (const row of found.rows) {
      if (remaining === 0) break;
      const take = Math.min(toInt(row["qty_on_hand"]), remaining);
      if (take <= 0) continue;
      await client.query(
        `UPDATE stock_lots SET qty_on_hand = qty_on_hand - $2, updated_at = now()
          WHERE id = $1 AND qty_on_hand >= $2`,
        [row["id"], take],
      );
      remaining -= take;
    }
  }

  /**
   * Move a QC-hold quantity on the receipt lot: release moves
   * qty_qc_hold -> qty_on_hand, dispose moves qty_qc_hold down only.
   * A legacy hold (recorded before M4, so no lot row) gets its lot
   * created here with qty_qc_hold = the ledger remaining before this
   * move, so the lot can never go negative; likewise a lot whose
   * qty_qc_hold drifted below the ledger remaining is reconciled up
   * to the ledger (the qc_hold_receipts ledger is the authority).
   */
  private async moveQcLot(
    client: PoolClient,
    receipt: QcHoldReceipt,
    remainingBefore: number,
    qty: number,
    mode: "release" | "dispose",
  ): Promise<void> {
    const found = await client.query<Row>(
      `SELECT ${LOT_COLUMNS} FROM stock_lots
        WHERE tenant_id = $1 AND source_type = 'receipt' AND source_id = $2 FOR UPDATE`,
      [receipt.tenantId, receipt.receiptLineId],
    );
    let lotId: string;
    const row = found.rows[0];
    if (!row) {
      const inserted = await client.query<Row>(
        `INSERT INTO stock_lots
           (tenant_id, item_id, warehouse_id, lot_code, source_type, source_id, qty_qc_hold)
         VALUES ($1, $2, $3, $4, 'receipt', $5, $6)
         ON CONFLICT (tenant_id, lot_code)
         DO UPDATE SET qty_qc_hold = GREATEST(stock_lots.qty_qc_hold, EXCLUDED.qty_qc_hold),
                       updated_at = now()
         RETURNING ${LOT_COLUMNS}`,
        [
          receipt.tenantId,
          receipt.itemId,
          receipt.warehouseId,
          receiptLotCode(receipt.receiptLineId),
          receipt.receiptLineId,
          remainingBefore,
        ],
      );
      lotId = (inserted.rows[0] as Row)["id"] as string;
      // ON CONFLICT may have returned an existing faulty lot.
      if (mode === "release" && (inserted.rows[0] as Row)["faulty_at"]) {
        throw faultyLotBlocked(String((inserted.rows[0] as Row)["lot_code"]));
      }
    } else {
      const lot = mapStockLot(row);
      // M7 R-2/R-4: QC release of a faulty lot is refused (the throw
      // rolls back the aggregate qc_hold -> on_hand move with it);
      // dispose stays allowed.
      if (mode === "release" && lot.faultyAt) throw faultyLotBlocked(lot.lotCode);
      lotId = lot.id;
      if (lot.qtyQcHold < qty) {
        await client.query(
          `UPDATE stock_lots SET qty_qc_hold = $2, updated_at = now() WHERE id = $1`,
          [lotId, remainingBefore],
        );
      }
    }
    const updated = await client.query<Row>(
      mode === "release"
        ? `UPDATE stock_lots
              SET qty_qc_hold = qty_qc_hold - $2, qty_on_hand = qty_on_hand + $2,
                  updated_at = now()
            WHERE id = $1 AND qty_qc_hold >= $2
            RETURNING ${LOT_COLUMNS}`
        : `UPDATE stock_lots
              SET qty_qc_hold = qty_qc_hold - $2, updated_at = now()
            WHERE id = $1 AND qty_qc_hold >= $2
            RETURNING ${LOT_COLUMNS}`,
      [lotId, qty],
    );
    if ((updated.rowCount ?? 0) === 0) {
      throw qcHoldInsufficient("QC-hold lot cannot cover the move");
    }
  }

  // ------------------------------------------- M5 delivery stock

  /**
   * Reverse one reservation consume (failed-delivery return-to-stock,
   * M5 R-2): on_hand += qty, reserved += qty, consumed_qty -= qty
   * (status back to active when it was consumed), lots restored
   * FIFO-reverse (newest lot first, tolerating legacy lot-less stock),
   * movement shipment_restore +qty. Exactly once per idempotencyKey:
   * a replay returns the recorded result; the same key with a
   * different reservation/qty is 409 IDEMPOTENCY_CONFLICT; restoring
   * more than was consumed is 409 SHIPMENT_RESTORE_CONFLICT.
   */
  async shipmentRestore(
    tenantId: string,
    body: unknown,
  ): Promise<Reservation & { restoredQty: number; onHand: number; reserved: number }> {
    const parsed = ShipmentRestoreRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid shipment-restore");
    }
    const input = parsed.data;
    return this.withTx(async (client) => {
      await this.advisoryLock(client, `${tenantId}:shipment-restore:${input.idempotencyKey}`);
      const replay = await client.query<Row>(
        `SELECT * FROM shipment_restores WHERE tenant_id = $1 AND idempotency_key = $2`,
        [tenantId, input.idempotencyKey],
      );
      const replayRow = replay.rows[0];
      if (replayRow) {
        if (
          replayRow["reservation_id"] !== input.reservationId ||
          toInt(replayRow["qty"]) !== input.qty
        ) {
          throw idempotencyConflict(
            `idempotency key ${input.idempotencyKey} already used for a different restore`,
          );
        }
        const stored = replayRow["result"];
        const result =
          typeof stored === "string" ? (JSON.parse(stored) as Record<string, unknown>) : stored;
        return result as Reservation & { restoredQty: number; onHand: number; reserved: number };
      }
      const found = await client.query<Row>(
        `SELECT ${RESERVATION_COLUMNS} FROM reservations
          WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, input.reservationId],
      );
      const row = found.rows[0];
      if (!row) {
        throw new HttpException(
          { code: "NOT_FOUND", message: "reservation not found" },
          HttpStatus.NOT_FOUND,
        );
      }
      const reservation = mapReservation(row);
      if (reservation.status !== "active" && reservation.status !== "consumed") {
        throw new HttpException(
          {
            code: "SHIPMENT_RESTORE_CONFLICT",
            message: `reservation ${input.reservationId} is ${reservation.status} and cannot be restored`,
          },
          HttpStatus.CONFLICT,
        );
      }
      if (input.qty > reservation.consumedQty) {
        throw new HttpException(
          {
            code: "SHIPMENT_RESTORE_CONFLICT",
            message: `cannot restore ${input.qty} units: only ${reservation.consumedQty} consumed on reservation ${input.reservationId}`,
          },
          HttpStatus.CONFLICT,
        );
      }
      const updatedStock = await client.query<Row>(
        `UPDATE stock SET on_hand = on_hand + $4, reserved = reserved + $4, updated_at = now()
          WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3
          RETURNING ${STOCK_COLUMNS}`,
        [tenantId, reservation.itemId, reservation.warehouseId, input.qty],
      );
      const stockRow = updatedStock.rows[0];
      if (!stockRow) {
        throw new HttpException(
          { code: "SHIPMENT_RESTORE_CONFLICT", message: "stock row cannot cover the restore" },
          HttpStatus.CONFLICT,
        );
      }
      await this.incrementNewestLot(
        client,
        tenantId,
        reservation.itemId,
        reservation.warehouseId,
        input.qty,
      );
      const consumedQty = reservation.consumedQty - input.qty;
      const saved = await client.query<Row>(
        `UPDATE reservations SET consumed_qty = $2, status = 'active' WHERE id = $1
         RETURNING ${RESERVATION_COLUMNS}`,
        [input.reservationId, consumedQty],
      );
      const result = {
        ...mapReservation(saved.rows[0] as Row),
        restoredQty: input.qty,
        onHand: toInt(stockRow["on_hand"]),
        reserved: toInt(stockRow["reserved"]),
      };
      await client.query(
        `INSERT INTO shipment_restores (tenant_id, reservation_id, qty, idempotency_key, result)
         VALUES ($1, $2, $3, $4, $5)`,
        [tenantId, input.reservationId, input.qty, input.idempotencyKey, JSON.stringify(result)],
      );
      await this.insertMovement(client, {
        tenantId,
        itemId: reservation.itemId,
        warehouseId: reservation.warehouseId,
        kind: "shipment_restore",
        qty: input.qty,
        refType: "reservation",
        refId: input.reservationId,
        correlationId: input.idempotencyKey,
      });
      return result;
    });
  }

  /**
   * Receive a returned unit into quarantine (M5 R-3): stock.quarantine
   * += qty, on_hand/available untouched, movement return_quarantine
   * +qty. Idempotent per idempotencyKey and per serial while the unit
   * sits in quarantine (a replay returns the existing record and
   * moves nothing); the same serial/key with different item,
   * warehouse or qty is 409.
   */
  async quarantineReceive(tenantId: string, body: unknown): Promise<QuarantineRecordResult> {
    const parsed = QuarantineReceiveRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid quarantine receive");
    }
    const input = parsed.data;
    return this.withTx(async (client) => {
      await this.advisoryLock(client, `${tenantId}:quarantine-serial:${input.serial}`);
      const byKey = await client.query<Row>(
        `SELECT * FROM quarantine_records WHERE tenant_id = $1 AND idempotency_key = $2`,
        [tenantId, input.idempotencyKey],
      );
      const keyRow = byKey.rows[0];
      if (keyRow) {
        this.assertQuarantineMatch(keyRow, input, "IDEMPOTENCY_CONFLICT");
        return this.mapQuarantineResult(client, tenantId, keyRow);
      }
      const active = await client.query<Row>(
        `SELECT * FROM quarantine_records
          WHERE tenant_id = $1 AND serial = $2 AND status = 'quarantine' FOR UPDATE`,
        [tenantId, input.serial],
      );
      const activeRow = active.rows[0];
      if (activeRow) {
        this.assertQuarantineMatch(activeRow, input, "QUARANTINE_CONFLICT");
        return this.mapQuarantineResult(client, tenantId, activeRow);
      }
      const stock = await client.query<Row>(
        `INSERT INTO stock (tenant_id, item_id, warehouse_id, on_hand, reserved, qc_hold, quarantine)
         VALUES ($1, $2, $3, 0, 0, 0, $4)
         ON CONFLICT (tenant_id, item_id, warehouse_id)
         DO UPDATE SET quarantine = COALESCE(stock.quarantine, 0) + EXCLUDED.quarantine,
                       updated_at = now()
         RETURNING tenant_id, item_id, warehouse_id, on_hand, reserved, qc_hold, quarantine`,
        [tenantId, input.itemId, input.warehouseId, input.qty],
      );
      const inserted = await client.query<Row>(
        `INSERT INTO quarantine_records
           (tenant_id, serial, item_id, warehouse_id, qty, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [tenantId, input.serial, input.itemId, input.warehouseId, input.qty, input.idempotencyKey],
      );
      await this.insertMovement(client, {
        tenantId,
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        kind: "return_quarantine",
        qty: input.qty,
        refType: "serial",
        refId: input.serial,
        correlationId: input.idempotencyKey,
      });
      const record = inserted.rows[0] as Row;
      return {
        serial: input.serial,
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        qty: toInt(record["qty"]),
        quarantine: toInt(stock.rows[0]?.["quarantine"] ?? input.qty),
        status: "quarantine",
      };
    });
  }

  /** QC pass: quarantine -> usable (on_hand += qty), movement return_release +qty. Idempotent per key. */
  async quarantineRelease(tenantId: string, body: unknown): Promise<QuarantineRecordResult> {
    const parsed = QuarantineReleaseRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid quarantine release");
    }
    return this.quarantineOut(tenantId, parsed.data, "release");
  }

  /** QC fail: quarantine -> out only, movement return_scrap/return_repair -qty. Idempotent per key. */
  async quarantineDispose(tenantId: string, body: unknown): Promise<QuarantineRecordResult> {
    const parsed = QuarantineDisposeRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid quarantine dispose");
    }
    return this.quarantineOut(tenantId, parsed.data, "dispose");
  }

  private async quarantineOut(
    tenantId: string,
    input: {
      serial: string;
      itemId: string;
      warehouseId: string;
      qty: number;
      disposition?: "scrap" | "repair";
      idempotencyKey: string;
    },
    mode: "release" | "dispose",
  ): Promise<QuarantineRecordResult> {
    return this.withTx(async (client) => {
      await this.advisoryLock(client, `${tenantId}:quarantine-serial:${input.serial}`);
      const keyColumn = mode === "release" ? "release_key" : "dispose_key";
      const replay = await client.query<Row>(
        `SELECT * FROM quarantine_records WHERE tenant_id = $1 AND ${keyColumn} = $2`,
        [tenantId, input.idempotencyKey],
      );
      const replayRow = replay.rows[0];
      if (replayRow) {
        this.assertQuarantineMatch(replayRow, input, "IDEMPOTENCY_CONFLICT");
        if (mode === "dispose" && replayRow["disposition"] !== input.disposition) {
          throw idempotencyConflict(
            `idempotency key ${input.idempotencyKey} already used with a different disposition`,
          );
        }
        return this.mapQuarantineResult(client, tenantId, replayRow);
      }
      const active = await client.query<Row>(
        `SELECT * FROM quarantine_records
          WHERE tenant_id = $1 AND serial = $2 AND status = 'quarantine' FOR UPDATE`,
        [tenantId, input.serial],
      );
      const record = active.rows[0];
      if (!record) {
        throw new HttpException(
          {
            code: "QUARANTINE_INSUFFICIENT",
            message: `serial ${input.serial} is not in quarantine`,
          },
          HttpStatus.CONFLICT,
        );
      }
      this.assertQuarantineMatch(record, input, "QUARANTINE_CONFLICT");
      const stock = await client.query<Row>(
        mode === "release"
          ? `UPDATE stock
                SET quarantine = COALESCE(quarantine, 0) - $4, on_hand = on_hand + $4,
                    updated_at = now()
              WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3
                AND COALESCE(quarantine, 0) >= $4
              RETURNING tenant_id, item_id, warehouse_id, on_hand, reserved, qc_hold, quarantine`
          : `UPDATE stock
                SET quarantine = COALESCE(quarantine, 0) - $4, updated_at = now()
              WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3
                AND COALESCE(quarantine, 0) >= $4
              RETURNING tenant_id, item_id, warehouse_id, on_hand, reserved, qc_hold, quarantine`,
        [tenantId, input.itemId, input.warehouseId, input.qty],
      );
      if ((stock.rowCount ?? 0) === 0) {
        throw new HttpException(
          { code: "QUARANTINE_INSUFFICIENT", message: "quarantine stock cannot cover the move" },
          HttpStatus.CONFLICT,
        );
      }
      if (mode === "release") {
        // The unit re-enters usable stock; keep the lot ledger in step
        // the same FIFO-reverse way shipment-restore does.
        await this.incrementNewestLot(client, tenantId, input.itemId, input.warehouseId, input.qty);
      }
      const saved = await client.query<Row>(
        mode === "release"
          ? `UPDATE quarantine_records
                SET status = 'released', release_key = $2, updated_at = now()
              WHERE id = $1 RETURNING *`
          : `UPDATE quarantine_records
                SET status = 'disposed', disposition = $2, dispose_key = $3, updated_at = now()
              WHERE id = $1 RETURNING *`,
        mode === "release"
          ? [record["id"], input.idempotencyKey]
          : [record["id"], input.disposition, input.idempotencyKey],
      );
      await this.insertMovement(client, {
        tenantId,
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        kind:
          mode === "release"
            ? "return_release"
            : input.disposition === "repair"
              ? "return_repair"
              : "return_scrap",
        qty: mode === "release" ? input.qty : -input.qty,
        refType: "serial",
        refId: input.serial,
        correlationId: input.idempotencyKey,
      });
      const savedRow = saved.rows[0] as Row;
      return {
        serial: input.serial,
        itemId: input.itemId,
        warehouseId: input.warehouseId,
        qty: toInt(savedRow["qty"]),
        quarantine: toInt(stock.rows[0]?.["quarantine"] ?? 0),
        status: mode === "release" ? "released" : "disposed",
        ...(mode === "dispose" && input.disposition ? { disposition: input.disposition } : {}),
      };
    });
  }

  /** Quarantine levels (qty > 0 only), optionally filtered. */
  async listQuarantine(
    tenantId: string,
    filters: { itemId?: string; warehouseId?: string },
  ): Promise<QuarantineLevel[]> {
    const conditions: string[] = ["tenant_id = $1", "COALESCE(quarantine, 0) > 0"];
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
      `SELECT item_id, warehouse_id, COALESCE(quarantine, 0) AS quarantine FROM stock
        WHERE ${conditions.join(" AND ")}
        ORDER BY item_id ASC, warehouse_id ASC`,
      params,
    );
    return result.rows.map((row) => ({
      itemId: row["item_id"] as string,
      warehouseId: row["warehouse_id"] as string,
      qty: toInt(row["quarantine"]),
    }));
  }

  private assertQuarantineMatch(
    row: Row,
    input: { serial: string; itemId: string; warehouseId: string; qty: number },
    code: string,
  ): void {
    if (
      row["serial"] !== input.serial ||
      row["item_id"] !== input.itemId ||
      row["warehouse_id"] !== input.warehouseId ||
      toInt(row["qty"]) !== input.qty
    ) {
      throw new HttpException(
        { code, message: `serial ${input.serial} quarantine record has different values` },
        HttpStatus.CONFLICT,
      );
    }
  }

  private async mapQuarantineResult(
    client: PoolClient,
    tenantId: string,
    row: Row,
  ): Promise<QuarantineRecordResult> {
    const stock = await client.query<Row>(
      `SELECT COALESCE(quarantine, 0) AS quarantine FROM stock
        WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3`,
      [tenantId, row["item_id"], row["warehouse_id"]],
    );
    const disposition = row["disposition"];
    return {
      serial: row["serial"] as string,
      itemId: row["item_id"] as string,
      warehouseId: row["warehouse_id"] as string,
      qty: toInt(row["qty"]),
      quarantine: toInt(stock.rows[0]?.["quarantine"] ?? 0),
      status: row["status"] as QuarantineRecordResult["status"],
      ...(disposition === "scrap" || disposition === "repair" ? { disposition } : {}),
    };
  }

  /**
   * Restore lot qty_on_hand FIFO-reverse: the newest lot of the
   * item/warehouse takes the restored qty (shipping drew FIFO, so the
   * newest lots are the ones most recently drawn down in aggregate).
   * Legacy aggregate-only stock has no lot rows: tolerate and proceed,
   * the aggregate stock row is the authority.
   */
  private async incrementNewestLot(
    client: PoolClient,
    tenantId: string,
    itemId: string,
    warehouseId: string,
    qty: number,
  ): Promise<void> {
    const found = await client.query<Row>(
      `SELECT id, qty_on_hand FROM stock_lots
        WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3
          AND faulty_at IS NULL
        ORDER BY created_at DESC, id DESC FOR UPDATE LIMIT 1`,
      [tenantId, itemId, warehouseId],
    );
    const lot = found.rows[0];
    if (!lot) return;
    await client.query(
      `UPDATE stock_lots SET qty_on_hand = qty_on_hand + $2, updated_at = now() WHERE id = $1`,
      [lot["id"], qty],
    );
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
