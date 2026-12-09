import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  CreateCollectionSchema,
  MONEY_CURRENCY,
  CreateRefundSchema,
  RejectRefundSchema,
  SimulatedPaymentWebhookSchema,
  simulatedReference,
  type Collection,
  type MoneySummary,
  type Refund,
  type SimulatedWebhookResult,
} from "@factorymesh/contracts";
import type { Pool, PoolClient } from "pg";
import { PG_POOL } from "../payments/payments.service";
import {
  appendLedgerEntry,
  auditFinance,
  httpError,
  isUniqueViolation,
  ledgerEntriesForOrder,
  ledgerTotals,
  lockIdempotencyKey,
  lockOrderMoney,
  notFound,
  optString,
  toIso,
  toNum,
  validationFailed,
  withTx,
  type Row,
} from "./ledger-core";
import { ORDERS_CLIENT, OrdersClientError, type OrdersClient } from "./orders-client";

/**
 * Money ledger (finance service, M5 brief R-4..R-7).
 *
 * Collections (deposit / partial) are taken against a real order
 * (snapshot of its total + currency from the Orders service) through
 * the SIMULATED provider: every collection creates a provider charge
 * with a `SIM-...` reference. Money state derives only from the
 * append-only `money_ledger_entries` (+collections, -approved
 * refunds); pending / reconciliation_required collections have no
 * ledger entry until the provider outcome is known (webhook or
 * reconciliation), so money is never counted twice:
 *
 *  - timeout_after_accept: the charge is ACCEPTED at the provider but
 *    the response is a 504; a retry with the same idempotency key
 *    reconciles that charge (no replacement charge, one ledger entry).
 *  - webhook_pending: the charge stays pending until a signed
 *    simulated webhook settles it; duplicate / out-of-order /
 *    forged / mismatched webhooks never move money.
 *  - refunds move money only on approval, serialized per
 *    (tenant, order) on a pg advisory xact lock, so concurrent
 *    approvals can never exceed the refundable balance.
 */

function mapCollection(row: Row): Collection {
  const collection: Collection = {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    orderId: row["order_id"] as string,
    amount: toNum(row["amount"]),
    currency: MONEY_CURRENCY,
    kind: row["kind"] as Collection["kind"],
    status: row["status"] as Collection["status"],
    providerReference: row["provider_reference"] as string,
    createdAt: toIso(row["created_at"] as Date),
    updatedAt: toIso(row["updated_at"] as Date),
  };
  const ledgerEntryId = optString(row["ledger_entry_id"]);
  if (ledgerEntryId) collection.ledgerEntryId = ledgerEntryId;
  if (row["reconciled"] === true) collection.reconciled = true;
  return collection;
}

/**
 * Refund view with the M7 recall linkage. `recallId` is part of the
 * contract (CreateRefund/Refund gain it in recall.ts); the local
 * intersection keeps this compiling whether or not that contract
 * change has landed in the built contracts package yet.
 */
export type RefundWithRecall = Refund & { recallId?: string };

function mapRefund(row: Row): RefundWithRecall {
  const refund: RefundWithRecall = {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    orderId: row["order_id"] as string,
    amount: toNum(row["amount"]),
    currency: MONEY_CURRENCY,
    reason: row["reason"] as string,
    status: row["status"] as Refund["status"],
    createdAt: toIso(row["created_at"] as Date),
    updatedAt: toIso(row["updated_at"] as Date),
  };
  const ledgerEntryId = optString(row["ledger_entry_id"]);
  if (ledgerEntryId) refund.ledgerEntryId = ledgerEntryId;
  const approvedBy = optString(row["approved_by"]);
  if (approvedBy) refund.approvedBy = approvedBy;
  if (row["approved_at"]) refund.approvedAt = toIso(row["approved_at"] as Date);
  const rejectionReason = optString(row["rejection_reason"]);
  if (rejectionReason) refund.rejectionReason = rejectionReason;
  const recallId = optString(row["recall_id"]);
  if (recallId) refund.recallId = recallId;
  return refund;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Optional M7 recall linkage on CreateRefund. Read from the parsed
 * contract input when the schema carries it, else from the raw body
 * (an older built contracts package strips unknown keys), so the
 * linkage works regardless of contract-build timing. A present but
 * malformed recallId is a validation error, never silently dropped.
 */
function recallIdOf(parsed: unknown, body: unknown): string | undefined {
  const fromParsed = (parsed as { recallId?: unknown } | null)?.recallId;
  const raw =
    fromParsed !== undefined ? fromParsed : (body as { recallId?: unknown } | null)?.recallId;
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string" || !UUID_RE.test(raw)) {
    throw validationFailed("recallId must be a uuid");
  }
  return raw;
}

const webhookSecret = (): string =>
  process.env.PAYMENT_WEBHOOK_SECRET ?? "factorymesh-test-webhook-secret";

@Injectable()
export class LedgerService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(ORDERS_CLIENT) private readonly orders: OrdersClient,
  ) {}

  // --- Collections ---------------------------------------------------

  async createCollection(
    tenantId: string,
    body: unknown,
    bearerToken: string,
    actorId: string | null,
  ): Promise<Collection> {
    const parsed = CreateCollectionSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid collection");
    }
    const input = parsed.data;
    const currency = input.currency ?? "VND";
    const fingerprint = JSON.stringify({
      orderId: input.orderId,
      amount: input.amount,
      currency,
      kind: input.kind,
    });

    // Replay / reconcile path first: a retry never needs the Orders
    // service and never creates a replacement charge.
    const existing = await this.collectionByIdempotencyKey(tenantId, input.idempotencyKey);
    if (existing) {
      return this.replayCollection(tenantId, existing, fingerprint, actorId);
    }

    let orderTotal: number;
    let orderCurrency: string;
    try {
      const order = await this.orders.getOrder(tenantId, input.orderId, bearerToken);
      orderTotal = order.orderTotal;
      orderCurrency = order.currency;
    } catch (err) {
      if (err instanceof OrdersClientError) {
        if (err.status === 404) throw notFound("order");
        throw httpError(err.code, err.message, err.status as HttpStatus);
      }
      throw err;
    }
    if (orderCurrency !== currency) {
      throw httpError(
        "CURRENCY_MISMATCH",
        `collection currency ${currency} does not match order currency ${orderCurrency}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const result = await withTx(this.pool, async (client) => {
      await lockIdempotencyKey(client, tenantId, input.idempotencyKey);
      await lockOrderMoney(client, tenantId, input.orderId);
      const raced = await this.collectionByIdempotencyKey(tenantId, input.idempotencyKey, client);
      if (raced) {
        return {
          collection: await this.settleExistingCollection(client, raced, fingerprint, actorId),
          timeout: false,
        };
      }

      // Over-collection guard: gross collected (ledger) plus amounts
      // already committed at the provider (pending /
      // reconciliation_required) may never exceed the order total.
      const entries = await ledgerEntriesForOrder(client, tenantId, input.orderId);
      const { totalCollected } = ledgerTotals(entries);
      const committed = await this.committedPendingAmount(client, tenantId, input.orderId);
      if (totalCollected + committed + input.amount > orderTotal) {
        throw httpError(
          "OVER_COLLECTION",
          `collecting ${input.amount} would exceed order total ${orderTotal} ` +
            `(already collected ${totalCollected})`,
          HttpStatus.CONFLICT,
        );
      }

      const reference = simulatedReference(randomUUID());
      const chargeStatus =
        input.simulate === "webhook_pending"
          ? "pending"
          : input.simulate === "timeout_after_accept"
            ? "accepted"
            : "paid";
      const collectionStatus =
        input.simulate === "webhook_pending"
          ? "pending"
          : input.simulate === "timeout_after_accept"
            ? "reconciliation_required"
            : "paid";

      const charge = await client.query<Row>(
        `INSERT INTO provider_charges
           (tenant_id, order_id, reference, amount, currency, status)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [tenantId, input.orderId, reference, input.amount, currency, chargeStatus],
      );
      const chargeId = charge.rows[0]?.["id"] as string;
      const inserted = await client.query<Row>(
        `INSERT INTO collections
           (tenant_id, order_id, amount, currency, kind, status, provider_reference,
            provider_charge_id, idempotency_key, request_fingerprint, order_total_snapshot)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
        [
          tenantId,
          input.orderId,
          input.amount,
          currency,
          input.kind,
          collectionStatus,
          reference,
          chargeId,
          input.idempotencyKey,
          fingerprint,
          orderTotal,
        ],
      );
      let row = inserted.rows[0] as Row;
      await client.query(`UPDATE provider_charges SET collection_id = $1 WHERE id = $2`, [
        row["id"],
        chargeId,
      ]);

      if (collectionStatus === "paid") {
        const ledgerEntryId = await appendLedgerEntry(client, {
          tenantId,
          orderId: input.orderId,
          kind: input.kind,
          amount: input.amount,
          currency,
          reference,
          collectionId: row["id"] as string,
          orderTotalSnapshot: orderTotal,
          idempotencyKey: `collection:${row["id"] as string}`,
        });
        const updated = await client.query<Row>(
          `UPDATE collections SET ledger_entry_id = $1 WHERE id = $2 RETURNING *`,
          [ledgerEntryId, row["id"]],
        );
        row = updated.rows[0] as Row;
      }
      await auditFinance(client, {
        tenantId,
        actorId,
        action: "collection.created",
        entityType: "collection",
        entityId: row["id"] as string,
        detail: {
          orderId: input.orderId,
          kind: input.kind,
          amount: input.amount,
          status: collectionStatus,
          providerReference: reference,
          ...(input.simulate ? { simulate: input.simulate } : {}),
        },
      });
      return {
        collection: mapCollection(row),
        timeout: input.simulate === "timeout_after_accept",
      };
    });

    if (result.timeout) {
      // The provider accepted the charge; only the response timed
      // out. The collection + charge are committed above so a retry
      // with the same idempotency key reconciles instead of
      // charging twice.
      throw httpError(
        "PROVIDER_TIMEOUT",
        "simulated provider accepted the charge but the response timed out; " +
          "retry with the same idempotencyKey to reconcile",
        HttpStatus.GATEWAY_TIMEOUT,
        {
          collectionId: result.collection.id,
          providerReference: result.collection.providerReference,
        },
      );
    }
    return result.collection;
  }

  async listCollections(tenantId: string, orderId?: string): Promise<Collection[]> {
    const { rows } = orderId
      ? await this.pool.query<Row>(
          `SELECT * FROM collections WHERE tenant_id = $1 AND order_id = $2
            ORDER BY created_at ASC, id ASC`,
          [tenantId, orderId],
        )
      : await this.pool.query<Row>(
          `SELECT * FROM collections WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
          [tenantId],
        );
    return rows.map(mapCollection);
  }

  async getCollection(tenantId: string, collectionId: string): Promise<Collection> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM collections WHERE tenant_id = $1 AND id = $2`,
      [tenantId, collectionId],
    );
    if (!rows[0]) throw notFound("collection");
    return mapCollection(rows[0]);
  }

  private async collectionByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
    queryable: Pool | PoolClient = this.pool,
  ): Promise<Row | null> {
    const { rows } = await queryable.query<Row>(
      `SELECT * FROM collections WHERE tenant_id = $1 AND idempotency_key = $2`,
      [tenantId, idempotencyKey],
    );
    return rows[0] ?? null;
  }

  private async committedPendingAmount(
    client: PoolClient,
    tenantId: string,
    orderId: string,
  ): Promise<number> {
    const { rows } = await client.query<Row>(
      `SELECT * FROM collections WHERE tenant_id = $1 AND order_id = $2`,
      [tenantId, orderId],
    );
    return rows
      .filter((r) => r["status"] === "pending" || r["status"] === "reconciliation_required")
      .reduce((sum, r) => sum + toNum(r["amount"]), 0);
  }

  /** Replay outside a transaction: open one and settle the existing row. */
  private async replayCollection(
    tenantId: string,
    existing: Row,
    fingerprint: string,
    actorId: string | null,
  ): Promise<Collection> {
    if (existing["request_fingerprint"] !== fingerprint) {
      throw httpError(
        "IDEMPOTENCY_CONFLICT",
        "idempotencyKey was already used with a different payload",
        HttpStatus.CONFLICT,
      );
    }
    if (existing["status"] !== "reconciliation_required") {
      return mapCollection(existing);
    }
    return withTx(this.pool, async (client) => {
      await lockOrderMoney(client, tenantId, existing["order_id"] as string);
      const { rows } = await client.query<Row>(
        `SELECT * FROM collections WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, existing["id"]],
      );
      const fresh = rows[0] ?? existing;
      return this.settleExistingCollection(client, fresh, fingerprint, actorId);
    });
  }

  /**
   * Settle an idempotent replay inside a transaction. A
   * reconciliation_required collection reconciles against its
   * provider charge: accepted/paid at the provider -> paid here with
   * exactly one ledger entry and `reconciled: true`. Paid / pending /
   * failed replays return the original untouched.
   */
  private async settleExistingCollection(
    client: PoolClient,
    existing: Row,
    fingerprint: string,
    actorId: string | null,
  ): Promise<Collection> {
    if (existing["request_fingerprint"] !== fingerprint) {
      throw httpError(
        "IDEMPOTENCY_CONFLICT",
        "idempotencyKey was already used with a different payload",
        HttpStatus.CONFLICT,
      );
    }
    if (existing["status"] !== "reconciliation_required") {
      return mapCollection(existing);
    }
    const tenantId = existing["tenant_id"] as string;
    const orderId = existing["order_id"] as string;
    const reference = existing["provider_reference"] as string;
    const charge = await client.query<Row>(`SELECT * FROM provider_charges WHERE reference = $1`, [
      reference,
    ]);
    const chargeRow = charge.rows[0];
    if (!chargeRow || (chargeRow["status"] !== "accepted" && chargeRow["status"] !== "paid")) {
      // Provider has no accepted charge to reconcile against; leave
      // the collection as-is rather than inventing money.
      return mapCollection(existing);
    }
    const ledgerEntryId = await appendLedgerEntry(client, {
      tenantId,
      orderId,
      kind: existing["kind"] as Collection["kind"],
      amount: toNum(existing["amount"]),
      currency: existing["currency"] as string,
      reference,
      collectionId: existing["id"] as string,
      orderTotalSnapshot:
        existing["order_total_snapshot"] === null || existing["order_total_snapshot"] === undefined
          ? null
          : toNum(existing["order_total_snapshot"]),
      idempotencyKey: `collection:${existing["id"] as string}`,
    });
    await client.query(`UPDATE provider_charges SET status = $1 WHERE id = $2`, [
      "paid",
      chargeRow["id"],
    ]);
    const updated = await client.query<Row>(
      `UPDATE collections SET status = $1, ledger_entry_id = $2, reconciled = $3
        WHERE id = $4 RETURNING *`,
      ["paid", ledgerEntryId, true, existing["id"]],
    );
    const row = updated.rows[0] as Row;
    await auditFinance(client, {
      tenantId,
      actorId,
      action: "collection.reconciled",
      entityType: "collection",
      entityId: row["id"] as string,
      detail: { orderId, providerReference: reference, amount: toNum(existing["amount"]) },
    });
    return mapCollection(row);
  }

  // --- Money summary ---------------------------------------------------

  async moneySummary(tenantId: string, orderId: string): Promise<MoneySummary> {
    const entries = await ledgerEntriesForOrder(this.pool, tenantId, orderId);
    const { rows: collections } = await this.pool.query<Row>(
      `SELECT * FROM collections WHERE tenant_id = $1 AND order_id = $2
        ORDER BY created_at DESC, id DESC`,
      [tenantId, orderId],
    );
    const { totalCollected, totalRefunded, netCollected } = ledgerTotals(entries);

    let orderTotal: number | null = null;
    for (const collection of collections) {
      if (
        collection["order_total_snapshot"] !== null &&
        collection["order_total_snapshot"] !== undefined
      ) {
        orderTotal = toNum(collection["order_total_snapshot"]);
        break;
      }
    }
    if (orderTotal === null) {
      // Saga/REST payments snapshot the amount as the order total;
      // surface it when no collection snapshot exists yet.
      for (const entry of [...entries].reverse()) {
        if (entry["order_total_snapshot"] !== null && entry["order_total_snapshot"] !== undefined) {
          orderTotal = toNum(entry["order_total_snapshot"]);
          break;
        }
      }
    }
    // Intervention 4: currency is explicit VND in the contract;
    // stored rows already carry VND, amounts/history unchanged.
    const currency = MONEY_CURRENCY;
    return {
      orderId,
      currency,
      orderTotal,
      totalCollected,
      totalRefunded,
      netCollected,
      outstandingDebt: orderTotal === null ? null : Math.max(orderTotal - netCollected, 0),
      refundableBalance: netCollected,
      entries: entries.map((entry) => ({
        id: entry["id"] as string,
        kind: entry["kind"] as MoneySummary["entries"][number]["kind"],
        amount: toNum(entry["amount"]),
        currency: MONEY_CURRENCY,
        reference: entry["reference"] as string,
        createdAt: toIso(entry["created_at"] as Date),
      })),
    };
  }

  // --- Refunds ---------------------------------------------------------

  async createRefund(
    tenantId: string,
    body: unknown,
    actorId: string | null,
  ): Promise<RefundWithRecall> {
    const parsed = CreateRefundSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid refund");
    }
    const input = parsed.data;
    const recallId = recallIdOf(input, body);
    // recallId joins the fingerprint only when present: replays of
    // pre-M7 refunds (stored fingerprint without it) keep matching,
    // while a recall-linked create replayed with the same key +
    // recallId returns the original and a different recallId (or
    // dropping it) conflicts.
    const fingerprint = JSON.stringify({
      orderId: input.orderId,
      amount: input.amount,
      reason: input.reason,
      ...(recallId ? { recallId } : {}),
    });
    return withTx(this.pool, async (client) => {
      await lockIdempotencyKey(client, tenantId, input.idempotencyKey);
      const existing = await client.query<Row>(
        `SELECT * FROM refund_requests WHERE tenant_id = $1 AND idempotency_key = $2`,
        [tenantId, input.idempotencyKey],
      );
      if (existing.rows[0]) {
        if (existing.rows[0]["request_fingerprint"] !== fingerprint) {
          throw httpError(
            "IDEMPOTENCY_CONFLICT",
            "idempotencyKey was already used with a different payload",
            HttpStatus.CONFLICT,
          );
        }
        return mapRefund(existing.rows[0]);
      }
      const currency = await this.orderCurrency(client, tenantId, input.orderId);
      const inserted = await client.query<Row>(
        `INSERT INTO refund_requests
           (tenant_id, order_id, amount, currency, reason, status,
            idempotency_key, request_fingerprint, recall_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [
          tenantId,
          input.orderId,
          input.amount,
          currency,
          input.reason,
          "pending",
          input.idempotencyKey,
          fingerprint,
          recallId ?? null,
        ],
      );
      const row = inserted.rows[0] as Row;
      await auditFinance(client, {
        tenantId,
        actorId,
        action: "refund.created",
        entityType: "refund",
        entityId: row["id"] as string,
        detail: {
          orderId: input.orderId,
          amount: input.amount,
          reason: input.reason,
          ...(recallId ? { recallId } : {}),
        },
      });
      return mapRefund(row);
    });
  }

  async listRefunds(tenantId: string, orderId?: string): Promise<RefundWithRecall[]> {
    const { rows } = orderId
      ? await this.pool.query<Row>(
          `SELECT * FROM refund_requests WHERE tenant_id = $1 AND order_id = $2
            ORDER BY created_at ASC, id ASC`,
          [tenantId, orderId],
        )
      : await this.pool.query<Row>(
          `SELECT * FROM refund_requests WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
          [tenantId],
        );
    return rows.map(mapRefund);
  }

  async getRefund(tenantId: string, refundId: string): Promise<RefundWithRecall> {
    const row = await this.refundRow(tenantId, refundId);
    return mapRefund(row);
  }

  /**
   * Approve a pending refund: money moves here, never at create.
   * Serialized per (tenant, order) on the advisory xact lock, with
   * the balance re-derived from the ledger inside the lock, so
   * concurrent approvals total at most the refundable balance; the
   * excess approval is refused (409) and stays pending. Repeat
   * approval returns the refund with no second ledger entry.
   */
  async approveRefund(
    tenantId: string,
    refundId: string,
    actorId: string | null,
  ): Promise<RefundWithRecall> {
    const known = await this.refundRow(tenantId, refundId);
    return withTx(this.pool, async (client) => {
      await lockOrderMoney(client, tenantId, known["order_id"] as string);
      const { rows } = await client.query<Row>(
        `SELECT * FROM refund_requests WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, refundId],
      );
      const refund = rows[0];
      if (!refund) throw notFound("refund");
      if (refund["status"] === "approved") return mapRefund(refund);
      if (refund["status"] !== "pending") {
        throw httpError(
          "REFUND_NOT_PENDING",
          `refund is ${String(refund["status"])}, only a pending refund can be approved`,
          HttpStatus.CONFLICT,
        );
      }
      const orderId = refund["order_id"] as string;
      const entries = await ledgerEntriesForOrder(client, tenantId, orderId);
      const { netCollected } = ledgerTotals(entries);
      const amount = toNum(refund["amount"]);
      if (amount > netCollected) {
        throw httpError(
          "REFUND_EXCEEDS_BALANCE",
          `refund ${amount} exceeds refundable balance ${netCollected}`,
          HttpStatus.CONFLICT,
        );
      }
      const ledgerEntryId = await appendLedgerEntry(client, {
        tenantId,
        orderId,
        kind: "refund",
        amount: -amount,
        currency: refund["currency"] as string,
        reference: refundId,
        refundId,
        idempotencyKey: `refund:${refundId}`,
      });
      const updated = await client.query<Row>(
        `UPDATE refund_requests
            SET status = $1, ledger_entry_id = $2, approved_by = $3, approved_at = now()
          WHERE id = $4 RETURNING *`,
        ["approved", ledgerEntryId, actorId, refundId],
      );
      const row = updated.rows[0] as Row;
      await auditFinance(client, {
        tenantId,
        actorId,
        action: "refund.approved",
        entityType: "refund",
        entityId: refundId,
        detail: {
          orderId,
          amount,
          ...(optString(refund["recall_id"]) ? { recallId: refund["recall_id"] } : {}),
        },
      });
      return mapRefund(row);
    });
  }

  async rejectRefund(
    tenantId: string,
    refundId: string,
    body: unknown,
    actorId: string | null,
  ): Promise<RefundWithRecall> {
    const parsed = RejectRefundSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid reject");
    }
    const known = await this.refundRow(tenantId, refundId);
    return withTx(this.pool, async (client) => {
      await lockOrderMoney(client, tenantId, known["order_id"] as string);
      const { rows } = await client.query<Row>(
        `SELECT * FROM refund_requests WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, refundId],
      );
      const refund = rows[0];
      if (!refund) throw notFound("refund");
      if (refund["status"] === "rejected") return mapRefund(refund);
      if (refund["status"] !== "pending") {
        throw httpError(
          "REFUND_NOT_PENDING",
          `refund is ${String(refund["status"])}, only a pending refund can be rejected`,
          HttpStatus.CONFLICT,
        );
      }
      const updated = await client.query<Row>(
        `UPDATE refund_requests SET status = $1, rejection_reason = $2
          WHERE id = $3 RETURNING *`,
        ["rejected", parsed.data.reason ?? null, refundId],
      );
      const row = updated.rows[0] as Row;
      await auditFinance(client, {
        tenantId,
        actorId,
        action: "refund.rejected",
        entityType: "refund",
        entityId: refundId,
        detail: {
          orderId: refund["order_id"] as string,
          amount: toNum(refund["amount"]),
          ...(parsed.data.reason ? { reason: parsed.data.reason } : {}),
          ...(optString(refund["recall_id"]) ? { recallId: refund["recall_id"] } : {}),
        },
      });
      return mapRefund(row);
    });
  }

  private async refundRow(tenantId: string, refundId: string): Promise<Row> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM refund_requests WHERE tenant_id = $1 AND id = $2`,
      [tenantId, refundId],
    );
    if (!rows[0]) throw notFound("refund");
    return rows[0];
  }

  private async orderCurrency(
    client: PoolClient,
    tenantId: string,
    orderId: string,
  ): Promise<string> {
    const collections = await client.query<Row>(
      `SELECT * FROM collections WHERE tenant_id = $1 AND order_id = $2
        ORDER BY created_at DESC, id DESC`,
      [tenantId, orderId],
    );
    const fromCollection = optString(collections.rows[0]?.["currency"]);
    if (fromCollection) return fromCollection;
    const entries = await ledgerEntriesForOrder(client, tenantId, orderId);
    return optString(entries[entries.length - 1]?.["currency"]) ?? "VND";
  }

  // --- Simulated provider webhook ---------------------------------------

  /**
   * POST /payments/webhooks/simulated (public; the HMAC signature is
   * the auth). Verified with timingSafeEqual over
   * hex HMAC-SHA256(secret, JSON.stringify(body)). Forged or
   * mismatched deliveries are refused + audited and move no money;
   * duplicate eventIds and out-of-order deliveries are acknowledged
   * without double-counting.
   */
  async handleSimulatedWebhook(
    body: unknown,
    signature: string | undefined,
    pathTenantId?: string,
  ): Promise<SimulatedWebhookResult> {
    const raw = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
    const auditTenant =
      typeof raw["tenantId"] === "string" ? raw["tenantId"] : (pathTenantId ?? null);

    const expected = createHmac("sha256", webhookSecret())
      .update(JSON.stringify(body ?? null))
      .digest("hex");
    const provided = typeof signature === "string" ? signature.trim().toLowerCase() : "";
    const signatureOk =
      provided.length === expected.length &&
      timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
    if (!signatureOk) {
      await this.auditWebhookRefused(auditTenant, raw, "signature");
      throw httpError(
        "WEBHOOK_SIGNATURE_INVALID",
        "simulated webhook signature is invalid",
        HttpStatus.UNAUTHORIZED,
      );
    }

    const parsed = SimulatedPaymentWebhookSchema.safeParse(body);
    if (!parsed.success) {
      await this.auditWebhookRefused(auditTenant, raw, "malformed");
      throw httpError(
        "WEBHOOK_MISMATCH",
        `webhook body is invalid: ${parsed.error.issues[0]?.message ?? "malformed"}`,
        HttpStatus.BAD_REQUEST,
      );
    }
    const event = parsed.data;
    if (pathTenantId && pathTenantId !== event.tenantId) {
      await this.auditWebhookRefused(event.tenantId, raw, "tenant");
      throw httpError(
        "WEBHOOK_MISMATCH",
        "webhook tenant does not match the route tenant",
        HttpStatus.BAD_REQUEST,
      );
    }

    const duplicate = await this.pool.query<Row>(
      `SELECT * FROM webhook_events WHERE event_id = $1`,
      [event.eventId],
    );
    if (duplicate.rows[0]) {
      await auditFinance(this.pool, {
        tenantId: event.tenantId,
        action: "webhook.duplicate",
        entityType: "webhook",
        entityId: event.eventId,
        detail: { collectionId: event.collectionId, providerReference: event.providerReference },
      });
      return { status: "duplicate" };
    }

    const charge = await this.chargeByReference(event.providerReference);
    const collection = await this.collectionRow(event.tenantId, event.collectionId);
    const mismatch =
      !charge ||
      !collection ||
      charge["tenant_id"] !== event.tenantId ||
      charge["order_id"] !== event.orderId ||
      charge["collection_id"] !== event.collectionId ||
      toNum(charge["amount"]) !== event.amount ||
      charge["currency"] !== event.currency ||
      collection["order_id"] !== event.orderId ||
      collection["provider_reference"] !== event.providerReference ||
      toNum(collection["amount"]) !== event.amount ||
      collection["currency"] !== event.currency;
    if (mismatch) {
      await this.auditWebhookRefused(event.tenantId, raw, "mismatch");
      throw httpError(
        "WEBHOOK_MISMATCH",
        "webhook amount/currency/object does not match the provider charge",
        HttpStatus.BAD_REQUEST,
      );
    }

    try {
      return await withTx(this.pool, async (client) => {
        await lockOrderMoney(client, event.tenantId, event.orderId);
        const raced = await client.query<Row>(`SELECT * FROM webhook_events WHERE event_id = $1`, [
          event.eventId,
        ]);
        if (raced.rows[0]) {
          await auditFinance(client, {
            tenantId: event.tenantId,
            action: "webhook.duplicate",
            entityType: "webhook",
            entityId: event.eventId,
            detail: { collectionId: event.collectionId },
          });
          return { status: "duplicate" } as SimulatedWebhookResult;
        }
        const freshCharge = await this.chargeByReference(event.providerReference, client);
        const freshCollection = await this.collectionRow(
          event.tenantId,
          event.collectionId,
          client,
        );
        if (!freshCharge || !freshCollection) {
          throw httpError(
            "WEBHOOK_MISMATCH",
            "webhook object no longer exists",
            HttpStatus.BAD_REQUEST,
          );
        }

        const lastSequence =
          freshCharge["last_sequence"] === null || freshCharge["last_sequence"] === undefined
            ? null
            : toNum(freshCharge["last_sequence"]);
        const staleSequence =
          event.sequence !== undefined && lastSequence !== null && event.sequence <= lastSequence;
        const terminal =
          freshCollection["status"] === "paid" || freshCollection["status"] === "failed";
        if (staleSequence || terminal) {
          await this.insertWebhookEvent(client, event, "ignored");
          await auditFinance(client, {
            tenantId: event.tenantId,
            action: "webhook.ignored",
            entityType: "webhook",
            entityId: event.eventId,
            detail: {
              collectionId: event.collectionId,
              type: event.type,
              collectionStatus: freshCollection["status"] as string,
              ...(event.sequence !== undefined ? { sequence: event.sequence } : {}),
              ...(lastSequence !== null ? { lastSequence } : {}),
            },
          });
          return { status: "ignored" } as SimulatedWebhookResult;
        }

        await this.insertWebhookEvent(client, event, "processed");
        const nextSequence = event.sequence ?? lastSequence;
        if (event.type === "payment.succeeded") {
          const ledgerEntryId = await appendLedgerEntry(client, {
            tenantId: event.tenantId,
            orderId: event.orderId,
            kind: freshCollection["kind"] as Collection["kind"],
            amount: event.amount,
            currency: event.currency,
            reference: event.providerReference,
            collectionId: event.collectionId,
            orderTotalSnapshot:
              freshCollection["order_total_snapshot"] === null ||
              freshCollection["order_total_snapshot"] === undefined
                ? null
                : toNum(freshCollection["order_total_snapshot"]),
            idempotencyKey: `collection:${event.collectionId}`,
          });
          await client.query(
            `UPDATE provider_charges SET status = $1, last_sequence = $2 WHERE id = $3`,
            ["paid", nextSequence, freshCharge["id"]],
          );
          await client.query(
            `UPDATE collections SET status = $1, ledger_entry_id = $2 WHERE id = $3`,
            ["paid", ledgerEntryId, event.collectionId],
          );
        } else {
          await client.query(
            `UPDATE provider_charges SET status = $1, last_sequence = $2 WHERE id = $3`,
            ["failed", nextSequence, freshCharge["id"]],
          );
          await client.query(`UPDATE collections SET status = $1 WHERE id = $2`, [
            "failed",
            event.collectionId,
          ]);
        }
        await auditFinance(client, {
          tenantId: event.tenantId,
          action: "webhook.processed",
          entityType: "webhook",
          entityId: event.eventId,
          detail: {
            collectionId: event.collectionId,
            type: event.type,
            amount: event.amount,
            providerReference: event.providerReference,
          },
        });
        return { status: "processed" } as SimulatedWebhookResult;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        await auditFinance(this.pool, {
          tenantId: event.tenantId,
          action: "webhook.duplicate",
          entityType: "webhook",
          entityId: event.eventId,
          detail: { collectionId: event.collectionId },
        }).catch(() => undefined);
        return { status: "duplicate" };
      }
      throw err;
    }
  }

  private async auditWebhookRefused(
    tenantId: string | null,
    raw: Record<string, unknown>,
    reason: string,
  ): Promise<void> {
    await auditFinance(this.pool, {
      tenantId,
      action: "webhook.refused",
      entityType: "webhook",
      entityId: typeof raw["eventId"] === "string" ? raw["eventId"] : null,
      detail: {
        reason,
        ...(typeof raw["providerReference"] === "string"
          ? { providerReference: raw["providerReference"] }
          : {}),
        ...(typeof raw["collectionId"] === "string" ? { collectionId: raw["collectionId"] } : {}),
      },
    }).catch(() => undefined);
  }

  private async insertWebhookEvent(
    client: PoolClient,
    event: {
      eventId: string;
      type: string;
      tenantId: string;
      orderId: string;
      collectionId: string;
      providerReference: string;
      sequence?: number;
    },
    status: "processed" | "ignored",
  ): Promise<void> {
    await client.query(
      `INSERT INTO webhook_events
         (event_id, tenant_id, order_id, collection_id, provider_reference,
          event_type, sequence, status, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        event.eventId,
        event.tenantId,
        event.orderId,
        event.collectionId,
        event.providerReference,
        event.type,
        event.sequence ?? null,
        status,
        JSON.stringify(event),
      ],
    );
  }

  private async chargeByReference(
    reference: string,
    queryable: Pool | PoolClient = this.pool,
  ): Promise<Row | null> {
    const { rows } = await queryable.query<Row>(
      `SELECT * FROM provider_charges WHERE reference = $1`,
      [reference],
    );
    return rows[0] ?? null;
  }

  private async collectionRow(
    tenantId: string,
    collectionId: string,
    queryable: Pool | PoolClient = this.pool,
  ): Promise<Row | null> {
    const { rows } = await queryable.query<Row>(
      `SELECT * FROM collections WHERE tenant_id = $1 AND id = $2`,
      [tenantId, collectionId],
    );
    return rows[0] ?? null;
  }
}
