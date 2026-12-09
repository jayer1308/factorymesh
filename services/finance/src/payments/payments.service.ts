import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  CreatePaymentSchema,
  MONEY_CURRENCY,
  FinancePaymentRequestedPayloadSchema,
  SIMULATED_ADAPTER,
  simulatedReference,
  type FinancePaymentRequestedPayload,
  type Payment,
} from "@factorymesh/contracts";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { buildEnvelope, insertOutbox } from "../events/outbox";
import { appendLedgerEntry } from "../ledger/ledger-core";

/** Injection token for the service's pg Pool (created from DATABASE_URL). */
export const PG_POOL = "PG_POOL";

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

function optString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function mapPayment(row: Row): Payment {
  const payment: Payment = {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    orderId: row["order_id"] as string,
    amount: toNum(row["amount"]),
    currency: MONEY_CURRENCY,
    status: row["status"] as Payment["status"],
    adapter: row["adapter"] as string,
    reference: row["reference"] as string,
    createdAt: toIso(row["created_at"] as Date),
  };
  const correlationId = optString(row["correlation_id"]);
  if (correlationId) payment.correlationId = correlationId;
  return payment;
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
 * Payments (finance service). M2 uses the SIMULATED adapter only (real
 * payment is M5): a payment always succeeds and is recorded as paid
 * with a `SIM-...` reference. Every payment publishes
 * finance.payment.paid via the outbox in the same transaction.
 */
@Injectable()
export class PaymentsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /** POST /payments: simulated pay -> status paid, reference SIM-.... */
  async createPayment(tenantId: string, body: unknown): Promise<Payment> {
    const parsed = CreatePaymentSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid payment");
    }
    return this.pay(tenantId, parsed.data.orderId, parsed.data.amount, parsed.data.currency, null);
  }

  async getPayment(tenantId: string, paymentId: string): Promise<Payment> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM payments WHERE tenant_id = $1 AND id = $2`,
      [tenantId, paymentId],
    );
    const row = rows[0];
    if (!row) throw notFound("payment");
    return mapPayment(row);
  }

  /**
   * finance.payment.requested consumer handler: pay (simulated, always
   * succeeds) -> finance.payment.paid. An invalid amount / payload
   * publishes finance.payment.failed instead. A payment already
   * recorded for this (order, correlationId) is a no-op (redelivery).
   */
  async processPaymentRequested(
    tenantId: string,
    payload: FinancePaymentRequestedPayload,
  ): Promise<Payment | null> {
    const parsed = FinancePaymentRequestedPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      const raw = payload as unknown as Record<string, unknown>;
      const orderId = typeof raw["orderId"] === "string" ? raw["orderId"] : "unknown";
      const correlationId =
        typeof raw["correlationId"] === "string" ? raw["correlationId"] : "unknown";
      await this.publishPaymentFailed(
        tenantId,
        orderId,
        correlationId,
        `invalid payment request: ${parsed.error.issues[0]?.message ?? "invalid payload"}`,
      );
      return null;
    }
    const event = parsed.data;
    if (event.currency !== MONEY_CURRENCY) {
      await this.publishPaymentFailed(
        tenantId,
        event.orderId,
        event.correlationId,
        `unsupported currency ${event.currency}: only ${MONEY_CURRENCY} is accepted`,
      );
      return null;
    }
    return this.pay(tenantId, event.orderId, event.amount, event.currency, event.correlationId);
  }

  /** Publish finance.payment.failed (no payment row is created). */
  async publishPaymentFailed(
    tenantId: string,
    orderId: string,
    correlationId: string,
    reason: string,
  ): Promise<void> {
    await withTx(this.pool, async (client) => {
      await insertOutbox(
        client,
        buildEnvelope("finance.payment.failed", tenantId, orderId, {
          tenantId,
          orderId,
          correlationId,
          reason,
        }),
        "payment",
      );
    });
  }

  /**
   * Record a paid simulated payment + publish finance.payment.paid, in
   * one transaction. Returns the existing payment when this
   * (order, correlationId) was already paid (idempotent redelivery).
   */
  private async pay(
    tenantId: string,
    orderId: string,
    amount: number,
    currency: string,
    correlationId: string | null,
  ): Promise<Payment> {
    return withTx(this.pool, async (client) => {
      if (correlationId) {
        const existing = await client.query<Row>(
          `SELECT * FROM payments WHERE order_id = $1 AND correlation_id = $2`,
          [orderId, correlationId],
        );
        if (existing.rows[0]) return mapPayment(existing.rows[0]);
      }
      const reference = simulatedReference(randomUUID());
      const { rows } = await client.query<Row>(
        `INSERT INTO payments
           (tenant_id, order_id, amount, currency, status, adapter, reference, correlation_id)
         VALUES ($1, $2, $3, $4, 'paid', $5, $6, $7) RETURNING *`,
        [tenantId, orderId, amount, currency, SIMULATED_ADAPTER, reference, correlationId],
      );
      const row = rows[0];
      if (!row) throw notFound("payment");
      const payment = mapPayment(row);
      // M5: saga/REST payments also post to the append-only money
      // ledger (kind collection) so money-summary reflects them.
      // Snapshot the known order total when a collection already
      // recorded one, else the payment amount. Idempotent per
      // payment row; a redelivered saga request returns above
      // before reaching here, so the ledger never double-posts.
      const known = await client.query<Row>(
        `SELECT * FROM collections WHERE tenant_id = $1 AND order_id = $2
          ORDER BY created_at DESC, id DESC`,
        [tenantId, orderId],
      );
      const knownSnapshot = known.rows.find(
        (r) => r["order_total_snapshot"] !== null && r["order_total_snapshot"] !== undefined,
      )?.["order_total_snapshot"];
      // The saga requests the full order amount, but M5 deposits /
      // partial collections may already have collected part of it:
      // the ledger entry settles only the remaining balance so the
      // ledger never over-collects (golden shape: deposit first,
      // saga pays the rest).
      const ledgerRows = await client.query<Row>(
        `SELECT * FROM money_ledger_entries WHERE tenant_id = $1 AND order_id = $2`,
        [tenantId, orderId],
      );
      const grossCollected = ledgerRows.rows.reduce(
        (sum, r) => sum + Math.max(toNum(r["amount"]), 0),
        0,
      );
      const ledgerAmount =
        knownSnapshot === undefined
          ? amount
          : Math.min(amount, Math.max(toNum(knownSnapshot) - grossCollected, 0));
      if (ledgerAmount > 0) {
        await appendLedgerEntry(client, {
          tenantId,
          orderId,
          kind: "collection",
          amount: ledgerAmount,
          currency,
          reference,
          paymentId: payment.id,
          orderTotalSnapshot: knownSnapshot === undefined ? amount : toNum(knownSnapshot),
          idempotencyKey: `payment:${payment.id}`,
        });
      }
      await insertOutbox(
        client,
        buildEnvelope("finance.payment.paid", tenantId, orderId, {
          tenantId,
          orderId,
          paymentId: payment.id,
          amount: payment.amount,
          correlationId: correlationId ?? payment.id,
        }),
        "payment",
      );
      return payment;
    });
  }
}
