// Intervention 3 AC-3 — new work orders use the new BOM (GOAL-008).
//
// BOM v1 [A x1] is changed to v2 [A x2, B x1] BEFORE any work order
// exists. A work order created after the change (qty 3) must pin
// bomVersion 2 with the v2 material snapshot (A required 6, B required
// 3), and allocation/consumption/production/completion must reconcile
// on the v2 quantities — including the added material B.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, T1 } from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import {
  allocate,
  allocationForLot,
  createComponentLot,
  createMachine,
  createWorkOrder,
  getStockLevel,
  materialEvents,
  patchBom,
  produce,
  resolveM4Catalog,
  waitForOnHand,
  woId,
  woQty,
  woStatus,
  workOrderActionOk,
} from "./m4-flow.js";
import { materialSnapshot, setupFinishedWithTwoComponents } from "./int3-flow.js";

const TIMEOUT = 60_000;

describe("int3-new-orders", () => {
  let ownerAuth: Auth;
  let kho01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ kho01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "work order created after the BOM change pins v2 and reconciles on v2 materials and quantities",
    async () => {
      const { finishedId, componentAId, componentBId, bomId } =
        await setupFinishedWithTwoComponents(ownerAuth, 1);
      const finishedBefore = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);

      // The change happens before planning/creation: v2 is the issued
      // BOM the new work order must pick up.
      const edited = await patchBom(ownerAuth, bomId, [
        { componentItemId: componentAId, qty: 2 },
        { componentItemId: componentBId, qty: 1 },
      ]);
      expect(Number(edited.version)).toBe(2);

      const lotA = await createComponentLot(ownerAuth, componentAId, kho01Id, 6);
      const lotB = await createComponentLot(ownerAuth, componentBId, kho01Id, 3);

      const wo = await createWorkOrder(ownerAuth, {
        itemId: finishedId,
        qtyPlanned: 3,
        warehouseId: kho01Id,
      });
      const workOrderId = woId(wo);
      expect(woQty(wo, "bomVersion")).toBe(2);
      expect(materialSnapshot(wo)).toEqual(
        [
          { componentItemId: componentAId, qtyPerUnit: 2, qtyRequired: 6 },
          { componentItemId: componentBId, qtyPerUnit: 1, qtyRequired: 3 },
        ].sort((a, b) => a.componentItemId.localeCompare(b.componentItemId)),
      );

      const machine = await createMachine(ownerAuth);
      await workOrderActionOk(ownerAuth, workOrderId, "start", { machineId: machine.id });

      // Allocate exactly the v2 requirement (A x6, B x3 — under v1 the
      // requirement would have been A x3 and no B at all).
      const allocated = await allocate(ownerAuth, workOrderId, [
        { itemId: componentAId, lotId: lotA.id, qty: 6 },
        { itemId: componentBId, lotId: lotB.id, qty: 3 },
      ]);
      const allocA = allocationForLot(allocated, lotA.id);
      const allocB = allocationForLot(allocated, lotB.id);
      expect(Number(allocA.qtyAllocated)).toBe(6);
      expect(Number(allocB.qtyAllocated)).toBe(3);

      const consumed = await materialEvents(ownerAuth, workOrderId, [
        { allocationId: String(allocA.id), kind: "consume", qty: 6 },
        { allocationId: String(allocB.id), kind: "consume", qty: 3 },
      ]);
      expect(Number(allocationForLot(consumed, lotA.id).qtyConsumed)).toBe(6);
      expect(Number(allocationForLot(consumed, lotB.id).qtyConsumed)).toBe(3);

      const { workOrder: produced, serials } = await produce(ownerAuth, workOrderId, 3);
      expect(woQty(produced, "qtyProduced")).toBe(3);
      expect(serials).toHaveLength(3);
      expect(new Set(serials.map((s) => s.serial)).size).toBe(3);
      // Serial traceability follows v2: 6 units of A and 3 of B drawn
      // across the three serials.
      const drawn = new Map<string, number>();
      for (const serial of serials) {
        for (const lot of serial.consumedLots) {
          drawn.set(lot.itemId, (drawn.get(lot.itemId) ?? 0) + lot.qty);
        }
      }
      expect(drawn.get(componentAId)).toBe(6);
      expect(drawn.get(componentBId)).toBe(3);

      const completed = await workOrderActionOk(ownerAuth, workOrderId, "complete", {});
      expect(woStatus(completed)).toMatch(/complete/);
      expect(woQty(completed, "bomVersion")).toBe(2);
      expect(materialSnapshot(completed)).toEqual(materialSnapshot(wo));

      const finishedAfter = await waitForOnHand(
        ownerAuth,
        finishedId,
        kho01Id,
        finishedBefore.onHand + 3,
      );
      expect(finishedAfter.onHand).toBe(finishedBefore.onHand + 3);
    },
    TIMEOUT,
  );
});
