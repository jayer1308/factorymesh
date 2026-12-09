import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MembershipCheckError } from "../auth/membership-client";
import { MEMBERSHIP_CLIENT, TOKEN_VALIDATOR } from "../auth/tenant-auth.guard";
import { INVENTORY_CLIENT, PG_POOL } from "./purchasing.service";
import { PurchasingModule } from "./purchasing.module";
import { createFakeDb, fakePool } from "../test/fake-db";

const T1 = "10000000-0000-4000-8000-000000000001";
const T2 = "10000000-0000-4000-8000-000000000002";
const SUPPLIER = "20000000-0000-4000-8000-000000000001";
const ITEM_A = "00000000-0000-4000-8000-000000000001";
const WH = "00000000-0000-4000-8000-000000000099";

const validateToken = async (token: string) => {
  if (token === "bad-token") throw new Error("invalid token");
  return { sub: "00000000-0000-4000-8000-000000000002" } as never;
};

const checkMembership = async (tenantId: string, token: string) => {
  if (token === "nonmember-token") {
    throw new MembershipCheckError(403, "NOT_MEMBER", "not a member of this tenant");
  }
  if (token === "purchasing-token") return { userId: "u-purch", tenantId, role: "purchasing" };
  if (token === "quality-token") return { userId: "u-qc", tenantId, role: "quality" };
  if (token === "approver-token") return { userId: "u-appr", tenantId, role: "approver" };
  if (token === "exec-token") return { userId: "u-exec", tenantId, role: "executive" };
  if (token === "other-tenant-token") {
    return { userId: "u-other", tenantId: T2, role: "company_admin" };
  }
  return { userId: "u-admin", tenantId, role: "company_admin" };
};

describe("PurchasingController auth + roles (HTTP)", () => {
  let app: INestApplication;
  let prId: string;

  beforeAll(async () => {
    const db = createFakeDb();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [PurchasingModule],
    })
      .overrideProvider(PG_POOL)
      .useValue(fakePool(db))
      .overrideProvider(TOKEN_VALIDATOR)
      .useValue(validateToken)
      .overrideProvider(MEMBERSHIP_CLIENT)
      .useValue(checkMembership)
      .overrideProvider(INVENTORY_CLIENT)
      .useValue(async () => ({ ok: true }))
      .compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    // Seed one PR as purchasing for the role tests below.
    const created = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/prs`)
      .set("Authorization", "Bearer purchasing-token")
      .send({
        supplierId: SUPPLIER,
        requestedBy: "u-purch",
        lines: [{ itemId: ITEM_A, qty: 10, unitPrice: 100 }],
      })
      .expect(201);
    prId = created.body.id as string;
  });

  afterAll(async () => {
    await app.close();
  });

  it("rejects requests without a token (401) and non-members (403 NOT_MEMBER)", async () => {
    const noToken = await request(app.getHttpServer()).get(`/api/v1/tenants/${T1}/prs`);
    expect(noToken.status).toBe(401);
    expect(noToken.body.code).toBe("UNAUTHORIZED");
    const bad = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/prs`)
      .set("Authorization", "Bearer bad-token");
    expect(bad.status).toBe(401);
    const nonMember = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/prs`)
      .set("Authorization", "Bearer nonmember-token");
    expect(nonMember.status).toBe(403);
    expect(nonMember.body.code).toBe("NOT_MEMBER");
  });

  it("refuses a membership for a different tenant (403 TENANT_FORBIDDEN)", async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/prs`)
      .set("Authorization", "Bearer other-tenant-token");
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("TENANT_FORBIDDEN");
  });

  it("lets purchasing create PRs but not executive (403 ROLE_FORBIDDEN)", async () => {
    const ok = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/prs`)
      .set("Authorization", "Bearer purchasing-token")
      .send({
        supplierId: SUPPLIER,
        requestedBy: "u-purch",
        lines: [{ itemId: ITEM_A, qty: 1, unitPrice: 5 }],
      });
    expect(ok.status).toBe(201);
    const denied = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/prs`)
      .set("Authorization", "Bearer exec-token")
      .send({
        supplierId: SUPPLIER,
        requestedBy: "u-exec",
        lines: [{ itemId: ITEM_A, qty: 1, unitPrice: 5 }],
      });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("ROLE_FORBIDDEN");
  });

  it("lets approver approve a PR but not purchasing (403 ROLE_FORBIDDEN)", async () => {
    const denied = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/prs/${prId}/approve`)
      .set("Authorization", "Bearer purchasing-token")
      .send({ approvedBy: "u-purch" });
    expect(denied.status).toBe(403);
    const ok = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/prs/${prId}/approve`)
      .set("Authorization", "Bearer approver-token")
      .send({ approvedBy: "u-appr" });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("approved");
  });

  it("lets quality call QC (404 for a missing receipt) but not executive", async () => {
    const missing = "00000000-0000-4000-8000-000000000123";
    const asQuality = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/receipts/${missing}/qc`)
      .set("Authorization", "Bearer quality-token")
      .send({ lines: [{ receiptLineId: missing, result: "pass" }], decidedBy: "u-qc" });
    expect(asQuality.status).toBe(404);
    const asExec = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/receipts/${missing}/qc`)
      .set("Authorization", "Bearer exec-token")
      .send({ lines: [{ receiptLineId: missing, result: "pass" }], decidedBy: "u-exec" });
    expect(asExec.status).toBe(403);
    expect(asExec.body.code).toBe("ROLE_FORBIDDEN");
  });

  it("refuses over-receipt at the HTTP layer with 400 OVER_RECEIPT", async () => {
    // Approve the seeded PR via a fresh PR flow: create + approve + PO.
    const pr = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/prs`)
      .set("Authorization", "Bearer purchasing-token")
      .send({
        supplierId: SUPPLIER,
        requestedBy: "u-purch",
        lines: [{ itemId: ITEM_A, qty: 2, unitPrice: 10 }],
      })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/prs/${pr.body.id}/approve`)
      .set("Authorization", "Bearer admin-token")
      .send({ approvedBy: "u-admin" })
      .expect(200);
    const po = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/pos`)
      .set("Authorization", "Bearer purchasing-token")
      .send({ prId: pr.body.id })
      .expect(201);
    const over = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/pos/${po.body.id}/receive`)
      .set("Authorization", "Bearer purchasing-token")
      .send({ lines: [{ itemId: ITEM_A, qty: 3, warehouseId: WH }] });
    expect(over.status).toBe(400);
    expect(over.body.code).toBe("OVER_RECEIPT");
  });

  it("over-receipt policy: GET 404 then any member; PUT company_admin/approver only", async () => {
    const missing = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/over-receipt-policy`)
      .set("Authorization", "Bearer exec-token");
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("NOT_FOUND");
    const denied = await request(app.getHttpServer())
      .put(`/api/v1/tenants/${T1}/over-receipt-policy`)
      .set("Authorization", "Bearer purchasing-token")
      .send({ tolerancePercent: 10 });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("ROLE_FORBIDDEN");
    const created = await request(app.getHttpServer())
      .put(`/api/v1/tenants/${T1}/over-receipt-policy`)
      .set("Authorization", "Bearer approver-token")
      .send({ tolerancePercent: 10 });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      tenantId: T1,
      tolerancePercent: 10,
      maxOverQty: null,
      version: 1,
      updatedBy: "u-appr",
    });
    const updated = await request(app.getHttpServer())
      .put(`/api/v1/tenants/${T1}/over-receipt-policy`)
      .set("Authorization", "Bearer admin-token")
      .send({ tolerancePercent: 20, maxOverQty: 3 });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ tolerancePercent: 20, maxOverQty: 3, version: 2 });
    const fetched = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/over-receipt-policy`)
      .set("Authorization", "Bearer exec-token");
    expect(fetched.status).toBe(200);
    expect(fetched.body.version).toBe(2);
  });
});
