// M2 CHK-4 — shortage creates demand, never phantom stock (AC-5).
//
// Confirm an order for far more FM-01 units than are on hand: the saga
// cannot fully reserve, so a demand record must exist (purchase demand
// for bought items, production demand for made items — FM-01 has a BOM,
// so production is expected, but the contract only fixes the kind set),
// on-hand stock must be unchanged, and the order must show the shortage
// instead of reaching `reserved`.
//
// The demand is awaited by polling (the saga is event-driven): the order
// confirm returns before inventory answers.
import { beforeAll, describe, expect, it } from "vitest";
import {
  asList,
  asObject,
  bearer,
  expectStatus,
  ORDERS_URL,
  pollUntil,
  request,
  T1,
} from "./helpers.js";
import {
  confirmOrder,
  createOrderFromQuote,
  getOrder,
  getStock,
  orderIdOf,
  orderStatus,
  resolveT1Catalog,
  type Auth,
} from "./m2-flow.js";

const TIMEOUT = 30_000;
const SAGA_TIMEOUT = 120_000;

describe("m2-shortage", () => {
  let salesAuth: Auth;
  let ownerAuth: Auth;
  let fm01Id: string;
  let kho01Id: string;
  let kh01Id: string;

  beforeAll(async () => {
    salesAuth = await bearer("salesT1");
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, kho01Id, kh01Id } = await resolveT1Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "confirming an order for more units than on hand creates a demand and leaves stock unchanged",
    async () => {
      const stockBefore = await getStock(T1, fm01Id, kho01Id, ownerAuth);
      const available = stockBefore.onHand - stockBefore.reserved;
      const wanted = stockBefore.onHand + 50;
      expect(wanted).toBeGreaterThan(available);

      const { order } = await createOrderFromQuote(T1, salesAuth, kh01Id, [
        { itemId: fm01Id, qty: wanted, unitPrice: 1500000 },
      ]);
      const orderId = orderIdOf(order);
      await confirmOrder(T1, ownerAuth, orderId);

      // Wait until a demand for FM-01 appears (or the order settles).
      let demand: Record<string, unknown> | undefined;
      await pollUntil(
        `demand for FM-01 (order ${orderId})`,
        async () => {
          const res = await request(ORDERS_URL)
            .get(`/api/v1/tenants/${T1}/demands`)
            .set(ownerAuth);
          expectStatus(res, 200);
          demand = asList(res.body).find(
            (d) => String(d.itemId ?? d.item_id ?? "") === fm01Id,
          );
          return demand !== undefined;
        },
        SAGA_TIMEOUT,
      );
      expect(demand).toBeDefined();
      const demandObj = asObject(demand);
      expect(String(demandObj.kind ?? "")).toMatch(/^(purchase|production)$/);
      const demandQty = Number(demandObj.qty ?? demandObj.quantity ?? 0);
      expect(demandQty).toBeGreaterThan(0);
      expect(demandQty).toBeGreaterThanOrEqual(wanted - available);

      // On-hand stock is unchanged and no phantom stock was created.
      const stockAfter = await getStock(T1, fm01Id, kho01Id, ownerAuth);
      expect(stockAfter.onHand).toBe(stockBefore.onHand);
      expect(stockAfter.reserved).toBe(stockBefore.reserved);
      expect(stockAfter.onHand - stockAfter.reserved).toBeGreaterThanOrEqual(0);

      // The order shows the shortage: it never reaches `reserved`.
      const finalOrder = await getOrder(T1, ownerAuth, orderId);
      expect(orderStatus(finalOrder)).not.toBe("reserved");
      expect(orderStatus(finalOrder)).not.toBe("shipped");
      expect(orderStatus(finalOrder)).not.toBe("closed");
    },
    SAGA_TIMEOUT,
  );
});
