import { HttpException, HttpStatus } from "@nestjs/common";
import type { MoneyLedgerEntryKind } from "@factorymesh/contracts";
import type { Pool, PoolClient, QueryResultRow } from "pg";

/**
 * Shared money-ledger primitives (M5, brief R-4..R-7): transactions,
 * per-(tenant, order) advisory locking, append-only ledger writes and
 * the finance audit log. Used by the ledger service (collections,
 * refunds, webhooks) and by the M2 payments path, whose saga/REST
 * payments also post to the ledger so money-summary reflects them.
 */

export type Row = QueryResultRow;

export const toIso = (v: Date | string): string =>
  v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();
export const toNum = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));
export const optString = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

export function httpError(
  code: string,
  message: string,
  status: HttpStatus,
  extra?: Record<string, unknown>,
): HttpException {
  return new HttpException({ code, message, ...extra }, status);
}

export function notFound(what: string): HttpException {
  return httpError("NOT_FOUND", `${what} not found`, HttpStatus.NOT_FOUND);
}

export function validationFailed(message: string): HttpException {
  return httpError("VALIDATION_FAILED", message, HttpStatus.BAD_REQUEST);
}

export function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "23505";
}

export async function withTx<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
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
 * Serialize money movements per (tenant, order) inside the current
 * transaction: concurrent refund approvals (and collection creates /
 * webhook postings) against the same order queue on this lock, so the
 * balance check and the ledger write are atomic against each other.
 * Released automatically at COMMIT/ROLLBACK (xact lock).
 */
export async function lockOrderMoney(
  client: PoolClient,
  tenantId: string,
  orderId: string,
): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [
    `finance-money:${tenantId}`,
    orderId,
  ]);
}

/** Serialize creates sharing one idempotency key (tenant-scoped). */
export async function lockIdempotencyKey(
  client: PoolClient,
  tenantId: string,
  idempotencyKey: string,
): Promise<void> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [
    `finance-idempotency:${tenantId}`,
    idempotencyKey,
  ]);
}

export interface LedgerAppend {
  tenantId: string;
  orderId: string;
  kind: MoneyLedgerEntryKind;
  /** Signed amount: +deposit/collection, -refund. VND whole dong. */
  amount: number;
  currency: string;
  reference: string;
  collectionId?: string | null;
  refundId?: string | null;
  paymentId?: string | null;
  orderTotalSnapshot?: number | null;
  /** Unique per tenant: the same movement can never post twice. */
  idempotencyKey: string;
}

/**
 * Append one entry to the append-only ledger. Returns the entry id, or
 * the existing entry's id when this idempotency key already posted
 * (exactly-once under retries/redelivery).
 */
export async function appendLedgerEntry(client: PoolClient, entry: LedgerAppend): Promise<string> {
  const existing = await client.query<Row>(
    `SELECT * FROM money_ledger_entries WHERE tenant_id = $1 AND idempotency_key = $2`,
    [entry.tenantId, entry.idempotencyKey],
  );
  if (existing.rows[0]) return existing.rows[0]["id"] as string;
  const { rows } = await client.query<Row>(
    `INSERT INTO money_ledger_entries
       (tenant_id, order_id, kind, amount, currency, reference,
        collection_id, refund_id, payment_id, order_total_snapshot, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
    [
      entry.tenantId,
      entry.orderId,
      entry.kind,
      entry.amount,
      entry.currency,
      entry.reference,
      entry.collectionId ?? null,
      entry.refundId ?? null,
      entry.paymentId ?? null,
      entry.orderTotalSnapshot ?? null,
      entry.idempotencyKey,
    ],
  );
  const row = rows[0];
  if (!row) throw new Error("ledger insert returned no row");
  return row["id"] as string;
}

/** All ledger entries for one order, oldest first. */
export async function ledgerEntriesForOrder(
  queryable: Pool | PoolClient,
  tenantId: string,
  orderId: string,
): Promise<Row[]> {
  const { rows } = await queryable.query<Row>(
    `SELECT * FROM money_ledger_entries
      WHERE tenant_id = $1 AND order_id = $2
      ORDER BY created_at ASC, id ASC`,
    [tenantId, orderId],
  );
  return rows;
}

export interface LedgerTotals {
  totalCollected: number;
  totalRefunded: number;
  netCollected: number;
}

export function ledgerTotals(entries: Row[]): LedgerTotals {
  let totalCollected = 0;
  let totalRefunded = 0;
  for (const entry of entries) {
    const amount = toNum(entry["amount"]);
    if (entry["kind"] === "refund") totalRefunded += Math.abs(amount);
    else totalCollected += amount;
  }
  return { totalCollected, totalRefunded, netCollected: totalCollected - totalRefunded };
}

/** Write one finance audit row (collection/refund/webhook actions). */
export async function auditFinance(
  queryable: Pool | PoolClient,
  entry: {
    tenantId: string | null;
    actorId?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  await queryable.query(
    `INSERT INTO finance_audit_log
       (tenant_id, actor_id, action, entity_type, entity_id, detail)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      entry.tenantId,
      entry.actorId ?? null,
      entry.action,
      entry.entityType,
      entry.entityId ?? null,
      entry.detail ? JSON.stringify(entry.detail) : null,
    ],
  );
}
