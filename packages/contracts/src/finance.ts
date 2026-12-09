import { z } from "zod";

/**
 * Finance contracts (M2, FactoryMesh brief R-7).
 *
 * Payment in M2 is the SIMULATED adapter only (real payment is M5):
 * a payment request always succeeds and is recorded as paid with a
 * `SIM-...` reference. The Finance service owns the `payments` table
 * and publishes finance.payment.paid / .failed via its outbox.
 */

/**
 * Explicit money currency (intervention 4). Amounts are VND whole
 * dong; the contract now says so instead of relying on convention.
 * Responses always carry `currency: "VND"`; requests may omit it
 * (old-shape payloads parse with VND defaulted) but any other value
 * is refused at parse time.
 */
export const MONEY_CURRENCY = "VND" as const;
export const CurrencySchema = z.literal(MONEY_CURRENCY);
export type Currency = z.infer<typeof CurrencySchema>;
/** Request-side currency: absent (old shape) defaults to VND. */
export const RequestCurrencySchema = CurrencySchema.default(MONEY_CURRENCY);

export const PaymentStatusSchema = z.enum(["pending", "paid", "failed", "refunded"]);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

export const PaymentSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  amount: z.number().positive(),
  currency: CurrencySchema,
  status: PaymentStatusSchema,
  adapter: z.string().min(1),
  reference: z.string().min(1),
  correlationId: z.string().min(1).nullable().optional(),
  createdAt: z.string().datetime(),
});
export type Payment = z.infer<typeof PaymentSchema>;

export const CreatePaymentSchema = z.object({
  orderId: z.string().uuid(),
  amount: z.number().positive(),
  currency: RequestCurrencySchema,
});
export type CreatePayment = z.infer<typeof CreatePaymentSchema>;

/** The simulated adapter name, recorded on every M2 payment. */
export const SIMULATED_ADAPTER = "simulated";

/** Build a simulated payment reference, e.g. `SIM-9f2c41a8`. */
export function simulatedReference(suffix: string): string {
  return `SIM-${suffix.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

/**
 * finance.payment.requested v1 payload. Currency stays a free string
 * on the wire: in-flight saga events from older producers must still
 * parse; finance refuses a non-VND payment currency in the service.
 */
export const FinancePaymentRequestedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  amount: z.number().positive(),
  currency: z.string().min(1),
  correlationId: z.string().min(1),
});
export type FinancePaymentRequestedPayload = z.infer<typeof FinancePaymentRequestedPayloadSchema>;

/** finance.payment.paid v1 payload. */
export const FinancePaymentPaidPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  paymentId: z.string().uuid(),
  amount: z.number().positive(),
  correlationId: z.string().min(1),
});
export type FinancePaymentPaidPayload = z.infer<typeof FinancePaymentPaidPayloadSchema>;

/** finance.payment.failed v1 payload. */
export const FinancePaymentFailedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  correlationId: z.string().min(1),
  reason: z.string().min(1),
});
export type FinancePaymentFailedPayload = z.infer<typeof FinancePaymentFailedPayloadSchema>;

/**
 * Money ledger contracts (M5, FactoryMesh brief R-4..R-7).
 *
 * Deposits, partial collections, outstanding debt and approved refunds
 * reconcile in an append-only ledger owned by the Finance service.
 * Amounts are VND whole dong: integers > 0 on every write. The payment
 * provider is the SIMULATED adapter only — charges carry `SIM-...`
 * references and webhooks are HMAC-SHA256 signed (header
 * `x-simulated-signature`, hex of JSON.stringify(body)).
 */

/** Whole-dong amount: integer > 0 (non-integer amounts are refused). */
export const MoneyAmountSchema = z.number().int().positive();

export const CollectionKindSchema = z.enum(["deposit", "collection"]);
export type CollectionKind = z.infer<typeof CollectionKindSchema>;

export const CollectionStatusSchema = z.enum([
  "pending",
  "paid",
  "reconciliation_required",
  "failed",
]);
export type CollectionStatus = z.infer<typeof CollectionStatusSchema>;

/** Simulator behaviours a collection create may request (test/demo). */
export const CollectionSimulateSchema = z.enum(["timeout_after_accept", "webhook_pending"]);
export type CollectionSimulate = z.infer<typeof CollectionSimulateSchema>;

export const CreateCollectionSchema = z.object({
  orderId: z.string().uuid(),
  amount: MoneyAmountSchema,
  currency: RequestCurrencySchema,
  kind: CollectionKindSchema,
  idempotencyKey: z.string().min(1).max(200),
  simulate: CollectionSimulateSchema.optional(),
});
export type CreateCollection = z.infer<typeof CreateCollectionSchema>;

export const CollectionSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  amount: MoneyAmountSchema,
  currency: CurrencySchema,
  kind: CollectionKindSchema,
  status: CollectionStatusSchema,
  providerReference: z.string().min(1),
  ledgerEntryId: z.string().uuid().optional(),
  reconciled: z.boolean().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Collection = z.infer<typeof CollectionSchema>;

export const MoneyLedgerEntryKindSchema = z.enum(["deposit", "collection", "refund"]);
export type MoneyLedgerEntryKind = z.infer<typeof MoneyLedgerEntryKindSchema>;

/** One append-only ledger entry; `amount` is signed (+in, -refund). */
export const MoneyLedgerEntrySchema = z.object({
  id: z.string().uuid(),
  kind: MoneyLedgerEntryKindSchema,
  amount: z.number().int(),
  currency: CurrencySchema,
  reference: z.string().min(1),
  createdAt: z.string().datetime(),
});
export type MoneyLedgerEntry = z.infer<typeof MoneyLedgerEntrySchema>;

/**
 * Per-order money state, derived only from the append-only ledger.
 * `orderTotal` is the latest collection snapshot (null before any
 * collection/saga payment), and `outstandingDebt` is null with it.
 */
export const MoneySummarySchema = z.object({
  orderId: z.string().uuid(),
  currency: CurrencySchema,
  orderTotal: z.number().nullable(),
  totalCollected: z.number(),
  totalRefunded: z.number(),
  netCollected: z.number(),
  outstandingDebt: z.number().nullable(),
  refundableBalance: z.number(),
  entries: z.array(MoneyLedgerEntrySchema),
});
export type MoneySummary = z.infer<typeof MoneySummarySchema>;

export const RefundStatusSchema = z.enum(["pending", "approved", "rejected"]);
export type RefundStatus = z.infer<typeof RefundStatusSchema>;

export const CreateRefundSchema = z.object({
  orderId: z.string().uuid(),
  amount: MoneyAmountSchema,
  currency: RequestCurrencySchema,
  reason: z.string().min(1).max(1000),
  idempotencyKey: z.string().min(1).max(200),
  /** M7: set when the refund is requested against a recall case. */
  recallId: z.string().uuid().optional(),
});
export type CreateRefund = z.infer<typeof CreateRefundSchema>;

export const RefundSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  amount: MoneyAmountSchema,
  currency: CurrencySchema,
  reason: z.string().min(1),
  status: RefundStatusSchema,
  /** M7: recall case this refund belongs to, when recall-driven. */
  recallId: z.string().uuid().optional(),
  ledgerEntryId: z.string().uuid().optional(),
  approvedBy: z.string().min(1).optional(),
  approvedAt: z.string().datetime().optional(),
  rejectionReason: z.string().min(1).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Refund = z.infer<typeof RefundSchema>;

export const RejectRefundSchema = z.object({
  reason: z.string().min(1).max(1000).optional(),
});
export type RejectRefund = z.infer<typeof RejectRefundSchema>;

/** Simulated-provider webhook event types. */
export const SimulatedWebhookTypeSchema = z.enum(["payment.succeeded", "payment.failed"]);
export type SimulatedWebhookType = z.infer<typeof SimulatedWebhookTypeSchema>;

/**
 * Simulated payment webhook body. Currency stays a free string here
 * so a mismatched webhook reaches the service and is refused +
 * audited (400), instead of dying at schema parse without an audit. The signature header
 * `x-simulated-signature` is the hex HMAC-SHA256 of
 * JSON.stringify(body) under PAYMENT_WEBHOOK_SECRET.
 */
export const SimulatedPaymentWebhookSchema = z.object({
  eventId: z.string().min(1).max(200),
  type: SimulatedWebhookTypeSchema,
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  collectionId: z.string().uuid(),
  providerReference: z.string().min(1),
  amount: MoneyAmountSchema,
  currency: z.string().min(1),
  sequence: z.number().int().nonnegative().optional(),
});
export type SimulatedPaymentWebhook = z.infer<typeof SimulatedPaymentWebhookSchema>;

export const SimulatedWebhookResultSchema = z.object({
  status: z.enum(["processed", "duplicate", "ignored"]),
});
export type SimulatedWebhookResult = z.infer<typeof SimulatedWebhookResultSchema>;

/** Header carrying the simulated webhook HMAC signature. */
export const SIMULATED_WEBHOOK_SIGNATURE_HEADER = "x-simulated-signature";
