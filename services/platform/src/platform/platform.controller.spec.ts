import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AppModule } from "../app.module";
import { JwtAuthGuard } from "./auth.guard";
import { PG_POOL } from "./platform.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const SALES = "00000000-0000-4000-8000-000000000003";

/** The guard stub injects whatever user the test sets — no Keycloak needed. */
let currentUser: { userId: string } = { userId: ADMIN };

@Injectable()
class StubGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ user?: { userId: string } }>();
    req.user = { ...currentUser };
    return true;
  }
}

function memberRow(userId: string, role: string, status = "active"): Record<string, unknown> {
  return {
    id: "m-1",
    tenant_id: T1,
    keycloak_user_id: userId,
    role,
    status,
    created_at: new Date("2026-12-04T00:00:00.000Z"),
    updated_at: new Date("2026-12-04T00:00:00.000Z"),
  };
}

/**
 * Stub pool answering actor lookups from `memberships` by user id, and
 * in-transaction queries for the org-unit parent-rule test.
 */
function stubPool(roleByUser: Record<string, string>) {
  const client = {
    query: vi.fn((text: string, params: unknown[] = []) => {
      if (text.includes("FROM tenants")) {
        return Promise.resolve({ rows: [{ id: T1 }] });
      }
      if (text.includes("FROM org_units")) {
        // Parent lookup: the parent is a location, so a warehouse under
        // it must fail the parent rule.
        return Promise.resolve({ rows: [{ kind: "location", id: params[0], parent_id: null }] });
      }
      return Promise.resolve({ rows: [] });
    }),
    release: vi.fn(),
  };
  return {
    query: vi.fn((text: string, params: unknown[] = []) => {
      if (text.includes("FROM memberships")) {
        const userId = params[0] as string;
        const role = roleByUser[userId];
        return Promise.resolve({ rows: role ? [memberRow(userId, role)] : [] });
      }
      return Promise.resolve({ rows: [] });
    }),
    connect: vi.fn(() => Promise.resolve(client)),
    end: vi.fn(() => Promise.resolve()),
  };
}

describe("PlatformController (HTTP, stubbed pool + stubbed guard)", () => {
  let app: INestApplication;
  const pool = stubPool({ [ADMIN]: "company_admin", [SALES]: "sales" });

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PG_POOL)
      .useValue(pool)
      .overrideGuard(JwtAuthGuard)
      .useClass(StubGuard)
      .compile();
    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("GET /api/v1/tenants/:tenantId/members/me returns the caller's membership", async () => {
    currentUser = { userId: SALES };
    const res = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/members/me`)
      .expect(200);
    expect(res.body).toEqual({ userId: SALES, tenantId: T1, role: "sales" });
  });

  it("GET /api/v1/tenants/:tenantId/members/me is 403 for a non-member", async () => {
    currentUser = { userId: "stranger" };
    const res = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/members/me`)
      .expect(403);
    expect(res.body.code).toBe("NOT_MEMBER");
  });

  it("POST org-units rejects a warehouse under a location with VALIDATION_FAILED", async () => {
    currentUser = { userId: ADMIN };
    const res = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/org-units`)
      .send({
        kind: "warehouse",
        parentId: "30000000-0000-4000-8000-000000000001",
        name: "Kho sai",
        code: "KHO-X",
      })
      .expect(400);
    expect(res.body.code).toBe("VALIDATION_FAILED");
  });

  it("GET members is 403 for a read-only sales member", async () => {
    currentUser = { userId: SALES };
    const res = await request(app.getHttpServer()).get(`/api/v1/tenants/${T1}/members`).expect(403);
    expect(res.body.code).toBe("ROLE_FORBIDDEN");
  });
});

describe("PlatformController without a token (real guard)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PG_POOL)
      .useValue(stubPool({}))
      .compile();
    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("a request without a bearer token is 401 UNAUTHORIZED", async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/members/me`)
      .expect(401);
    expect(res.body.code).toBe("UNAUTHORIZED");
  });
});
