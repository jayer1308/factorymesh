// M5 AC-3 — failed delivery waits; no stock auto-restore (GOAL-009).
//
// Ship 2, fail the delivery: the shipment waits and usable stock is
// identical before and after the failure (no automatic restore, no
// double-count). An explicit reship decision puts it back in transit
// and proof of delivery then delivers it. A second shipment that
// fails and is decided return_to_stock restores its units to stock
// and decrements the order line's shipped quantity.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, T1 } from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import { resolveM4Catalog } from "./m4-flow.js";
import {
  createReservedOrder,
  createShipmentOk,
  getOrder,
  getStockLevel,
  idOf,
  lineQty,
  orderLines,
  pollOrder,
  pollStockLevel,
  produceSerials,
  proofOfDelivery,
  shipmentActionOk,
  statusOf,
} from "./m5-flow.js";

const TIMEOUT = 180_000;

describe("m5-failed-delivery", () => {
  let ownerAuth: Auth;
  let kho01Id: string;
  let kh01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ kho01Id, kh01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "failed delivery waits with stock untouched; reship delivers, return_to_stock restores",
    async () => {
      const { finishedId, serials } = await produceSerials(ownerAuth, kho01Id, 4);
      const { orderId, lineId } = await createReservedOrder(ownerAuth, kh01Id, finishedId, 4);

      // Ship 2, then fail the delivery attempt.
      const first = await createShipmentOk(ownerAuth, orderId, [
        { lineId, qty: 2, serials: serials.slice(0, 2) },
      ]);
      await pollStockLevel(T1, finishedId, kho01Id, ownerAuth, (s) => s.onHand === 2);
      const stockBeforeFail = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);

      const waiting = await shipmentActionOk(ownerAuth, idOf(first), "fail", {
        reason: "Khach hang khong co mat de nhan hang",
      });
      expect(statusOf(waiting)).toBe("waiting");

      // Usable stock is identical before and after the failure.
      const stockAfterFail = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);
      expect(stockAfterFail.onHand).toBe(stockBeforeFail.onHand);
      expect(stockAfterFail.available).toBe(stockBeforeFail.available);
      expect(stockAfterFail.reserved).toBe(stockBeforeFail.reserved);

      // Explicit reship decision: back in transit, then POD delivers.
      const reshipped = await shipmentActionOk(ownerAuth, idOf(first), "decision", {
        decision: "reship",
        reason: "Khach hang hen giao lai ngay hom sau",
      });
      expect(statusOf(reshipped)).toBe("in_transit");
      const delivered = await proofOfDelivery(ownerAuth, idOf(first));
      expect(statusOf(delivered)).toBe("delivered");

      // Second shipment (remaining 2): fail it, decide return_to_stock.
      const second = await createShipmentOk(ownerAuth, orderId, [
        { lineId, qty: 2, serials: serials.slice(2, 4) },
      ]);
      await pollStockLevel(T1, finishedId, kho01Id, ownerAuth, (s) => s.onHand === 0);
      const full = await pollOrder(
        T1,
        ownerAuth,
        orderId,
        (o) => lineQty(orderLines(o)[0], "shipped") === 4,
      );
      expect(lineQty(orderLines(full)[0], "shipped")).toBe(4);

      const waitingSecond = await shipmentActionOk(ownerAuth, idOf(second), "fail", {
        reason: "Dia chi giao hang khong dung",
      });
      expect(statusOf(waitingSecond)).toBe("waiting");
      const stockWhileWaiting = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);
      expect(stockWhileWaiting.onHand).toBe(0);

      const returned = await shipmentActionOk(ownerAuth, idOf(second), "decision", {
        decision: "return_to_stock",
        reason: "Khach hang huy nhan, dua hang ve kho",
      });
      expect(statusOf(returned)).toBe("returned_to_stock");

      // Stock is restored by exactly the returned quantity and the
      // order line's shipped quantity is decremented.
      const restored = await pollStockLevel(
        T1,
        finishedId,
        kho01Id,
        ownerAuth,
        (s) => s.onHand === 2,
      );
      expect(restored.onHand).toBe(2);
      const orderAfter = await pollOrder(
        T1,
        ownerAuth,
        orderId,
        (o) => lineQty(orderLines(o)[0], "shipped") === 2,
      );
      expect(lineQty(orderLines(orderAfter)[0], "shipped")).toBe(2);
      const fetched = await getOrder(T1, ownerAuth, orderId);
      expect(lineQty(orderLines(fetched)[0], "shipped")).toBe(2);
    },
    TIMEOUT,
  );
});
