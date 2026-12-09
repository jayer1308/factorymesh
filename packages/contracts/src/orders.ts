import { z } from "zod";
import { DocumentLineUomSchema, lineConversionFields } from "./catalog.js";
import { CurrencySchema, RequestCurrencySchema } from "./finance.js";

/**
 * Sales contracts (M2, FactoryMesh brief R-1/R-3/R-4/R-5).
 *
 * Ownership: quotes and sales orders live in the Orders service.
 * Inventory owns reservations and stock movements; Finance owns
 * payments. Every record carries its tenant; order codes are unique
 * per tenant. Money amounts are numbers (NUMERIC in the DB, mapped to
 * JS numbers on read); quantities are integers >= 0.
 */

export const QuoteStatusSchema = z.enum(["draft", "confirmed", "converted", "cancelled"]);
export type QuoteStatus = z.infer<typeof QuoteStatusSchema>;

export const QuoteLineSchema = z.object({
  id: z.string().uuid(),
  quoteId: z.string().uuid(),
  itemId: z.string().uuid(),
  itemCode: z.string().min(1).optional(),
  /** Quantity in the item's base unit (boxes x 10 on a box-of-10 line). */
  qty: z.number().int().positive(),
  unitPrice: z.number().nonnegative(),
  lineTotal: z.number().nonnegative(),
  ...lineConversionFields,
});
export type QuoteLine = z.infer<typeof QuoteLineSchema>;

export const QuoteSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  partnerId: z.string().uuid().optional(),
  code: z.string().min(1),
  status: QuoteStatusSchema,
  currency: CurrencySchema,
  totalAmount: z.number().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  lines: z.array(QuoteLineSchema),
});
export type Quote = z.infer<typeof QuoteSchema>;

export const CreateQuoteLineSchema = z.object({
  itemId: z.string().uuid(),
  itemCode: z.string().min(1).optional(),
  qty: z.number().int().positive(),
  /** Omit for base unit; "box-of-10" = qty is boxes, unitPrice is per box. */
  uom: DocumentLineUomSchema.optional(),
  unitPrice: z.number().nonnegative(),
});
export type CreateQuoteLine = z.infer<typeof CreateQuoteLineSchema>;

export const CreateQuoteSchema = z.object({
  partnerId: z.string().uuid().optional(),
  code: z.string().min(1).max(100).optional(),
  currency: RequestCurrencySchema,
  lines: z.array(CreateQuoteLineSchema).min(1),
});
export type CreateQuote = z.infer<typeof CreateQuoteSchema>;

/** Order statuses (M2 state machine, coordinator notes). */
export const OrderStatusSchema = z.enum([
  "draft",
  "confirmed",
  "reserved",
  "partially_shipped",
  "shipped",
  "closed",
  "cancelled",
]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

/**
 * Allowed transitions of the order state machine. `close` is allowed
 * from reserved / partially_shipped / shipped; `cancel` from
 * draft / confirmed / reserved / partially_shipped (cancelling a
 * partially shipped order cancels only the unshipped remainder per
 * line; shipped quantities stay shipped). Anything else -> 400
 * ORDER_STATE_INVALID.
 */
export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  draft: ["confirmed", "cancelled"],
  confirmed: ["reserved", "cancelled"],
  reserved: ["partially_shipped", "shipped", "closed", "cancelled"],
  partially_shipped: ["shipped", "closed", "cancelled"],
  shipped: ["closed"],
  closed: [],
  cancelled: [],
};

/** True when `to` is a legal transition from `from`. */
export function isLegalOrderTransition(from: OrderStatus, to: OrderStatus): boolean {
  return (ORDER_TRANSITIONS[from] ?? []).includes(to);
}

export const OrderLineSchema = z.object({
  id: z.string().uuid(),
  orderId: z.string().uuid(),
  itemId: z.string().uuid(),
  itemCode: z.string().min(1).optional(),
  /** Quantity in the item's base unit (boxes x 10 on a box-of-10 line). */
  qtyOrdered: z.number().int().nonnegative(),
  qtyReserved: z.number().int().nonnegative(),
  qtyShipped: z.number().int().nonnegative(),
  qtyReturned: z.number().int().nonnegative(),
  qtyCancelled: z.number().int().nonnegative(),
  unitPrice: z.number().nonnegative(),
  lineTotal: z.number().nonnegative(),
  ...lineConversionFields,
  reservationId: z.string().uuid().nullable().optional(),
});
export type OrderLine = z.infer<typeof OrderLineSchema>;

/** Remaining quantity that may still be shipped for a line. */
export function remainingToShip(line: {
  qtyOrdered: number;
  qtyShipped: number;
  qtyCancelled: number;
}): number {
  return line.qtyOrdered - line.qtyShipped - line.qtyCancelled;
}

/** Remaining quantity that may still be reserved for a line. */
export function remainingToReserve(line: {
  qtyOrdered: number;
  qtyReserved: number;
  qtyShipped: number;
  qtyCancelled: number;
}): number {
  return line.qtyOrdered - line.qtyReserved - line.qtyShipped - line.qtyCancelled;
}

export const SalesOrderSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  partnerId: z.string().uuid().optional(),
  quoteId: z.string().uuid().optional(),
  code: z.string().min(1),
  status: OrderStatusSchema,
  currency: CurrencySchema,
  totalAmount: z.number().nonnegative(),
  currentRevision: z.number().int().positive(),
  /** True when a reservation failed and a demand was created. */
  shortage: z.boolean(),
  /** Status of the confirm saga, when one exists (waiting/failed). */
  sagaStatus: z.enum(["in_progress", "completed", "failed", "shortage"]).nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  lines: z.array(OrderLineSchema),
});
export type SalesOrder = z.infer<typeof SalesOrderSchema>;

export const CreateOrderLineSchema = z.object({
  itemId: z.string().uuid(),
  itemCode: z.string().min(1).optional(),
  qty: z.number().int().positive(),
  /** Omit for base unit; "box-of-10" = qty is boxes, unitPrice is per box. */
  uom: DocumentLineUomSchema.optional(),
  unitPrice: z.number().nonnegative(),
});
export type CreateOrderLine = z.infer<typeof CreateOrderLineSchema>;

export const CreateOrderSchema = z.object({
  partnerId: z.string().uuid().optional(),
  quoteId: z.string().uuid().optional(),
  code: z.string().min(1).max(100).optional(),
  currency: RequestCurrencySchema,
  lines: z.array(CreateOrderLineSchema).min(1),
});
export type CreateOrder = z.infer<typeof CreateOrderSchema>;

/**
 * PATCH /orders/:oid body: a full replacement of the line set.
 * `lineId` identifies an existing line to update; lines without a
 * lineId are new. Existing lines absent from the array are removed
 * (only when nothing is shipped or reserved on them).
 */
export const UpdateOrderLineSchema = z.object({
  lineId: z.string().uuid().optional(),
  itemId: z.string().uuid(),
  itemCode: z.string().min(1).optional(),
  qty: z.number().int().positive(),
  /** Omit for base unit; "box-of-10" = qty is boxes, unitPrice is per box. */
  uom: DocumentLineUomSchema.optional(),
  unitPrice: z.number().nonnegative(),
});
export type UpdateOrderLine = z.infer<typeof UpdateOrderLineSchema>;

export const UpdateOrderSchema = z.object({
  lines: z.array(UpdateOrderLineSchema).min(1),
});
export type UpdateOrder = z.infer<typeof UpdateOrderSchema>;

/** One immutable snapshot of an order's lines at a revision. */
export const OrderRevisionSchema = z.object({
  orderId: z.string().uuid(),
  revision: z.number().int().positive(),
  lines: z.array(OrderLineSchema),
  totalAmount: z.number().nonnegative(),
  createdAt: z.string().datetime(),
});
export type OrderRevision = z.infer<typeof OrderRevisionSchema>;

export const ShipOrderSchema = z.object({
  lineId: z.string().uuid(),
  qty: z.number().int().positive(),
  clientMutationId: z.string().min(1).optional(),
});
export type ShipOrder = z.infer<typeof ShipOrderSchema>;

/** Demand kind: purchase for bought items, production for made items. */
export const DemandKindSchema = z.enum(["purchase", "production"]);
export type DemandKind = z.infer<typeof DemandKindSchema>;

export const DemandStatusSchema = z.enum(["open", "fulfilled", "cancelled"]);
export type DemandStatus = z.infer<typeof DemandStatusSchema>;

export const DemandSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  orderLineId: z.string().uuid().nullable().optional(),
  itemId: z.string().uuid(),
  qty: z.number().int().positive(),
  kind: DemandKindSchema,
  status: DemandStatusSchema,
  reason: z.string().min(1).optional(),
  createdAt: z.string().datetime(),
});
export type Demand = z.infer<typeof DemandSchema>;

/** orders.order.confirmed v1 payload (published by the Orders service). */
export const OrdersOrderConfirmedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  orderId: z.string().uuid(),
  correlationId: z.string().min(1),
  lines: z.array(
    z.object({
      lineId: z.string().uuid(),
      itemId: z.string().uuid(),
      qty: z.number().int().positive(),
      unitPrice: z.number().nonnegative(),
    }),
  ),
  totalAmount: z.number().nonnegative(),
});
export type OrdersOrderConfirmedPayload = z.infer<typeof OrdersOrderConfirmedPayloadSchema>;
