import { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import type { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MembershipCheckError } from "../auth/membership-client";
import { MEMBERSHIP_CLIENT, TOKEN_VALIDATOR } from "../auth/tenant-auth.guard";
import { PartnersModule } from "./partners.module";
import { PG_POOL } from "./partners.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const T2 = "10000000-0000-4000-8000-000000000002";

/**
 * In-memory partners store answering the exact SQL the service issues.
 * Duplicate (tenant_id, code) raises a pg 23505-style error.
 */
function fakePool() {
  const store: Record<string, unknown>[] = [];
  let seq = 0;
  const query = async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, " ");
    if (normalized.startsWith("INSERT INTO partners")) {
      const [tenantId, type, name, code, contactName, email, phone, address] = params as unknown[];
      if (store.some((r) => r["tenant_id"] === tenantId && r["code"] === code)) {
        const err = new Error("duplicate key") as Error & { code: string };
        err.code = "23505";
        throw err;
      }
      const row = {
        id: `partner-${++seq}`,
        tenant_id: tenantId,
        type,
        name,
        code,
        contact_name: contactName,
        email,
        phone,
        address,
        created_at: new Date("2026-12-04T00:00:00.000Z"),
      };
      store.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT") && normalized.includes("FROM partners")) {
      const [tenantId, id] = params as string[];
      const rows = store.filter(
        (r) => r["tenant_id"] === tenantId && (id === undefined || r["id"] === id),
      );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("UPDATE partners")) {
      const [tenantId, id, ...values] = params as unknown[];
      const row = store.find((r) => r["tenant_id"] === tenantId && r["id"] === id);
      if (!row) return { rows: [], rowCount: 0 };
      const setClause = normalized.split(" SET ")[1]?.split(" WHERE ")[0] ?? "";
      const columns = [...setClause.matchAll(/(\w+) = \$\d+/g)].map((m) => m[1]);
      columns.forEach((column, i) => {
        row[column] = values[i];
      });
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("DELETE FROM partners")) {
      const [tenantId, id] = params as string[];
      const index = store.findIndex((r) => r["tenant_id"] === tenantId && r["id"] === id);
      if (index === -1) return { rows: [], rowCount: 0 };
      store.splice(index, 1);
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`fake pool: unhandled SQL: ${sql}`);
  };
  return { query } as unknown as Pool;
}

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
  if (token === "other-tenant-token") {
    return { userId: "u-other", tenantId: T2, role: "company_admin" };
  }
  return { userId: "u-admin", tenantId, role: "company_admin" };
};

describe("PartnersController auth (HTTP)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [PartnersModule],
    })
      .overrideProvider(PG_POOL)
      .useValue(fakePool())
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

  it("rejects requests without a token (401 UNAUTHORIZED)", async () => {
    const res = await request(app.getHttpServer()).get(`/api/v1/tenants/${T1}/partners`);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("UNAUTHORIZED");
  });

  it("rejects an invalid token (401) and a non-member (403 NOT_MEMBER)", async () => {
    const bad = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/partners`)
      .set("Authorization", "Bearer bad-token");
    expect(bad.status).toBe(401);
    expect(bad.body.code).toBe("UNAUTHORIZED");
    const nonMember = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/partners`)
      .set("Authorization", "Bearer nonmember-token");
    expect(nonMember.status).toBe(403);
    expect(nonMember.body.code).toBe("NOT_MEMBER");
  });

  it("refuses a membership for a different tenant (403 TENANT_FORBIDDEN)", async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/partners`)
      .set("Authorization", "Bearer other-tenant-token");
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("TENANT_FORBIDDEN");
  });

  it("lets a read-only role read but not write (403 ROLE_FORBIDDEN)", async () => {
    const read = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/partners`)
      .set("Authorization", "Bearer sales-token");
    expect(read.status).toBe(200);
    const write = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/partners`)
      .set("Authorization", "Bearer sales-token")
      .send({ type: "customer", name: "C", code: "C-1" });
    expect(write.status).toBe(403);
    expect(write.body.code).toBe("ROLE_FORBIDDEN");
  });

  it("lets company_admin create, read and delete a partner", async () => {
    const created = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/partners`)
      .set("Authorization", "Bearer admin-token")
      .send({ type: "customer", name: "Cong ty A", code: "CUST-001" })
      .expect(201);
    expect(created.body.tenantId).toBe(T1);
    expect(created.body.code).toBe("CUST-001");
    const id = created.body.id as string;
    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/partners/${id}`)
      .set("Authorization", "Bearer admin-token")
      .expect(200);
    // Same code in another tenant is fine (uniqueness is per tenant).
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T2}/partners`)
      .set("Authorization", "Bearer admin-token")
      .send({ type: "customer", name: "Cong ty A", code: "CUST-001" })
      .expect(201);
    // Same code again in T1 conflicts.
    const dup = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/partners`)
      .set("Authorization", "Bearer admin-token")
      .send({ type: "customer", name: "Cong ty A", code: "CUST-001" });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe("VALIDATION_FAILED");
    // A partner of T1 is invisible from T2.
    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T2}/partners/${id}`)
      .set("Authorization", "Bearer admin-token")
      .expect(404);
    await request(app.getHttpServer())
      .delete(`/api/v1/tenants/${T1}/partners/${id}`)
      .set("Authorization", "Bearer admin-token")
      .expect(204);
  });
});
