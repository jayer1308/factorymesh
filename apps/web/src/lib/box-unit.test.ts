import { describe, expect, it } from "vitest";
import { boxConversionText, toLineInput } from "./box-unit.js";

describe("box-of-10 helpers (Intervention 1)", () => {
  it("strips the base-unit marker and keeps box-of-10", () => {
    expect(toLineInput({ itemId: "i1", qty: 5, unitPrice: 100, uom: "" as const })).toEqual({
      itemId: "i1",
      qty: 5,
      unitPrice: 100,
    });
    expect(
      toLineInput({ itemId: "i1", qty: 2, unitPrice: 1000, uom: "box-of-10" as const }),
    ).toEqual({ itemId: "i1", qty: 2, unitPrice: 1000, uom: "box-of-10" });
  });

  it("labels box lines with both quantities, base lines with nothing", () => {
    expect(
      boxConversionText({ uom: "box-of-10", conversionFactor: 10, uomQty: 2, baseQty: 20 }, "cái"),
    ).toBe("2 thùng 10 = 20 cái");
    expect(boxConversionText({})).toBeNull();
    expect(boxConversionText({ uom: "box-of-10" })).toBeNull();
  });
});
