// M1 CHK-2 — org CRUD per role (AC-2).
//
// Platform admin manages tenants; a company admin manages their own
// tenant's org tree; sales/executive are read-only in M1. Parent rules
// (branch parent null, factory under branch, warehouse under branch or
// factory, location under warehouse) are enforced server-side.
import { beforeAll, describe, expect, it } from "vitest";
import {
  asList,
  asObject,
  bearer,
  expectForbidden,
  expectStatus,
  PLATFORM_URL,
  request,
  T1,
  uniqueCode,
} from "./helpers.js";

const TIMEOUT = 30_000;

describe("m1-org", () => {
  let adminAuth: { Authorization: string };
  let ownerAuth: { Authorization: string };
  let salesAuth: { Authorization: string };
  let execAuth: { Authorization: string };
  let factoryNm01: string;

  beforeAll(async () => {
    adminAuth = await bearer("admin");
    ownerAuth = await bearer("ownerT1");
    salesAuth = await bearer("salesT1");
    execAuth = await bearer("execT1");
    const factories = await request(PLATFORM_URL)
      .get(`/api/v1/tenants/${T1}/org-units?kind=factory`)
      .set(ownerAuth);
    expectStatus(factories, 200);
    const nm01 = asList(factories.body).find((u) => u.code === "NM-01");
    if (!nm01) throw new Error("seed factory NM-01 not found");
    factoryNm01 = String(nm01.id);
  }, TIMEOUT);

  it(
    "platform admin can create, read, patch and delete a tenant",
    async () => {
      const code = uniqueCode("TNT");
      const created = await request(PLATFORM_URL)
        .post("/api/v1/tenants")
        .set(adminAuth)
        .send({ code, name: `Tenant ${code}` });
      expectStatus(created, 201);
      const tenant = asObject(created.body);
      expect(tenant.code).toBe(code);
      expect(tenant.tenantId ?? tenant.id).toBeDefined();
      const id = String(tenant.id ?? tenant.tenantId);

      const fetched = await request(PLATFORM_URL).get(`/api/v1/tenants/${id}`).set(adminAuth);
      expectStatus(fetched, 200);
      expect(asObject(fetched.body).code).toBe(code);

      const patched = await request(PLATFORM_URL)
        .patch(`/api/v1/tenants/${id}`)
        .set(adminAuth)
        .send({ name: `Tenant ${code} renamed` });
      expectStatus(patched, 200);
      expect(asObject(patched.body).name).toBe(`Tenant ${code} renamed`);

      const deleted = await request(PLATFORM_URL).delete(`/api/v1/tenants/${id}`).set(adminAuth);
      expect([200, 204]).toContain(deleted.status);
    },
    TIMEOUT,
  );

  it(
    "company admin cannot create a tenant",
    async () => {
      const res = await request(PLATFORM_URL)
        .post("/api/v1/tenants")
        .set(ownerAuth)
        .send({ code: uniqueCode("TNT"), name: "Nope" });
      expectForbidden(res);
    },
    TIMEOUT,
  );

  it(
    "company admin creates a warehouse under a factory; reads are tenant-scoped",
    async () => {
      const code = uniqueCode("KHO");
      const created = await request(PLATFORM_URL)
        .post(`/api/v1/tenants/${T1}/org-units`)
        .set(ownerAuth)
        .send({ kind: "warehouse", parentId: factoryNm01, name: `Kho ${code}`, code });
      expectStatus(created, 201);
      const unit = asObject(created.body);
      expect(unit.code).toBe(code);
      expect(unit.tenantId).toBe(T1);
      expect(unit.kind).toBe("warehouse");

      const list = await request(PLATFORM_URL)
        .get(`/api/v1/tenants/${T1}/org-units?kind=warehouse`)
        .set(ownerAuth);
      expectStatus(list, 200);
      const codes = asList(list.body).map((u) => u.code);
      expect(codes).toContain("KHO-01");
      expect(codes).toContain(code);

      const patched = await request(PLATFORM_URL)
        .patch(`/api/v1/tenants/${T1}/org-units/${unit.id}`)
        .set(ownerAuth)
        .send({ name: `Kho ${code} renamed` });
      expectStatus(patched, 200);

      const deleted = await request(PLATFORM_URL)
        .delete(`/api/v1/tenants/${T1}/org-units/${unit.id}`)
        .set(ownerAuth);
      expect([200, 204]).toContain(deleted.status);
    },
    TIMEOUT,
  );

  it(
    "parent rules are enforced: factory under a warehouse, branch with a parent",
    async () => {
      const warehouses = await request(PLATFORM_URL)
        .get(`/api/v1/tenants/${T1}/org-units?kind=warehouse`)
        .set(ownerAuth);
      const kho01 = asList(warehouses.body).find((u) => u.code === "KHO-01");
      if (!kho01) throw new Error("seed warehouse KHO-01 not found");

      const badFactory = await request(PLATFORM_URL)
        .post(`/api/v1/tenants/${T1}/org-units`)
        .set(ownerAuth)
        .send({ kind: "factory", parentId: kho01.id, name: "Bad", code: uniqueCode("NM") });
      expectStatus(badFactory, 400, "VALIDATION_FAILED");

      const badBranch = await request(PLATFORM_URL)
        .post(`/api/v1/tenants/${T1}/org-units`)
        .set(ownerAuth)
        .send({ kind: "branch", parentId: factoryNm01, name: "Bad", code: uniqueCode("CN") });
      expectStatus(badBranch, 400, "VALIDATION_FAILED");
    },
    TIMEOUT,
  );

  it(
    "org-unit code is unique per tenant",
    async () => {
      const res = await request(PLATFORM_URL)
        .post(`/api/v1/tenants/${T1}/org-units`)
        .set(ownerAuth)
        .send({ kind: "warehouse", parentId: factoryNm01, name: "Dup", code: "KHO-01" });
      expect([400, 409]).toContain(res.status);
    },
    TIMEOUT,
  );

  it(
    "sales and executive are read-only on the org tree",
    async () => {
      const read = await request(PLATFORM_URL)
        .get(`/api/v1/tenants/${T1}/org-units`)
        .set(salesAuth);
      expectStatus(read, 200);
      expect(asList(read.body).length).toBeGreaterThan(0);

      const execRead = await request(PLATFORM_URL)
        .get(`/api/v1/tenants/${T1}/org-units?kind=factory`)
        .set(execAuth);
      expectStatus(execRead, 200);

      const salesWrite = await request(PLATFORM_URL)
        .post(`/api/v1/tenants/${T1}/org-units`)
        .set(salesAuth)
        .send({ kind: "warehouse", parentId: factoryNm01, name: "No", code: uniqueCode("KHO") });
      expectForbidden(salesWrite);

      const execWrite = await request(PLATFORM_URL)
        .post(`/api/v1/tenants/${T1}/org-units`)
        .set(execAuth)
        .send({ kind: "warehouse", parentId: factoryNm01, name: "No", code: uniqueCode("KHO") });
      expectForbidden(execWrite);
    },
    TIMEOUT,
  );
});
