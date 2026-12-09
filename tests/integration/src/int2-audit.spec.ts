// Intervention 2 (GOAL-006) — over-receipt audit trail (AC-4).
//
// Accept an over-receipt (105 on a 100 line under a 10% policy, with a
// reason), then GET audit?resourceId=<receiptId> on the purchasing
// service: the purchasing.receipt.over_received entry names the
// receiver as actor and its details carry the item/PO/PO-line, the
// ordered / previously-received / received / over quantities, the
// tolerance percent, the allowed over quantity, the policy version
// and the reason.
//
// ISOLATION: runs after int2-tolerance/int2-refusal on the shared
// stack, so the T1 PUT below re-sets the same 10% and the version is
// whatever that PUT returns — the audit assertion compares against
// the returned version, never a literal (see int2-flow.ts).
//
// DOCKER-GATED: needs the live compose stack (scripts/check-int2-
// audit.sh). NOT run on the home VM (no Docker) — written against the
// frozen GOAL-006 API. DO NOT claim it green locally.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, pickField, T1 } from "./helpers.js";
import {
  OWNER_T1_USER_ID,
  poIdOf,
  poLineIdOf,
  poLines,
  receiptIdOf,
  resolveT1Purchasing,
  type Auth,
} from "./m3-flow.js";
import {
  createApprovedPoFor,
  numOf,
  putPolicy,
  receiveWithReason,
  strOf,
  waitForOverReceiptAudit,
} from "./int2-flow.js";

const TIMEOUT = 30_000;
const POLL_TIMEOUT = 120_000;
const REASON = "int2-audit: supplier shipped 5 extra units in the carton";

describe("int2-audit", () => {
  let ownerAuth: Auth;
  let fm01Id: string;
  let kho01Id: string;
  let ncc01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, kho01Id, ncc01Id } = await resolveT1Purchasing(ownerAuth));
  }, TIMEOUT);

  it(
    "accepted over-receipt is audited with actor, quantities, tolerance, version, reason",
    async () => {
      const policy = await putPolicy(T1, ownerAuth, { tolerancePercent: 10 });
      const policyVersion = numOf(policy, "version");

      const { po } = await createApprovedPoFor(T1, ownerAuth, ncc01Id, OWNER_T1_USER_ID, [
        { itemId: fm01Id, qty: 100, unitPrice: 1_400_000 },
      ]);
      const poId = poIdOf(po);
      const poLineId = poLineIdOf(poLines(po)[0]);
      expect(poLineId).not.toBe("");

      const receipt = await receiveWithReason(
        T1,
        ownerAuth,
        poId,
        [{ itemId: fm01Id, qty: 105, warehouseId: kho01Id }],
        REASON,
      );
      const receiptId = receiptIdOf(receipt);
      expect(receiptId).not.toBe("");

      const { entry, details } = await waitForOverReceiptAudit(
        T1,
        ownerAuth,
        receiptId,
        POLL_TIMEOUT,
      );

      // The entry is about this receipt, by the receiver.
      expect(strOf(entry, "resourceId", "resource_id")).toBe(receiptId);
      expect(strOf(entry, "actorUserId", "actor", "actor_user_id")).toBe(OWNER_T1_USER_ID);

      // Details: what was over-received, under which policy, and why.
      expect(strOf(details, "itemId", "item_id")).toBe(fm01Id);
      expect(strOf(details, "poId", "po_id")).toBe(poId);
      expect(strOf(details, "poLineId", "po_line_id")).toBe(poLineId);
      expect(numOf(details, "qtyOrdered", "qty_ordered")).toBe(100);
      expect(numOf(details, "qtyReceivedBefore", "qty_received_before")).toBe(0);
      expect(numOf(details, "qtyReceived", "qty_received")).toBe(105);
      expect(numOf(details, "qtyOverReceived", "qty_over_received")).toBe(5);
      expect(numOf(details, "tolerancePercent", "tolerance_percent")).toBe(10);
      // No maxOverQty cap was set on the policy.
      expect(pickField(details, "maxOverQty", "max_over_qty") ?? null).toBeNull();
      expect(numOf(details, "allowedOverQty", "allowed_over_qty")).toBe(10);
      expect(numOf(details, "policyVersion", "policy_version")).toBe(policyVersion);
      expect(strOf(details, "reason")).toBe(REASON);
    },
    POLL_TIMEOUT,
  );
});
