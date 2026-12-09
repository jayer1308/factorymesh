// Intervention 3 AC-5 — no retroactive effect on completed history
// (GOAL-008).
//
// A work order is completed under BOM v1 [A x1] (2 units, 2 serials).
// Its full detail JSON, a serial lookup, the audit-entry count for the
// work order and BOM version 1 are snapshotted; the BOM is then
// changed to v2 [A x2, B x1] and every snapshot is re-read and must be
// deep-equal — the change rewrites nothing historical.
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
import {
  auditEntriesFor,
  bomLines,
  getBom,
  getBomVersion,
  listProductionAudit,
  setupFinishedWithTwoComponents,
} from "./int3-flow.js";

const TIMEOUT = 60_000;

describe("int3-history", () => {
  let ownerAuth: Auth;
  let kho01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ kho01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "completed work order, serials and audit read identically after a later BOM change",
    async () => {
      const { finishedId, componentAId, componentBId, bomId } =
        await setupFinishedWithTwoComponents(ownerAuth, 1);
      const finishedBefore = await getStockLevel(T1, finishedId, kho01Id, ownerAuth);
      const lotA = await createComponentLot(ownerAuth, componentAId, kho01Id, 2);

      const wo = await createWorkOrder(ownerAuth, {
        itemId: finishedId,
        qtyPlanned: 2,
        warehouseId: kho01Id,
      });
      const workOrderId = woId(wo);
      expect(woQty(wo, "bomVersion")).toBe(1);

      const machine = await createMachine(ownerAuth);
      await workOrderActionOk(ownerAuth, workOrderId, "start", { machineId: machine.id });
      const allocated = await allocate(ownerAuth, workOrderId, [
        { itemId: componentAId, lotId: lotA.id, qty: 2 },
      ]);
      const allocA = allocationForLot(allocated, lotA.id);
      await materialEvents(ownerAuth, workOrderId, [
        { allocationId: String(allocA.id), kind: "consume", qty: 2 },
      ]);
      const { serials } = await produce(ownerAuth, workOrderId, 2);
      expect(serials).toHaveLength(2);
      const completed = await workOrderActionOk(ownerAuth, workOrderId, "complete", {});
      expect(woStatus(completed)).toMatch(/complete/);
      // Let finished stock settle so no async write is still in flight
      // when the history snapshots are taken.
      await waitForOnHand(ownerAuth, finishedId, kho01Id, finishedBefore.onHand + 2);

      // Snapshot completed history exactly as queryable now.
      const woBefore = await getWorkOrder(ownerAuth, workOrderId);
      const serialBefore = await getSerial(ownerAuth, serials[0].serial);
      const lotSerialsBefore = await serialsForLot(ownerAuth, lotA.id);
      const auditCountBefore = auditEntriesFor(
        await listProductionAudit(ownerAuth),
        workOrderId,
      ).length;
      const v1Before = await getBomVersion(ownerAuth, bomId, 1);

      // The later BOM change: v2 [A x2, B x1].
      const edited = await patchBom(ownerAuth, bomId, [
        { componentItemId: componentAId, qty: 2 },
        { componentItemId: componentBId, qty: 1 },
      ]);
      expect(Number(edited.version)).toBe(2);
      const latest = await getBom(ownerAuth, bomId);
      expect(Number(latest.version)).toBe(2);
      expect(bomLines(latest)).toEqual(
        [
          { componentItemId: componentAId, qty: 2, uom: "cai" },
          { componentItemId: componentBId, qty: 1, uom: "cai" },
        ].sort((a, b) => a.componentItemId.localeCompare(b.componentItemId)),
      );

      // History is byte-for-byte queryable as before: full work-order
      // detail (version, snapshot, allocations, consumption), serial
      // lookup, lot serials, the work order's audit count, and BOM v1.
      expect(await getWorkOrder(ownerAuth, workOrderId)).toEqual(woBefore);
      expect(await getSerial(ownerAuth, serials[0].serial)).toEqual(serialBefore);
      expect(await serialsForLot(ownerAuth, lotA.id)).toEqual(lotSerialsBefore);
      const auditCountAfter = auditEntriesFor(
        await listProductionAudit(ownerAuth),
        workOrderId,
      ).length;
      expect(auditCountAfter).toBe(auditCountBefore);
      expect(await getBomVersion(ownerAuth, bomId, 1)).toEqual(v1Before);
    },
    TIMEOUT,
  );
});
