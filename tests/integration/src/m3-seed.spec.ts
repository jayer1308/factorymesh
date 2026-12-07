// M3 CHK-7 — seeded purchasing slice exists (AC-7).
//
// Read-only assertions over the API: the seeded T1 PRs (PR-001
// approved, PR-002 draft) and PO (PO-001 partially received, FM-01
// ordered 50 / received 20 / QC-passed 20) exist, the seeded receipt
// RC-001 exists for PO-001 (inspected, FM-01 x20 QC-passed), and
// FM-01 has a supplier (NCC-01) on record.
//
// Run order: presence-based (looked up by code), so this suite is
// order-independent against the other M3 suites, which create their
// own PRs/POs with server-generated codes.
import { beforeAll, describe, expect, it } from "vitest";
import { asList, bearer, expectStatus, ORDERS_URL, request, T1 } from "./helpers.js";
import {
  getPo,
  listReceipts,
  poIdOf,
  poLineQty,
  poLines,
  poStatus,
  prStatus,
  PURCHASING_URL,
  receiptLines,
  receiptStatus,
  resolveT1Purchasing,
  type Auth,
} from "./m3-flow.js";

const TIMEOUT = 30_000;

describe("m3-seed", () => {
  let ownerAuth: Auth;
  let fm01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id } = await resolveT1Purchasing(ownerAuth));
  }, TIMEOUT);

  it(
    "seeded T1 PRs exist in their seeded states",
    async () => {
      const res = await request(PURCHASING_URL).get(`/api/v1/tenants/${T1}/prs`).set(ownerAuth);
      expectStatus(res, 200);
      const prs = asList(res.body);
      const byCode = new Map(prs.map((p) => [String(p.code), p]));
      expect(byCode.get("PR-001")).toBeDefined();
      expect(byCode.get("PR-002")).toBeDefined();
      expect(prStatus(byCode.get("PR-001") as Record<string, unknown>)).toBe("approved");
      expect(prStatus(byCode.get("PR-002") as Record<string, unknown>)).toBe("draft");
    },
    TIMEOUT,
  );

  it(
    "seeded T1 PO-001 exists, partially received with the seeded line quantities",
    async () => {
      const res = await request(PURCHASING_URL).get(`/api/v1/tenants/${T1}/pos`).set(ownerAuth);
      expectStatus(res, 200);
      const pos = asList(res.body);
      const po001 = pos.find((p) => String(p.code) === "PO-001");
      expect(po001).toBeDefined();
      const fetched = await getPo(T1, ownerAuth, poIdOf(po001 as Record<string, unknown>));
      expect(poStatus(fetched)).toBe("partially_received");
      const lines = poLines(fetched);
      expect(lines).toHaveLength(1);
      const line = lines[0];
      expect(String(line.itemId)).toBe(fm01Id);
      expect(poLineQty(line, "ordered")).toBe(50);
      expect(poLineQty(line, "received")).toBe(20);
      expect(poLineQty(line, "qcPassed")).toBe(20);
      expect(poLineQty(line, "qcFailed")).toBe(0);
      expect(poLineQty(line, "cancelled")).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "seeded receipt RC-001 exists for PO-001, inspected with FM-01 x20 QC-passed",
    async () => {
      const res = await request(PURCHASING_URL).get(`/api/v1/tenants/${T1}/pos`).set(ownerAuth);
      expectStatus(res, 200);
      const po001 = asList(res.body).find((p) => String(p.code) === "PO-001");
      expect(po001).toBeDefined();
      const receipts = await listReceipts(T1, ownerAuth, poIdOf(po001 as Record<string, unknown>));
      const rc001 = receipts.find((r) => String(r.code) === "RC-001");
      expect(rc001).toBeDefined();
      expect(receiptStatus(rc001 as Record<string, unknown>)).toBe("inspected");
      const lines = receiptLines(rc001 as Record<string, unknown>);
      expect(lines).toHaveLength(1);
      expect(String(lines[0].itemId)).toBe(fm01Id);
      expect(Number(lines[0].qtyReceived)).toBe(20);
      expect(Number(lines[0].qtyQcPassed)).toBe(20);
      expect(String(lines[0].qcResult)).toBe("pass");
    },
    TIMEOUT,
  );

  it(
    "FM-01 has a supplier on record (NCC-01)",
    async () => {
      const res = await request(ORDERS_URL).get(`/api/v1/tenants/${T1}/partners`).set(ownerAuth);
      expectStatus(res, 200);
      const suppliers = asList(res.body).filter((p) => String(p.type) === "supplier");
      const ncc01 = suppliers.find((p) => String(p.code) === "NCC-01");
      expect(ncc01).toBeDefined();
      expect(String(ncc01!.name)).not.toBe("");
    },
    TIMEOUT,
  );
});
