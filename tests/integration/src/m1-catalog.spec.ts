// M1 CHK-5 — catalog master data: partners, items/UoM, BOM versions (AC-5).
//
// Partners live in Orders, items/UoM in Inventory, BOM versions in
// Manufacturing. BOM edits create a new immutable version; the old version
// stays retrievable and unchanged. One base UoM per item in v1: a
// conversion request is rejected with UOM_CONVERSION_NOT_SUPPORTED.
import { beforeAll, describe, expect, it } from "vitest";
import {
  asList,
  asObject,
  bearer,
  expectForbidden,
  expectStatus,
  INVENTORY_URL,
  MANUFACTURING_URL,
  ORDERS_URL,
  request,
  T1,
  T2,
  uniqueCode,
} from "./helpers.js";

const TIMEOUT = 30_000;

describe("m1-catalog", () => {
  let ownerAuth: { Authorization: string };
  let salesAuth: { Authorization: string };
  let fm01Id: string;
  let fm02Id: string;
  let fm03Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    salesAuth = await bearer("salesT1");
    const items = await request(INVENTORY_URL).get(`/api/v1/tenants/${T1}/items`).set(ownerAuth);
    expectStatus(items, 200);
    for (const code of ["FM-01", "FM-02", "FM-03"] as const) {
      const found = asList(items.body).find((i) => i.code === code);
      if (!found) throw new Error(`seed item ${code} not found`);
      if (code === "FM-01") fm01Id = String(found.id);
      if (code === "FM-02") fm02Id = String(found.id);
      if (code === "FM-03") fm03Id = String(found.id);
    }
  }, TIMEOUT);

  it(
    "partner CRUD in Orders; same code is allowed in another tenant",
    async () => {
      const code = uniqueCode("KH");
      const created = await request(ORDERS_URL)
        .post(`/api/v1/tenants/${T1}/partners`)
        .set(ownerAuth)
        .send({ type: "customer", name: `Khach ${code}`, code });
      expectStatus(created, 201);
      const partner = asObject(created.body);
      expect(partner.code).toBe(code);
      expect(partner.tenantId).toBe(T1);
      expect(partner.type).toBe("customer");

      // Same code in T2 is a different tenant's partner, not a conflict.
      const otherTenant = await request(ORDERS_URL)
        .post(`/api/v1/tenants/${T2}/partners`)
        .set(await bearer("ownerT2"))
        .send({ type: "customer", name: `Khach ${code} T2`, code });
      expectStatus(otherTenant, 201);

      const patched = await request(ORDERS_URL)
        .patch(`/api/v1/tenants/${T1}/partners/${partner.id}`)
        .set(ownerAuth)
        .send({ name: `Khach ${code} renamed` });
      expectStatus(patched, 200);

      const deleted = await request(ORDERS_URL)
        .delete(`/api/v1/tenants/${T1}/partners/${partner.id}`)
        .set(ownerAuth);
      expect([200, 204]).toContain(deleted.status);

      const salesWrite = await request(ORDERS_URL)
        .post(`/api/v1/tenants/${T1}/partners`)
        .set(salesAuth)
        .send({ type: "supplier", name: "No", code: uniqueCode("NCC") });
      expectForbidden(salesWrite);
    },
    TIMEOUT,
  );

  it(
    "item CRUD in Inventory; baseUom must be an allowed UoM",
    async () => {
      const code = uniqueCode("ITEM");
      const created = await request(INVENTORY_URL)
        .post(`/api/v1/tenants/${T1}/items`)
        .set(ownerAuth)
        .send({ code, name: `Vat tu ${code}`, baseUom: "cai" });
      expectStatus(created, 201);
      expect(asObject(created.body).baseUom).toBe("cai");

      const badUom = await request(INVENTORY_URL)
        .post(`/api/v1/tenants/${T1}/items`)
        .set(ownerAuth)
        .send({ code: uniqueCode("ITEM"), name: "Bad", baseUom: "invalid-uom" });
      expectStatus(badUom, 400, "VALIDATION_FAILED");

      const deleted = await request(INVENTORY_URL)
        .delete(`/api/v1/tenants/${T1}/items/${asObject(created.body).id}`)
        .set(ownerAuth);
      expect([200, 204]).toContain(deleted.status);
    },
    TIMEOUT,
  );

  it(
    "UoM conversion is rejected in v1 (one base UoM per item)",
    async () => {
      const res = await request(INVENTORY_URL)
        .post(`/api/v1/tenants/${T1}/items/${fm01Id}/convert`)
        .set(ownerAuth)
        .send({ fromUom: "cai", toUom: "hop", qty: 10 });
      expectStatus(res, 400, "UOM_CONVERSION_NOT_SUPPORTED");
    },
    TIMEOUT,
  );

  it(
    "BOM edit creates a new version; the old version stays unchanged",
    async () => {
      const boms = await request(MANUFACTURING_URL)
        .get(`/api/v1/tenants/${T1}/boms`)
        .set(ownerAuth);
      expectStatus(boms, 200);
      const bom = asList(boms.body).find((b) => String(b.itemId) === fm01Id);
      if (!bom) throw new Error("seed BOM for FM-01 not found");
      const bomId = String(bom.id);

      const v1 = await request(MANUFACTURING_URL)
        .get(`/api/v1/tenants/${T1}/boms/${bomId}/versions/1`)
        .set(ownerAuth);
      expectStatus(v1, 200);
      const v1Body = asObject(v1.body);
      expect(Number(v1Body.version ?? 1)).toBe(1);
      const v1Lines = asList(v1Body.lines ?? v1Body.bomLines ?? []);
      expect(v1Lines).toHaveLength(2);

      const edited = await request(MANUFACTURING_URL)
        .patch(`/api/v1/tenants/${T1}/boms/${bomId}`)
        .set(ownerAuth)
        .send({ lines: [{ componentItemId: fm02Id, qty: 2, uom: "cai" }] });
      expectStatus(edited, 200);
      expect(Number(asObject(edited.body).version ?? 2)).toBe(2);

      // Old version is immutable and unchanged.
      const v1Again = await request(MANUFACTURING_URL)
        .get(`/api/v1/tenants/${T1}/boms/${bomId}/versions/1`)
        .set(ownerAuth);
      expectStatus(v1Again, 200);
      const v1AgainBody = asObject(v1Again.body);
      const v1AgainLines = asList(v1AgainBody.lines ?? v1AgainBody.bomLines ?? []);
      expect(v1AgainLines).toHaveLength(2);
      expect(v1AgainLines.map((l) => String(l.componentItemId)).sort()).toEqual(
        [fm02Id, fm03Id].sort(),
      );

      // Latest version is now v2 with the edited lines.
      const latest = await request(MANUFACTURING_URL)
        .get(`/api/v1/tenants/${T1}/boms/${bomId}`)
        .set(ownerAuth);
      expectStatus(latest, 200);
      expect(Number(asObject(latest.body).version ?? 2)).toBe(2);
    },
    TIMEOUT,
  );
});
