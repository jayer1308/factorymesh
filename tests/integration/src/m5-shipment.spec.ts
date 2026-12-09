// M5 AC-2 — multi-shipment orders with proof of delivery (GOAL-009).
//
// A fresh finished item is produced (4 units, exact serials), ordered
// (qty 4) and reserved through the saga. Shipping 2 with exact
// serials leaves the order partially_shipped and takes exactly 2
// units out of usable stock; proof of delivery is recorded for that
// shipment; shipping the remaining 2 (the other serials) ships the
// order. The two shipments' serials are exact and disjoint, an
// over-shipment is refused 409, and replaying a shipment create with
// the same idempotency key returns the same shipment without a
// second stock decrement.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus, T1 } from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import { resolveM4Catalog } from "./m4-flow.js";
import {
  createReservedOrder,
  createShipment,
  createShipmentOk,
  getOrder,
  getStockLevel,
  idOf,
  lineQty,
  listShipments,
  orderLines,
  orderStatus,
  pollOrder,
  pollStockLevel,
  produceSerials,
  proofOfDelivery,
  shipmentSerials,
  statusOf,
} from "./m5-flow.js";

const TIMEOUT = 180_000;

describe("m5-shipment", () => {
  let ownerAuth: Auth;
  let kho01Id: string;
  let kh01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ kho01Id, kh01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "ships an order in two partial shipments with exact disjoint serials and POD",
    async () => {
      const { finishedId, serials } = await produceSerials(ownerAuth, kho01Id, 4);
      const stockBefore = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);
      expect(stockBefore.onHand).toBe(4);

      const { orderId, lineId } = await createReservedOrder(ownerAuth, kh01Id, finishedId, 4);

      // First partial shipment: 2 units with their exact serials.
      const firstKey = randomUUID();
      const first = await createShipmentOk(
        ownerAuth,
        orderId,
        [{ lineId, qty: 2, serials: serials.slice(0, 2) }],
        firstKey,
      );
      expect(statusOf(first)).toBe("in_transit");
      expect(String(first.code ?? "")).not.toBe("");
      expect(shipmentSerials(first).sort()).toEqual([...serials.slice(0, 2)].sort());

      const partial = await pollOrder(
        T1,
        ownerAuth,
        orderId,
        (o) => orderStatus(o) === "partially_shipped",
      );
      expect(lineQty(orderLines(partial)[0], "shipped")).toBe(2);

      // Stock left usable finished stock exactly once per shipped unit.
      const afterFirst = await pollStockLevel(
        T1,
        finishedId,
        kho01Id,
        ownerAuth,
        (s) => s.onHand === 2,
      );
      expect(afterFirst.onHand).toBe(stockBefore.onHand - 2);

      // Proof of delivery for the first shipment.
      const delivered = await proofOfDelivery(ownerAuth, idOf(first));
      expect(statusOf(delivered)).toBe("delivered");

      // Second shipment: the remaining 2 units / serials.
      const second = await createShipmentOk(ownerAuth, orderId, [
        { lineId, qty: 2, serials: serials.slice(2, 4) },
      ]);
      expect(statusOf(second)).toBe("in_transit");
      expect(shipmentSerials(second).sort()).toEqual([...serials.slice(2, 4)].sort());

      // Serials across both shipments are exact and disjoint.
      const allShipped = [...shipmentSerials(first), ...shipmentSerials(second)];
      expect(new Set(allShipped).size).toBe(4);
      expect([...allShipped].sort()).toEqual([...serials].sort());

      const shipped = await pollOrder(T1, ownerAuth, orderId, (o) => orderStatus(o) === "shipped");
      expect(lineQty(orderLines(shipped)[0], "shipped")).toBe(4);
      const afterSecond = await pollStockLevel(
        T1,
        finishedId,
        kho01Id,
        ownerAuth,
        (s) => s.onHand === 0,
      );
      expect(afterSecond.onHand).toBe(0);

      const listed = await listShipments(ownerAuth, orderId);
      expect(listed.map((s) => idOf(s)).sort()).toEqual([idOf(first), idOf(second)].sort());

      // Over-shipping beyond the ordered quantity is refused.
      const over = await createShipment(ownerAuth, orderId, [{ lineId, qty: 1 }]);
      expectStatus(over, 409);

      // Idempotent replay of the first create: same shipment back, no
      // second stock decrement, no extra shipment.
      const replay = await createShipment(
        ownerAuth,
        orderId,
        [{ lineId, qty: 2, serials: serials.slice(0, 2) }],
        firstKey,
      );
      expect([200, 201]).toContain(replay.status);
      expect(idOf(replay.body as Record<string, unknown>)).toBe(idOf(first));
      const stockAfterReplay = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);
      expect(stockAfterReplay.onHand).toBe(0);
      expect(await listShipments(ownerAuth, orderId)).toHaveLength(2);
      const orderAfter = await getOrder(T1, ownerAuth, orderId);
      expect(lineQty(orderLines(orderAfter)[0], "shipped")).toBe(4);
    },
    TIMEOUT,
  );
});
