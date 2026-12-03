import { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import type { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MembershipCheckError } from "../auth/membership-client";
import { MEMBERSHIP_CLIENT, TOKEN_VALIDATOR } from "../auth/tenant-auth.guard";
import { ItemsModule } from "./items.module";
import { PG_POOL } from "./items.service";

const T1 = "10000000-0000-4000-8000-000000000001";

const ITEM_ROW = {
  id: "00000000-0000-4000-8000-000000000002",
  tenant_id: T1,
  code: "FM-01",
  name: "Bo dieu khien tuoi thong minh FM-01",
  base_uom: "cai",
  created_at: new Date("2026-12-04T00:00:00.000Z"),
};

const validateToken = async (token: string) => {
  if (token === "bad-token") throw new Error("invalid token");
  return { sub: "00000000-0000-4000-8000-000000000002" };
};

const checkMembership = async (tenantId: string, token: string) => {
  if (token === "nonmember-token") {
    throw new MembershipCheckError(403, "NOT_MEMBER", "not a member of this tenant");
  }
  if (token === "sales-token") {
    return { userId: "u-sales", tenantId, role: "sales" };
  }
  return { userId: "u-admin", tenantId, role: "company_admin" };
};

describe("ItemsController auth (HTTP)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const query = vi.fn(async () => ({ rows: [ITEM_ROW], rowCount: 1 }));
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [ItemsModule],
    })
      .overrideProvider(PG_POOL)
      .useValue({ query } as unknown as Pool)
      .overrideProvider(TOKEN_VALIDATOR)
      .useValue(validateToken)
      .overrideProvider(MEMBERSHIP_CLIENT)
      .useValue(checkMembership)
      .compile();
    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("rejects requests without a token (401) and non-members (403 NOT_MEMBER)", async () => {
    const noToken = await request(app.getHttpServer()).get(`/api/v1/tenants/${T1}/items`);
    expect(noToken.status).toBe(401);
    expect(noToken.body.code).toBe("UNAUTHORIZED");
    const nonMember = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/items`)
      .set("Authorization", "Bearer nonmember-token");
    expect(nonMember.status).toBe(403);
    expect(nonMember.body.code).toBe("NOT_MEMBER");
  });

  it("lets a read-only role read but not write, including convert", async () => {
    const read = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/items`)
      .set("Authorization", "Bearer sales-token");
    expect(read.status).toBe(200);
    const create = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/items`)
      .set("Authorization", "Bearer sales-token")
      .send({ code: "FM-02", name: "Sensor", baseUom: "cai" });
    expect(create.status).toBe(403);
    expect(create.body.code).toBe("ROLE_FORBIDDEN");
    const convert = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/items/${ITEM_ROW.id}/convert`)
      .set("Authorization", "Bearer sales-token")
      .send({ fromUom: "hop", toUom: "cai", qty: 1 });
    expect(convert.status).toBe(403);
    expect(convert.body.code).toBe("ROLE_FORBIDDEN");
  });

  it("returns 400 UOM_CONVERSION_NOT_SUPPORTED for company_admin convert", async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/items/${ITEM_ROW.id}/convert`)
      .set("Authorization", "Bearer admin-token")
      .send({ fromUom: "hop", toUom: "cai", qty: 1 });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("UOM_CONVERSION_NOT_SUPPORTED");
  });
});
