import { describe, expect, it } from "vitest";
import {
  BOX_OF_10_FACTOR,
  BOX_OF_10_UOM,
  CreateOrderLineSchema,
  CreatePrLineSchema,
  OrderLineSchema,
  ReceivePoLineSchema,
  resolveLineQuantity,
} from "./index.js";

const itemId = "00000000-0000-4000-8000-000000000001";

describe("box-of-10 unit (intervention 1, GOAL-005)", () => {
  it("resolves 2 boxes to 20 base units with the factor recorded", () => {
    expect(resolveLineQuantity({ qty: 2, uom: BOX_OF_10_UOM })).toEqual({
      baseQty: 20,
      uom: "box-of-10",
      conversionFactor: 10,
      uomQty: 2,
    });
    expect(BOX_OF_10_FACTOR).toBe(10);
  });

  it("leaves a base-unit line untouched (no conversion fields)", () => {
    expect(resolveLineQuantity({ qty: 7 })).toEqual({ baseQty: 7 });
  });

  it("accepts box-of-10 on order/PR/receive lines and refuses unknown units", () => {
    expect(
      CreateOrderLineSchema.parse({ itemId, qty: 2, uom: "box-of-10", unitPrice: 100 }),
    ).toMatchObject({ qty: 2, uom: "box-of-10" });
    expect(
      CreatePrLineSchema.parse({ itemId, qty: 3, uom: "box-of-10", unitPrice: 100 }),
    ).toMatchObject({ qty: 3, uom: "box-of-10" });
    expect(
      ReceivePoLineSchema.parse({
        itemId,
        qty: 1,
        uom: "box-of-10",
        warehouseId: itemId,
      }),
    ).toMatchObject({ qty: 1, uom: "box-of-10" });
    for (const bad of ["pallet", "kg", "hop", "box", "BOX-OF-10"]) {
      expect(
        CreateOrderLineSchema.safeParse({ itemId, qty: 1, uom: bad, unitPrice: 1 }).success,
      ).toBe(false);
    }
  });

  it("an old (pre-intervention) order line still parses with no conversion fields", () => {
    const old = OrderLineSchema.parse({
      id: itemId,
      orderId: itemId,
      itemId,
      qtyOrdered: 5,
      qtyReserved: 0,
      qtyShipped: 0,
      qtyReturned: 0,
      qtyCancelled: 0,
      unitPrice: 1000,
      lineTotal: 5000,
    });
    expect(old.uom).toBeUndefined();
    expect(old.conversionFactor).toBeUndefined();
    expect(old.baseQty).toBeUndefined();
  });
});
