// M3 CHK-2 — PR -> approve -> PO -> partial receive -> QC -> usable stock (AC-2).
//
// Per-role end to end: ownerT1 (company_admin) creates + approves the PR,
// creates the PO, receives part of it and inspects it; executive is
// read-only; the T2 admin cannot touch T1 purchasing data. Every
// transition is tenant-scoped. Stock baselines are read fresh inside
// each test (never assumed): the suites share one seeded stack in
// check-m3-integration.sh, so absolute stock numbers would be
// order-dependent.
//
// DOCKER-GATED: needs the live compose stack (see the check-m3-*.sh
// scripts). It was NOT run on the home VM (no Docker there) — written
// against the landed contracts (packages/contracts/src/purchasing.ts +
// manufacturing.ts, services/manufacturing/src/qc/qc.controller.ts).
// DO NOT claim it green locally.
import { beforeAll, describe, expect, it } from "vitest";
import {
  asList,
  asObject,
  bearer,
  expectForbidden,
  expectStatus,
  MANUFACTURING_URL,
  pollUntil,
  request,
  T1,
  T2,
} from "./helpers.js";
import {
  approvePr,
  createApprovedPo,
  createPo,
  createPr,
  createQcInspection,
  decideQcInspection,
  EXEC_T1_USER_ID,
  getPo,
  getStockLevel,
  inspectionIdOf,
  inspectionStatus,
  OWNER_T1_USER_ID,
  poIdOf,
  poLineQty,
  poLines,
  pollStockLevel,
  poStatus,
  prIdOf,
  prStatus,
  PURCHASING_URL,
  receiptIdOf,
  receiptLines,
  receiptLineIdOf,
  receivePo,
  resolveT1Purchasing,
  usableOf,
  type Auth,
} from "./m3-flow.js";

const TIMEOUT = 30_000;
const POLL_TIMEOUT = 120_000;

/** Poll GET PO until `predicate` holds; returns the last body. */
async function pollPo(
  tenantId: string,
  auth: Auth,
  poId: string,
  predicate: (po: Record<string, unknown>) => boolean,
  timeoutMs = POLL_TIMEOUT,
): Promise<Record<string, unknown>> {
  let last: Record<string, unknown> = {};
  await pollUntil(
    `PO ${poId} to satisfy the expected state (last status: ${poStatus(last) || "?"})`,
    async () => {
      last = await getPo(tenantId, auth, poId);
      return predicate(last);
    },
    timeoutMs,
  );
  return last;
}

describe("m3-purchasing", () => {
  let ownerAuth: Auth;
  let execAuth: Auth;
  let ownerT2Auth: Auth;
  let fm01Id: string;
  let kho01Id: string;
  let ncc01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    execAuth = await bearer("execT1");
    ownerT2Auth = await bearer("ownerT2");
    ({ fm01Id, kho01Id, ncc01Id } = await resolveT1Purchasing(ownerAuth));
  }, TIMEOUT);

  it(
    "PR -> approve -> PO -> partial receive -> QC -> usable stock works per role",
    async () => {
      const stockBefore = await getStockLevel(T1, fm01Id, kho01Id, ownerAuth);
      const usableBefore = usableOf(stockBefore);

      // Executive can read nothing into existence: PR create is refused.
      const execCreate = await request(PURCHASING_URL)
        .post(`/api/v1/tenants/${T1}/prs`)
        .set(execAuth)
        .send({
          supplierId: ncc01Id,
          requestedBy: EXEC_T1_USER_ID,
          lines: [{ itemId: fm01Id, qty: 10, unitPrice: 1400000 }],
        });
      expectForbidden(execCreate);

      // Company admin creates the PR (draft) and approves it.
      const pr = await createPr(T1, ownerAuth, ncc01Id, [
        { itemId: fm01Id, qty: 10, unitPrice: 1400000 },
      ]);
      expect(prStatus(pr)).toBe("draft");
      expect(prIdOf(pr)).not.toBe("");
      expect(Number(pr.totalAmount)).toBe(10 * 1400000);
      const prId = prIdOf(pr);

      // Executive cannot approve; the T2 admin cannot even read the PR.
      const execApprove = await request(PURCHASING_URL)
        .post(`/api/v1/tenants/${T1}/prs/${prId}/approve`)
        .set(execAuth)
        .send({ approvedBy: EXEC_T1_USER_ID });
      expectForbidden(execApprove);
      const t2Read = await request(PURCHASING_URL)
        .get(`/api/v1/tenants/${T1}/prs/${prId}`)
        .set(ownerT2Auth);
      expect([403, 404]).toContain(t2Read.status);

      const approved = await approvePr(T1, ownerAuth, prId);
      expect(prStatus(approved)).toBe("approved");

      // Creating the PO converts the PR (draft -> approved -> converted).
      const po = await createPo(T1, ownerAuth, prId);
      expect(poStatus(po)).toBe("open");
      expect(poIdOf(po)).not.toBe("");
      const poId = poIdOf(po);
      expect(poLineQty(poLines(po)[0], "ordered")).toBe(10);
      const convertedPr = await request(PURCHASING_URL)
        .get(`/api/v1/tenants/${T1}/prs/${prId}`)
        .set(ownerAuth);
      expectStatus(convertedPr, 200);
      expect(prStatus(asObject(convertedPr.body))).toBe("converted");

      // Executive cannot receive; company_admin receives 6 of 10.
      const execReceive = await request(PURCHASING_URL)
        .post(`/api/v1/tenants/${T1}/pos/${poId}/receive`)
        .set(execAuth)
        .send({ lines: [{ itemId: fm01Id, qty: 6, warehouseId: kho01Id }] });
      expectForbidden(execReceive);
      const receipt = await receivePo(T1, ownerAuth, poId, [
        { itemId: fm01Id, qty: 6, warehouseId: kho01Id },
      ]);
      expect(receiptIdOf(receipt)).not.toBe("");
      expect(receiptLines(receipt)).toHaveLength(1);
      expect(Number(receiptLines(receipt)[0].qtyReceived)).toBe(6);

      const afterReceive = await getPo(T1, ownerAuth, poId);
      expect(poStatus(afterReceive)).toBe("partially_received");
      expect(poLineQty(poLines(afterReceive)[0], "received")).toBe(6);
      expect(poLineQty(poLines(afterReceive)[0], "qcPassed")).toBe(0);

      // The 6 received units sit in QC-hold: usable stock is unchanged.
      // The hold may land asynchronously (Purchasing -> Inventory), so poll.
      const held = await pollStockLevel(
        T1,
        fm01Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === stockBefore.qcHold + 6 && usableOf(s) === usableBefore,
      );
      expect(held.qcHold).toBe(stockBefore.qcHold + 6);
      expect(usableOf(held)).toBe(usableBefore);

      // Executive cannot open an inspection; company_admin inspects + passes.
      const execInspect = await request(MANUFACTURING_URL)
        .post(`/api/v1/tenants/${T1}/qc/inspections`)
        .set(execAuth)
        .send({ receiptId: receiptIdOf(receipt), inspectorId: EXEC_T1_USER_ID });
      expectForbidden(execInspect);
      const inspection = await createQcInspection(T1, ownerAuth, receiptIdOf(receipt));
      expect(inspectionStatus(inspection)).toBe("draft");
      const inspectionId = inspectionIdOf(inspection);
      const decided = await decideQcInspection(
        T1,
        ownerAuth,
        inspectionId,
        [{ receiptLineId: receiptLineIdOf(receiptLines(receipt)[0]), result: "pass" }],
      );
      expect(inspectionStatus(decided)).toBe("decided");

      // The passed 6 leave QC-hold and become usable stock.
      const released = await pollStockLevel(
        T1,
        fm01Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === stockBefore.qcHold && usableOf(s) === usableBefore + 6,
      );
      expect(usableOf(released)).toBe(usableBefore + 6);
      expect(released.qcHold).toBe(stockBefore.qcHold);

      // The PO line records the QC pass (may land via the QC notify, so poll).
      const passed = await pollPo(T1, ownerAuth, poId, (po) =>
        poLines(po).every((l) => poLineQty(l, "qcPassed") === 6),
      );
      expect(poLineQty(poLines(passed)[0], "qcPassed")).toBe(6);
      expect(poLineQty(poLines(passed)[0], "received")).toBe(6);
      expect(poLineQty(poLines(passed)[0], "cancelled")).toBe(0);
    },
    POLL_TIMEOUT,
  );

  it(
    "approving an already-approved PR is refused (one-way state machine)",
    async () => {
      const { pr } = await createApprovedPo(T1, ownerAuth, ncc01Id, [
        { itemId: fm01Id, qty: 1, unitPrice: 1400000 },
      ]);
      // The PR is already converted by the PO creation; approving again fails.
      const again = await request(PURCHASING_URL)
        .post(`/api/v1/tenants/${T1}/prs/${prIdOf(pr)}/approve`)
        .set(ownerAuth)
        .send({ approvedBy: OWNER_T1_USER_ID });
      expect([400, 409]).toContain(again.status);
      expect(asObject(again.body).code).toBeDefined();
      expect(asObject(again.body).message).toBeDefined();
    },
    TIMEOUT,
  );

  it(
    "executive cannot cancel a PO",
    async () => {
      const { po } = await createApprovedPo(T1, ownerAuth, ncc01Id, [
        { itemId: fm01Id, qty: 2, unitPrice: 1400000 },
      ]);
      const execCancel = await request(PURCHASING_URL)
        .post(`/api/v1/tenants/${T1}/pos/${poIdOf(po)}/cancel`)
        .set(execAuth)
        .send({ lines: [{ itemId: fm01Id, qty: 1 }] });
      expectForbidden(execCancel);
      // The PO is untouched by the refused cancel.
      const after = await getPo(T1, ownerAuth, poIdOf(po));
      expect(poLineQty(poLines(after)[0], "cancelled")).toBe(0);
    },
    TIMEOUT,
  );

  it("T2 cannot list T1 purchase orders", async () => {
    const res = await request(PURCHASING_URL)
      .get(`/api/v1/tenants/${T2}/pos`)
      .set(ownerT2Auth);
    expectStatus(res, 200);
    const t2Codes = asList(res.body).map((p) => String(p.code));
    expect(t2Codes).not.toContain("PO-001");
  });
});
