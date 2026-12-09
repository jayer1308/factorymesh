import { HttpException } from "@nestjs/common";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import type {
  AllocateStockLots,
  ProductionOutput,
  SalesOrder,
  SettleStockLots,
} from "@factorymesh/contracts";
import type { ProductionClient } from "./production-client";
import { ProductionService, type ProductionActor } from "./production.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const ITEM = "00000000-0000-4000-8000-000000000101";
const ITEM2 = "00000000-0000-4000-8000-000000000102";
const COMP = "00000000-0000-4000-8000-000000000201";
const WH = "00000000-0000-4000-8000-000000000301";
const BOM = "00000000-0000-4000-8000-000000000401";
const BOMV1 = "00000000-0000-4000-8000-000000000402";
const BOMV2 = "00000000-0000-4000-8000-000000000403";
const ORDER = "00000000-0000-4000-8000-000000000501";
const LINE = "00000000-0000-4000-8000-000000000502";
const LINE2 = "00000000-0000-4000-8000-000000000503";
const LOT_A = "00000000-0000-4000-8000-000000000601";
const LOT_B = "00000000-0000-4000-8000-000000000602";
const ACTOR: ProductionActor = { userId: "user-prod-1", role: "production" };
const TS = "2026-12-09T06:00:00.000Z";

type Row = Record<string, unknown>;

/** In-memory store answering the exact SQL shapes the service issues. */
function fakePool() {
  const tables: Record<string, Row[]> = {
    machines: [],
    work_orders: [],
    work_order_materials: [],
    work_order_allocations: [],
    material_events: [],
    produce_events: [],
    serials: [],
    serial_consumed_lots: [],
    production_audit_log: [],
    outbox: [],
    counters: [],
    boms: [],
    bom_versions: [],
    bom_lines: [],
  };
  let seq = 0;
  const uniqueKeys: Record<string, string[][]> = {
    machines: [["tenant_id", "code"]],
    work_orders: [["tenant_id", "code"]],
    serials: [["tenant_id", "serial"]],
    work_order_allocations: [["inventory_allocation_id"]],
    material_events: [["work_order_id", "idempotency_key", "allocation_id", "kind"]],
    produce_events: [["work_order_id", "idempotency_key"]],
  };

  const query = async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(normalized)) return { rows: [], rowCount: 0 };

    const counter = normalized.match(/^INSERT INTO counters/);
    if (counter) {
      const existing = tables["counters"]?.find(
        (r) => r["tenant_id"] === params[0] && r["name"] === params[1],
      );
      if (existing) {
        existing["value"] = Number(existing["value"]) + 1;
        return { rows: [{ value: existing["value"] }], rowCount: 1 };
      }
      tables["counters"]?.push({ tenant_id: params[0], name: params[1], value: 1 });
      return { rows: [{ value: 1 }], rowCount: 1 };
    }

    const insert = normalized.match(/^INSERT INTO (\w+) \(([^)]+)\) VALUES/);
    if (insert) {
      const table = insert[1] as string;
      const columns = (insert[2] as string).split(",").map((c) => c.trim());
      const row: Row = {};
      columns.forEach((col, i) => {
        // pg returns jsonb as a parsed object; mirror that for details.
        row[col] =
          col === "details" && typeof params[i] === "string"
            ? (JSON.parse(params[i] as string) as unknown)
            : (params[i] ?? null);
      });
      if (row["id"] === undefined) row["id"] = `row-${++seq}`;
      if (table === "production_audit_log" && row["occurred_at"] === undefined) {
        row["occurred_at"] = TS;
      }
      const doNothing = normalized.includes("ON CONFLICT") && normalized.includes("DO NOTHING");
      for (const key of uniqueKeys[table] ?? []) {
        const clash = tables[table]?.some((r) => key.every((col) => r[col] === row[col]));
        if (clash) {
          if (doNothing) return { rows: [], rowCount: 0 };
          const err = new Error("duplicate key") as Error & { code: string };
          err.code = "23505";
          throw err;
        }
      }
      tables[table]?.push(row);
      return { rows: [row], rowCount: 1 };
    }

    const update = normalized.match(/^UPDATE (\w+) SET (.+) WHERE tenant_id = \$1 AND id = \$2/);
    if (update) {
      const table = update[1] as string;
      const row = tables[table]?.find((r) => r["tenant_id"] === params[0] && r["id"] === params[1]);
      if (row) {
        for (const assignment of (update[2] as string).split(", ")) {
          const m = assignment.match(/^(\w+) = \$(\d+)$/);
          if (m) row[m[1] as string] = params[Number(m[2]) - 1] ?? null;
        }
      }
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }

    if (normalized.startsWith("SELECT v.* FROM bom_versions")) {
      const bomIds = new Set(
        tables["boms"]?.filter((b) => b["tenant_id"] === params[0]).map((b) => b["id"]),
      );
      const rows = (tables["bom_versions"] ?? []).filter((v) => bomIds.has(v["bom_id"]));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT l.* FROM bom_lines")) {
      const bomIds = new Set(
        tables["boms"]?.filter((b) => b["tenant_id"] === params[0]).map((b) => b["id"]),
      );
      const versionIds = new Set(
        tables["bom_versions"]?.filter((v) => bomIds.has(v["bom_id"])).map((v) => v["id"]),
      );
      const rows = (tables["bom_lines"] ?? []).filter((l) => versionIds.has(l["bom_version_id"]));
      return { rows, rowCount: rows.length };
    }

    const select = normalized.match(/^SELECT \* FROM (\w+) WHERE tenant_id = \$1/);
    if (select) {
      const table = select[1] as string;
      let rows = (tables[table] ?? []).filter((r) => r["tenant_id"] === params[0]);
      if (table === "production_audit_log") {
        rows = [...rows].reverse().slice(0, Number(params[1] ?? 100));
      }
      return { rows, rowCount: rows.length };
    }
    throw new Error(`fakePool: unhandled SQL: ${normalized}`);
  };

  const pool = {
    query,
    connect: async () => ({ query, release: () => undefined }),
  } as unknown as Pool;
  return { pool, tables };
}

function seedBom(
  tables: Record<string, Row[]>,
  versions: { id: string; version: number; qtyPerUnit: number }[],
) {
  tables["boms"]?.push({ id: BOM, tenant_id: T1, item_id: ITEM, created_at: TS });
  for (const v of versions) {
    tables["bom_versions"]?.push({ id: v.id, bom_id: BOM, version: v.version, created_at: TS });
    tables["bom_lines"]?.push({
      id: `line-${v.version}`,
      bom_version_id: v.id,
      component_item_id: COMP,
      qty: v.qtyPerUnit,
      uom: "pcs",
    });
  }
}

function fakeClient(orders: SalesOrder[] = []) {
  const calls = {
    allocate: [] as AllocateStockLots[],
    settle: [] as SettleStockLots[],
    output: [] as ProductionOutput[],
  };
  let seq = 0;
  const lotCodes = new Map([
    [LOT_A, "LOT-A"],
    [LOT_B, "LOT-B"],
  ]);
  const client: ProductionClient = {
    async listOrders() {
      return orders;
    },
    async listStock() {
      return [];
    },
    async allocateLots(_tenantId, body) {
      calls.allocate.push(body);
      return {
        allocations: body.lines.map((line) => {
          const lotId = line.lotId ?? LOT_A;
          return {
            id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
            lotId,
            lotCode: lotCodes.get(lotId) ?? "LOT-X",
            itemId: line.itemId,
            warehouseId: line.warehouseId,
            qtyAllocated: line.qty,
            qtyConsumed: 0,
            qtyReturned: 0,
            qtyScrapped: 0,
          };
        }),
      };
    },
    async settleLots(_tenantId, body) {
      calls.settle.push(body);
    },
    async productionOutput(_tenantId, body) {
      calls.output.push(body);
      return {
        lot: {
          id: LOT_B,
          tenantId: T1,
          itemId: body.itemId,
          warehouseId: body.warehouseId,
          lotCode: "FG-1",
          sourceType: "production",
          sourceId: body.workOrderId,
          qtyOnHand: body.qty,
          qtyAllocated: 0,
          qtyQcHold: 0,
          createdAt: TS,
          updatedAt: TS,
        },
        stock: {
          tenantId: T1,
          itemId: body.itemId,
          warehouseId: body.warehouseId,
          onHand: body.qty,
          reserved: 0,
          qcHold: 0,
          available: body.qty,
        },
      };
    },
  };
  return { client, calls };
}

function setup(orders: SalesOrder[] = []) {
  const { pool, tables } = fakePool();
  const { client, calls } = fakeClient(orders);
  const service = new ProductionService(pool, client);
  return { service, tables, calls };
}

async function expectConflict(promise: Promise<unknown>, code: string) {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(HttpException);
    const httpErr = err as HttpException;
    expect(httpErr.getStatus()).toBe(409);
    expect((httpErr.getResponse() as { code: string }).code).toBe(code);
    return;
  }
  throw new Error(`expected 409 ${code}`);
}

describe("ProductionService (M4)", () => {
  it("plans net of shipped/cancelled/reserved/existing WOs, splits, pins latest BOM, skips no-BOM", async () => {
    const order: SalesOrder = {
      id: ORDER,
      tenantId: T1,
      code: "SO-1",
      status: "confirmed",
      currency: "VND",
      totalAmount: 0,
      currentRevision: 1,
      shortage: false,
      createdAt: TS,
      updatedAt: TS,
      lines: [
        {
          id: LINE,
          orderId: ORDER,
          itemId: ITEM,
          qtyOrdered: 100,
          qtyReserved: 25,
          qtyShipped: 10,
          qtyReturned: 0,
          qtyCancelled: 5,
          unitPrice: 1,
          lineTotal: 100,
        },
        {
          id: LINE2,
          orderId: ORDER,
          itemId: ITEM2,
          qtyOrdered: 7,
          qtyReserved: 0,
          qtyShipped: 0,
          qtyReturned: 0,
          qtyCancelled: 0,
          unitPrice: 1,
          lineTotal: 7,
        },
      ],
    };
    const draft: SalesOrder = {
      ...order,
      id: LINE,
      status: "draft",
      lines: [order.lines[0] as SalesOrder["lines"][0]],
    };
    const { service, tables } = setup([order, draft]);
    seedBom(tables, [
      { id: BOMV1, version: 1, qtyPerUnit: 1 },
      { id: BOMV2, version: 2, qtyPerUnit: 2 },
    ]);
    // Existing coverage: 20 of the 60 uncovered already planned.
    await service.createWorkOrder(
      T1,
      {
        itemId: ITEM,
        qtyPlanned: 20,
        warehouseId: WH,
        sourceOrderId: ORDER,
        sourceOrderLineId: LINE,
      },
      ACTOR,
    );
    const plan = await service.planProduction(
      T1,
      { warehouseId: WH, maxWorkOrderQty: 15 },
      ACTOR,
      "token",
    );
    expect(plan.created.map((w) => w.qtyPlanned)).toEqual([15, 15, 10]);
    expect(plan.created.map((w) => w.code)).toEqual(["WO-000002", "WO-000003", "WO-000004"]);
    expect(plan.created[0]?.bomVersion).toBe(2);
    expect(plan.created[0]?.bomVersionId).toBe(BOMV2);
    expect(plan.created[0]?.materials[0]?.qtyRequired).toBe(30);
    expect(plan.created[0]?.sourceOrderLineId).toBe(LINE);
    expect(plan.skipped).toEqual([
      { orderId: ORDER, orderLineId: LINE2, itemId: ITEM2, qty: 7, reason: "no_bom" },
    ]);
    const again = await service.planProduction(T1, { warehouseId: WH }, ACTOR, "token");
    expect(again.created).toEqual([]);
  });

  it("skips work order codes inserted out of band ahead of the counter (seeded WO-000001)", async () => {
    const { service, tables } = setup();
    seedBom(tables, [{ id: BOMV1, version: 1, qtyPerUnit: 1 }]);
    // The demo seed writes WO-000001 directly, with no counters row:
    // the first service-allocated code must skip it, not 500 on
    // UNIQUE (tenant_id, code) (CI integration failure, GOAL-007).
    tables["work_orders"]?.push({
      id: "seeded-wo",
      tenant_id: T1,
      code: "WO-000001",
      item_id: ITEM,
      warehouse_id: WH,
      bom_id: BOM,
      bom_version_id: BOMV1,
      bom_version: 1,
      qty_planned: 5,
      qty_produced: 0,
      qty_cancelled: 0,
      status: "planned",
      machine_id: null,
      scheduled_start: null,
      scheduled_end: null,
      source_order_id: null,
      source_order_line_id: null,
      pause_reason: null,
      cancel_reason: null,
      started_at: null,
      completed_at: null,
      created_at: TS,
      updated_at: TS,
    });
    const first = await service.createWorkOrder(
      T1,
      { itemId: ITEM, qtyPlanned: 3, warehouseId: WH },
      ACTOR,
    );
    expect(first.code).toBe("WO-000002");
    const second = await service.createWorkOrder(
      T1,
      { itemId: ITEM, qtyPlanned: 2, warehouseId: WH },
      ACTOR,
    );
    expect(second.code).toBe("WO-000003");
  });

  it("flags schedule overlap across midnight, busy and failed machines", async () => {
    const { service, tables } = setup();
    seedBom(tables, [{ id: BOMV1, version: 1, qtyPerUnit: 1 }]);
    const m1 = await service.createMachine(T1, { code: "M-1", name: "Line 1" }, ACTOR);
    await expectConflict(
      service.createMachine(T1, { code: "M-1", name: "dup" }, ACTOR),
      "MACHINE_CODE_EXISTS",
    );
    const a = await service.createWorkOrder(
      T1,
      { itemId: ITEM, qtyPlanned: 5, warehouseId: WH },
      ACTOR,
    );
    const b = await service.createWorkOrder(
      T1,
      { itemId: ITEM, qtyPlanned: 5, warehouseId: WH },
      ACTOR,
    );
    await service.scheduleWorkOrder(
      T1,
      a.id,
      {
        machineId: m1.id,
        scheduledStart: "2026-12-09T23:00:00.000Z",
        scheduledEnd: "2026-12-10T01:00:00.000Z",
      },
      ACTOR,
    );
    await expectConflict(
      service.scheduleWorkOrder(
        T1,
        b.id,
        {
          machineId: m1.id,
          scheduledStart: "2026-12-10T00:30:00.000Z",
          scheduledEnd: "2026-12-10T02:00:00.000Z",
        },
        ACTOR,
      ),
      "SCHEDULE_OVERLAP",
    );
    const ok = await service.scheduleWorkOrder(
      T1,
      b.id,
      {
        machineId: m1.id,
        scheduledStart: "2026-12-10T01:00:00.000Z",
        scheduledEnd: "2026-12-10T03:00:00.000Z",
      },
      ACTOR,
    );
    expect(ok.status).toBe("scheduled");
    await service.startWorkOrder(T1, a.id, {}, ACTOR);
    expect((await service.getMachine(T1, m1.id)).currentWorkOrderId).toBe(a.id);
    await expectConflict(service.startWorkOrder(T1, b.id, {}, ACTOR), "MACHINE_BUSY");
    await service.machineFailure(T1, m1.id, { reason: "motor burnt" }, ACTOR);
    const paused = await service.getWorkOrder(T1, a.id);
    expect(paused.status).toBe("paused");
    expect(paused.pauseReason).toBe("motor burnt");
    await expectConflict(service.startWorkOrder(T1, a.id, {}, ACTOR), "MACHINE_FAILED");
    await service.repairMachine(T1, m1.id, ACTOR);
    expect((await service.startWorkOrder(T1, a.id, {}, ACTOR)).status).toBe("running");
  });

  it("failure -> pause -> move -> finish keeps totals and serials exact; produce replay is idempotent", async () => {
    const { service, tables, calls } = setup();
    seedBom(tables, [{ id: BOMV1, version: 1, qtyPerUnit: 1 }]);
    const m1 = await service.createMachine(T1, { code: "M-1", name: "Line 1" }, ACTOR);
    const m2 = await service.createMachine(T1, { code: "M-2", name: "Line 2" }, ACTOR);
    const wo = await service.createWorkOrder(
      T1,
      { itemId: ITEM, qtyPlanned: 10, warehouseId: WH },
      ACTOR,
    );
    const allocated = await service.allocateMaterials(
      T1,
      wo.id,
      { idempotencyKey: "alloc-1" },
      ACTOR,
      "token",
    );
    expect(allocated.allocations[0]?.qtyAllocated).toBe(10);
    const replay = await service.allocateMaterials(
      T1,
      wo.id,
      { idempotencyKey: "alloc-1" },
      ACTOR,
      "token",
    );
    expect(replay.allocations).toHaveLength(1);
    expect(calls.allocate).toHaveLength(1);
    const allocId = allocated.allocations[0]?.id as string;
    await service.materialEvents(
      T1,
      wo.id,
      {
        idempotencyKey: "ev-1",
        lines: [{ allocationId: allocId, kind: "consume", qty: 10 }],
      },
      ACTOR,
      "token",
    );
    const evReplay = await service.materialEvents(
      T1,
      wo.id,
      {
        idempotencyKey: "ev-1",
        lines: [{ allocationId: allocId, kind: "consume", qty: 10 }],
      },
      ACTOR,
      "token",
    );
    expect(evReplay.allocations[0]?.qtyConsumed).toBe(10);
    expect(calls.settle).toHaveLength(1);

    await service.startWorkOrder(T1, wo.id, { machineId: m1.id }, ACTOR);
    const first = await service.produce(
      T1,
      wo.id,
      { qty: 4, idempotencyKey: "p-1" },
      ACTOR,
      "token",
    );
    expect(first.serials.map((s) => s.serial)).toEqual([
      "WO-000001-000001",
      "WO-000001-000002",
      "WO-000001-000003",
      "WO-000001-000004",
    ]);
    const firstReplay = await service.produce(
      T1,
      wo.id,
      { qty: 4, idempotencyKey: "p-1" },
      ACTOR,
      "token",
    );
    expect(firstReplay.serials.map((s) => s.id)).toEqual(first.serials.map((s) => s.id));
    expect(firstReplay.workOrder.qtyProduced).toBe(4);
    expect(calls.output).toHaveLength(1);

    await service.machineFailure(T1, m1.id, { reason: "belt snapped" }, ACTOR);
    const moved = await service.moveWorkOrder(
      T1,
      wo.id,
      { machineId: m2.id, reason: "belt snapped" },
      ACTOR,
    );
    expect(moved.status).toBe("scheduled");
    expect(moved.qtyProduced).toBe(4);
    await service.startWorkOrder(T1, wo.id, {}, ACTOR);
    const second = await service.produce(
      T1,
      wo.id,
      { qty: 6, idempotencyKey: "p-2" },
      ACTOR,
      "token",
    );
    expect(second.workOrder.qtyProduced).toBe(10);
    expect(second.serials[0]?.serial).toBe("WO-000001-000005");
    const completed = await service.completeWorkOrder(T1, wo.id, ACTOR);
    expect(completed.status).toBe("completed");
    const audit = await service.listAudit(T1);
    expect(audit.map((a) => a.action)).toContain("production.machine.failed");
    expect(audit.map((a) => a.action)).toContain("production.work_order.moved");
    expect(tables["outbox"]?.length).toBe(audit.length);
    // int3: audit() stores its extra payload in details, listAudit returns it.
    const failed = audit.find((a) => a.action === "production.machine.failed");
    expect(failed?.details).toMatchObject({ pausedWorkOrderId: wo.id });
    for (const entry of audit) {
      expect(entry.details).not.toBeUndefined();
    }
  });

  it("produce requires consumption and assigns lots to serials FIFO, lookup both ways", async () => {
    const { service, tables } = setup();
    seedBom(tables, [{ id: BOMV1, version: 1, qtyPerUnit: 1 }]);
    const m1 = await service.createMachine(T1, { code: "M-1", name: "Line 1" }, ACTOR);
    const wo = await service.createWorkOrder(
      T1,
      { itemId: ITEM, qtyPlanned: 5, warehouseId: WH },
      ACTOR,
    );
    const allocated = await service.allocateMaterials(
      T1,
      wo.id,
      {
        idempotencyKey: "alloc-1",
        lines: [
          { itemId: COMP, lotId: LOT_A, qty: 3 },
          { itemId: COMP, lotId: LOT_B, qty: 2 },
        ],
      },
      ACTOR,
      "token",
    );
    await service.startWorkOrder(T1, wo.id, { machineId: m1.id }, ACTOR);
    await expectConflict(
      service.produce(T1, wo.id, { qty: 1, idempotencyKey: "p-0" }, ACTOR, "token"),
      "CONSUMPTION_REQUIRED",
    );
    await service.materialEvents(
      T1,
      wo.id,
      {
        idempotencyKey: "ev-1",
        lines: allocated.allocations.map((a) => ({
          allocationId: a.id,
          kind: "consume" as const,
          qty: a.qtyAllocated,
        })),
      },
      ACTOR,
      "token",
    );
    const produced = await service.produce(
      T1,
      wo.id,
      { qty: 5, idempotencyKey: "p-1" },
      ACTOR,
      "token",
    );
    expect(produced.serials.map((s) => s.consumedLots[0]?.lotCode)).toEqual([
      "LOT-A",
      "LOT-A",
      "LOT-A",
      "LOT-B",
      "LOT-B",
    ]);
    const serial = await service.getSerial(T1, "WO-000001-000004");
    expect(serial.workOrderCode).toBe("WO-000001");
    expect(serial.consumedLots).toEqual([{ itemId: COMP, lotId: LOT_B, lotCode: "LOT-B", qty: 1 }]);
    const lotSerials = await service.listLotSerials(T1, LOT_A);
    expect(lotSerials.map((s) => s.serial)).toEqual([
      "WO-000001-000001",
      "WO-000001-000002",
      "WO-000001-000003",
    ]);
    await expectConflict(
      service.produce(T1, wo.id, { qty: 1, idempotencyKey: "p-2" }, ACTOR, "token"),
      "PRODUCE_EXCEEDS_PLANNED",
    );
  });

  it("refuses non-reconciling completion; scrap/return settle it", async () => {
    const { service, tables } = setup();
    seedBom(tables, [{ id: BOMV1, version: 1, qtyPerUnit: 1 }]);
    const m1 = await service.createMachine(T1, { code: "M-1", name: "Line 1" }, ACTOR);
    const wo = await service.createWorkOrder(
      T1,
      { itemId: ITEM, qtyPlanned: 2, warehouseId: WH },
      ACTOR,
    );
    const allocated = await service.allocateMaterials(
      T1,
      wo.id,
      {
        idempotencyKey: "alloc-1",
        lines: [{ itemId: COMP, qty: 4 }],
      },
      ACTOR,
      "token",
    );
    const allocId = allocated.allocations[0]?.id as string;
    await service.materialEvents(
      T1,
      wo.id,
      {
        idempotencyKey: "ev-1",
        lines: [
          { allocationId: allocId, kind: "consume", qty: 2 },
          { allocationId: allocId, kind: "scrap", qty: 1, reason: "cracked" },
        ],
      },
      ACTOR,
      "token",
    );
    await service.startWorkOrder(T1, wo.id, { machineId: m1.id }, ACTOR);
    await service.produce(T1, wo.id, { qty: 2, idempotencyKey: "p-1" }, ACTOR, "token");
    await expectConflict(service.completeWorkOrder(T1, wo.id, ACTOR), "RECONCILIATION_FAILED");
    await service.materialEvents(
      T1,
      wo.id,
      {
        idempotencyKey: "ev-2",
        lines: [{ allocationId: allocId, kind: "return", qty: 1 }],
      },
      ACTOR,
      "token",
    );
    expect((await service.completeWorkOrder(T1, wo.id, ACTOR)).status).toBe("completed");
    // Scrap without reason is a validation error, over-settling a conflict.
    const wo2 = await service.createWorkOrder(
      T1,
      { itemId: ITEM, qtyPlanned: 1, warehouseId: WH },
      ACTOR,
    );
    const alloc2 = await service.allocateMaterials(
      T1,
      wo2.id,
      { idempotencyKey: "alloc-2" },
      ACTOR,
      "token",
    );
    await expect(
      service.materialEvents(
        T1,
        wo2.id,
        {
          idempotencyKey: "ev-3",
          lines: [{ allocationId: alloc2.allocations[0]?.id, kind: "scrap", qty: 1 }],
        },
        ACTOR,
        "token",
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expectConflict(
      service.materialEvents(
        T1,
        wo2.id,
        {
          idempotencyKey: "ev-4",
          lines: [{ allocationId: alloc2.allocations[0]?.id as string, kind: "consume", qty: 2 }],
        },
        ACTOR,
        "token",
      ),
      "MATERIAL_EVENT_EXCEEDS_ALLOCATED",
    );
  });

  it("cancelling a running work order keeps produced serials and returns the remainder", async () => {
    const { service, tables, calls } = setup();
    seedBom(tables, [{ id: BOMV1, version: 1, qtyPerUnit: 1 }]);
    const m1 = await service.createMachine(T1, { code: "M-1", name: "Line 1" }, ACTOR);
    const wo = await service.createWorkOrder(
      T1,
      { itemId: ITEM, qtyPlanned: 10, warehouseId: WH },
      ACTOR,
    );
    const allocated = await service.allocateMaterials(
      T1,
      wo.id,
      { idempotencyKey: "alloc-1" },
      ACTOR,
      "token",
    );
    await service.materialEvents(
      T1,
      wo.id,
      {
        idempotencyKey: "ev-1",
        lines: [{ allocationId: allocated.allocations[0]?.id as string, kind: "consume", qty: 4 }],
      },
      ACTOR,
      "token",
    );
    await service.startWorkOrder(T1, wo.id, { machineId: m1.id }, ACTOR);
    await service.produce(T1, wo.id, { qty: 4, idempotencyKey: "p-1" }, ACTOR, "token");
    const cancelled = await service.cancelWorkOrder(
      T1,
      wo.id,
      { reason: "order cancelled" },
      ACTOR,
      "token",
    );
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.qtyProduced).toBe(4);
    expect(cancelled.qtyCancelled).toBe(6);
    expect(cancelled.allocations[0]?.qtyReturned).toBe(6);
    expect(calls.settle.at(-1)?.idempotencyKey).toBe(`cancel:${wo.id}`);
    expect(calls.settle.at(-1)?.lines[0]).toMatchObject({ kind: "return", qty: 6 });
    const serial = await service.getSerial(T1, "WO-000001-000004");
    expect(serial.consumedLots[0]?.lotCode).toBe("LOT-A");
    expect(await service.listLotSerials(T1, LOT_A)).toHaveLength(4);
    await expectConflict(
      service.cancelWorkOrder(T1, wo.id, { reason: "again" }, ACTOR, "token"),
      "WORK_ORDER_STATE_INVALID",
    );
  });
});
