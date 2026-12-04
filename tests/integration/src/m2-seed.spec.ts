// M2 CHK-7 — seeded sales slice exists (AC-9).
//
// Read-only assertions over the API: the seeded T1 quotes (BG-001
// draft, BG-002 confirmed, BG-003 converted) and orders (DH-001
// reserved, DH-002 partially shipped, DH-003 draft) exist, FM-01 has
// 120 units on hand / 22 reserved in KHO-01, and the FM-02 contention
// fixture (10 on hand, 0 reserved) is present.
//
// Run order matters: this suite must run BEFORE any suite that ships or
// reserves FM-02 (m2-sales reserves FM-02 in its two-line order), so
// check-m2-integration.sh runs m2-seed right after m1-seed. Each gate
// script boots a fresh stack, so the per-check runs are unaffected.
import { beforeAll, describe, expect, it } from "vitest";
import {
  asList,
  asObject,
  bearer,
  expectStatus,
  INVENTORY_URL,
  ORDERS_URL,
  request,
  T1,
  T2,
  T3,
} from "./helpers.js";
import {
  getStock,
  lineQty,
  orderLines,
  orderStatus,
  resolveT1Catalog,
  type Auth,
} from "./m2-flow.js";

const TIMEOUT = 30_000;

describe("m2-seed", () => {
  let ownerAuth: Auth;
  let fm01Id: string;
  let fm02Id: string;
  let kho01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, fm02Id, kho01Id } = await resolveT1Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "seeded T1 quotes exist in their seeded states",
    async () => {
      const res = await request(ORDERS_URL).get(`/api/v1/tenants/${T1}/quotes`).set(ownerAuth);
      expectStatus(res, 200);
      const quotes = asList(res.body);
      const byCode = new Map(quotes.map((q) => [String(q.code), q]));
      expect(byCode.get("BG-001")).toBeDefined();
      expect(byCode.get("BG-002")).toBeDefined();
      expect(byCode.get("BG-003")).toBeDefined();
      expect(String(asObject(byCode.get("BG-001")).status)).toBe("draft");
      expect(String(asObject(byCode.get("BG-002")).status)).toBe("confirmed");
      expect(String(asObject(byCode.get("BG-003")).status)).toBe("converted");
    },
    TIMEOUT,
  );

  it(
    "seeded T2/T3 quotes exist (1 each)",
    async () => {
      for (const tenantId of [T2, T3]) {
        const auth = await bearer(tenantId === T2 ? "ownerT2" : "ownerT3");
        const res = await request(ORDERS_URL)
          .get(`/api/v1/tenants/${tenantId}/quotes`)
          .set(auth);
        expectStatus(res, 200);
        const quotes = asList(res.body);
        expect(quotes.filter((q) => String(q.code) === "BG-001").length).toBeGreaterThanOrEqual(1);
      }
    },
    TIMEOUT,
  );

  it(
    "seeded T1 orders exist in their seeded states with seeded line quantities",
    async () => {
      const res = await request(ORDERS_URL).get(`/api/v1/tenants/${T1}/orders`).set(ownerAuth);
      expectStatus(res, 200);
      const orders = asList(res.body);
      const byCode = new Map(orders.map((o) => [String(o.code), o]));
      const dh001 = asObject(byCode.get("DH-001"));
      const dh002 = asObject(byCode.get("DH-002"));
      const dh003 = asObject(byCode.get("DH-003"));
      expect(dh001).toBeDefined();
      expect(dh002).toBeDefined();
      expect(dh003).toBeDefined();
      expect(orderStatus(dh001)).toBe("reserved");
      expect(orderStatus(dh002)).toBe("partially_shipped");
      expect(orderStatus(dh003)).toBe("draft");
      // DH-001: ordered 10, reserved 10, shipped 0.
      expect(lineQty(orderLines(dh001)[0], "ordered")).toBe(10);
      expect(lineQty(orderLines(dh001)[0], "reserved")).toBe(10);
      expect(lineQty(orderLines(dh001)[0], "shipped")).toBe(0);
      // DH-002: ordered 20, reserved 12, shipped 8.
      expect(lineQty(orderLines(dh002)[0], "ordered")).toBe(20);
      expect(lineQty(orderLines(dh002)[0], "reserved")).toBe(12);
      expect(lineQty(orderLines(dh002)[0], "shipped")).toBe(8);
    },
    TIMEOUT,
  );

  it(
    "FM-01 has 120 on hand / 22 reserved in KHO-01 and FM-02 has the 10-unit fixture",
    async () => {
      const fm01 = await getStock(T1, fm01Id, kho01Id, ownerAuth);
      expect(fm01.onHand).toBe(120);
      expect(fm01.reserved).toBe(22);
      const fm02 = await getStock(T1, fm02Id, kho01Id, ownerAuth);
      expect(fm02.onHand).toBe(10);
      expect(fm02.reserved).toBe(0);
    },
    TIMEOUT,
  );
});
