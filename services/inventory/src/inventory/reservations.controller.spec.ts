import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";
import type { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MembershipCheckError } from "../auth/membership-client";
import { MEMBERSHIP_CLIENT, TOKEN_VALIDATOR } from "../auth/tenant-auth.guard";
import { InventoryModule } from "./inventory.module";
import { PG_POOL } from "./inventory.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const ITEM = "00000000-0000-4000-8000-000000000101";
const WH = "00000000-0000-4000-8000-000000000201";
const ORDER = "00000000-0000-4000-8000-000000000301";
const LINE = "00000000-0000-4000-8000-000000000401";
const RES = "00000000-0000-4000-8000-000000000501";

const STOCK_ROW = {
  tenant_id: T1,
  item_id: ITEM,
  warehouse_id: WH,
  on_hand: 10,
  reserved: 0,
};

let currentReservation = {
  id: RES,
  tenant_id: T1,
  item_id: ITEM,
  warehouse_id: WH,
  order_id: ORDER,
  order_line_id: LINE,
  qty: 10,
  consumed_qty: 0,
  status: "active",
  expires_at: new Date(Date.now() + 3600_000),
  correlation_id: "corr-1",
  created_at: new Date("2026-12-04T09:00:00.000Z"),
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
  if (token === "warehouse-token") {
    return { userId: "u-warehouse", tenantId, role: "warehouse" };
  }
  if (token === "exec-token") {
    return { userId: "u-exec", tenantId, role: "executive" };
  }
  return { userId: "u-admin", tenantId, role: "company_admin" };
};

/** Pool stub answering the service's TX queries (BEGIN/COMMIT + CRUD). */
function makePoolQuery() {
  return vi.fn(async (sql: string, params?: unknown[]) => {
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("UPDATE stock SET reserved = reserved +")) {
      return { rows: [STOCK_ROW], rowCount: 1 };
    }
    if (sql.includes("UPDATE stock SET reserved = reserved -")) {
      return { rows: [STOCK_ROW], rowCount: 1 };
    }
    if (sql.includes("INSERT INTO reservations")) {
      return { rows: [currentReservation], rowCount: 1 };
    }
    if (sql.includes("UPDATE reservations SET consumed_qty")) {
      return {
        rows: [{ ...currentReservation, consumed_qty: params?.[1], status: params?.[2] }],
        rowCount: 1,
      };
    }
    if (sql.includes("UPDATE reservations SET status = 'released'")) {
      return { rows: [{ ...currentReservation, status: "released" }], rowCount: 1 };
    }
    if (sql.includes("FROM reservations")) {
      return { rows: [currentReservation], rowCount: 1 };
    }
    if (sql.includes("FROM stock WHERE")) {
      return { rows: [STOCK_ROW], rowCount: 1 };
    }
    if (sql.includes("FROM stock_movements")) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith("INSERT INTO stock_movements") || sql.startsWith("INSERT INTO outbox")) {
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  });
}

describe("ReservationsController auth + roles (HTTP)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    // Background services (relay/sweeper/consumer) start only when
    // DATABASE_URL is set; keep it unset so this boot stays in-memory.
    delete process.env.DATABASE_URL;
    const query = makePoolQuery();
    const client = { query, release: vi.fn() };
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [InventoryModule],
    })
      .overrideProvider(PG_POOL)
      .useValue({ query, connect: async () => client } as unknown as Pool)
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

  beforeEach(() => {
    currentReservation = {
      id: RES,
      tenant_id: T1,
      item_id: ITEM,
      warehouse_id: WH,
      order_id: ORDER,
      order_line_id: LINE,
      qty: 10,
      consumed_qty: 0,
      status: "active",
      expires_at: new Date(Date.now() + 3600_000),
      correlation_id: "corr-1",
      created_at: new Date("2026-12-04T09:00:00.000Z"),
    };
  });

  const reserveBody = {
    orderId: ORDER,
    lineId: LINE,
    itemId: ITEM,
    warehouseId: WH,
    qty: 5,
  };

  it("rejects requests without a token (401) and non-members (403 NOT_MEMBER)", async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/reservations`)
      .send(reserveBody)
      .expect(401);
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/reservations`)
      .set("Authorization", "Bearer nonmember-token")
      .send(reserveBody)
      .expect(403)
      .expect((res) => expect(res.body.code).toBe("NOT_MEMBER"));
    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/stock`)
      .set("Authorization", "Bearer bad-token")
      .expect(401);
  });

  it("lets sales and warehouse reserve; executive gets 403 ROLE_FORBIDDEN", async () => {
    for (const token of ["sales-token", "warehouse-token"]) {
      await request(app.getHttpServer())
        .post(`/api/v1/tenants/${T1}/reservations`)
        .set("Authorization", `Bearer ${token}`)
        .send(reserveBody)
        .expect(201)
        .expect((res) => {
          expect(res.body.status).toBe("active");
          expect(res.body.qty).toBe(10);
        });
    }
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/reservations`)
      .set("Authorization", "Bearer exec-token")
      .send(reserveBody)
      .expect(403)
      .expect((res) => expect(res.body.code).toBe("ROLE_FORBIDDEN"));
  });

  it("lets any member read stock and movements", async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/stock?itemId=${ITEM}`)
      .set("Authorization", "Bearer exec-token")
      .expect(200)
      .expect((res) => {
        expect(res.body).toHaveLength(1);
        expect(res.body[0].available).toBe(10);
      });
    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/stock-movements`)
      .set("Authorization", "Bearer sales-token")
      .expect(200);
  });

  it("consume: warehouse may ship, over-consume is 409", async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/reservations/${RES}/consume`)
      .set("Authorization", "Bearer warehouse-token")
      .send({ qty: 4 })
      .expect(200)
      .expect((res) => expect(res.body.consumedQty).toBe(4));
    currentReservation = { ...currentReservation, consumed_qty: 8 };
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/reservations/${RES}/consume`)
      .set("Authorization", "Bearer warehouse-token")
      .send({ qty: 5 })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe("INSUFFICIENT_STOCK"));
  });

  it("release: sales may release, executive may not", async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/reservations/${RES}/release`)
      .set("Authorization", "Bearer sales-token")
      .expect(200)
      .expect((res) => expect(res.body.status).toBe("released"));
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/reservations/${RES}/release`)
      .set("Authorization", "Bearer exec-token")
      .expect(403)
      .expect((res) => expect(res.body.code).toBe("ROLE_FORBIDDEN"));
  });

  it("get reservation returns the reservation (404 path is covered in the service spec)", async () => {
    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/reservations/${RES}`)
      .set("Authorization", "Bearer sales-token")
      .expect(200)
      .expect((res) => {
        expect(res.body.id).toBe(RES);
        expect(res.body.status).toBe("active");
      });
  });
});
