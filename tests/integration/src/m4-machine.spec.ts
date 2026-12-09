// M4 AC-4 — machine scheduling conflicts (GOAL-007).
//
// Two work orders, one machine. WO1 is scheduled 23:00 -> 01:00 across
// midnight; scheduling WO2 into the overlapping post-midnight window
// (00:30 -> 02:00) is refused 409 SCHEDULE_OVERLAP, while a later
// non-overlapping window is accepted. Once WO1 starts on the machine,
// starting WO2 on the same machine is refused 409 MACHINE_BUSY.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus } from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import {
  createMachine,
  createWorkOrder,
  getWorkOrder,
  resolveM4Catalog,
  setupFinishedWithComponent,
  woId,
  woStatus,
  workOrderAction,
  workOrderActionOk,
} from "./m4-flow.js";

const TIMEOUT = 60_000;

/** ISO timestamp `dayOffset` days from today at `hour`:00 UTC. */
function atUtc(dayOffset: number, hour: number, minute = 0): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + dayOffset);
  date.setUTCHours(hour, minute, 0, 0);
  return date.toISOString();
}

describe("m4-machine", () => {
  let ownerAuth: Auth;
  let kho01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ kho01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "refuses overlapping schedules (including across midnight) and a second start on a busy machine",
    async () => {
      const { finishedId } = await setupFinishedWithComponent(ownerAuth, 1);
      const machine = await createMachine(ownerAuth);
      const wo1 = await createWorkOrder(ownerAuth, {
        itemId: finishedId,
        qtyPlanned: 2,
        warehouseId: kho01Id,
      });
      const wo2 = await createWorkOrder(ownerAuth, {
        itemId: finishedId,
        qtyPlanned: 2,
        warehouseId: kho01Id,
      });
      const wo1Id = woId(wo1);
      const wo2Id = woId(wo2);

      // WO1: 23:00 on day+2 -> 01:00 on day+3 (crosses midnight).
      const scheduled = await workOrderActionOk(ownerAuth, wo1Id, "schedule", {
        machineId: machine.id,
        scheduledStart: atUtc(2, 23),
        scheduledEnd: atUtc(3, 1),
      });
      expect(String(scheduled.machineId)).toBe(machine.id);

      // WO2 overlapping the post-midnight tail is refused.
      const overlap = await workOrderAction(ownerAuth, wo2Id, "schedule", {
        machineId: machine.id,
        scheduledStart: atUtc(3, 0, 30),
        scheduledEnd: atUtc(3, 2),
      });
      expectStatus(overlap, 409, "SCHEDULE_OVERLAP");

      // WO2 in a later, non-overlapping window is accepted.
      const rescheduled = await workOrderActionOk(ownerAuth, wo2Id, "schedule", {
        machineId: machine.id,
        scheduledStart: atUtc(3, 2),
        scheduledEnd: atUtc(3, 4),
      });
      expect(String(rescheduled.machineId)).toBe(machine.id);

      // Starting WO1 occupies the machine; WO2 cannot start on it too.
      const started = await workOrderActionOk(ownerAuth, wo1Id, "start", {
        machineId: machine.id,
      });
      expect(woStatus(started)).not.toBe("planned");

      const busy = await workOrderAction(ownerAuth, wo2Id, "start", {
        machineId: machine.id,
      });
      expectStatus(busy, 409, "MACHINE_BUSY");

      // The refused start left WO2 un-started.
      const wo2After = await getWorkOrder(ownerAuth, wo2Id);
      expect(woStatus(wo2After)).toBe(woStatus(rescheduled));
    },
    TIMEOUT,
  );
});
