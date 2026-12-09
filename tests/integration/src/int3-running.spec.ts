// Intervention 3 AC-4 — a running work order keeps the issued BOM
// (GOAL-008).
//
// BOM v1 [A x1]; a work order for 4 is created (pins v1), started on a
// machine, allocated A x5, consumes A x2 and produces 2. The BOM is
// then changed mid-run to v2 [A x3, B x2]. The running order must keep
// bomVersion 1 and its v1 snapshot, consume A x2 more, scrap A x1 with
// a reason (allocated 5 = consumed 4 + scrapped 1 + returned 0),
// produce the remaining 2 and complete reconciling exactly against
// v1. A work order created after the change pins v2 — the boundary
// holds on both sides.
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
  getWorkOrder,
  materialEvents,
  patchBom,
  produce,
  resolveM4Catalog,
  serialsForLot,
  waitForOnHand,
  woId,
  woQty,
  woStatus,
  workOrderActionOk,
} from "./m4-flow.js";
import { materialSnapshot, setupFinishedWithTwoComponents } from "./int3-flow.js";

const TIMEOUT = 60_000;

describe("int3-running", () => {
  let ownerAuth: Auth;
  let kho01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ kho01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "mid-run BOM change does not re-base the running order; it completes against v1 while a new order pins v2",
    async () => {
      const { finishedId, componentAId, componentBId, bomId } =
        await setupFinishedWithTwoComponents(ownerAuth, 1);
      const finishedBefore = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);
      const lotA = await createComponentLot(ownerAuth, componentAId, kho01Id, 5);

      const wo = await createWorkOrder(ownerAuth, {
        itemId: finishedId,
        qtyPlanned: 4,
        warehouseId: kho01Id,
      });
      const workOrderId = woId(wo);
      expect(woQty(wo, "bomVersion")).toBe(1);
      const v1Snapshot = [{ componentItemId: componentAId, qtyPerUnit: 1, qtyRequired: 4 }];
      expect(materialSnapshot(wo)).toEqual(v1Snapshot);

      const machine = await createMachine(ownerAuth);
      await workOrderActionOk(ownerAuth, workOrderId, "start", { machineId: machine.id });

      // Allocate 5 against the v1 requirement of 4 (one extra to scrap).
      const allocated = await allocate(ownerAuth, workOrderId, [
        { itemId: componentAId, lotId: lotA.id, qty: 5 },
      ]);
      const allocA = allocationForLot(allocated, lotA.id);
      expect(Number(allocA.qtyAllocated)).toBe(5);

      await materialEvents(ownerAuth, workOrderId, [
        { allocationId: String(allocA.id), kind: "consume", qty: 2 },
      ]);
      const first = await produce(ownerAuth, workOrderId, 2);
      expect(woQty(first.workOrder, "qtyProduced")).toBe(2);
      expect(first.serials).toHaveLength(2);

      // The BOM changes while the order is running: v2 [A x3, B x2].
      const edited = await patchBom(ownerAuth, bomId, [
        { componentItemId: componentAId, qty: 3 },
        { componentItemId: componentBId, qty: 2 },
      ]);
      expect(Number(edited.version)).toBe(2);

      // The running order still reads as issued: v1, v1 snapshot.
      const midRun = await getWorkOrder(ownerAuth, workOrderId);
      expect(woQty(midRun, "bomVersion")).toBe(1);
      expect(materialSnapshot(midRun)).toEqual(v1Snapshot);
      expect(woQty(midRun, "qtyProduced")).toBe(2);

      // Finish against v1: consume 2 more (4 total), scrap the extra
      // unit with a reason. 5 allocated = 4 consumed + 1 scrapped.
      await materialEvents(ownerAuth, workOrderId, [
        { allocationId: String(allocA.id), kind: "consume", qty: 2 },
      ]);
      const settled = await materialEvents(ownerAuth, workOrderId, [
        {
          allocationId: String(allocA.id),
          kind: "scrap",
          qty: 1,
          reason: "int3-running fixture: damaged component mid-run",
        },
      ]);
      const settledA = allocationForLot(settled, lotA.id);
      expect(Number(settledA.qtyAllocated)).toBe(5);
      expect(Number(settledA.qtyConsumed)).toBe(4);
      expect(Number(settledA.qtyScrapped)).toBe(1);
      expect(Number(settledA.qtyReturned)).toBe(0);

      const second = await produce(ownerAuth, workOrderId, 2);
      expect(woQty(second.workOrder, "qtyProduced")).toBe(4);
      expect(second.serials).toHaveLength(2);

      // Completion is neither blocked nor re-based onto v2.
      const completed = await workOrderActionOk(ownerAuth, workOrderId, "complete", {});
      expect(woStatus(completed)).toMatch(/complete/);
      expect(woQty(completed, "bomVersion")).toBe(1);
      expect(materialSnapshot(completed)).toEqual(v1Snapshot);
      expect(woQty(completed, "qtyProduced")).toBe(4);

      const allSerials = [...first.serials, ...second.serials].map((s) => s.serial);
      expect(new Set(allSerials).size).toBe(4);
      expect((await serialsForLot(ownerAuth, lotA.id)).sort()).toEqual([...allSerials].sort());

      const finishedAfter = await waitForOnHand(
        ownerAuth,
        finishedId,
        kho01Id,
        finishedBefore.onHand + 4,
      );
      expect(finishedAfter.onHand).toBe(finishedBefore.onHand + 4);

      // Boundary, other side: a work order created after the change
      // pins v2 with the v2 snapshot.
      const newWo = await createWorkOrder(ownerAuth, {
        itemId: finishedId,
        qtyPlanned: 1,
        warehouseId: kho01Id,
      });
      expect(woQty(newWo, "bomVersion")).toBe(2);
      expect(materialSnapshot(newWo)).toEqual(
        [
          { componentItemId: componentAId, qtyPerUnit: 3, qtyRequired: 3 },
          { componentItemId: componentBId, qtyPerUnit: 2, qtyRequired: 2 },
        ].sort((a, b) => a.componentItemId.localeCompare(b.componentItemId)),
      );
    },
    TIMEOUT,
  );
});
