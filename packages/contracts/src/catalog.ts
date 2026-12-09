import { z } from "zod";

/**
 * Catalog master data (M1, FactoryMesh brief R-5).
 *
 * Ownership: partners live in Orders, items/UoM in Inventory, BOM versions
 * in Manufacturing. Every record carries its tenant; uniqueness of `code`
 * is per tenant (enforced by the DB, see each service's 0002_m1.sql).
 */

/**
 * Units of measure allowed for catalog items in v1. One base UoM per item;
 * there is no general conversion table, so an arbitrary conversion request
 * is rejected with UOM_CONVERSION_NOT_SUPPORTED (see the inventory convert
 * endpoint). The single exception is the box-of-10 document-line unit
 * added by intervention 1 (GOAL-005), below.
 * Values are Vietnamese business units: cai/chiec (piece), bo (set),
 * hop (box), thung (carton), cap (pair), kg/g (mass), m/cm/mm (length),
 * lit/ml (volume), cuon (roll), tam (sheet).
 */
export const ALLOWED_UOMS = [
  "cai",
  "chiec",
  "bo",
  "hop",
  "thung",
  "cap",
  "kg",
  "g",
  "m",
  "cm",
  "mm",
  "lit",
  "ml",
  "cuon",
  "tam",
] as const;
export type AllowedUom = (typeof ALLOWED_UOMS)[number];
export const AllowedUomSchema = z.enum(ALLOWED_UOMS);

/**
 * Intervention 1 (GOAL-005): the "box of 10" packaging unit. Exactly one
 * packaging unit exists; 1 box = 10 base units of the item. It is NOT a
 * catalog base UoM (an item's baseUom stays one of ALLOWED_UOMS) and there
 * is no general conversion matrix. A document line may state its quantity
 * in boxes by sending `uom: "box-of-10"`; any other explicit document-line
 * unit is refused by validation (unknown unit), and omitting `uom` means
 * the item's base unit, exactly as before this intervention.
 */
export const BOX_OF_10_UOM = "box-of-10" as const;
export const BOX_OF_10_FACTOR = 10;
export const DocumentLineUomSchema = z.enum([BOX_OF_10_UOM]);
export type DocumentLineUom = z.infer<typeof DocumentLineUomSchema>;

/**
 * Explicit conversion recorded on a document line stated in boxes.
 * Present (all four fields) only on box-of-10 lines; base-unit lines —
 * including every document created before GOAL-005 — carry none of them,
 * so their stored rows and API representation are unchanged.
 * `baseQty` is the quantity in the item's base unit (uomQty x factor)
 * and is what stock reservation/shipping/receipt math uses.
 */
export const lineConversionFields = {
  uom: DocumentLineUomSchema.optional(),
  conversionFactor: z.literal(BOX_OF_10_FACTOR).optional(),
  uomQty: z.number().int().positive().optional(),
  baseQty: z.number().int().positive().optional(),
};

export interface ResolvedLineQuantity {
  /** Quantity in the item's base unit; the canonical stock quantity. */
  baseQty: number;
  /** Present only for box-of-10 lines. */
  uom?: typeof BOX_OF_10_UOM;
  conversionFactor?: typeof BOX_OF_10_FACTOR;
  uomQty?: number;
}

/**
 * Resolve a document-line input quantity to base units. This is the ONLY
 * conversion path: callers persist the returned fields on the line (and
 * audit them), never recompute silently at display/stock time.
 */
export function resolveLineQuantity(input: {
  qty: number;
  uom?: DocumentLineUom;
}): ResolvedLineQuantity {
  if (input.uom === BOX_OF_10_UOM) {
    return {
      baseQty: input.qty * BOX_OF_10_FACTOR,
      uom: BOX_OF_10_UOM,
      conversionFactor: BOX_OF_10_FACTOR,
      uomQty: input.qty,
    };
  }
  return { baseQty: input.qty };
}

/** A business partner: a customer or a supplier of one tenant. */
export const PartnerTypeSchema = z.enum(["customer", "supplier"]);
export type PartnerType = z.infer<typeof PartnerTypeSchema>;

export const PartnerSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  type: PartnerTypeSchema,
  name: z.string().min(1).max(200),
  code: z.string().min(1).max(100),
  contactName: z.string().max(200).optional(),
  email: z.string().email().max(200).optional(),
  phone: z.string().max(50).optional(),
  address: z.string().max(500).optional(),
  createdAt: z.string().datetime(),
});
export type Partner = z.infer<typeof PartnerSchema>;

export const CreatePartnerSchema = z.object({
  type: PartnerTypeSchema,
  name: z.string().min(1).max(200),
  code: z.string().min(1).max(100),
  contactName: z.string().max(200).optional(),
  email: z.string().email().max(200).optional(),
  phone: z.string().max(50).optional(),
  address: z.string().max(500).optional(),
});
export type CreatePartner = z.infer<typeof CreatePartnerSchema>;

export const UpdatePartnerSchema = CreatePartnerSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  { message: "at least one field must be provided" },
);
export type UpdatePartner = z.infer<typeof UpdatePartnerSchema>;

/** A catalog item. `baseUom` must be one of ALLOWED_UOMS. */
export const ItemSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  code: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
  baseUom: AllowedUomSchema,
  createdAt: z.string().datetime(),
});
export type Item = z.infer<typeof ItemSchema>;

export const CreateItemSchema = z.object({
  code: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
  baseUom: AllowedUomSchema,
});
export type CreateItem = z.infer<typeof CreateItemSchema>;

export const UpdateItemSchema = CreateItemSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  { message: "at least one field must be provided" },
);
export type UpdateItem = z.infer<typeof UpdateItemSchema>;

/** Body of POST /items/:itemId/convert — always rejected in v1. */
export const ConvertUomSchema = z.object({
  fromUom: AllowedUomSchema,
  toUom: AllowedUomSchema,
  qty: z.number().positive(),
});
export type ConvertUom = z.infer<typeof ConvertUomSchema>;

/** One component line of a BOM version. `qty` is in `uom` units. */
export const BomLineSchema = z.object({
  id: z.string().uuid(),
  bomVersionId: z.string().uuid(),
  componentItemId: z.string().uuid(),
  qty: z.number().positive(),
  uom: AllowedUomSchema,
});
export type BomLine = z.infer<typeof BomLineSchema>;

export const BomLineInputSchema = z.object({
  componentItemId: z.string().uuid(),
  qty: z.number().positive(),
  uom: AllowedUomSchema,
});
export type BomLineInput = z.infer<typeof BomLineInputSchema>;

/** One immutable version of a BOM, with its lines. */
export const BomVersionSchema = z.object({
  id: z.string().uuid(),
  bomId: z.string().uuid(),
  version: z.number().int().positive(),
  createdAt: z.string().datetime(),
  lines: z.array(BomLineSchema),
});
export type BomVersion = z.infer<typeof BomVersionSchema>;

/** A BOM (the version-less header; versions carry the lines). */
export const BomSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  itemId: z.string().uuid(),
  createdAt: z.string().datetime(),
});
export type Bom = z.infer<typeof BomSchema>;

/**
 * API shape returned by the manufacturing BOM endpoints: the BOM header
 * plus one version inline (the latest version for list/get, the requested
 * version for /versions/:version). `createdAt` is the BOM's creation time;
 * `versionCreatedAt` is when this version was created.
 */
export const BomDetailSchema = BomSchema.extend({
  version: z.number().int().positive(),
  versionId: z.string().uuid(),
  versionCreatedAt: z.string().datetime(),
  lines: z.array(BomLineSchema),
});
export type BomDetail = z.infer<typeof BomDetailSchema>;

export const CreateBomSchema = z
  .object({
    itemId: z.string().uuid(),
    lines: z.array(BomLineInputSchema).min(1),
  })
  .refine(
    (value) => new Set(value.lines.map((line) => line.componentItemId)).size === value.lines.length,
    { message: "lines must not repeat a component item" },
  );
export type CreateBom = z.infer<typeof CreateBomSchema>;

export const UpdateBomSchema = z
  .object({
    lines: z.array(BomLineInputSchema).min(1),
  })
  .refine(
    (value) => new Set(value.lines.map((line) => line.componentItemId)).size === value.lines.length,
    { message: "lines must not repeat a component item" },
  );
export type UpdateBom = z.infer<typeof UpdateBomSchema>;
