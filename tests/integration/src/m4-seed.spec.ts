// M4 AC-7 — seeded manufacturing slice exists (GOAL-007).
//
// Read-only assertions over the API: the seeded T1 machines MAY-01 and
// MAY-02 are listed, the seeded work order WO-000001 is planned against
// BOM version 1 with materials, and the FM-01 BOM is listed. The BFF
// path is exercised too: a session login can proxy the machines list,
// and the web app shell is served (root div), so the manufacturing UI
// has a reachable entry point.
//
// Run order: this suite runs first in check-m4-integration.sh, but every
// assertion is presence-based (looked up by code), so it also tolerates
// the other M4 suites having run — they create their own machines and
// work orders and never touch the seeded ones.
import { DEMO_USERS } from "@factorymesh/test-support";
import { beforeAll, describe, expect, it } from "vitest";
import {
  asList,
  bearer,
  BFF_URL,
  expectStatus,
  MANUFACTURING_URL,
  request,
  T1,
} from "./helpers.js";
import { bffFetch, bffSelectTenant, loginBff } from "./bff.js";
import type { Auth } from "./m2-flow.js";
import {
  getWorkOrder,
  listMachines,
  listWorkOrders,
  resolveM4Catalog,
  woId,
  woMaterials,
  woQty,
  woStatus,
} from "./m4-flow.js";

const TIMEOUT = 60_000;

describe("m4-seed", () => {
  let ownerAuth: Auth;
  let fm01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "seeded machines MAY-01 and MAY-02 are listed",
    async () => {
      const machines = await listMachines(ownerAuth);
      const codes = machines.map((m) => String(m.code));
      expect(codes).toContain("MAY-01");
      expect(codes).toContain("MAY-02");
      for (const code of ["MAY-01", "MAY-02"]) {
        const machine = machines.find((m) => String(m.code) === code);
        expect(String(machine?.name ?? "")).not.toBe("");
      }
    },
    TIMEOUT,
  );

  it(
    "seeded work order WO-000001 is planned on BOM v1 with materials, and the FM-01 BOM is listed",
    async () => {
      const workOrders = await listWorkOrders(ownerAuth);
      const seeded = workOrders.find((wo) => String(wo.code) === "WO-000001");
      expect(seeded).toBeDefined();
      const fetched = await getWorkOrder(ownerAuth, woId(seeded as Record<string, unknown>));
      expect(String(fetched.code)).toBe("WO-000001");
      expect(String(fetched.itemId)).toBe(fm01Id);
      expect(woStatus(fetched)).toBe("planned");
      expect(woQty(fetched, "bomVersion")).toBe(1);
      expect(woQty(fetched, "qtyPlanned")).toBeGreaterThan(0);
      expect(woQty(fetched, "qtyProduced")).toBe(0);
      const materials = woMaterials(fetched);
      expect(materials.length).toBeGreaterThan(0);
      for (const material of materials) {
        expect(Number(material.qtyPerUnit)).toBeGreaterThan(0);
        expect(Number(material.qtyRequired)).toBeGreaterThan(0);
      }

      const boms = await request(MANUFACTURING_URL)
        .get(`/api/v1/tenants/${T1}/boms`)
        .set(ownerAuth);
      expectStatus(boms, 200);
      const fm01Bom = asList(boms.body).find((b) => String(b.itemId) === fm01Id);
      expect(fm01Bom).toBeDefined();
    },
    TIMEOUT,
  );

  it(
    "BFF session can proxy the machines list and the web shell is served",
    async () => {
      const session = await loginBff(DEMO_USERS.ownerT1.email, DEMO_USERS.ownerT1.password);
      const selected = await bffSelectTenant(session, T1);
      expect([200, 201, 204]).toContain(selected.status);

      const proxied = await bffFetch(session, `/api/v1/tenants/${T1}/machines`);
      expect(proxied.status).toBe(200);
      const body: unknown = await proxied.json();
      const codes = asList(body).map((m) => String(m.code));
      expect(codes).toContain("MAY-01");
      expect(codes).toContain("MAY-02");

      const shell = await request(BFF_URL).get("/");
      expectStatus(shell, 200);
      expect(shell.text).toContain('id="root"');
    },
    TIMEOUT,
  );
});
