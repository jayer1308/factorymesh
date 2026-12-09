// Intervention 2 (GOAL-006) — over-receipt within tolerance (AC-2).
//
// Policy 10% (version 1) on T1; a PO line of 100 received at 105 with
// a reason is accepted, the receipt line records qtyOrdered=100,
// qtyReceived=105, qtyOverReceived=5, the reason, tolerancePercent=10
// and tolerancePolicyVersion=1, the full 105 sits in QC-hold, and a
// QC pass releases all 105 as usable stock. A box-of-10 over-receipt
// (ordered 100 base, receive 11 boxes = 110 under the same 10%
// policy) records over=10 with the conversion fields present.
//
// ISOLATION: this suite runs FIRST in check-int2-integration.sh and is
// the first to set a T1 policy, so version 1 holds on the shared
// stack as well as on its fresh per-check stack (see int2-flow.ts).
// The seed configures no policy, so the pre-PUT GET must be 404.
//
// DOCKER-GATED: needs the live compose stack (scripts/check-int2-
// tolerance.sh). NOT run on the home VM (no Docker) — written against
// the frozen GOAL-006 API. DO NOT claim it green locally.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, T1 } from "./helpers.js";
import {
  createQcInspection,
  decideQcInspection,
  getPo,
  inspectionIdOf,
  OWNER_T1_USER_ID,
  poIdOf,
  poLineQty,
  poLines,
  pollStockLevel,
  receiptIdOf,
  receiptLineIdOf,
  receiptLines,
  resolveT1Purchasing,
  usableOf,
  type Auth,
} from "./m3-flow.js";
import { BOX_FACTOR, BOX_UOM, conversionOf } from "./int1-flow.js";
import {
  createApprovedPoFor,
  expectNoPolicy,
  getPolicy,
  getStockOrZero,
  numOf,
  putPolicy,
  receiveWithReason,
  strOf,
} from "./int2-flow.js";

const TIMEOUT = 30_000;
const POLL_TIMEOUT = 120_000;
const REASON = "int2-tolerance: supplier shipped 5 extra units in the carton";
const BOX_REASON = "int2-tolerance: supplier shipped an 11th box";

describe("int2-tolerance", () => {
  let ownerAuth: Auth;
  let fm01Id: string;
  let kho01Id: string;
  let ncc01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, kho01Id, ncc01Id } = await resolveT1Purchasing(ownerAuth));
  }, TIMEOUT);

  it(
    "policy 10% v1; receive 105 on a 100 line with reason; QC-hold 105, QC pass releases 105",
    async () => {
      // Seeded tenants start with no policy (M3 zero-tolerance).
      await expectNoPolicy(T1, ownerAuth);

      const policy = await putPolicy(T1, ownerAuth, { tolerancePercent: 10 });
      expect(strOf(policy, "tenantId", "tenant_id")).toBe(T1);
      expect(numOf(policy, "tolerancePercent", "tolerance_percent")).toBe(10);
      expect(numOf(policy, "version")).toBe(1);
      expect(strOf(policy, "updatedBy", "updated_by")).not.toBe("");

      // The policy survives a re-read.
      const fetched = await getPolicy(T1, ownerAuth);
      expect(numOf(fetched, "tolerancePercent", "tolerance_percent")).toBe(10);
      expect(numOf(fetched, "version")).toBe(1);

      const before = await getStockOrZero(T1, fm01Id, kho01Id, ownerAuth);
      const { po } = await createApprovedPoFor(T1, ownerAuth, ncc01Id, OWNER_T1_USER_ID, [
        { itemId: fm01Id, qty: 100, unitPrice: 1_400_000 },
      ]);
      const poId = poIdOf(po);
      expect(poLineQty(poLines(po)[0], "ordered")).toBe(100);

      // 105 = 100 ordered + 5 over, within the 10% allowance (10).
      const receipt = await receiveWithReason(
        T1,
        ownerAuth,
        poId,
        [{ itemId: fm01Id, qty: 105, warehouseId: kho01Id }],
        REASON,
      );
      expect(receiptIdOf(receipt)).not.toBe("");
      const line = receiptLines(receipt)[0];
      expect(numOf(line, "qtyOrdered", "qty_ordered")).toBe(100);
      expect(numOf(line, "qtyReceived", "qty_received")).toBe(105);
      expect(numOf(line, "qtyOverReceived", "qty_over_received")).toBe(5);
      expect(strOf(line, "overReceiptReason", "over_receipt_reason")).toBe(REASON);
      expect(numOf(line, "tolerancePolicyVersion", "tolerance_policy_version")).toBe(1);
      expect(numOf(line, "tolerancePercent", "tolerance_percent")).toBe(10);

      const poAfter = await getPo(T1, ownerAuth, poId);
      expect(poLineQty(poLines(poAfter)[0], "received")).toBe(105);

      // The full 105 (ordered + over) sits in QC-hold; usable is unchanged.
      const held = await pollStockLevel(
        T1,
        fm01Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === before.qcHold + 105 && usableOf(s) === usableOf(before),
        POLL_TIMEOUT,
      );
      expect(held.qcHold).toBe(before.qcHold + 105);
      expect(usableOf(held)).toBe(usableOf(before));

      // QC pass releases all 105 as usable stock.
      const inspection = await createQcInspection(T1, ownerAuth, receiptIdOf(receipt));
      await decideQcInspection(T1, ownerAuth, inspectionIdOf(inspection), [
        { receiptLineId: receiptLineIdOf(line), result: "pass" },
      ]);
      const released = await pollStockLevel(
        T1,
        fm01Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === before.qcHold && usableOf(s) === usableOf(before) + 105,
        POLL_TIMEOUT,
      );
      expect(usableOf(released)).toBe(usableOf(before) + 105);
      expect(released.qcHold).toBe(before.qcHold);
    },
    POLL_TIMEOUT,
  );

  it(
    "box-of-10 over-receipt: ordered 100 base, receive 11 boxes = 110, over 10",
    async () => {
      const before = await getStockOrZero(T1, fm01Id, kho01Id, ownerAuth);
      const { po } = await createApprovedPoFor(T1, ownerAuth, ncc01Id, OWNER_T1_USER_ID, [
        { itemId: fm01Id, qty: 100, unitPrice: 1_400_000 },
      ]);
      const poId = poIdOf(po);

      // 11 boxes = 110 base; over = 10, exactly the 10% allowance.
      const receipt = await receiveWithReason(
        T1,
        ownerAuth,
        poId,
        [{ itemId: fm01Id, qty: 11, warehouseId: kho01Id, uom: BOX_UOM }],
        BOX_REASON,
      );
      const line = receiptLines(receipt)[0];
      expect(numOf(line, "qtyOrdered", "qty_ordered")).toBe(100);
      expect(numOf(line, "qtyReceived", "qty_received")).toBe(110);
      expect(numOf(line, "qtyOverReceived", "qty_over_received")).toBe(10);
      expect(strOf(line, "overReceiptReason", "over_receipt_reason")).toBe(BOX_REASON);
      expect(numOf(line, "tolerancePolicyVersion", "tolerance_policy_version")).toBe(1);
      expect(numOf(line, "tolerancePercent", "tolerance_percent")).toBe(10);
      // The box conversion is recorded alongside the over-receipt fields.
      expect(conversionOf(line)).toEqual({
        uom: BOX_UOM,
        conversionFactor: BOX_FACTOR,
        uomQty: 11,
        baseQty: 110,
      });

      const poAfter = await getPo(T1, ownerAuth, poId);
      expect(poLineQty(poLines(poAfter)[0], "received")).toBe(110);

      // All 110 base units land in QC-hold; usable stock is unchanged.
      const held = await pollStockLevel(
        T1,
        fm01Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === before.qcHold + 110 && usableOf(s) === usableOf(before),
        POLL_TIMEOUT,
      );
      expect(held.qcHold).toBe(before.qcHold + 110);
      expect(usableOf(held)).toBe(usableOf(before));
    },
    POLL_TIMEOUT,
  );
});
