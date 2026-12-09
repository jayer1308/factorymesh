// M4 AC-3 — material reconciliation and serial/lot traceability
// (GOAL-007).
//
// Work order for 4 units, component lots A=3 and B=3 (qc-hold/release
// fixtures). Allocate all 6 (one extra), consume A3 + B1, scrap B1 with
// a reason: one unit is still unsettled, so completing after producing
// 4 must be refused with 409 RECONCILIATION_FAILED. Returning the last
// unit settles allocated = consumed + scrapped + returned (6 = 4+1+1)
// and completion succeeds. Serials trace exactly: the first three draw
// from lot A, the fourth from lot B; lot A lists exactly 3 serials and
// lot B exactly 1. Allocating from a QC-hold-only lot is refused 409,
// and finished stock rises by exactly 4.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus, T1 } from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import {
  allocate,
  allocationForLot,
  createComponentLot,
  createMachine,
  createQcHoldOnly,
  createWorkOrder,
  getSerial,
  getStockLevel,
  materialEvents,
  produce,
  resolveM4Catalog,
  serialsForLot,
  setupFinishedWithComponent,
  waitForOnHand,
  woId,
  woQty,
  woStatus,
  workOrderAction,
  workOrderActionOk,
} from "./m4-flow.js";

const TIMEOUT = 60_000;

describe("m4-reconcile", () => {
  let ownerAuth: Auth;
  let kho01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ kho01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "settles allocated = consumed + scrapped + returned, traces serials to lots, and refuses QC-hold allocation and early completion",
    async () => {
      const { finishedId, componentId } = await setupFinishedWithComponent(ownerAuth, 1);
      const finishedBefore = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);

      const lotA = await createComponentLot(ownerAuth, componentId, kho01Id, 3);
      const lotB = await createComponentLot(ownerAuth, componentId, kho01Id, 3);
      expect(lotA.id).not.toBe(lotB.id);
      // A third receipt that stays in QC-hold: never allocatable.
      const hold = await createQcHoldOnly(ownerAuth, componentId, kho01Id, 2);
      if (!hold.lot) {
        throw new Error("QC-hold receipt created no lot; cannot assert hold-lot refusal");
      }

      const wo = await createWorkOrder(ownerAuth, {
        itemId: finishedId,
        qtyPlanned: 4,
        warehouseId: kho01Id,
      });
      const workOrderId = woId(wo);
      expect(woStatus(wo)).toBe("planned");
      expect(woQty(wo, "bomVersion")).toBe(1);

      // Allocating from the QC-hold-only lot is refused.
      const holdAllocate = await workOrderAction(ownerAuth, workOrderId, "allocate", {
        idempotencyKey: `m4-hold-${workOrderId}`,
        lines: [{ itemId: componentId, lotId: hold.lot.id, qty: 1 }],
      });
      expectStatus(holdAllocate, 409);

      // Allocate 6 against a requirement of 4 (one extra unit to settle).
      const allocated = await allocate(ownerAuth, workOrderId, [
        { itemId: componentId, lotId: lotA.id, qty: 3 },
        { itemId: componentId, lotId: lotB.id, qty: 3 },
      ]);
      const allocA = allocationForLot(allocated, lotA.id);
      const allocB = allocationForLot(allocated, lotB.id);
      expect(Number(allocA.qtyAllocated)).toBe(3);
      expect(Number(allocB.qtyAllocated)).toBe(3);

      // Start on a machine: a running job always occupies one
      // (409 MACHINE_REQUIRED otherwise, per the M4 machine model).
      const machine = await createMachine(ownerAuth);
      await workOrderActionOk(ownerAuth, workOrderId, "start", { machineId: machine.id });

      // Consume A3 + B1 (the 4 units to produce), scrap B1 with reason.
      // One B unit remains unsettled at this point.
      await materialEvents(ownerAuth, workOrderId, [
        { allocationId: String(allocA.id), kind: "consume", qty: 3 },
        { allocationId: String(allocB.id), kind: "consume", qty: 1 },
      ]);
      await materialEvents(ownerAuth, workOrderId, [
        {
          allocationId: String(allocB.id),
          kind: "scrap",
          qty: 1,
          reason: "M4 reconcile fixture: damaged component",
        },
      ]);

      const { workOrder: produced, serials } = await produce(ownerAuth, workOrderId, 4);
      expect(woQty(produced, "qtyProduced")).toBe(4);
      expect(serials).toHaveLength(4);
      expect(new Set(serials.map((s) => s.serial)).size).toBe(4);
      // Exact lot attribution: first three serials from A, fourth from B.
      for (const serial of serials.slice(0, 3)) {
        expect(serial.consumedLots).toHaveLength(1);
        expect(serial.consumedLots[0].lotId).toBe(lotA.id);
        expect(serial.consumedLots[0].itemId).toBe(componentId);
        expect(serial.consumedLots[0].qty).toBe(1);
      }
      expect(serials[3].consumedLots).toHaveLength(1);
      expect(serials[3].consumedLots[0].lotId).toBe(lotB.id);
      expect(serials[3].consumedLots[0].qty).toBe(1);

      // Completion is refused while one allocated unit is unsettled.
      const earlyComplete = await workOrderAction(ownerAuth, workOrderId, "complete", {});
      expectStatus(earlyComplete, 409, "RECONCILIATION_FAILED");

      // Return the last unit: 6 allocated = 4 consumed + 1 scrapped + 1 returned.
      const settled = await materialEvents(ownerAuth, workOrderId, [
        { allocationId: String(allocB.id), kind: "return", qty: 1 },
      ]);
      const settledA = allocationForLot(settled, lotA.id);
      const settledB = allocationForLot(settled, lotB.id);
      expect(Number(settledA.qtyConsumed)).toBe(3);
      expect(Number(settledB.qtyConsumed)).toBe(1);
      expect(Number(settledB.qtyScrapped)).toBe(1);
      expect(Number(settledB.qtyReturned)).toBe(1);

      const completed = await workOrderActionOk(ownerAuth, workOrderId, "complete", {});
      expect(woStatus(completed)).toMatch(/complete/);
      expect(woQty(completed, "qtyProduced")).toBe(4);

      // Serial <-> lot traceability is exact in both directions.
      expect((await serialsForLot(ownerAuth, lotA.id)).sort()).toEqual(
        serials
          .slice(0, 3)
          .map((s) => s.serial)
          .sort(),
      );
      expect(await serialsForLot(ownerAuth, lotB.id)).toEqual([serials[3].serial]);
      for (const serial of serials) {
        const fetched = await getSerial(ownerAuth, serial.serial);
        expect(String(fetched.serial ?? fetched.serialNumber ?? fetched.code)).toBe(serial.serial);
      }

      // Finished stock rose by exactly the produced quantity.
      const finishedAfter = await waitForOnHand(
        ownerAuth,
        finishedId,
        kho01Id,
        finishedBefore.onHand + 4,
      );
      expect(finishedAfter.onHand).toBe(finishedBefore.onHand + 4);
    },
    TIMEOUT,
  );
});
