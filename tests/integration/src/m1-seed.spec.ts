// M1 CHK-7 — seed counts (AC-7).
//
// Read-only assertions over the API: 3 tenants, 2 factories, 5 warehouses,
// FM-01 present (in all three tenants). Runs first in the integration
// script, before the other suites create their own test records.
import { beforeAll, describe, expect, it } from "vitest";
import {
  asList,
  bearer,
  expectStatus,
  INVENTORY_URL,
  MANUFACTURING_URL,
  ORDERS_URL,
  PLATFORM_URL,
  request,
  T1,
  T2,
  T3,
} from "./helpers.js";

const TIMEOUT = 30_000;

describe("m1-seed", () => {
  let adminAuth: { Authorization: string };
  let ownerT1Auth: { Authorization: string };

  beforeAll(async () => {
    adminAuth = await bearer("admin");
    ownerT1Auth = await bearer("ownerT1");
  }, TIMEOUT);

  it(
    "exactly 3 seeded tenants",
    async () => {
      const res = await request(PLATFORM_URL).get("/api/v1/tenants").set(adminAuth);
      expectStatus(res, 200);
      const tenants = asList(res.body);
      expect(tenants).toHaveLength(3);
      expect(tenants.map((t) => t.code).sort()).toEqual(["APHAT", "MEKONG", "SGFARM"]);
    },
    TIMEOUT,
  );

  it(
    "2 factories and 5 warehouses across the tenants",
    async () => {
      const counts: Record<string, Record<string, number>> = {};
      for (const tenantId of [T1, T2, T3]) {
        const factories = await request(PLATFORM_URL)
          .get(`/api/v1/tenants/${tenantId}/org-units?kind=factory`)
          .set(adminAuth);
        expectStatus(factories, 200);
        const warehouses = await request(PLATFORM_URL)
          .get(`/api/v1/tenants/${tenantId}/org-units?kind=warehouse`)
          .set(adminAuth);
        expectStatus(warehouses, 200);
        counts[tenantId] = {
          factories: asList(factories.body).length,
          warehouses: asList(warehouses.body).length,
        };
      }
      expect(counts[T1].factories).toBe(2);
      expect(counts[T2].factories).toBe(0);
      expect(counts[T3].factories).toBe(0);
      expect(counts[T1].warehouses).toBe(3);
      expect(counts[T2].warehouses).toBe(1);
      expect(counts[T3].warehouses).toBe(1);
      const totalWarehouses = counts[T1].warehouses + counts[T2].warehouses + counts[T3].warehouses;
      expect(totalWarehouses).toBe(5);
    },
    TIMEOUT,
  );

  it(
    "FM-01 is present in all three tenants",
    async () => {
      for (const tenantId of [T1, T2, T3]) {
        const items = await request(INVENTORY_URL)
          .get(`/api/v1/tenants/${tenantId}/items`)
          .set(adminAuth);
        expectStatus(items, 200);
        const fm01 = asList(items.body).find((i) => i.code === "FM-01");
        expect(fm01).toBeDefined();
        expect(fm01?.baseUom).toBe("cai");
        expect(String(fm01?.name ?? "")).toContain("FM-01");
      }
      // T1 has the full 100 seeded items.
      const t1Items = await request(INVENTORY_URL)
        .get(`/api/v1/tenants/${T1}/items`)
        .set(ownerT1Auth);
      expectStatus(t1Items, 200);
      expect(asList(t1Items.body).length).toBe(100);
    },
    TIMEOUT,
  );

  it(
    "seeded partners and the FM-01 BOM v1 exist",
    async () => {
      const t1Partners = await request(ORDERS_URL)
        .get(`/api/v1/tenants/${T1}/partners`)
        .set(ownerT1Auth);
      expectStatus(t1Partners, 200);
      expect(asList(t1Partners.body).length).toBe(4);

      const boms = await request(MANUFACTURING_URL)
        .get(`/api/v1/tenants/${T1}/boms`)
        .set(ownerT1Auth);
      expectStatus(boms, 200);
      expect(asList(boms.body).length).toBe(1);
      const bom = asList(boms.body)[0];
      const v1 = await request(MANUFACTURING_URL)
        .get(`/api/v1/tenants/${T1}/boms/${bom.id}/versions/1`)
        .set(ownerT1Auth);
      expectStatus(v1, 200);
    },
    TIMEOUT,
  );
});
