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
 * there is no conversion table in v1, so a conversion request is rejected
 * with UOM_CONVERSION_NOT_SUPPORTED (see the inventory convert endpoint).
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
