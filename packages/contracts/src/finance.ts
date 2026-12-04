import { z } from "zod";

/**
 * Finance contracts (M2, FactoryMesh brief R-7).
 *
 * Payment in M2 is the SIMULATED adapter only (real payment is M5):
 * a payment request always succeeds and is recorded as paid with a
 * `SIM-...` reference. The Finance service owns the `payments` table
 * and publishes finance.payment.paid / .failed via its outbox.
 */

export const PaymentStatusSchema = z.enum(["pending", "paid", "failed", "refunded"]);
export type PaymentStatus = z.infer<typeof PaymentStatusSchema>;

export const PaymentSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  amount: z.number().positive(),
  currency: z.string().min(1),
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
  currency: z.string().min(1).max(10),
});
export type CreatePayment = z.infer<typeof CreatePaymentSchema>;

/** The simulated adapter name, recorded on every M2 payment. */
export const SIMULATED_ADAPTER = "simulated";

/** Build a simulated payment reference, e.g. `SIM-9f2c41a8`. */
export function simulatedReference(suffix: string): string {
  return `SIM-${suffix.replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

/** finance.payment.requested v1 payload. */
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
