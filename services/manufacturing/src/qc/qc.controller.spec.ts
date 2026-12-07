import { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import type { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MembershipCheckError } from "../auth/membership-client";
import { MEMBERSHIP_CLIENT, TOKEN_VALIDATOR } from "../auth/tenant-auth.guard";
import { PURCHASING_CLIENT } from "./purchasing-client";
import { QcModule } from "./qc.module";
import { QC_PG_POOL } from "./qc.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const RECEIPT = "00000000-0000-4000-8000-000000000601";
const LINE1 = "00000000-0000-4000-8000-000000000701";
const CREATED = new Date("2026-12-07T06:00:00.000Z");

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
  if (token === "quality-token") {
    return { userId: "u-quality", tenantId, role: "quality" };
  }
  return { userId: "u-admin", tenantId, role: "company_admin" };
};

describe("QcController auth (HTTP)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const query = vi.fn(async (sql: string) => {
      const normalized = sql.replace(/\s+/g, " ");
      if (normalized === "BEGIN" || normalized === "COMMIT" || normalized === "ROLLBACK") {
        return { rows: [], rowCount: 0 };
      }
      if (normalized.startsWith("INSERT INTO inspections")) {
        return { rows: [{ id: "insp-1" }], rowCount: 1 };
      }
      if (normalized.startsWith("SELECT i.id AS inspection_id")) {
        return {
          rows: [
            {
              inspection_id: "insp-1",
              tenant_id: T1,
              receipt_id: RECEIPT,
              inspector_id: "user-qc-1",
              status: "draft",
              decided_by: null,
              decided_at: null,
              inspection_created_at: CREATED,
              updated_at: CREATED,
              line_id: null,
              receipt_line_id: null,
              result: null,
              reason: null,
              disposition: null,
              disposition_reason: null,
              disposition_decided_by: null,
              disposition_decided_at: null,
              line_decided_at: null,
              line_created_at: null,
            },
          ],
          rowCount: 1,
        };
      }
      if (normalized.startsWith("SELECT * FROM qc_audit_log")) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    });
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [QcModule],
    })
      .overrideProvider(QC_PG_POOL)
      .useValue({
        query,
        connect: async () => ({ query, release: () => undefined }),
      } as unknown as Pool)
      .overrideProvider(TOKEN_VALIDATOR)
      .useValue(validateToken)
      .overrideProvider(MEMBERSHIP_CLIENT)
      .useValue(checkMembership)
      .overrideProvider(PURCHASING_CLIENT)
      .useValue({ notifyQc: async () => undefined, notifyDisposition: async () => undefined })
      .compile();
    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("rejects requests without a token (401) and non-members (403 NOT_MEMBER)", async () => {
    const noToken = await request(app.getHttpServer()).get(
      `/api/v1/tenants/${T1}/qc/inspections/insp-1`,
    );
    expect(noToken.status).toBe(401);
    expect(noToken.body.code).toBe("UNAUTHORIZED");
    const nonMember = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/qc/inspections/insp-1`)
      .set("Authorization", "Bearer nonmember-token");
    expect(nonMember.status).toBe(403);
    expect(nonMember.body.code).toBe("NOT_MEMBER");
  });

  it("lets a read-only role read but not create, decide or disposition", async () => {
    const read = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/qc/inspections/insp-1`)
      .set("Authorization", "Bearer sales-token");
    expect(read.status).toBe(200);
    expect(read.body.status).toBe("draft");
    const audit = await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/qc/audit`)
      .set("Authorization", "Bearer sales-token");
    expect(audit.status).toBe(200);
    const create = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/qc/inspections`)
      .set("Authorization", "Bearer sales-token")
      .send({ receiptId: RECEIPT, inspectorId: "u-sales" });
    expect(create.status).toBe(403);
    expect(create.body.code).toBe("ROLE_FORBIDDEN");
    const decide = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/qc/inspections/insp-1/decide`)
      .set("Authorization", "Bearer sales-token")
      .send({ lines: [{ receiptLineId: LINE1, result: "pass" }], decidedBy: "u-sales" });
    expect(decide.status).toBe(403);
    expect(decide.body.code).toBe("ROLE_FORBIDDEN");
    const disposition = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/qc/inspections/insp-1/disposition`)
      .set("Authorization", "Bearer sales-token")
      .send({
        lines: [{ receiptLineId: LINE1, disposition: "return", reason: "bad" }],
        decidedBy: "u-sales",
      });
    expect(disposition.status).toBe(403);
    expect(disposition.body.code).toBe("ROLE_FORBIDDEN");
  });

  it("lets the quality role and company_admin create an inspection", async () => {
    const asQuality = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/qc/inspections`)
      .set("Authorization", "Bearer quality-token")
      .send({ receiptId: RECEIPT, inspectorId: "u-quality" });
    expect(asQuality.status).toBe(201);
    expect(asQuality.body.status).toBe("draft");
    expect(asQuality.body.receiptId).toBe(RECEIPT);
    const asAdmin = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/qc/inspections`)
      .set("Authorization", "Bearer admin-token")
      .send({ receiptId: RECEIPT, inspectorId: "u-admin" });
    expect(asAdmin.status).toBe(201);
  });

  it("returns 400 for an invalid decide body (quality role)", async () => {
    const res = await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/qc/inspections/insp-1/decide`)
      .set("Authorization", "Bearer quality-token")
      .send({ lines: [], decidedBy: "u-quality" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_FAILED");
  });
});
