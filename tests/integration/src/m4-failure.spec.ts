// M4 AC-5 — machine failure mid-run, move and resume (GOAL-007).
//
// Work order for 10 units on machine 1: allocate + consume 10, start,
// produce 6, then machine 1 fails — the work order pauses with 6
// produced. Moving it to machine 2 and restarting produces the
// remaining 4 and completes. Finished stock rises by exactly 10 and
// all 10 serials are unique.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, T1 } from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import {
  allocate,
  createComponentLot,
  createMachine,
  createWorkOrder,
  getStockLevel,
  getWorkOrder,
  machineAction,
  materialEvents,
  produce,
  resolveM4Catalog,
  setupFinishedWithComponent,
  waitForOnHand,
  woAllocations,
  woId,
  woQty,
  woStatus,
  workOrderActionOk,
} from "./m4-flow.js";

const TIMEOUT = 60_000;

describe("m4-failure", () => {
  let ownerAuth: Auth;
  let kho01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ kho01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "pauses on machine failure with produced qty kept, then moves, resumes and completes exactly",
    async () => {
      const { finishedId, componentId } = await setupFinishedWithComponent(ownerAuth, 1);
      const finishedBefore = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);
      await createComponentLot(ownerAuth, componentId, kho01Id, 10);
      const machine1 = await createMachine(ownerAuth);
      const machine2 = await createMachine(ownerAuth);

      const wo = await createWorkOrder(ownerAuth, {
        itemId: finishedId,
        qtyPlanned: 10,
        warehouseId: kho01Id,
        machineId: machine1.id,
      });
      const workOrderId = woId(wo);

      const allocated = await allocate(ownerAuth, workOrderId);
      const allocations = woAllocations(allocated);
      expect(allocations.length).toBeGreaterThan(0);
      await materialEvents(
        ownerAuth,
        workOrderId,
        allocations.map((a) => ({
          allocationId: String(a.id),
          kind: "consume" as const,
          qty: Number(a.qtyAllocated),
        })),
      );

      await workOrderActionOk(ownerAuth, workOrderId, "start", { machineId: machine1.id });
      const first = await produce(ownerAuth, workOrderId, 6);
      expect(first.serials).toHaveLength(6);
      expect(woQty(first.workOrder, "qtyProduced")).toBe(6);

      // Machine 1 fails: the running work order pauses, keeping its 6.
      const failure = await machineAction(ownerAuth, machine1.id, "failure", {
        reason: "M4 failure fixture: spindle fault",
      });
      expect([200, 201]).toContain(failure.status);
      const paused = await getWorkOrder(ownerAuth, workOrderId);
      expect(woStatus(paused)).toBe("paused");
      expect(woQty(paused, "qtyProduced")).toBe(6);

      // Move to machine 2, restart, produce the remaining 4, complete.
      const moved = await workOrderActionOk(ownerAuth, workOrderId, "move", {
        machineId: machine2.id,
      });
      expect(String(moved.machineId)).toBe(machine2.id);
      await workOrderActionOk(ownerAuth, workOrderId, "start", { machineId: machine2.id });
      const second = await produce(ownerAuth, workOrderId, 4);
      expect(second.serials).toHaveLength(4);
      expect(woQty(second.workOrder, "qtyProduced")).toBe(10);

      const completed = await workOrderActionOk(ownerAuth, workOrderId, "complete", {});
      expect(woStatus(completed)).toMatch(/complete/);
      expect(woQty(completed, "qtyProduced")).toBe(10);

      const allSerials = [...first.serials, ...second.serials].map((s) => s.serial);
      expect(allSerials).toHaveLength(10);
      expect(new Set(allSerials).size).toBe(10);

      const finishedAfter = await waitForOnHand(
        ownerAuth,
        finishedId,
        kho01Id,
        finishedBefore.onHand + 10,
      );
      expect(finishedAfter.onHand).toBe(finishedBefore.onHand + 10);
    },
    TIMEOUT,
  );
});
