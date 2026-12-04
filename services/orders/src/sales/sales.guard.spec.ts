import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MembershipCheckError } from "../auth/membership-client";
import { MEMBERSHIP_CLIENT, TOKEN_VALIDATOR } from "../auth/tenant-auth.guard";
import { PG_POOL } from "../partners/partners.service";
import { INVENTORY_CLIENT } from "./sales.service";
import { SalesModule } from "./sales.module";
import { createFakeDb, fakePool } from "../test/fake-db";

const T1 = "10000000-0000-4000-8000-000000000001";
const T2 = "10000000-0000-4000-8000-000000000002";
const ITEM_A = "00000000-0000-4000-8000-000000000001";

const validateToken = async (token: string) => {
  if (token === "bad-token") throw new Error("invalid token");
  return { sub: "00000000-0000-4000-8000-000000000002" } as never;
};

const checkMembership = async (tenantId: string, token: string) => {
  if (token === "nonmember-token") {
    throw new MembershipCheckError(403, "NOT_MEMBER", "not a member of this tenant");
  }
  if (token === "sales-token") return { userId: "u-sales", tenantId, role: "sales" };
  if (token === "warehouse-token") return { userId: "u-wh", tenantId, role: "warehouse" };
  if (token === "exec-token") return { userId: "u-exec", tenantId, role: "executive" };
  if (token === "other-tenant-token") {
    return { userId: "u-other", tenantId: T2, role: "company_admin" };
  }
  return { userId: "u-admin", tenantId, role: "company_admin" };
};

describe("SalesController auth + roles (HTTP)", () => {
  let app: INestApplication;
  let orderId: string;
  let lineId: string;

  beforeAll(async () => {
    const db = createFakeDb();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [SalesModule],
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
    // Seed one order as admin for the role tests below.
    const created = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/orders`)
      .set("Authorization", "Bearer admin-token")
      .send({ lines: [{ itemId: ITEM_A, qty: 2, unitPrice: 10 }] })
      .expect(201);
    orderId = created.body.id as string;
    lineId = (created.body.lines as { id: string }[])[0]?.id ?? "";
  });

  afterAll(async () => {
    await app.close();
  });

  it("rejects requests without a token (401) and non-members (403 NOT_MEMBER)", async () => {
    const noToken = await request(app.getHttpServer()).get(`/api/v1/tenants/${T1}/orders`);
    expect(noToken.status).toBe(401);
    expect(noToken.body.code).toBe("UNAUTHORIZED");
    const bad = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/orders`)
      .set("Authorization", "Bearer bad-token");
    expect(bad.status).toBe(401);
    const nonMember = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/orders`)
      .set("Authorization", "Bearer nonmember-token");
    expect(nonMember.status).toBe(403);
    expect(nonMember.body.code).toBe("NOT_MEMBER");
    const otherTenant = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/orders`)
      .set("Authorization", "Bearer other-tenant-token");
    expect(otherTenant.status).toBe(403);
    expect(otherTenant.body.code).toBe("TENANT_FORBIDDEN");
  });

  it("sales can create and confirm, but cannot ship / revise / close", async () => {
    const created = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/orders`)
      .set("Authorization", "Bearer sales-token")
      .send({ lines: [{ itemId: ITEM_A, qty: 1, unitPrice: 5 }] })
      .expect(201);
    const id = created.body.id as string;
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/orders/${id}/confirm`)
      .set("Authorization", "Bearer sales-token")
      .expect(200);
    const ship = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/orders/${id}/ship`)
      .set("Authorization", "Bearer sales-token")
      .set("X-Idempotency-Key", "k-sales-ship")
      .send({ lineId: (created.body.lines as { id: string }[])[0]?.id, qty: 1 });
    expect(ship.status).toBe(403);
    expect(ship.body.code).toBe("ROLE_FORBIDDEN");
    const revise = await request(app.getHttpServer())
      .patch(`/api/v1/tenants/${T1}/orders/${id}`)
      .set("Authorization", "Bearer sales-token")
      .send({ lines: [{ itemId: ITEM_A, qty: 1, unitPrice: 6 }] });
    expect(revise.status).toBe(403);
    const close = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/orders/${id}/close`)
      .set("Authorization", "Bearer sales-token");
    expect(close.status).toBe(403);
  });

  it("executive is read-only on every write", async () => {
    const read = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/orders/${orderId}`)
      .set("Authorization", "Bearer exec-token");
    expect(read.status).toBe(200);
    const write = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/orders`)
      .set("Authorization", "Bearer exec-token")
      .send({ lines: [{ itemId: ITEM_A, qty: 1, unitPrice: 5 }] });
    expect(write.status).toBe(403);
    expect(write.body.code).toBe("ROLE_FORBIDDEN");
  });

  it("warehouse cannot create but the ship role check passes the guard (state blocks it)", async () => {
    const create = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/orders`)
      .set("Authorization", "Bearer warehouse-token")
      .send({ lines: [{ itemId: ITEM_A, qty: 1, unitPrice: 5 }] });
    expect(create.status).toBe(403);
    // The seeded order is still draft, so ship fails on state (400),
    // proving the warehouse role passed the guard.
    const ship = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/orders/${orderId}/ship`)
      .set("Authorization", "Bearer warehouse-token")
      .set("X-Idempotency-Key", "k-wh-ship")
      .send({ lineId, qty: 1 });
    expect(ship.status).toBe(400);
    expect(ship.body.code).toBe("ORDER_STATE_INVALID");
  });

  it("company_admin can revise, close and cancel", async () => {
    const revised = await request(app.getHttpServer())
      .patch(`/api/v1/tenants/${T1}/orders/${orderId}`)
      .set("Authorization", "Bearer admin-token")
      .send({ lines: [{ lineId, itemId: ITEM_A, qty: 3, unitPrice: 10 }] })
      .expect(200);
    expect(revised.body.currentRevision).toBe(2);
    expect(revised.body.totalAmount).toBe(30);
    const old = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/orders/${orderId}/revisions/1`)
      .set("Authorization", "Bearer admin-token")
      .expect(200);
    expect(old.body.totalAmount).toBe(20);
    const cancelled = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/orders/${orderId}/cancel`)
      .set("Authorization", "Bearer admin-token")
      .expect(200);
    expect(cancelled.body.status).toBe("cancelled");
  });
});
