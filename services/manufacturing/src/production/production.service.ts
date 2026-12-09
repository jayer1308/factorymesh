import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  AllocateMaterialsSchema,
  CancelWorkOrderSchema,
  CreateMachineSchema,
  CreateWorkOrderSchema,
  MachineFailureSchema,
  MaterialEventsSchema,
  MoveWorkOrderSchema,
  PlanProductionSchema,
  ProduceSchema,
  ScheduleWorkOrderSchema,
  StartWorkOrderSchema,
  type AuditEntry,
  type Machine,
  type ProduceResult,
  type ProductionPlanResult,
  type ProductionPlanSkipped,
  type Serial,
  type WorkOrder,
  type WorkOrderAllocation,
  type WorkOrderMaterial,
} from "@factorymesh/contracts";
import type { EventEnvelope } from "@factorymesh/contracts";
import type { Pool, PoolClient } from "pg";
import {
  DEFAULT_PRODUCTION_CLIENT,
  PRODUCTION_CLIENT,
  ProductionClientError,
  type ProductionClient,
} from "./production-client";

export const PRODUCTION_PG_POOL = "PRODUCTION_PG_POOL";

export interface ProductionActor {
  userId: string;
  role: string;
}

type Row = Record<string, unknown>;
type Querier = Pick<Pool, "query"> | Pick<PoolClient, "query">;

interface MachineRow {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  status: Machine["status"];
  createdAt: string;
  updatedAt: string;
}

interface WoRow {
  id: string;
  tenantId: string;
  code: string;
  itemId: string;
  warehouseId: string;
  bomId: string;
  bomVersionId: string;
  bomVersion: number;
  qtyPlanned: number;
  qtyProduced: number;
  qtyCancelled: number;
  status: WorkOrder["status"];
  machineId: string | null;
  scheduledStart: string | null;
  scheduledEnd: string | null;
  sourceOrderId: string | null;
  sourceOrderLineId: string | null;
  pauseReason: string | null;
  cancelReason: string | null;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface MaterialRow extends WorkOrderMaterial {
  tenantId: string;
  workOrderId: string;
  createdAt: string;
}

interface AllocationRow extends WorkOrderAllocation {
  tenantId: string;
  allocateIdempotencyKey: string | null;
  /** Allocation order within the WO (FIFO lot assignment); null = legacy. */
  position: number | null;
  updatedAt: string;
}

interface SerialRow {
  id: string;
  tenantId: string;
  serial: string;
  workOrderId: string;
  produceEventId: string | null;
  itemId: string;
  warehouseId: string;
  producedAt: string;
}

interface ConsumedLotRow {
  id: string;
  serialId: string;
  allocationId: string | null;
  itemId: string;
  lotId: string;
  lotCode: string;
  qty: number;
}

interface BomSnapshot {
  bomId: string;
  bomVersionId: string;
  bomVersion: number;
  lines: { componentItemId: string; qty: number; uom: string }[];
}

interface Ctx {
  machines: MachineRow[];
  workOrders: WoRow[];
  materials: MaterialRow[];
  allocations: AllocationRow[];
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}
function toIsoOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : toIso(value);
}
function nowIso(): string {
  return new Date().toISOString();
}
function badRequest(message: string): HttpException {
  return new HttpException({ code: "VALIDATION_FAILED", message }, HttpStatus.BAD_REQUEST);
}
function notFound(resource: string): HttpException {
  return new HttpException(
    { code: "NOT_FOUND", message: `${resource} not found` },
    HttpStatus.NOT_FOUND,
  );
}
function conflict(code: string, message: string): HttpException {
  return new HttpException({ code, message }, HttpStatus.CONFLICT);
}
function stateInvalid(message: string): HttpException {
  return conflict("WORK_ORDER_STATE_INVALID", message);
}
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "23505"
  );
}
function upstreamFailed(err: unknown): HttpException {
  if (err instanceof ProductionClientError) {
    const status =
      err.status === 400 || err.status === 404 || err.status === 409
        ? (err.status as HttpStatus)
        : HttpStatus.BAD_GATEWAY;
    return new HttpException({ code: err.code, message: err.message }, status);
  }
  return new HttpException(
    { code: "UPSTREAM_SYNC_FAILED", message: "upstream service call failed" },
    HttpStatus.BAD_GATEWAY,
  );
}

function parseBody<T>(
  schema: {
    safeParse: (
      v: unknown,
    ) => { success: true; data: T } | { success: false; error: { issues: { message: string }[] } };
  },
  body: unknown,
  fallback: unknown = {},
): T {
  const parsed = schema.safeParse(body ?? fallback);
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "invalid request");
  return parsed.data;
}

function mapMachineRow(row: Row): MachineRow {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    code: row["code"] as string,
    name: row["name"] as string,
    status: row["status"] as Machine["status"],
    createdAt: toIso(row["created_at"]),
    updatedAt: toIso(row["updated_at"]),
  };
}

function mapWoRow(row: Row): WoRow {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    code: row["code"] as string,
    itemId: row["item_id"] as string,
    warehouseId: row["warehouse_id"] as string,
    bomId: row["bom_id"] as string,
    bomVersionId: row["bom_version_id"] as string,
    bomVersion: Number(row["bom_version"]),
    qtyPlanned: Number(row["qty_planned"]),
    qtyProduced: Number(row["qty_produced"]),
    qtyCancelled: Number(row["qty_cancelled"]),
    status: row["status"] as WorkOrder["status"],
    machineId: (row["machine_id"] as string | null) ?? null,
    scheduledStart: toIsoOrNull(row["scheduled_start"]),
    scheduledEnd: toIsoOrNull(row["scheduled_end"]),
    sourceOrderId: (row["source_order_id"] as string | null) ?? null,
    sourceOrderLineId: (row["source_order_line_id"] as string | null) ?? null,
    pauseReason: (row["pause_reason"] as string | null) ?? null,
    cancelReason: (row["cancel_reason"] as string | null) ?? null,
    startedAt: toIsoOrNull(row["started_at"]),
    completedAt: toIsoOrNull(row["completed_at"]),
    createdAt: toIso(row["created_at"]),
    updatedAt: toIso(row["updated_at"]),
  };
}

function mapMaterialRow(row: Row): MaterialRow {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    workOrderId: row["work_order_id"] as string,
    componentItemId: row["component_item_id"] as string,
    qtyPerUnit: Number(row["qty_per_unit"]),
    qtyRequired: Number(row["qty_required"]),
    uom: row["uom"] as string,
    createdAt: toIso(row["created_at"]),
  };
}

function mapAllocationRow(row: Row): AllocationRow {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    inventoryAllocationId: row["inventory_allocation_id"] as string,
    workOrderId: row["work_order_id"] as string,
    itemId: row["item_id"] as string,
    lotId: row["lot_id"] as string,
    lotCode: row["lot_code"] as string,
    warehouseId: row["warehouse_id"] as string,
    qtyAllocated: Number(row["qty_allocated"]),
    qtyConsumed: Number(row["qty_consumed"]),
    qtyReturned: Number(row["qty_returned"]),
    qtyScrapped: Number(row["qty_scrapped"]),
    allocateIdempotencyKey: (row["allocate_idempotency_key"] as string | null) ?? null,
    position:
      row["position"] === null || row["position"] === undefined ? null : Number(row["position"]),
    createdAt: toIso(row["created_at"]),
    updatedAt: toIso(row["updated_at"]),
  };
}

function mapSerialRow(row: Row): SerialRow {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    serial: row["serial"] as string,
    workOrderId: row["work_order_id"] as string,
    produceEventId: (row["produce_event_id"] as string | null) ?? null,
    itemId: row["item_id"] as string,
    warehouseId: row["warehouse_id"] as string,
    producedAt: toIso(row["produced_at"]),
  };
}

function mapConsumedLotRow(row: Row): ConsumedLotRow {
  return {
    id: row["id"] as string,
    serialId: row["serial_id"] as string,
    allocationId: (row["allocation_id"] as string | null) ?? null,
    itemId: row["item_id"] as string,
    lotId: row["lot_id"] as string,
    lotCode: row["lot_code"] as string,
    qty: Number(row["qty"]),
  };
}

const WO_COLUMNS =
  "id, tenant_id, code, item_id, warehouse_id, bom_id, bom_version_id, bom_version, " +
  "qty_planned, qty_produced, qty_cancelled, status, machine_id, scheduled_start, scheduled_end, " +
  "source_order_id, source_order_line_id, pause_reason, cancel_reason, started_at, completed_at, " +
  "created_at, updated_at";

function woParams(wo: WoRow): unknown[] {
  return [
    wo.id,
    wo.tenantId,
    wo.code,
    wo.itemId,
    wo.warehouseId,
    wo.bomId,
    wo.bomVersionId,
    wo.bomVersion,
    wo.qtyPlanned,
    wo.qtyProduced,
    wo.qtyCancelled,
    wo.status,
    wo.machineId,
    wo.scheduledStart,
    wo.scheduledEnd,
    wo.sourceOrderId,
    wo.sourceOrderLineId,
    wo.pauseReason,
    wo.cancelReason,
    wo.startedAt,
    wo.completedAt,
    wo.createdAt,
    wo.updatedAt,
  ];
}

/**
 * Production (manufacturing service, M4): machines, work orders planned
 * from order demand or created manually, lot allocation/consumption via
 * the inventory service, serial traceability, machine failure/move,
 * completion reconciliation and cancel-keeps-history.
 *
 * Invariants: a work order pins the BOM version + material snapshot at
 * creation; one running job per machine (checked here and by a partial
 * unique index); schedule windows on one machine never overlap among
 * scheduled/running/paused jobs; produce requires recorded consumption
 * and assigns consumed lots to serials FIFO; completion requires
 * produced == planned - cancelled and, per allocation,
 * allocated == consumed + returned + scrapped. Cross-service calls
 * (allocate/settle/production-output) happen before the local commit
 * and are idempotent by key, so a retry never double-applies. Every
 * write writes production_audit_log + an outbox event in the same TX.
 */
@Injectable()
export class ProductionService {
  constructor(
    @Inject(PRODUCTION_PG_POOL) private readonly pool: Pool,
    @Inject(PRODUCTION_CLIENT)
    private readonly client: ProductionClient = DEFAULT_PRODUCTION_CLIENT,
  ) {}

  private async withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (err: unknown) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async audit(
    client: PoolClient,
    tenantId: string,
    actor: ProductionActor,
    action: string,
    resourceType: string,
    resourceId: string,
    reason: string | null,
    payload: Record<string, unknown> = {},
  ): Promise<void> {
    await client.query(
      `INSERT INTO production_audit_log
         (tenant_id, actor_user_id, actor_role, action, resource_type,
          resource_id, reason, correlation_id, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        tenantId,
        actor.userId,
        actor.role,
        action,
        resourceType,
        resourceId,
        reason,
        null,
        JSON.stringify(payload),
      ],
    );
    const envelope: EventEnvelope = {
      eventId: randomUUID(),
      tenantId,
      aggregateId: resourceId,
      aggregateVersion: 1,
      eventVersion: 1,
      occurredAt: nowIso(),
      payload: {
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action,
        resourceType,
        resourceId,
        reason,
        ...payload,
        occurredAt: nowIso(),
      },
    };
    await client.query(
      `INSERT INTO outbox (event_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        envelope.eventId,
        resourceType,
        resourceId,
        `manufacturing.${action}`,
        JSON.stringify(envelope),
      ],
    );
  }

  private async loadCtx(q: Querier, tenantId: string): Promise<Ctx> {
    const machines = await q.query<Row>(
      `SELECT * FROM machines WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    const workOrders = await q.query<Row>(
      `SELECT * FROM work_orders WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    const materials = await q.query<Row>(
      `SELECT * FROM work_order_materials WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    const allocations = await q.query<Row>(
      `SELECT * FROM work_order_allocations WHERE tenant_id = $1
        ORDER BY position ASC NULLS LAST, created_at ASC, id ASC`,
      [tenantId],
    );
    return {
      machines: machines.rows.map(mapMachineRow),
      workOrders: workOrders.rows.map(mapWoRow),
      materials: materials.rows.map(mapMaterialRow),
      allocations: allocations.rows.map(mapAllocationRow),
    };
  }

  private async loadSerials(
    q: Querier,
    tenantId: string,
  ): Promise<{ serials: SerialRow[]; consumed: ConsumedLotRow[] }> {
    const serials = await q.query<Row>(
      `SELECT * FROM serials WHERE tenant_id = $1 ORDER BY produced_at ASC, serial ASC`,
      [tenantId],
    );
    const consumed = await q.query<Row>(
      `SELECT * FROM serial_consumed_lots WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    return {
      serials: serials.rows.map(mapSerialRow),
      consumed: consumed.rows.map(mapConsumedLotRow),
    };
  }

  private machineView(ctx: Ctx, machine: MachineRow): Machine {
    const running = ctx.workOrders.find(
      (wo) => wo.machineId === machine.id && wo.status === "running",
    );
    return { ...machine, currentWorkOrderId: running?.id ?? null };
  }

  private woView(ctx: Ctx, wo: WoRow): WorkOrder {
    return {
      id: wo.id,
      tenantId: wo.tenantId,
      code: wo.code,
      itemId: wo.itemId,
      warehouseId: wo.warehouseId,
      bomId: wo.bomId,
      bomVersionId: wo.bomVersionId,
      bomVersion: wo.bomVersion,
      qtyPlanned: wo.qtyPlanned,
      qtyProduced: wo.qtyProduced,
      qtyCancelled: wo.qtyCancelled,
      status: wo.status,
      machineId: wo.machineId,
      scheduledStart: wo.scheduledStart,
      scheduledEnd: wo.scheduledEnd,
      sourceOrderId: wo.sourceOrderId,
      sourceOrderLineId: wo.sourceOrderLineId,
      pauseReason: wo.pauseReason,
      cancelReason: wo.cancelReason,
      materials: ctx.materials
        .filter((m) => m.workOrderId === wo.id)
        .map((m) => ({
          id: m.id,
          componentItemId: m.componentItemId,
          qtyPerUnit: m.qtyPerUnit,
          qtyRequired: m.qtyRequired,
          uom: m.uom,
        })),
      allocations: ctx.allocations
        .filter((a) => a.workOrderId === wo.id)
        .map((a) => ({
          id: a.id,
          inventoryAllocationId: a.inventoryAllocationId,
          workOrderId: a.workOrderId,
          itemId: a.itemId,
          lotId: a.lotId,
          lotCode: a.lotCode,
          warehouseId: a.warehouseId,
          qtyAllocated: a.qtyAllocated,
          qtyConsumed: a.qtyConsumed,
          qtyReturned: a.qtyReturned,
          qtyScrapped: a.qtyScrapped,
          createdAt: a.createdAt,
        })),
      createdAt: wo.createdAt,
      updatedAt: wo.updatedAt,
      startedAt: wo.startedAt,
      completedAt: wo.completedAt,
    };
  }

  private serialView(serial: SerialRow, consumed: ConsumedLotRow[], workOrders: WoRow[]): Serial {
    const wo = workOrders.find((w) => w.id === serial.workOrderId);
    return {
      id: serial.id,
      tenantId: serial.tenantId,
      serial: serial.serial,
      workOrderId: serial.workOrderId,
      workOrderCode: wo?.code ?? "",
      itemId: serial.itemId,
      warehouseId: serial.warehouseId,
      producedAt: serial.producedAt,
      consumedLots: consumed
        .filter((c) => c.serialId === serial.id)
        .map((c) => ({ itemId: c.itemId, lotId: c.lotId, lotCode: c.lotCode, qty: c.qty })),
    };
  }

  private findWo(ctx: Ctx, workOrderId: string): WoRow {
    const wo = ctx.workOrders.find((w) => w.id === workOrderId);
    if (!wo) throw notFound("work order");
    return wo;
  }

  private findMachine(ctx: Ctx, machineId: string): MachineRow {
    const machine = ctx.machines.find((m) => m.id === machineId);
    if (!machine) throw notFound("machine");
    return machine;
  }

  private async persistMachine(client: PoolClient, machine: MachineRow): Promise<void> {
    machine.updatedAt = nowIso();
    await client.query(
      `UPDATE machines SET code = $3, name = $4, status = $5, updated_at = $6
        WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      [machine.tenantId, machine.id, machine.code, machine.name, machine.status, machine.updatedAt],
    );
  }

  private async persistWo(client: PoolClient, wo: WoRow): Promise<void> {
    wo.updatedAt = nowIso();
    const params = woParams(wo);
    const sets = WO_COLUMNS.split(", ")
      .slice(2)
      .map((col, i) => `${col} = $${i + 3}`)
      .join(", ");
    await client.query(
      `UPDATE work_orders SET ${sets} WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      [wo.tenantId, wo.id, ...params.slice(2)],
    );
  }

  private async persistAllocation(client: PoolClient, alloc: AllocationRow): Promise<void> {
    alloc.updatedAt = nowIso();
    await client.query(
      `UPDATE work_order_allocations
          SET qty_consumed = $3, qty_returned = $4, qty_scrapped = $5, updated_at = $6
        WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      [
        alloc.tenantId,
        alloc.id,
        alloc.qtyConsumed,
        alloc.qtyReturned,
        alloc.qtyScrapped,
        alloc.updatedAt,
      ],
    );
  }

  /** Machine exists, is not failed, and the window does not overlap. */
  private assertSchedulable(
    ctx: Ctx,
    machineId: string,
    window: { start: string; end: string } | null,
    excludeWoId: string | null,
  ): MachineRow {
    const machine = this.findMachine(ctx, machineId);
    if (machine.status === "failed") {
      throw conflict("MACHINE_FAILED", `machine ${machine.code} is failed`);
    }
    if (window) {
      const start = Date.parse(window.start);
      const end = Date.parse(window.end);
      const overlap = ctx.workOrders.find(
        (wo) =>
          wo.id !== excludeWoId &&
          wo.machineId === machineId &&
          (wo.status === "scheduled" || wo.status === "running" || wo.status === "paused") &&
          wo.scheduledStart !== null &&
          wo.scheduledEnd !== null &&
          start < Date.parse(wo.scheduledEnd) &&
          Date.parse(wo.scheduledStart) < end,
      );
      if (overlap) {
        throw conflict(
          "SCHEDULE_OVERLAP",
          `schedule overlaps work order ${overlap.code} on machine ${machine.code}`,
        );
      }
    }
    return machine;
  }

  private async latestBom(
    q: Querier,
    tenantId: string,
    itemId: string,
  ): Promise<BomSnapshot | null> {
    const boms = await q.query<Row>(
      `SELECT * FROM boms WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    const bom = [...boms.rows].reverse().find((b) => b["item_id"] === itemId);
    if (!bom) return null;
    const versions = await q.query<Row>(
      `SELECT v.* FROM bom_versions v JOIN boms b ON b.id = v.bom_id
        WHERE b.tenant_id = $1 ORDER BY v.version ASC`,
      [tenantId],
    );
    const own = versions.rows.filter((v) => v["bom_id"] === bom["id"]);
    const version = own[own.length - 1];
    if (!version) return null;
    const lines = await q.query<Row>(
      `SELECT l.* FROM bom_lines l
         JOIN bom_versions v ON v.id = l.bom_version_id
         JOIN boms b ON b.id = v.bom_id
        WHERE b.tenant_id = $1 ORDER BY l.position ASC NULLS LAST, l.id ASC`,
      [tenantId],
    );
    return {
      bomId: bom["id"] as string,
      bomVersionId: version["id"] as string,
      bomVersion: Number(version["version"]),
      lines: lines.rows
        .filter((l) => l["bom_version_id"] === version["id"])
        .map((l) => ({
          componentItemId: l["component_item_id"] as string,
          qty: Number(l["qty"]),
          uom: l["uom"] as string,
        })),
    };
  }

  private async insertWorkOrder(
    client: PoolClient,
    ctx: Ctx,
    tenantId: string,
    actor: ProductionActor,
    input: {
      itemId: string;
      qtyPlanned: number;
      warehouseId: string;
      machineId: string | null;
      scheduledStart: string | null;
      scheduledEnd: string | null;
      sourceOrderId: string | null;
      sourceOrderLineId: string | null;
    },
    bom: BomSnapshot,
    reason: string | null,
  ): Promise<WoRow> {
    // Allocate the next free code. The counter is the allocator, but a
    // work order inserted out of band (the demo seed writes WO-000001
    // directly) can sit ahead of it; skip codes that already exist
    // instead of dying on UNIQUE (tenant_id, code). ctx holds every
    // work order of the tenant, including ones inserted earlier in
    // this transaction, and the counter upsert serializes concurrent
    // allocators on the counter row.
    const takenCodes = new Set(ctx.workOrders.map((w) => w.code));
    let code = "";
    for (let attempt = 0; attempt < 1000 && !code; attempt++) {
      const counter = await client.query<Row>(
        `INSERT INTO counters (tenant_id, name, value) VALUES ($1, $2, 1)
         ON CONFLICT (tenant_id, name) DO UPDATE SET value = counters.value + 1
         RETURNING value`,
        [tenantId, "work_order"],
      );
      const seq = Number(counter.rows[0]?.["value"] ?? 1);
      const candidate = `WO-${String(seq).padStart(6, "0")}`;
      if (!takenCodes.has(candidate)) code = candidate;
    }
    if (!code) {
      throw conflict("WORK_ORDER_CODE_EXHAUSTED", "could not allocate a work order code");
    }
    const ts = nowIso();
    const wo: WoRow = {
      id: randomUUID(),
      tenantId,
      code,
      itemId: input.itemId,
      warehouseId: input.warehouseId,
      bomId: bom.bomId,
      bomVersionId: bom.bomVersionId,
      bomVersion: bom.bomVersion,
      qtyPlanned: input.qtyPlanned,
      qtyProduced: 0,
      qtyCancelled: 0,
      status: input.machineId && input.scheduledStart ? "scheduled" : "planned",
      machineId: input.machineId,
      scheduledStart: input.scheduledStart,
      scheduledEnd: input.scheduledEnd,
      sourceOrderId: input.sourceOrderId,
      sourceOrderLineId: input.sourceOrderLineId,
      pauseReason: null,
      cancelReason: null,
      startedAt: null,
      completedAt: null,
      createdAt: ts,
      updatedAt: ts,
    };
    await client.query(
      `INSERT INTO work_orders (${WO_COLUMNS})
       VALUES (${WO_COLUMNS.split(", ")
         .map((_, i) => `$${i + 1}`)
         .join(", ")}) RETURNING *`,
      woParams(wo),
    );
    ctx.workOrders.push(wo);
    for (const line of bom.lines) {
      const material: MaterialRow = {
        id: randomUUID(),
        tenantId,
        workOrderId: wo.id,
        componentItemId: line.componentItemId,
        qtyPerUnit: line.qty,
        qtyRequired: Math.ceil(line.qty * input.qtyPlanned),
        uom: line.uom,
        createdAt: ts,
      };
      await client.query(
        `INSERT INTO work_order_materials
           (id, tenant_id, work_order_id, component_item_id, qty_per_unit, qty_required, uom, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [
          material.id,
          tenantId,
          wo.id,
          material.componentItemId,
          material.qtyPerUnit,
          material.qtyRequired,
          material.uom,
          ts,
        ],
      );
      ctx.materials.push(material);
    }
    await this.audit(
      client,
      tenantId,
      actor,
      "production.work_order.created",
      "work_order",
      wo.id,
      reason,
      {
        code: wo.code,
        itemId: wo.itemId,
        qtyPlanned: wo.qtyPlanned,
        bomVersion: wo.bomVersion,
        sourceOrderId: wo.sourceOrderId,
        sourceOrderLineId: wo.sourceOrderLineId,
      },
    );
    return wo;
  }

  // --- Machines ---

  async createMachine(tenantId: string, body: unknown, actor: ProductionActor): Promise<Machine> {
    const input = parseBody(CreateMachineSchema, body);
    try {
      return await this.withTransaction(async (client) => {
        const ts = nowIso();
        const machine: MachineRow = {
          id: randomUUID(),
          tenantId,
          code: input.code,
          name: input.name,
          status: "active",
          createdAt: ts,
          updatedAt: ts,
        };
        await client.query(
          `INSERT INTO machines (id, tenant_id, code, name, status, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
          [machine.id, tenantId, machine.code, machine.name, machine.status, ts, ts],
        );
        await this.audit(
          client,
          tenantId,
          actor,
          "production.machine.created",
          "machine",
          machine.id,
          null,
          {
            code: machine.code,
          },
        );
        return { ...machine, currentWorkOrderId: null };
      });
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        throw conflict("MACHINE_CODE_EXISTS", `machine code ${input.code} already exists`);
      }
      throw err;
    }
  }

  async listMachines(tenantId: string): Promise<Machine[]> {
    const ctx = await this.loadCtx(this.pool, tenantId);
    return ctx.machines.map((m) => this.machineView(ctx, m));
  }

  async getMachine(tenantId: string, machineId: string): Promise<Machine> {
    const ctx = await this.loadCtx(this.pool, tenantId);
    return this.machineView(ctx, this.findMachine(ctx, machineId));
  }

  async machineFailure(
    tenantId: string,
    machineId: string,
    body: unknown,
    actor: ProductionActor,
  ): Promise<Machine> {
    const input = parseBody(MachineFailureSchema, body);
    return this.withTransaction(async (client) => {
      const ctx = await this.loadCtx(client, tenantId);
      const machine = this.findMachine(ctx, machineId);
      machine.status = "failed";
      await this.persistMachine(client, machine);
      const running = ctx.workOrders.find(
        (wo) => wo.machineId === machine.id && wo.status === "running",
      );
      if (running) {
        running.status = "paused";
        running.pauseReason = input.reason;
        await this.persistWo(client, running);
        await this.audit(
          client,
          tenantId,
          actor,
          "production.work_order.paused",
          "work_order",
          running.id,
          input.reason,
          { code: running.code, machineId: machine.id, qtyProduced: running.qtyProduced },
        );
      }
      await this.audit(
        client,
        tenantId,
        actor,
        "production.machine.failed",
        "machine",
        machine.id,
        input.reason,
        { code: machine.code, pausedWorkOrderId: running?.id ?? null },
      );
      return this.machineView(ctx, machine);
    });
  }

  async repairMachine(
    tenantId: string,
    machineId: string,
    actor: ProductionActor,
  ): Promise<Machine> {
    return this.withTransaction(async (client) => {
      const ctx = await this.loadCtx(client, tenantId);
      const machine = this.findMachine(ctx, machineId);
      machine.status = "active";
      await this.persistMachine(client, machine);
      await this.audit(
        client,
        tenantId,
        actor,
        "production.machine.repaired",
        "machine",
        machine.id,
        null,
        {
          code: machine.code,
        },
      );
      return this.machineView(ctx, machine);
    });
  }

  // --- Planning & work orders ---

  async planProduction(
    tenantId: string,
    body: unknown,
    actor: ProductionActor,
    bearerToken: string,
  ): Promise<ProductionPlanResult> {
    const input = parseBody(PlanProductionSchema, body);
    let orders;
    try {
      orders = await this.client.listOrders(tenantId, bearerToken);
      // Finished-goods stock is read for the planning picture; demand
      // netting itself uses each line's qtyReserved (stock already
      // reserved for the order), per the M4 contract.
      await this.client.listStock(tenantId, bearerToken);
    } catch (err: unknown) {
      throw upstreamFailed(err);
    }
    return this.withTransaction(async (client) => {
      const ctx = await this.loadCtx(client, tenantId);
      const coverage = new Map<string, number>();
      for (const wo of ctx.workOrders) {
        if (wo.sourceOrderLineId && wo.status !== "cancelled") {
          coverage.set(
            wo.sourceOrderLineId,
            (coverage.get(wo.sourceOrderLineId) ?? 0) + (wo.qtyPlanned - wo.qtyCancelled),
          );
        }
      }
      const bomCache = new Map<string, BomSnapshot | null>();
      const created: WorkOrder[] = [];
      const skipped: ProductionPlanSkipped[] = [];
      const demandStatuses = new Set(["confirmed", "reserved", "partially_shipped"]);
      for (const order of orders) {
        if (!demandStatuses.has(order.status)) continue;
        for (const line of order.lines) {
          const uncovered =
            line.qtyOrdered -
            line.qtyShipped -
            line.qtyCancelled -
            line.qtyReserved -
            (coverage.get(line.id) ?? 0);
          if (uncovered <= 0) continue;
          if (!bomCache.has(line.itemId)) {
            bomCache.set(line.itemId, await this.latestBom(client, tenantId, line.itemId));
          }
          const bom = bomCache.get(line.itemId) ?? null;
          if (!bom) {
            skipped.push({
              orderId: order.id,
              orderLineId: line.id,
              itemId: line.itemId,
              qty: uncovered,
              reason: "no_bom",
            });
            continue;
          }
          let remaining = uncovered;
          while (remaining > 0) {
            const qty = input.maxWorkOrderQty
              ? Math.min(input.maxWorkOrderQty, remaining)
              : remaining;
            const wo = await this.insertWorkOrder(
              client,
              ctx,
              tenantId,
              actor,
              {
                itemId: line.itemId,
                qtyPlanned: qty,
                warehouseId: input.warehouseId,
                machineId: null,
                scheduledStart: null,
                scheduledEnd: null,
                sourceOrderId: order.id,
                sourceOrderLineId: line.id,
              },
              bom,
              `planned from order ${order.code}`,
            );
            created.push(this.woView(ctx, wo));
            remaining -= qty;
          }
        }
      }
      await this.audit(
        client,
        tenantId,
        actor,
        "production.planned",
        "production_plan",
        input.warehouseId,
        null,
        { created: created.map((w) => w.code), skipped: skipped.length },
      );
      return { created, skipped };
    });
  }

  async createWorkOrder(
    tenantId: string,
    body: unknown,
    actor: ProductionActor,
  ): Promise<WorkOrder> {
    const input = parseBody(CreateWorkOrderSchema, body);
    return this.withTransaction(async (client) => {
      const ctx = await this.loadCtx(client, tenantId);
      const bom = await this.latestBom(client, tenantId, input.itemId);
      if (!bom) throw conflict("NO_BOM", "item has no BOM to pin");
      if (input.machineId) {
        this.assertSchedulable(
          ctx,
          input.machineId,
          input.scheduledStart && input.scheduledEnd
            ? { start: input.scheduledStart, end: input.scheduledEnd }
            : null,
          null,
        );
      }
      const wo = await this.insertWorkOrder(
        client,
        ctx,
        tenantId,
        actor,
        {
          itemId: input.itemId,
          qtyPlanned: input.qtyPlanned,
          warehouseId: input.warehouseId,
          machineId: input.machineId ?? null,
          scheduledStart: input.scheduledStart ?? null,
          scheduledEnd: input.scheduledEnd ?? null,
          sourceOrderId: input.sourceOrderId ?? null,
          sourceOrderLineId: input.sourceOrderLineId ?? null,
        },
        bom,
        null,
      );
      return this.woView(ctx, wo);
    });
  }

  async listWorkOrders(
    tenantId: string,
    filters: { status?: string; machineId?: string; itemId?: string },
  ): Promise<WorkOrder[]> {
    const ctx = await this.loadCtx(this.pool, tenantId);
    return ctx.workOrders
      .filter(
        (wo) =>
          (!filters.status || wo.status === filters.status) &&
          (!filters.machineId || wo.machineId === filters.machineId) &&
          (!filters.itemId || wo.itemId === filters.itemId),
      )
      .map((wo) => this.woView(ctx, wo));
  }

  async getWorkOrder(tenantId: string, workOrderId: string): Promise<WorkOrder> {
    const ctx = await this.loadCtx(this.pool, tenantId);
    return this.woView(ctx, this.findWo(ctx, workOrderId));
  }

  async scheduleWorkOrder(
    tenantId: string,
    workOrderId: string,
    body: unknown,
    actor: ProductionActor,
  ): Promise<WorkOrder> {
    const input = parseBody(ScheduleWorkOrderSchema, body);
    return this.withTransaction(async (client) => {
      const ctx = await this.loadCtx(client, tenantId);
      const wo = this.findWo(ctx, workOrderId);
      if (!["planned", "scheduled", "paused"].includes(wo.status)) {
        throw stateInvalid(`cannot schedule a ${wo.status} work order`);
      }
      this.assertSchedulable(
        ctx,
        input.machineId,
        { start: input.scheduledStart, end: input.scheduledEnd },
        wo.id,
      );
      wo.machineId = input.machineId;
      wo.scheduledStart = input.scheduledStart;
      wo.scheduledEnd = input.scheduledEnd;
      wo.status = "scheduled";
      await this.persistWo(client, wo);
      await this.audit(
        client,
        tenantId,
        actor,
        "production.work_order.scheduled",
        "work_order",
        wo.id,
        null,
        {
          code: wo.code,
          machineId: wo.machineId,
          scheduledStart: wo.scheduledStart,
          scheduledEnd: wo.scheduledEnd,
        },
      );
      return this.woView(ctx, wo);
    });
  }

  async startWorkOrder(
    tenantId: string,
    workOrderId: string,
    body: unknown,
    actor: ProductionActor,
  ): Promise<WorkOrder> {
    const input = parseBody(StartWorkOrderSchema, body);
    try {
      return await this.withTransaction(async (client) => {
        const ctx = await this.loadCtx(client, tenantId);
        const wo = this.findWo(ctx, workOrderId);
        if (!["planned", "scheduled", "paused"].includes(wo.status)) {
          throw stateInvalid(`cannot start a ${wo.status} work order`);
        }
        const machineId = input.machineId ?? wo.machineId;
        if (!machineId) {
          throw conflict("MACHINE_REQUIRED", "a machine is required to start a work order");
        }
        const machine = this.findMachine(ctx, machineId);
        if (machine.status === "failed") {
          throw conflict("MACHINE_FAILED", `machine ${machine.code} is failed`);
        }
        const busy = ctx.workOrders.find(
          (other) =>
            other.id !== wo.id && other.machineId === machineId && other.status === "running",
        );
        if (busy) {
          throw conflict(
            "MACHINE_BUSY",
            `machine ${machine.code} is already running work order ${busy.code}`,
          );
        }
        wo.machineId = machineId;
        wo.status = "running";
        wo.pauseReason = null;
        wo.startedAt = wo.startedAt ?? nowIso();
        await this.persistWo(client, wo);
        await this.audit(
          client,
          tenantId,
          actor,
          "production.work_order.started",
          "work_order",
          wo.id,
          null,
          {
            code: wo.code,
            machineId,
          },
        );
        return this.woView(ctx, wo);
      });
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        throw conflict("MACHINE_BUSY", "machine is already running another work order");
      }
      throw err;
    }
  }

  async allocateMaterials(
    tenantId: string,
    workOrderId: string,
    body: unknown,
    actor: ProductionActor,
    bearerToken: string,
  ): Promise<WorkOrder> {
    const input = parseBody(AllocateMaterialsSchema, body);
    const ctx = await this.loadCtx(this.pool, tenantId);
    const wo = this.findWo(ctx, workOrderId);
    if (!["planned", "scheduled", "running", "paused"].includes(wo.status)) {
      throw stateInvalid(`cannot allocate materials for a ${wo.status} work order`);
    }
    const replay = ctx.allocations.some(
      (a) => a.workOrderId === wo.id && a.allocateIdempotencyKey === input.idempotencyKey,
    );
    if (replay) return this.woView(ctx, wo);
    const materials = ctx.materials.filter((m) => m.workOrderId === wo.id);
    let lines: { itemId: string; warehouseId: string; qty: number; lotId?: string }[];
    if (input.lines) {
      for (const line of input.lines) {
        if (!materials.some((m) => m.componentItemId === line.itemId)) {
          throw badRequest(`item ${line.itemId} is not a material of work order ${wo.code}`);
        }
      }
      lines = input.lines.map((l) => ({
        itemId: l.itemId,
        warehouseId: wo.warehouseId,
        qty: l.qty,
        lotId: l.lotId,
      }));
    } else {
      lines = [];
      for (const material of materials) {
        const allocated = ctx.allocations
          .filter((a) => a.workOrderId === wo.id && a.itemId === material.componentItemId)
          .reduce((sum, a) => sum + a.qtyAllocated, 0);
        const remaining = material.qtyRequired - allocated;
        if (remaining > 0) {
          lines.push({
            itemId: material.componentItemId,
            warehouseId: wo.warehouseId,
            qty: remaining,
          });
        }
      }
    }
    if (lines.length === 0) return this.woView(ctx, wo);
    let result;
    try {
      result = await this.client.allocateLots(
        tenantId,
        { workOrderId: wo.id, idempotencyKey: input.idempotencyKey, lines },
        bearerToken,
      );
    } catch (err: unknown) {
      throw upstreamFailed(err);
    }
    return this.withTransaction(async (client) => {
      const fresh = await this.loadCtx(client, tenantId);
      const freshWo = this.findWo(fresh, workOrderId);
      const ts = nowIso();
      let nextPosition =
        Math.max(
          0,
          ...fresh.allocations.filter((a) => a.workOrderId === wo.id).map((a) => a.position ?? 0),
        ) + 1;
      for (const alloc of result.allocations) {
        if (fresh.allocations.some((a) => a.inventoryAllocationId === alloc.id)) continue;
        const row: AllocationRow = {
          id: randomUUID(),
          tenantId,
          inventoryAllocationId: alloc.id,
          workOrderId: wo.id,
          itemId: alloc.itemId,
          lotId: alloc.lotId,
          lotCode: alloc.lotCode,
          warehouseId: alloc.warehouseId,
          qtyAllocated: alloc.qtyAllocated,
          qtyConsumed: alloc.qtyConsumed,
          qtyReturned: alloc.qtyReturned,
          qtyScrapped: alloc.qtyScrapped,
          allocateIdempotencyKey: input.idempotencyKey,
          position: nextPosition++,
          createdAt: ts,
          updatedAt: ts,
        };
        await client.query(
          `INSERT INTO work_order_allocations
             (id, tenant_id, work_order_id, inventory_allocation_id, item_id, lot_id, lot_code,
              warehouse_id, qty_allocated, qty_consumed, qty_returned, qty_scrapped,
              allocate_idempotency_key, position, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
           ON CONFLICT (inventory_allocation_id) DO NOTHING RETURNING *`,
          [
            row.id,
            tenantId,
            wo.id,
            row.inventoryAllocationId,
            row.itemId,
            row.lotId,
            row.lotCode,
            row.warehouseId,
            row.qtyAllocated,
            row.qtyConsumed,
            row.qtyReturned,
            row.qtyScrapped,
            row.allocateIdempotencyKey,
            row.position,
            ts,
            ts,
          ],
        );
        fresh.allocations.push(row);
      }
      await this.audit(
        client,
        tenantId,
        actor,
        "production.materials.allocated",
        "work_order",
        wo.id,
        null,
        {
          code: wo.code,
          allocations: result.allocations.map((a) => ({ lotCode: a.lotCode, qty: a.qtyAllocated })),
        },
      );
      return this.woView(fresh, freshWo);
    });
  }

  async materialEvents(
    tenantId: string,
    workOrderId: string,
    body: unknown,
    actor: ProductionActor,
    bearerToken: string,
  ): Promise<WorkOrder> {
    const input = parseBody(MaterialEventsSchema, body);
    const ctx = await this.loadCtx(this.pool, tenantId);
    const wo = this.findWo(ctx, workOrderId);
    if (wo.status === "completed" || wo.status === "cancelled") {
      throw stateInvalid(`cannot record material events for a ${wo.status} work order`);
    }
    const existing = await this.pool.query<Row>(
      `SELECT * FROM material_events WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    if (
      existing.rows.some(
        (r) => r["work_order_id"] === wo.id && r["idempotency_key"] === input.idempotencyKey,
      )
    ) {
      return this.woView(ctx, wo);
    }
    const byAllocation = new Map<string, AllocationRow>();
    const totals = new Map<string, number>();
    for (const line of input.lines) {
      const alloc = ctx.allocations.find(
        (a) => a.id === line.allocationId && a.workOrderId === wo.id,
      );
      if (!alloc) throw notFound("allocation");
      byAllocation.set(alloc.id, alloc);
      totals.set(alloc.id, (totals.get(alloc.id) ?? 0) + line.qty);
    }
    for (const [allocId, qty] of totals) {
      const alloc = byAllocation.get(allocId) as AllocationRow;
      const settled = alloc.qtyConsumed + alloc.qtyReturned + alloc.qtyScrapped;
      if (settled + qty > alloc.qtyAllocated) {
        throw conflict(
          "MATERIAL_EVENT_EXCEEDS_ALLOCATED",
          `allocation ${alloc.lotCode}: settled ${settled} + ${qty} exceeds allocated ${alloc.qtyAllocated}`,
        );
      }
    }
    try {
      await this.client.settleLots(
        tenantId,
        {
          workOrderId: wo.id,
          idempotencyKey: input.idempotencyKey,
          lines: input.lines.map((l) => ({
            allocationId: (byAllocation.get(l.allocationId) as AllocationRow).inventoryAllocationId,
            kind: l.kind,
            qty: l.qty,
            reason: l.reason,
          })),
        },
        bearerToken,
      );
    } catch (err: unknown) {
      throw upstreamFailed(err);
    }
    return this.withTransaction(async (client) => {
      const fresh = await this.loadCtx(client, tenantId);
      const freshWo = this.findWo(fresh, workOrderId);
      const merged = new Map<
        string,
        { allocationId: string; kind: string; qty: number; reason: string | null }
      >();
      for (const line of input.lines) {
        const key = `${line.allocationId}:${line.kind}`;
        const entry = merged.get(key) ?? {
          allocationId: line.allocationId,
          kind: line.kind,
          qty: 0,
          reason: line.reason ?? null,
        };
        entry.qty += line.qty;
        merged.set(key, entry);
      }
      const ts = nowIso();
      for (const entry of merged.values()) {
        const alloc = fresh.allocations.find((a) => a.id === entry.allocationId);
        if (!alloc) throw notFound("allocation");
        await client.query(
          `INSERT INTO material_events
             (id, tenant_id, work_order_id, allocation_id, kind, qty, reason, idempotency_key, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (work_order_id, idempotency_key, allocation_id, kind) DO NOTHING RETURNING *`,
          [
            randomUUID(),
            tenantId,
            wo.id,
            entry.allocationId,
            entry.kind,
            entry.qty,
            entry.reason,
            input.idempotencyKey,
            ts,
          ],
        );
        if (entry.kind === "consume") alloc.qtyConsumed += entry.qty;
        if (entry.kind === "return") alloc.qtyReturned += entry.qty;
        if (entry.kind === "scrap") alloc.qtyScrapped += entry.qty;
        await this.persistAllocation(client, alloc);
      }
      await this.audit(
        client,
        tenantId,
        actor,
        "production.materials.settled",
        "work_order",
        wo.id,
        input.lines.find((l) => l.reason)?.reason ?? null,
        { code: wo.code, lines: input.lines },
      );
      return this.woView(fresh, freshWo);
    });
  }

  async produce(
    tenantId: string,
    workOrderId: string,
    body: unknown,
    actor: ProductionActor,
    bearerToken: string,
  ): Promise<ProduceResult> {
    const input = parseBody(ProduceSchema, body);
    const ctx = await this.loadCtx(this.pool, tenantId);
    const wo = this.findWo(ctx, workOrderId);
    const events = await this.pool.query<Row>(
      `SELECT * FROM produce_events WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    const replayEvent = events.rows.find(
      (r) => r["work_order_id"] === wo.id && r["idempotency_key"] === input.idempotencyKey,
    );
    if (replayEvent) {
      const { serials, consumed } = await this.loadSerials(this.pool, tenantId);
      return {
        workOrder: this.woView(ctx, wo),
        serials: serials
          .filter((s) => s.produceEventId === replayEvent["id"])
          .map((s) => this.serialView(s, consumed, ctx.workOrders)),
      };
    }
    if (wo.status !== "running") {
      throw stateInvalid(`cannot produce on a ${wo.status} work order`);
    }
    if (wo.qtyProduced + input.qty > wo.qtyPlanned - wo.qtyCancelled) {
      throw conflict(
        "PRODUCE_EXCEEDS_PLANNED",
        `producing ${input.qty} would exceed planned ${wo.qtyPlanned - wo.qtyCancelled} (already produced ${wo.qtyProduced})`,
      );
    }
    const { serials: existingSerials, consumed: existingConsumed } = await this.loadSerials(
      this.pool,
      tenantId,
    );
    const assignedByAllocation = new Map<string, number>();
    for (const c of existingConsumed) {
      if (c.allocationId) {
        assignedByAllocation.set(
          c.allocationId,
          (assignedByAllocation.get(c.allocationId) ?? 0) + c.qty,
        );
      }
    }
    const materials = ctx.materials.filter((m) => m.workOrderId === wo.id);
    // Per component: cumulative assigned after this batch must reach
    // ceil(qtyPerUnit * producedAfter); the batch need is the delta,
    // covered by consumed-but-unassigned allocation qty, FIFO.
    interface Need {
      itemId: string;
      need: number;
      queue: { alloc: AllocationRow; available: number }[];
    }
    const needs: Need[] = [];
    for (const material of materials) {
      const assignedBefore = ctx.allocations
        .filter((a) => a.workOrderId === wo.id && a.itemId === material.componentItemId)
        .reduce((sum, a) => sum + (assignedByAllocation.get(a.id) ?? 0), 0);
      const need = Math.ceil(material.qtyPerUnit * (wo.qtyProduced + input.qty)) - assignedBefore;
      const queue = ctx.allocations
        .filter((a) => a.workOrderId === wo.id && a.itemId === material.componentItemId)
        .map((alloc) => ({
          alloc,
          available: alloc.qtyConsumed - (assignedByAllocation.get(alloc.id) ?? 0),
        }))
        .filter((entry) => entry.available > 0);
      const available = queue.reduce((sum, entry) => sum + entry.available, 0);
      if (available + 1e-9 < need) {
        throw conflict(
          "CONSUMPTION_REQUIRED",
          `item ${material.componentItemId}: producing ${input.qty} needs ${need} consumed, only ${available} consumed and unassigned`,
        );
      }
      needs.push({ itemId: material.componentItemId, need, queue });
    }
    try {
      await this.client.productionOutput(
        tenantId,
        {
          workOrderId: wo.id,
          itemId: wo.itemId,
          warehouseId: wo.warehouseId,
          qty: input.qty,
          idempotencyKey: input.idempotencyKey,
        },
        bearerToken,
      );
    } catch (err: unknown) {
      throw upstreamFailed(err);
    }
    return this.withTransaction(async (client) => {
      const fresh = await this.loadCtx(client, tenantId);
      const freshWo = this.findWo(fresh, workOrderId);
      const ts = nowIso();
      const eventId = randomUUID();
      const inserted = await client.query<Row>(
        `INSERT INTO produce_events (id, tenant_id, work_order_id, qty, idempotency_key, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (work_order_id, idempotency_key) DO NOTHING RETURNING *`,
        [eventId, tenantId, wo.id, input.qty, input.idempotencyKey, ts],
      );
      if (inserted.rows.length === 0) {
        const { serials, consumed } = await this.loadSerials(client, tenantId);
        const evts = await client.query<Row>(
          `SELECT * FROM produce_events WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
          [tenantId],
        );
        const evt = evts.rows.find(
          (r) => r["work_order_id"] === wo.id && r["idempotency_key"] === input.idempotencyKey,
        );
        return {
          workOrder: this.woView(fresh, freshWo),
          serials: serials
            .filter((s) => s.produceEventId === evt?.["id"])
            .map((s) => this.serialView(s, consumed, fresh.workOrders)),
        };
      }
      const seqBase = existingSerials.filter((s) => s.workOrderId === wo.id).length;
      const createdSerials: Serial[] = [];
      for (let i = 0; i < input.qty; i += 1) {
        const serial: SerialRow = {
          id: randomUUID(),
          tenantId,
          serial: `${wo.code}-${String(seqBase + i + 1).padStart(6, "0")}`,
          workOrderId: wo.id,
          produceEventId: eventId,
          itemId: wo.itemId,
          warehouseId: wo.warehouseId,
          producedAt: ts,
        };
        await client.query(
          `INSERT INTO serials
             (id, tenant_id, serial, work_order_id, produce_event_id, item_id, warehouse_id, produced_at, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
          [serial.id, tenantId, serial.serial, wo.id, eventId, wo.itemId, wo.warehouseId, ts, ts],
        );
        const consumedLots: Serial["consumedLots"] = [];
        for (const need of needs) {
          let remainingForSerial = need.need / input.qty;
          while (remainingForSerial > 1e-9 && need.queue.length > 0) {
            const head = need.queue[0] as { alloc: AllocationRow; available: number };
            const take = Math.min(head.available, remainingForSerial);
            const qty = Math.round(take * 1e6) / 1e6;
            await client.query(
              `INSERT INTO serial_consumed_lots
                 (id, tenant_id, serial_id, allocation_id, item_id, lot_id, lot_code, qty, created_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
              [
                randomUUID(),
                tenantId,
                serial.id,
                head.alloc.id,
                need.itemId,
                head.alloc.lotId,
                head.alloc.lotCode,
                qty,
                ts,
              ],
            );
            consumedLots.push({
              itemId: need.itemId,
              lotId: head.alloc.lotId,
              lotCode: head.alloc.lotCode,
              qty,
            });
            head.available -= take;
            remainingForSerial -= take;
            if (head.available <= 1e-9) need.queue.shift();
          }
        }
        createdSerials.push({
          id: serial.id,
          tenantId,
          serial: serial.serial,
          workOrderId: wo.id,
          workOrderCode: wo.code,
          itemId: wo.itemId,
          warehouseId: wo.warehouseId,
          producedAt: ts,
          consumedLots,
        });
      }
      freshWo.qtyProduced += input.qty;
      await this.persistWo(client, freshWo);
      await this.audit(
        client,
        tenantId,
        actor,
        "production.work_order.produced",
        "work_order",
        wo.id,
        null,
        {
          code: wo.code,
          qty: input.qty,
          qtyProduced: freshWo.qtyProduced,
          serials: createdSerials.map((s) => s.serial),
        },
      );
      return { workOrder: this.woView(fresh, freshWo), serials: createdSerials };
    });
  }

  async completeWorkOrder(
    tenantId: string,
    workOrderId: string,
    actor: ProductionActor,
  ): Promise<WorkOrder> {
    return this.withTransaction(async (client) => {
      const ctx = await this.loadCtx(client, tenantId);
      const wo = this.findWo(ctx, workOrderId);
      if (wo.status !== "running" && wo.status !== "paused") {
        throw stateInvalid(`cannot complete a ${wo.status} work order`);
      }
      if (wo.qtyProduced !== wo.qtyPlanned - wo.qtyCancelled) {
        throw stateInvalid(
          `produced ${wo.qtyProduced} does not equal planned ${wo.qtyPlanned - wo.qtyCancelled}`,
        );
      }
      const unreconciled = ctx.allocations
        .filter((a) => a.workOrderId === wo.id)
        .filter((a) => a.qtyAllocated !== a.qtyConsumed + a.qtyReturned + a.qtyScrapped)
        .map(
          (a) =>
            `${a.lotCode}: allocated ${a.qtyAllocated} != consumed ${a.qtyConsumed} + returned ${a.qtyReturned} + scrapped ${a.qtyScrapped}`,
        );
      if (unreconciled.length > 0) {
        throw conflict(
          "RECONCILIATION_FAILED",
          `material reconciliation failed: ${unreconciled.join("; ")}`,
        );
      }
      wo.status = "completed";
      wo.completedAt = nowIso();
      await this.persistWo(client, wo);
      await this.audit(
        client,
        tenantId,
        actor,
        "production.work_order.completed",
        "work_order",
        wo.id,
        null,
        {
          code: wo.code,
          qtyProduced: wo.qtyProduced,
        },
      );
      return this.woView(ctx, wo);
    });
  }

  async moveWorkOrder(
    tenantId: string,
    workOrderId: string,
    body: unknown,
    actor: ProductionActor,
  ): Promise<WorkOrder> {
    const input = parseBody(MoveWorkOrderSchema, body);
    return this.withTransaction(async (client) => {
      const ctx = await this.loadCtx(client, tenantId);
      const wo = this.findWo(ctx, workOrderId);
      if (!["paused", "planned", "scheduled"].includes(wo.status)) {
        throw stateInvalid(`cannot move a ${wo.status} work order`);
      }
      const machine = this.assertSchedulable(
        ctx,
        input.machineId,
        input.scheduledStart && input.scheduledEnd
          ? { start: input.scheduledStart, end: input.scheduledEnd }
          : null,
        wo.id,
      );
      const running = ctx.workOrders.find(
        (other) =>
          other.id !== wo.id && other.machineId === input.machineId && other.status === "running",
      );
      if (running) {
        throw conflict(
          "MACHINE_BUSY",
          `machine ${machine.code} is already running work order ${running.code}`,
        );
      }
      const fromMachineId = wo.machineId;
      wo.machineId = input.machineId;
      if (input.scheduledStart && input.scheduledEnd) {
        wo.scheduledStart = input.scheduledStart;
        wo.scheduledEnd = input.scheduledEnd;
      }
      wo.status = "scheduled";
      await this.persistWo(client, wo);
      await this.audit(
        client,
        tenantId,
        actor,
        "production.work_order.moved",
        "work_order",
        wo.id,
        input.reason ?? null,
        { code: wo.code, fromMachineId, toMachineId: input.machineId, qtyProduced: wo.qtyProduced },
      );
      return this.woView(ctx, wo);
    });
  }

  async cancelWorkOrder(
    tenantId: string,
    workOrderId: string,
    body: unknown,
    actor: ProductionActor,
    bearerToken: string,
  ): Promise<WorkOrder> {
    const input = parseBody(CancelWorkOrderSchema, body);
    const ctx = await this.loadCtx(this.pool, tenantId);
    const wo = this.findWo(ctx, workOrderId);
    if (wo.status === "completed" || wo.status === "cancelled") {
      throw stateInvalid(`cannot cancel a ${wo.status} work order`);
    }
    const remainder = ctx.allocations
      .filter((a) => a.workOrderId === wo.id)
      .map((a) => ({
        alloc: a,
        qty: a.qtyAllocated - a.qtyConsumed - a.qtyReturned - a.qtyScrapped,
      }))
      .filter((entry) => entry.qty > 0);
    if (remainder.length > 0) {
      try {
        await this.client.settleLots(
          tenantId,
          {
            workOrderId: wo.id,
            idempotencyKey: `cancel:${wo.id}`,
            lines: remainder.map((entry) => ({
              allocationId: entry.alloc.inventoryAllocationId,
              kind: "return" as const,
              qty: entry.qty,
              reason: input.reason,
            })),
          },
          bearerToken,
        );
      } catch (err: unknown) {
        throw upstreamFailed(err);
      }
    }
    return this.withTransaction(async (client) => {
      const fresh = await this.loadCtx(client, tenantId);
      const freshWo = this.findWo(fresh, workOrderId);
      if (freshWo.status === "completed" || freshWo.status === "cancelled") {
        throw stateInvalid(`cannot cancel a ${freshWo.status} work order`);
      }
      const ts = nowIso();
      for (const alloc of fresh.allocations.filter((a) => a.workOrderId === wo.id)) {
        const qty = alloc.qtyAllocated - alloc.qtyConsumed - alloc.qtyReturned - alloc.qtyScrapped;
        if (qty <= 0) continue;
        await client.query(
          `INSERT INTO material_events
             (id, tenant_id, work_order_id, allocation_id, kind, qty, reason, idempotency_key, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (work_order_id, idempotency_key, allocation_id, kind) DO NOTHING RETURNING *`,
          [
            randomUUID(),
            tenantId,
            wo.id,
            alloc.id,
            "return",
            qty,
            input.reason,
            `cancel:${wo.id}`,
            ts,
          ],
        );
        alloc.qtyReturned += qty;
        await this.persistAllocation(client, alloc);
      }
      freshWo.qtyCancelled = freshWo.qtyPlanned - freshWo.qtyProduced;
      freshWo.status = "cancelled";
      freshWo.cancelReason = input.reason;
      await this.persistWo(client, freshWo);
      await this.audit(
        client,
        tenantId,
        actor,
        "production.work_order.cancelled",
        "work_order",
        wo.id,
        input.reason,
        { code: wo.code, qtyProduced: freshWo.qtyProduced, qtyCancelled: freshWo.qtyCancelled },
      );
      return this.woView(fresh, freshWo);
    });
  }

  // --- Serials & audit ---

  async getSerial(tenantId: string, serialCode: string): Promise<Serial> {
    const ctx = await this.loadCtx(this.pool, tenantId);
    const { serials, consumed } = await this.loadSerials(this.pool, tenantId);
    const serial = serials.find((s) => s.serial === serialCode);
    if (!serial) throw notFound("serial");
    return this.serialView(serial, consumed, ctx.workOrders);
  }

  async listLotSerials(tenantId: string, lotId: string): Promise<Serial[]> {
    const ctx = await this.loadCtx(this.pool, tenantId);
    const { serials, consumed } = await this.loadSerials(this.pool, tenantId);
    const ids = new Set(consumed.filter((c) => c.lotId === lotId).map((c) => c.serialId));
    return serials
      .filter((s) => ids.has(s.id))
      .map((s) => this.serialView(s, consumed, ctx.workOrders));
  }

  async listAudit(tenantId: string, limit = 100): Promise<AuditEntry[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 500);
    const result = await this.pool.query<Row>(
      `SELECT * FROM production_audit_log WHERE tenant_id = $1
        ORDER BY occurred_at DESC LIMIT $2`,
      [tenantId, safeLimit],
    );
    return result.rows.map((row) => ({
      id: row["id"] as string,
      tenantId: row["tenant_id"] as string,
      actorUserId: row["actor_user_id"] as string,
      actorRole: row["actor_role"] as string,
      action: row["action"] as string,
      resourceType: row["resource_type"] as string,
      resourceId: (row["resource_id"] as string | null) ?? null,
      reason: (row["reason"] as string | null) ?? null,
      correlationId: (row["correlation_id"] as string | null) ?? null,
      occurredAt: toIso(row["occurred_at"]),
      // jsonb comes back as an object from pg; null for pre-0005 rows.
      // (String form tolerated like purchasing's mapAudit.)
      details:
        typeof row["details"] === "string"
          ? (JSON.parse(row["details"]) as Record<string, unknown>)
          : ((row["details"] as Record<string, unknown> | null) ?? null),
    }));
  }
}
