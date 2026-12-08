// Intervention 1 (GOAL-005) "box of 10" document-line unit helpers.
//
// Input: a line stated in boxes sends uom: "box-of-10" (qty = boxes,
// unitPrice = per box); a base-unit line omits uom entirely. Forms keep
// "" for the base unit (a <select> needs a value) and strip it on
// submit via toLineInput. Output: qty/qtyOrdered/qtyReceived are base
// quantities; box lines also carry uom/conversionFactor/uomQty/baseQty,
// base lines carry none of those.
import type { DocumentLineUom, LineConversion } from "@factorymesh/api-client";

export const BOX_OF_10: DocumentLineUom = "box-of-10";
export const BOX_OF_10_FACTOR = 10;

/** Form value for a line's unit: "" = the item's base unit. */
export type LineUnitSelection = "" | DocumentLineUom;

/** Strip the form's "" base-unit marker so the API sees no uom at all. */
export function toLineInput<T extends { uom: LineUnitSelection }>(
  line: T,
): Omit<T, "uom"> & { uom?: DocumentLineUom } {
  const { uom, ...rest } = line;
  return uom === BOX_OF_10 ? { ...rest, uom } : rest;
}

/**
 * Vietnamese conversion label for a box line, e.g. "2 thùng 10 = 20 cái".
 * Returns null for base-unit lines (nothing extra to show).
 */
export function boxConversionText(
  line: LineConversion,
  baseUomLabel = "đơn vị gốc",
): string | null {
  if (line.uom !== BOX_OF_10 || line.uomQty === undefined || line.baseQty === undefined) {
    return null;
  }
  return `${line.uomQty} thùng 10 = ${line.baseQty} ${baseUomLabel}`;
}
