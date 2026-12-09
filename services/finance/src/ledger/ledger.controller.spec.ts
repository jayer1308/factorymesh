import { createHmac } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MembershipCheckError } from "../auth/membership-client";
import { MEMBERSHIP_CLIENT, TOKEN_VALIDATOR } from "../auth/tenant-auth.guard";
import { PaymentsModule } from "../payments/payments.module";
import { PG_POOL } from "../payments/payments.service";
import { createFakeFinanceDb, fakeFinancePool } from "../test/fake-db";
import { ORDERS_CLIENT } from "./orders-client";

const T1 = "10000000-0000-4000-8000-000000000001";
const ORDER_ID = "00000000-0000-4000-8000-000000000001";
const ORDER2_ID = "00000000-0000-4000-8000-000000000002";
const SECRET = "factorymesh-test-webhook-secret";
const sign = (body: unknown): string =>
  createHmac("sha256", SECRET).update(JSON.stringify(body)).digest("hex");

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
  if (token === "warehouse-token") return { userId: "u-wh", tenantId, role: "warehouse" };
  return { userId: "u-admin", tenantId, role: "company_admin" };
};

describe("Ledger routes (HTTP)", () => {
  let app: INestApplication;
  const orders = {
    async getOrder(_tenantId: string, orderId: string, bearerToken: string) {
      expect(bearerToken).toContain("-token");
      return { orderId, orderTotal: 500, currency: "VND" };
    },
  };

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
      .overrideProvider(ORDERS_CLIENT)
      .useValue(orders)
      .compile();
    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("collections: finance/sales/admin may create, warehouse/executive may not; summary reads for members", async () => {
    const created = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/collections`)
      .set("Authorization", "Bearer finance-token")
      .send({ orderId: ORDER_ID, amount: 150, kind: "deposit", idempotencyKey: "http-dep" })
      .expect(201);
    expect(created.body.status).toBe("paid");
    expect(created.body.providerReference).toMatch(/^SIM-/);

    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/collections`)
      .set("Authorization", "Bearer sales-token")
      .send({ orderId: ORDER_ID, amount: 350, kind: "collection", idempotencyKey: "http-col" })
      .expect(201);
    for (const token of ["warehouse-token", "exec-token"]) {
      const refused = await request(app.getHttpServer())
        .post(`/api/v1/tenants/${T1}/collections`)
        .set("Authorization", `Bearer ${token}`)
        .send({
          orderId: ORDER_ID,
          amount: 1,
          kind: "collection",
          idempotencyKey: `http-${token}`,
        });
      expect(refused.status).toBe(403);
      expect(refused.body.code).toBe("ROLE_FORBIDDEN");
    }
    const noToken = await request(app.getHttpServer()).get(
      `/api/v1/tenants/${T1}/collections?orderId=${ORDER_ID}`,
    );
    expect(noToken.status).toBe(401);

    const summary = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/finance/orders/${ORDER_ID}/money-summary`)
      .set("Authorization", "Bearer exec-token")
      .expect(200);
    expect(summary.body).toMatchObject({
      orderTotal: 500,
      totalCollected: 500,
      netCollected: 500,
      outstandingDebt: 0,
      refundableBalance: 500,
    });
    expect(summary.body.entries).toHaveLength(2);
  });

  it("refunds: sales requests, only finance/admin approve; money moves on approval", async () => {
    const refund = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/refunds`)
      .set("Authorization", "Bearer sales-token")
      .send({ orderId: ORDER_ID, amount: 10, reason: "returned", idempotencyKey: "http-ref" })
      .expect(201);
    expect(refund.body.status).toBe("pending");

    const bySales = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/refunds/${refund.body.id}/approve`)
      .set("Authorization", "Bearer sales-token")
      .send({});
    expect(bySales.status).toBe(403);
    expect(bySales.body.code).toBe("ROLE_FORBIDDEN");

    const approved = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/refunds/${refund.body.id}/approve`)
      .set("Authorization", "Bearer finance-token")
      .send({})
      .expect(200);
    expect(approved.body.status).toBe("approved");

    const summary = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/finance/orders/${ORDER_ID}/money-summary`)
      .set("Authorization", "Bearer finance-token")
      .expect(200);
    expect(summary.body.netCollected).toBe(490);
    expect(summary.body.totalRefunded).toBe(10);

    const list = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/refunds?orderId=${ORDER_ID}`)
      .set("Authorization", "Bearer finance-token")
      .expect(200);
    expect(list.body).toHaveLength(1);
  });

  it("webhook is public on both routes, signature is the auth, timeout reconciles over HTTP", async () => {
    const pending = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/collections`)
      .set("Authorization", "Bearer finance-token")
      .send({
        orderId: ORDER2_ID,
        amount: 150,
        kind: "deposit",
        idempotencyKey: "http-wh",
        simulate: "webhook_pending",
      })
      .expect(201);
    expect(pending.body.status).toBe("pending");

    const body = {
      eventId: "evt-http-1",
      type: "payment.succeeded",
      tenantId: T1,
      orderId: ORDER2_ID,
      collectionId: pending.body.id,
      providerReference: pending.body.providerReference,
      amount: 150,
      currency: "VND",
      sequence: 1,
    };
    const badSig = await request(app.getHttpServer())
      .post(`/api/v1/payments/webhooks/simulated`)
      .set("x-simulated-signature", "deadbeef")
      .send(body);
    expect(badSig.status).toBe(401);
    expect(badSig.body.code).toBe("WEBHOOK_SIGNATURE_INVALID");

    // No Authorization header at all: the signature is the auth.
    const processed = await request(app.getHttpServer())
      .post(`/api/v1/payments/webhooks/simulated`)
      .set("x-simulated-signature", sign(body))
      .send(body)
      .expect(200);
    expect(processed.body).toEqual({ status: "processed" });
    const duplicate = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/payments/webhooks/simulated`)
      .set("x-simulated-signature", sign(body))
      .send(body)
      .expect(200);
    expect(duplicate.body).toEqual({ status: "duplicate" });

    const summary = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/finance/orders/${ORDER2_ID}/money-summary`)
      .set("Authorization", "Bearer finance-token")
      .expect(200);
    expect(summary.body.netCollected).toBe(150);
    expect(summary.body.outstandingDebt).toBe(350);

    const timeout = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/collections`)
      .set("Authorization", "Bearer finance-token")
      .send({
        orderId: ORDER2_ID,
        amount: 350,
        kind: "collection",
        idempotencyKey: "http-timeout",
        simulate: "timeout_after_accept",
      });
    expect(timeout.status).toBe(504);
    expect(timeout.body.code).toBe("PROVIDER_TIMEOUT");
    expect(timeout.body.collectionId).toBeTruthy();
    expect(timeout.body.providerReference).toMatch(/^SIM-/);

    const reconciled = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/collections`)
      .set("Authorization", "Bearer finance-token")
      .send({
        orderId: ORDER2_ID,
        amount: 350,
        kind: "collection",
        idempotencyKey: "http-timeout",
        simulate: "timeout_after_accept",
      })
      .expect(201);
    expect(reconciled.body.status).toBe("paid");
    expect(reconciled.body.reconciled).toBe(true);
    expect(reconciled.body.id).toBe(timeout.body.collectionId);
  });
});
