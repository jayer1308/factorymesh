import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MembershipCheckError } from "../auth/membership-client";
import { MEMBERSHIP_CLIENT, TOKEN_VALIDATOR } from "../auth/tenant-auth.guard";
import { createFakeFinanceDb, fakeFinancePool } from "../test/fake-db";
import { PaymentsModule } from "./payments.module";
import { PG_POOL } from "./payments.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const T2 = "10000000-0000-4000-8000-000000000002";
const ORDER_ID = "00000000-0000-4000-8000-000000000001";

const validateToken = async (token: string) => {
  if (token === "bad-token") throw new Error("invalid token");
  return { sub: "00000000-0000-4000-8000-000000000002" } as never;
};

const checkMembership = async (tenantId: string, token: string) => {
  if (token === "nonmember-token") {
    throw new MembershipCheckError(403, "NOT_MEMBER", "not a member of this tenant");
  }
  if (token === "sales-token") return { userId: "u-sales", tenantId, role: "sales" };
  if (token === "finance-token") return { userId: "u-fin", tenantId, role: "finance" };
  if (token === "exec-token") return { userId: "u-exec", tenantId, role: "executive" };
  if (token === "other-tenant-token") {
    return { userId: "u-other", tenantId: T2, role: "company_admin" };
  }
  return { userId: "u-admin", tenantId, role: "company_admin" };
};

describe("PaymentsController auth + roles (HTTP)", () => {
  let app: INestApplication;
  let paymentId: string;

  beforeAll(async () => {
    const db = createFakeFinanceDb();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [PaymentsModule],
    })
      .overrideProvider(PG_POOL)
      .useValue(fakeFinancePool(db))
      .overrideProvider(TOKEN_VALIDATOR)
      .useValue(validateToken)
      .overrideProvider(MEMBERSHIP_CLIENT)
      .useValue(checkMembership)
      .compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    const created = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/payments`)
      .set("Authorization", "Bearer admin-token")
      .send({ orderId: ORDER_ID, amount: 100, currency: "VND" })
      .expect(201);
    paymentId = created.body.id as string;
  });

  afterAll(async () => {
    await app.close();
  });

  it("rejects requests without a token (401) and non-members (403 NOT_MEMBER)", async () => {
    const noToken = await request(app.getHttpServer()).get(
      `/api/v1/tenants/${T1}/payments/${paymentId}`,
    );
    expect(noToken.status).toBe(401);
    expect(noToken.body.code).toBe("UNAUTHORIZED");
    const nonMember = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/payments/${paymentId}`)
      .set("Authorization", "Bearer nonmember-token");
    expect(nonMember.status).toBe(403);
    expect(nonMember.body.code).toBe("NOT_MEMBER");
    const otherTenant = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/payments/${paymentId}`)
      .set("Authorization", "Bearer other-tenant-token");
    expect(otherTenant.status).toBe(403);
    expect(otherTenant.body.code).toBe("TENANT_FORBIDDEN");
  });

  it("sales and finance roles can create payments; executive cannot", async () => {
    const bySales = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/payments`)
      .set("Authorization", "Bearer sales-token")
      .send({ orderId: ORDER_ID, amount: 50, currency: "VND" })
      .expect(201);
    expect(bySales.body.status).toBe("paid");
    expect(bySales.body.reference).toMatch(/^SIM-/);
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/payments`)
      .set("Authorization", "Bearer finance-token")
      .send({ orderId: ORDER_ID, amount: 60, currency: "VND" })
      .expect(201);
    const byExec = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/payments`)
      .set("Authorization", "Bearer exec-token")
      .send({ orderId: ORDER_ID, amount: 70, currency: "VND" });
    expect(byExec.status).toBe(403);
    expect(byExec.body.code).toBe("ROLE_FORBIDDEN");
  });

  it("any member can read a payment", async () => {
    const read = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/payments/${paymentId}`)
      .set("Authorization", "Bearer exec-token");
    expect(read.status).toBe(200);
    expect(read.body.id).toBe(paymentId);
    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/payments/00000000-0000-4000-8000-000000000099`)
      .set("Authorization", "Bearer admin-token")
      .expect(404);
  });
});
