import { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import type { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MembershipCheckError } from "../auth/membership-client";
import { MEMBERSHIP_CLIENT, TOKEN_VALIDATOR } from "../auth/tenant-auth.guard";
import { BomsModule } from "./boms.module";
import { PG_POOL } from "./boms.service";

const T1 = "10000000-0000-4000-8000-000000000001";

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

describe("BomsController auth (HTTP)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const query = vi.fn(async () => ({ rows: [], rowCount: 0 }));
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [BomsModule],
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
    const noToken = await request(app.getHttpServer()).get(`/api/v1/tenants/${T1}/boms`);
    expect(noToken.status).toBe(401);
    expect(noToken.body.code).toBe("UNAUTHORIZED");
    const nonMember = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/boms`)
      .set("Authorization", "Bearer nonmember-token");
    expect(nonMember.status).toBe(403);
    expect(nonMember.body.code).toBe("NOT_MEMBER");
  });

  it("lets a read-only role read but not create or edit a BOM", async () => {
    const read = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/boms`)
      .set("Authorization", "Bearer sales-token");
    expect(read.status).toBe(200);
    const create = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/boms`)
      .set("Authorization", "Bearer sales-token")
      .send({
        itemId: "00000000-0000-4000-8000-000000000002",
        lines: [{ componentItemId: "00000000-0000-4000-8000-000000000003", qty: 1, uom: "cai" }],
      });
    expect(create.status).toBe(403);
    expect(create.body.code).toBe("ROLE_FORBIDDEN");
    const update = await request(app.getHttpServer())
      .patch(`/api/v1/tenants/${T1}/boms/bom-1`)
      .set("Authorization", "Bearer sales-token")
      .send({
        lines: [{ componentItemId: "00000000-0000-4000-8000-000000000003", qty: 2, uom: "cai" }],
      });
    expect(update.status).toBe(403);
    expect(update.body.code).toBe("ROLE_FORBIDDEN");
  });
});
