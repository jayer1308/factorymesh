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
const WO = "00000000-0000-4000-8000-000000000901";
const LOT = "00000000-0000-4000-8000-000000000801";
const ALLOC = "00000000-0000-4000-8000-000000000902";

const STOCK_ROW = {
  tenant_id: T1,
  item_id: ITEM,
  warehouse_id: WH,
  on_hand: 10,
  reserved: 0,
  qc_hold: 0,
};

/** Current QC-hold receipt, if one has been recorded through the stub. */
let currentQcHold: Record<string, unknown> | null = null;

function qcHoldRow(): Record<string, unknown> {
  return {
    id: "00000000-0000-4000-8000-000000000701",
    tenant_id: T1,
    receipt_line_id: LINE,
    item_id: ITEM,
    warehouse_id: WH,
    qty_received: 10,
    qty_released: 0,
    qty_returned: 0,
    qty_scrapped: 0,
    status: "held",
    created_at: new Date("2026-12-07T09:00:00.000Z"),
    updated_at: new Date("2026-12-07T09:00:00.000Z"),
  };
}

function lotRow(overrides: Record<string, unknown> = {}) {
  return {
    id: LOT,
    tenant_id: T1,
    item_id: ITEM,
    warehouse_id: WH,
    lot_code: "LOT-00000000",
    source_type: "receipt",
    source_id: LINE,
    qty_on_hand: 10,
    qty_allocated: 0,
    qty_qc_hold: 0,
    created_at: new Date("2026-12-07T09:00:00.000Z"),
    updated_at: new Date("2026-12-07T09:00:00.000Z"),
    ...overrides,
  };
}

let currentAllocation: Record<string, unknown> = {
  id: ALLOC,
  tenant_id: T1,
  work_order_id: WO,
  lot_id: LOT,
  item_id: ITEM,
  warehouse_id: WH,
  qty_allocated: 5,
  qty_consumed: 0,
  qty_returned: 0,
  qty_scrapped: 0,
  idempotency_key: "alloc-1",
  lot_code: "LOT-00000000",
  created_at: new Date("2026-12-09T09:00:00.000Z"),
  updated_at: new Date("2026-12-09T09:00:00.000Z"),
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
  if (token === "production-token") {
    return { userId: "u-production", tenantId, role: "production" };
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
    if (sql.includes("FROM qc_hold_receipts")) {
      return { rows: currentQcHold ? [currentQcHold] : [], rowCount: currentQcHold ? 1 : 0 };
    }
    if (sql.startsWith("INSERT INTO stock (")) {
      if (sql.includes("on_hand = stock.on_hand")) {
        return { rows: [{ ...STOCK_ROW, on_hand: params?.[3] }], rowCount: 1 };
      }
      return { rows: [{ ...STOCK_ROW, qc_hold: 10 }], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO qc_hold_receipts")) {
      currentQcHold = qcHoldRow();
      return { rows: [currentQcHold], rowCount: 1 };
    }
    if (sql.includes("UPDATE stock SET qc_hold")) {
      return { rows: [STOCK_ROW], rowCount: 1 };
    }
    if (sql.includes("UPDATE qc_hold_receipts SET qty_released")) {
      currentQcHold = { ...currentQcHold, qty_released: params?.[1], status: params?.[2] };
      return { rows: [currentQcHold], rowCount: 1 };
    }
    if (sql.includes("UPDATE qc_hold_receipts SET qty_returned")) {
      currentQcHold = { ...currentQcHold, qty_returned: params?.[1], status: params?.[2] };
      return { rows: [currentQcHold], rowCount: 1 };
    }
    if (sql.includes("UPDATE qc_hold_receipts SET qty_scrapped")) {
      currentQcHold = { ...currentQcHold, qty_scrapped: params?.[1], status: params?.[2] };
      return { rows: [currentQcHold], rowCount: 1 };
    }
    if (sql.includes("FROM stock_lot_allocations")) {
      if (sql.includes("a.idempotency_key = $2")) return { rows: [], rowCount: 0 };
      return { rows: [currentAllocation], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO stock_lot_allocations")) {
      currentAllocation = {
        ...currentAllocation,
        work_order_id: params?.[1],
        lot_id: params?.[2],
        qty_allocated: params?.[5],
        qty_consumed: 0,
        qty_returned: 0,
        qty_scrapped: 0,
        idempotency_key: params?.[6],
      };
      return { rows: [currentAllocation], rowCount: 1 };
    }
    if (sql.startsWith("UPDATE stock_lot_allocations")) {
      const column = /SET (qty_\w+) =/.exec(sql)?.[1] as string;
      currentAllocation = {
        ...currentAllocation,
        [column]: (currentAllocation[column] as number) + (params?.[1] as number),
      };
      return { rows: [currentAllocation], rowCount: 1 };
    }
    if (sql.includes("FROM stock_lot_settlements")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("INSERT INTO stock_lot_settlements")) return { rows: [], rowCount: 1 };
    if (sql.includes("FROM production_outputs")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("INSERT INTO production_outputs")) return { rows: [], rowCount: 1 };
    if (sql.includes("UPDATE stock SET on_hand = on_hand -")) {
      return { rows: [STOCK_ROW], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO stock_lots")) {
      return {
        rows: [
          lotRow({
            lot_code: params?.[3],
            source_type: sql.includes("'receipt'") ? "receipt" : "work_order",
            source_id: params?.[4],
            qty_on_hand: sql.includes("'receipt'") ? 0 : params?.[5],
            qty_qc_hold: sql.includes("'receipt'") ? params?.[5] : 0,
          }),
        ],
        rowCount: 1,
      };
    }
    if (sql.startsWith("UPDATE stock_lots")) {
      return { rows: [lotRow()], rowCount: 1 };
    }
    if (sql.includes("FROM stock_lots")) {
      if (sql.includes("lot_code = $2")) return { rows: [], rowCount: 0 };
      return { rows: [lotRow()], rowCount: 1 };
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
    currentQcHold = null;
    currentAllocation = { ...currentAllocation, qty_consumed: 0, qty_returned: 0, qty_scrapped: 0 };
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

  it("qc-hold: warehouse may record a receipt into hold; replay is idempotent; executive may not", async () => {
    const body = { receiptLineId: LINE, itemId: ITEM, warehouseId: WH, qty: 10 };
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/stock/qc-hold`)
      .set("Authorization", "Bearer warehouse-token")
      .send(body)
      .expect(201)
      .expect((res) => {
        expect(res.body.status).toBe("held");
        expect(res.body.qtyReceived).toBe(10);
        expect(res.body.receiptLineId).toBe(LINE);
      });
    // Replay of the same receipt line: same receipt, no double-count.
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/stock/qc-hold`)
      .set("Authorization", "Bearer warehouse-token")
      .send(body)
      .expect(201)
      .expect((res) => {
        expect(res.body.qtyReceived).toBe(10);
        expect(res.body.status).toBe("held");
      });
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/stock/qc-hold`)
      .set("Authorization", "Bearer exec-token")
      .send(body)
      .expect(403)
      .expect((res) => expect(res.body.code).toBe("ROLE_FORBIDDEN"));
  });

  it("qc-release moves hold to usable stock; qc-dispose returns stock out of hold", async () => {
    const holdBody = { receiptLineId: LINE, itemId: ITEM, warehouseId: WH, qty: 10 };
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/stock/qc-hold`)
      .set("Authorization", "Bearer warehouse-token")
      .send(holdBody)
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/stock/qc-release`)
      .set("Authorization", "Bearer warehouse-token")
      .send({ receiptLineId: LINE, qty: 6 })
      .expect(200)
      .expect((res) => {
        expect(res.body.qtyReleased).toBe(6);
        expect(res.body.status).toBe("partial");
      });
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/stock/qc-dispose`)
      .set("Authorization", "Bearer warehouse-token")
      .send({ receiptLineId: LINE, qty: 4, disposition: "return" })
      .expect(200)
      .expect((res) => {
        expect(res.body.qtyReturned).toBe(4);
        expect(res.body.status).toBe("closed");
      });
    // The hold is closed: releasing more is 409, nothing re-enters stock.
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/stock/qc-release`)
      .set("Authorization", "Bearer warehouse-token")
      .send({ receiptLineId: LINE, qty: 1 })
      .expect(409)
      .expect((res) => expect(res.body.code).toBe("QC_HOLD_INSUFFICIENT"));
    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/stock/qc-hold`)
      .set("Authorization", "Bearer exec-token")
      .expect(200)
      .expect((res) => {
        expect(res.body).toHaveLength(1);
        expect(res.body[0].status).toBe("closed");
      });
  });

  it("lots: production may allocate/settle/output; sales may not allocate; any member lists lots", async () => {
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/stock/lots/allocate`)
      .set("Authorization", "Bearer production-token")
      .send({
        workOrderId: WO,
        idempotencyKey: "alloc-1",
        lines: [{ itemId: ITEM, warehouseId: WH, qty: 5 }],
      })
      .expect(201)
      .expect((res) => {
        expect(res.body.allocations).toHaveLength(1);
        expect(res.body.allocations[0].lotCode).toBe("LOT-00000000");
        expect(res.body.allocations[0].qtyAllocated).toBe(5);
      });
    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/stock/lots/allocate`)
      .set("Authorization", "Bearer sales-token")
      .send({
        workOrderId: WO,
        idempotencyKey: "alloc-2",
        lines: [{ itemId: ITEM, warehouseId: WH, qty: 1 }],
      })
      .expect(403)
      .expect((res) => expect(res.body.code).toBe("ROLE_FORBIDDEN"));

    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/stock/lots/settle`)
      .set("Authorization", "Bearer warehouse-token")
      .send({
        workOrderId: WO,
        idempotencyKey: "settle-1",
        lines: [{ allocationId: ALLOC, kind: "consume", qty: 5 }],
      })
      .expect(200)
      .expect((res) => {
        expect(res.body.allocations[0].qtyConsumed).toBe(5);
      });

    await request(app.getHttpServer())
      .post(`/api/v1/tenants/${T1}/stock/production-output`)
      .set("Authorization", "Bearer production-token")
      .send({ workOrderId: WO, itemId: ITEM, warehouseId: WH, qty: 40, idempotencyKey: "out-1" })
      .expect(201)
      .expect((res) => {
        expect(res.body.lot.lotCode).toBe(`FG-${WO.slice(0, 8).toUpperCase()}`);
        expect(res.body.lot.qtyOnHand).toBe(40);
        expect(res.body.stock.onHand).toBe(40);
      });

    await request(app.getHttpServer())
      .get(`/api/v1/tenants/${T1}/stock/lots?itemId=${ITEM}`)
      .set("Authorization", "Bearer exec-token")
      .expect(200)
      .expect((res) => {
        expect(res.body).toHaveLength(1);
        expect(res.body[0].lotCode).toBe("LOT-00000000");
      });
  });
});
