// M7 AC-3 — faulty lot blocked immediately (GOAL-011).
//
// After declaring lot A faulty: allocating its remaining stock to a
// new work order is refused 409 FAULTY_LOT_BLOCKED, shipping the
// unshipped affected serial is refused 409 SERIAL_RECALLED, and the
// lot's remaining quantity is quarantined (lot qtyOnHand 0, faultyAt
// set, component quarantine up by exactly the remaining quantity,
// usable component stock down by the same). Baselines are read at
// runtime for the fixture's unique component item.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus, T1 } from "./helpers.js";
import { resolveM4Catalog } from "./m4-flow.js";
import {
  buildRecallFixture,
  createReservedOrder,
  createShipment,
  createWorkOrder,
  declareRecallOk,
  getPartnerId,
  getQuarantineQty,
  getStockLevel,
  pollLot,
  pollQuarantineQty,
  workOrderAction,
  type Auth,
} from "./m7-flow.js";

const TIMEOUT = 240_000;

describe("m7-block", () => {
  let ownerAuth: Auth;
  let kho01Id: string;
  let kh01Id: string;
  let kh02Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ kho01Id, kh01Id } = await resolveM4Catalog(ownerAuth));
    kh02Id = await getPartnerId(T1, "KH-02", ownerAuth);
  }, TIMEOUT);

  it(
    "allocate + ship are refused and the remaining lot stock is quarantined",
    async () => {
      const fixture = await buildRecallFixture(ownerAuth, {
        warehouseId: kho01Id,
        customer1Id: kh01Id,
        customer2Id: kh02Id,
        seed: 42,
      });
      const componentBefore = await getStockLevel(T1, fixture.componentId, kho01Id, ownerAuth);
      const quarantineBefore = await getQuarantineQty(ownerAuth, fixture.componentId, kho01Id);
      expect(quarantineBefore).toBe(0);

      const recall = await declareRecallOk(ownerAuth, fixture.lotA.id);
      expect(Number(recall.quarantinedLotQty)).toBe(fixture.lotARemaining);

      // Remaining lot stock quarantined: lot emptied + faultyAt set,
      // quarantine level up by exactly the remaining quantity, usable
      // component stock down by the same.
      const lot = await pollLot(
        ownerAuth,
        fixture.componentId,
        kho01Id,
        fixture.lotA.id,
        (l) => l.qtyOnHand === 0,
      );
      expect(lot.qtyOnHand).toBe(0);
      expect(String(lot.raw.faultyAt ?? lot.raw.faulty_at ?? "")).not.toBe("");
      await pollQuarantineQty(
        ownerAuth,
        fixture.componentId,
        kho01Id,
        quarantineBefore + fixture.lotARemaining,
      );
      const componentAfter = await getStockLevel(T1, fixture.componentId, kho01Id, ownerAuth);
      expect(componentAfter.onHand).toBe(componentBefore.onHand - fixture.lotARemaining);

      // Allocating the faulty lot to a fresh work order is refused.
      const wo = await createWorkOrder(ownerAuth, {
        itemId: fixture.finishedId,
        qtyPlanned: 1,
        warehouseId: kho01Id,
      });
      const allocate = await workOrderAction(ownerAuth, String(wo.id), "allocate", {
        idempotencyKey: randomUUID(),
        lines: [{ itemId: fixture.componentId, lotId: fixture.lotA.id, qty: 1 }],
      });
      expectStatus(allocate, 409, "FAULTY_LOT_BLOCKED");

      // Shipping the unshipped affected serial is refused.
      const { orderId, lineId } = await createReservedOrder(
        ownerAuth,
        kh01Id,
        fixture.finishedId,
        1,
        fixture.unitPrice,
      );
      const ship = await createShipment(ownerAuth, orderId, [
        { lineId, qty: 1, serials: fixture.unshippedA },
      ]);
      expectStatus(ship, 409, "SERIAL_RECALLED");
    },
    TIMEOUT,
  );
});
