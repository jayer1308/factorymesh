// M4 AC-6 — cancelling a partially produced work order (GOAL-007).
//
// Work order for 8 units: allocate 10 components (2 extra), consume 8,
// start, produce 3, then cancel with a reason. The work order is
// cancelled with qtyCancelled 5, the 3 produced serials stay queryable,
// finished stock keeps exactly the +3 produced, and the unsettled
// allocation remainder (2 units) is returned to the component lot.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, T1 } from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import {
  allocate,
  allocationForLot,
  createComponentLot,
  createMachine,
  createWorkOrder,
  getSerial,
  getStockLevel,
  listLots,
  materialEvents,
  pollStockLevel,
  produce,
  resolveM4Catalog,
  setupFinishedWithComponent,
  waitForOnHand,
  woId,
  woQty,
  woStatus,
  workOrderActionOk,
} from "./m4-flow.js";

const TIMEOUT = 60_000;

describe("m4-cancel", () => {
  let ownerAuth: Auth;
  let kho01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ kho01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "keeps produced serials and stock, records qtyCancelled, and returns the unsettled remainder",
    async () => {
      const { finishedId, componentId } = await setupFinishedWithComponent(ownerAuth, 1);
      const finishedBefore = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);
      const lot = await createComponentLot(ownerAuth, componentId, kho01Id, 10);
      const componentBefore = await getStockLevel(T1, componentId, kho01Id, ownerAuth);
      expect(componentBefore.onHand).toBe(10);

      const wo = await createWorkOrder(ownerAuth, {
        itemId: finishedId,
        qtyPlanned: 8,
        warehouseId: kho01Id,
      });
      const workOrderId = woId(wo);

      // Allocate 10 (2 beyond the requirement) and consume 8, leaving a
      // 2-unit unsettled remainder for the cancel to return.
      const allocated = await allocate(ownerAuth, workOrderId, [
        { itemId: componentId, lotId: lot.id, qty: 10 },
      ]);
      const allocation = allocationForLot(allocated, lot.id);
      await materialEvents(ownerAuth, workOrderId, [
        { allocationId: String(allocation.id), kind: "consume", qty: 8 },
      ]);

      // Start on a machine: a running job always occupies one
      // (409 MACHINE_REQUIRED otherwise, per the M4 machine model).
      const machine = await createMachine(ownerAuth);
      await workOrderActionOk(ownerAuth, workOrderId, "start", { machineId: machine.id });
      const { serials } = await produce(ownerAuth, workOrderId, 3);
      expect(serials).toHaveLength(3);

      const cancelled = await workOrderActionOk(ownerAuth, workOrderId, "cancel", {
        reason: "M4 cancel fixture: customer withdrew the order",
      });
      expect(woStatus(cancelled)).toBe("cancelled");
      expect(woQty(cancelled, "qtyProduced")).toBe(3);
      expect(woQty(cancelled, "qtyCancelled")).toBe(5);

      // The allocation remainder was settled as returned, not stranded.
      const settled = allocationForLot(cancelled, lot.id);
      expect(Number(settled.qtyAllocated)).toBe(10);
      expect(Number(settled.qtyConsumed)).toBe(8);
      expect(Number(settled.qtyReturned)).toBe(2);

      // Produced serials remain queryable after the cancel.
      for (const serial of serials) {
        const fetched = await getSerial(ownerAuth, serial.serial);
        expect(String(fetched.serial ?? fetched.serialNumber ?? fetched.code)).toBe(serial.serial);
      }

      // Finished stock retains exactly the 3 produced units.
      const finishedAfter = await waitForOnHand(
        ownerAuth,
        finishedId,
        kho01Id,
        finishedBefore.onHand + 3,
      );
      expect(finishedAfter.onHand).toBe(finishedBefore.onHand + 3);

      // Component stock: 10 - 8 consumed = 2 back on hand, none reserved;
      // the lot's own on-hand reflects the returned remainder.
      const componentAfter = await pollStockLevel(
        T1,
        componentId,
        kho01Id,
        ownerAuth,
        (stock) => stock.onHand === 2 && stock.reserved === 0,
        TIMEOUT,
      );
      expect(componentAfter.onHand).toBe(2);
      const lotAfter = (await listLots(ownerAuth, componentId, kho01Id)).find(
        (l) => l.id === lot.id,
      );
      expect(lotAfter).toBeDefined();
      if (lotAfter?.qtyOnHand !== undefined) {
        expect(lotAfter.qtyOnHand).toBe(2);
      }
    },
    TIMEOUT,
  );
});
