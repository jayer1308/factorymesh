import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  DeclareRecallSchema,
  RecallDispositionRequestSchema,
  RecallRefundRequestSchema,
  RecallReturnRequestSchema,
  type EventEnvelope,
  type RecallCase,
  type RecallDispositionResult,
  type RecallGroup,
  type RecallRefundResult,
  type RecallReturnResult,
  type RecallSerial,
} from "@factorymesh/contracts";
import type { Pool, PoolClient } from "pg";
import {
  DEFAULT_RECALL_CLIENT,
  RECALL_CLIENT,
  RecallClientError,
  type RecallClient,
} from "./recall-client";

export const RECALL_PG_POOL = "RECALL_PG_POOL";

export interface RecallActor {
  userId: string;
  role: string;
}

type Row = Record<string, unknown>;
type Querier = Pick<Pool, "query"> | Pick<PoolClient, "query">;

interface CaseRow {
  id: string;
  tenantId: string;
  code: string;
  lotId: string;
  lotCode: string;
  itemId: string | null;
  reason: string;
  status: RecallCase["status"];
  declaredBy: string;
  declaredAt: string;
  quarantinedLotQty: number;
  idempotencyKey: string | null;
  createdAt: string;
  updatedAt: string;
}

interface RecallSerialRow {
  id: string;
  tenantId: string;
  recallId: string;
  serialId: string;
  serial: string;
  itemId: string;
  workOrderId: string;
  workOrderCode: string;
  orderId: string | null;
  orderCode: string | null;
  customerId: string | null;
  customerName: string | null;
  shipmentId: string | null;
  shipmentCode: string | null;
  shipmentStatus: string | null;
  deliveredAt: string | null;
  status: RecallSerial["status"];
  returnId: string | null;
  returnCode: string | null;
  position: number | null;
  createdAt: string;
  updatedAt: string;
}

interface RefundLinkRow {
  id: string;
  tenantId: string;
  recallId: string;
  orderId: string;
  refundId: string;
  amount: number;
  idempotencyKey: string;
  createdAt: string;
}

interface SerialRow {
  id: string;
  serial: string;
  workOrderId: string;
  itemId: string;
  producedAt: string;
}

interface ConsumedLotRow {
  serialId: string;
  itemId: string;
  lotId: string;
  lotCode: string;
}

interface Ctx {
  cases: CaseRow[];
  recallSerials: RecallSerialRow[];
  refundLinks: RefundLinkRow[];
  serials: SerialRow[];
  consumed: ConsumedLotRow[];
  workOrderCodes: Map<string, string>;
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
function notFound(code: string, message: string): HttpException {
  return new HttpException({ code, message }, HttpStatus.NOT_FOUND);
}
function conflict(code: string, message: string): HttpException {
  return new HttpException({ code, message }, HttpStatus.CONFLICT);
}
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "23505"
  );
}
/** Surface the upstream {code,message} for client errors; anything
 * else (network, 5xx) becomes a retryable 502. */
function upstreamFailed(err: unknown): HttpException {
  if (err instanceof RecallClientError) {
    const passthrough = [400, 403, 404, 409, 422].includes(err.status);
    return new HttpException(
      { code: err.code, message: err.message },
      passthrough ? (err.status as HttpStatus) : HttpStatus.BAD_GATEWAY,
    );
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
): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "invalid request");
  return parsed.data;
}

function mapCaseRow(row: Row): CaseRow {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    code: row["code"] as string,
    lotId: row["lot_id"] as string,
    lotCode: row["lot_code"] as string,
    itemId: (row["item_id"] as string | null) ?? null,
    reason: row["reason"] as string,
    status: row["status"] as CaseRow["status"],
    declaredBy: row["declared_by"] as string,
    declaredAt: toIso(row["declared_at"]),
    quarantinedLotQty: Number(row["quarantined_lot_qty"] ?? 0),
    idempotencyKey: (row["idempotency_key"] as string | null) ?? null,
    createdAt: toIso(row["created_at"]),
    updatedAt: toIso(row["updated_at"]),
  };
}

function mapRecallSerialRow(row: Row): RecallSerialRow {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    recallId: row["recall_id"] as string,
    serialId: row["serial_id"] as string,
    serial: row["serial"] as string,
    itemId: row["item_id"] as string,
    workOrderId: row["work_order_id"] as string,
    workOrderCode: row["work_order_code"] as string,
    orderId: (row["order_id"] as string | null) ?? null,
    orderCode: (row["order_code"] as string | null) ?? null,
    customerId: (row["customer_id"] as string | null) ?? null,
    customerName: (row["customer_name"] as string | null) ?? null,
    shipmentId: (row["shipment_id"] as string | null) ?? null,
    shipmentCode: (row["shipment_code"] as string | null) ?? null,
    shipmentStatus: (row["shipment_status"] as string | null) ?? null,
    deliveredAt: toIsoOrNull(row["delivered_at"]),
    status: row["status"] as RecallSerialRow["status"],
    returnId: (row["return_id"] as string | null) ?? null,
    returnCode: (row["return_code"] as string | null) ?? null,
    position:
      row["position"] === null || row["position"] === undefined ? null : Number(row["position"]),
    createdAt: toIso(row["created_at"]),
    updatedAt: toIso(row["updated_at"]),
  };
}

function mapRefundLinkRow(row: Row): RefundLinkRow {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    recallId: row["recall_id"] as string,
    orderId: row["order_id"] as string,
    refundId: row["refund_id"] as string,
    amount: Number(row["amount"]),
    idempotencyKey: row["idempotency_key"] as string,
    createdAt: toIso(row["created_at"]),
  };
}

/** Chunked so a large recall never sends one unbounded request. */
const PLACEMENT_CHUNK = 200;

/**
 * Recall (manufacturing service, M7): declaring a material lot faulty
 * opens a case over exactly the serials that consumed the lot
 * (serial_consumed_lots), grouped by order/shipment/customer from the
 * Orders placement lookup. Order of operations keeps the block
 * immediate and the declare retryable: (1) Inventory quarantines the
 * lot's remaining stock (idempotent; unknown lot -> 404 LOT_NOT_FOUND),
 * (2) placements are resolved, (3) the case + serial snapshot + audit
 * + outbox commit in one TX, (4) Orders blocks the serials from
 * shipping (idempotent). If (4) fails the case exists and a replayed
 * declare re-attempts the blocks. Returns go through the M5
 * order-return quarantine flow; refunds through the Finance
 * approved-refund flow, linked in recall_refunds by idempotency key.
 * Every write writes production_audit_log + an outbox event in the
 * same TX (manufacturing has no outbox relay, like production.*).
 */
@Injectable()
export class RecallService {
  constructor(
    @Inject(RECALL_PG_POOL) private readonly pool: Pool,
    @Inject(RECALL_CLIENT)
    private readonly client: RecallClient = DEFAULT_RECALL_CLIENT,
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
    actor: RecallActor,
    action: string,
    resourceId: string,
    reason: string | null,
    payload: Record<string, unknown> = {},
    eventType?: string,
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
        "recall_case",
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
        resourceType: "recall_case",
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
        "recall_case",
        resourceId,
        eventType ?? `manufacturing.${action}`,
        JSON.stringify(envelope),
      ],
    );
  }

  private async loadCtx(q: Querier, tenantId: string): Promise<Ctx> {
    const cases = await q.query<Row>(
      `SELECT * FROM recall_cases WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    const recallSerials = await q.query<Row>(
      `SELECT * FROM recall_serials WHERE tenant_id = $1
        ORDER BY position ASC NULLS LAST, created_at ASC, id ASC`,
      [tenantId],
    );
    const refundLinks = await q.query<Row>(
      `SELECT * FROM recall_refunds WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    const serials = await q.query<Row>(
      `SELECT * FROM serials WHERE tenant_id = $1 ORDER BY produced_at ASC, serial ASC`,
      [tenantId],
    );
    const consumed = await q.query<Row>(
      `SELECT * FROM serial_consumed_lots WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    const workOrders = await q.query<Row>(
      `SELECT * FROM work_orders WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    return {
      cases: cases.rows.map(mapCaseRow),
      recallSerials: recallSerials.rows.map(mapRecallSerialRow),
      refundLinks: refundLinks.rows.map(mapRefundLinkRow),
      serials: serials.rows.map((row) => ({
        id: row["id"] as string,
        serial: row["serial"] as string,
        workOrderId: row["work_order_id"] as string,
        itemId: row["item_id"] as string,
        producedAt: toIso(row["produced_at"]),
      })),
      consumed: consumed.rows.map((row) => ({
        serialId: row["serial_id"] as string,
        itemId: row["item_id"] as string,
        lotId: row["lot_id"] as string,
        lotCode: row["lot_code"] as string,
      })),
      workOrderCodes: new Map(
        workOrders.rows.map((row) => [row["id"] as string, row["code"] as string]),
      ),
    };
  }

  private serialView(row: RecallSerialRow): RecallSerial {
    const view: RecallSerial = {
      serial: row.serial,
      serialId: row.serialId,
      itemId: row.itemId,
      workOrderId: row.workOrderId,
      workOrderCode: row.workOrderCode,
      status: row.status,
    };
    if (row.orderId) view.orderId = row.orderId;
    if (row.orderCode) view.orderCode = row.orderCode;
    if (row.customerId) view.customerId = row.customerId;
    if (row.customerName) view.customerName = row.customerName;
    if (row.shipmentId) view.shipmentId = row.shipmentId;
    if (row.shipmentCode) view.shipmentCode = row.shipmentCode;
    if (row.shipmentStatus) view.shipmentStatus = row.shipmentStatus;
    if (row.deliveredAt) view.deliveredAt = row.deliveredAt;
    if (row.returnId) view.returnId = row.returnId;
    if (row.returnCode) view.returnCode = row.returnCode;
    return view;
  }

  /** Group by order + shipment, preserving snapshot order; unshipped
   * serials share one group with no order/shipment/customer. */
  private groupsOf(serials: RecallSerialRow[]): RecallGroup[] {
    const groups: RecallGroup[] = [];
    const byKey = new Map<string, RecallGroup>();
    for (const row of serials) {
      const key = `${row.orderId ?? ""}|${row.shipmentId ?? ""}`;
      let group = byKey.get(key);
      if (!group) {
        group = { serials: [] };
        if (row.orderId) group.orderId = row.orderId;
        if (row.orderCode) group.orderCode = row.orderCode;
        if (row.customerId) group.customerId = row.customerId;
        if (row.customerName) group.customerName = row.customerName;
        if (row.shipmentId) group.shipmentId = row.shipmentId;
        if (row.shipmentCode) group.shipmentCode = row.shipmentCode;
        byKey.set(key, group);
        groups.push(group);
      }
      group.serials.push(row.serial);
    }
    return groups;
  }

  private caseView(ctx: Ctx, recallCase: CaseRow): RecallCase {
    const serials = ctx.recallSerials.filter((s) => s.recallId === recallCase.id);
    const view: RecallCase = {
      id: recallCase.id,
      tenantId: recallCase.tenantId,
      code: recallCase.code,
      lotId: recallCase.lotId,
      lotCode: recallCase.lotCode,
      reason: recallCase.reason,
      status: recallCase.status,
      declaredBy: recallCase.declaredBy,
      declaredAt: recallCase.declaredAt,
      serials: serials.map((s) => this.serialView(s)),
      groups: this.groupsOf(serials),
      affectedCount: serials.length,
      quarantinedLotQty: recallCase.quarantinedLotQty,
      createdAt: recallCase.createdAt,
      updatedAt: recallCase.updatedAt,
    };
    if (recallCase.itemId) view.itemId = recallCase.itemId;
    return view;
  }

  private findCase(ctx: Ctx, recallId: string): CaseRow {
    const recallCase = ctx.cases.find((c) => c.id === recallId);
    if (!recallCase) throw notFound("NOT_FOUND", "recall case not found");
    return recallCase;
  }

  /** Block the case's serials in Orders (idempotent upstream). */
  private async applyBlocks(
    tenantId: string,
    ctx: Ctx,
    recallCase: CaseRow,
    token: string,
  ): Promise<void> {
    const serials = ctx.recallSerials
      .filter((s) => s.recallId === recallCase.id)
      .map((s) => s.serial);
    for (let i = 0; i < serials.length; i += PLACEMENT_CHUNK) {
      try {
        await this.client.recallBlocks(
          tenantId,
          {
            recallId: recallCase.id,
            serials: serials.slice(i, i + PLACEMENT_CHUNK),
            reason: `Recall ${recallCase.code}: ${recallCase.reason}`,
          },
          token,
        );
      } catch (err: unknown) {
        throw upstreamFailed(err);
      }
    }
  }

  async declareRecall(
    tenantId: string,
    body: unknown,
    actor: RecallActor,
    token: string,
  ): Promise<RecallCase> {
    const input = parseBody(DeclareRecallSchema, body);
    let ctx = await this.loadCtx(this.pool, tenantId);

    // Idempotent declare: replay by caller key, or by lot while a case
    // is open. A replay still re-attempts the Orders blocks, so a
    // declare that committed locally but failed step (4) heals here.
    const existing =
      (input.idempotencyKey
        ? ctx.cases.find((c) => c.idempotencyKey === input.idempotencyKey)
        : undefined) ?? ctx.cases.find((c) => c.lotId === input.lotId && c.status === "open");
    if (existing) {
      await this.applyBlocks(tenantId, ctx, existing, token);
      return this.caseView(ctx, existing);
    }

    // Exactly the serials that consumed this lot — no more, no fewer.
    const serialById = new Map(ctx.serials.map((s) => [s.id, s]));
    const affected: SerialRow[] = [];
    const seen = new Set<string>();
    for (const row of ctx.consumed) {
      if (row.lotId !== input.lotId || seen.has(row.serialId)) continue;
      const serial = serialById.get(row.serialId);
      if (!serial) continue;
      seen.add(row.serialId);
      affected.push(serial);
    }
    affected.sort(
      (a, b) => a.producedAt.localeCompare(b.producedAt) || a.serial.localeCompare(b.serial),
    );

    // (1) Block + quarantine the lot's remaining stock first, so the
    // lot is unusable from this moment even if a later step fails.
    let faulty;
    try {
      faulty = await this.client.quarantineFaultyLot(
        tenantId,
        input.lotId,
        { reason: input.reason },
        token,
      );
    } catch (err: unknown) {
      if (err instanceof RecallClientError && err.status === 404) {
        throw notFound("LOT_NOT_FOUND", err.message || "lot not found");
      }
      throw upstreamFailed(err);
    }

    // (2) Where did each affected serial end up?
    const placementBySerial = new Map<
      string,
      Awaited<ReturnType<RecallClient["serialPlacements"]>>[number]
    >();
    for (let i = 0; i < affected.length; i += PLACEMENT_CHUNK) {
      let placements;
      try {
        placements = await this.client.serialPlacements(
          tenantId,
          affected.slice(i, i + PLACEMENT_CHUNK).map((s) => s.serial),
          token,
        );
      } catch (err: unknown) {
        throw upstreamFailed(err);
      }
      for (const placement of placements) placementBySerial.set(placement.serial, placement);
    }

    // (3) Case + snapshot + audit + outbox in one TX.
    const ts = nowIso();
    const recallCase: CaseRow = {
      id: randomUUID(),
      tenantId,
      code: "",
      lotId: input.lotId,
      lotCode: faulty.lotCode,
      itemId: faulty.itemId ?? null,
      reason: input.reason,
      status: "open",
      declaredBy: actor.userId,
      declaredAt: ts,
      quarantinedLotQty: faulty.quarantinedQty,
      idempotencyKey: input.idempotencyKey ?? null,
      createdAt: ts,
      updatedAt: ts,
    };
    const serialRows: RecallSerialRow[] = affected.map((serial, position) => {
      const placement = placementBySerial.get(serial.serial);
      return {
        id: randomUUID(),
        tenantId,
        recallId: recallCase.id,
        serialId: serial.id,
        serial: serial.serial,
        itemId: serial.itemId,
        workOrderId: serial.workOrderId,
        workOrderCode: ctx.workOrderCodes.get(serial.workOrderId) ?? "",
        orderId: placement?.orderId ?? null,
        orderCode: placement?.orderCode ?? null,
        customerId: placement?.customerId ?? null,
        customerName: placement?.customerName ?? null,
        shipmentId: placement?.shipmentId ?? null,
        shipmentCode: placement?.shipmentCode ?? null,
        shipmentStatus: placement?.shipmentStatus ?? null,
        deliveredAt: placement?.deliveredAt ?? null,
        status: "affected",
        returnId: null,
        returnCode: null,
        position,
        createdAt: ts,
        updatedAt: ts,
      };
    });

    try {
      await this.withTransaction(async (client) => {
        // TH-###### from the per-tenant counter, skipping codes that
        // already exist (seeded out of band) like work orders do.
        const takenCodes = new Set(ctx.cases.map((c) => c.code));
        for (let attempt = 0; attempt < 1000 && !recallCase.code; attempt++) {
          const counter = await client.query<Row>(
            `INSERT INTO counters (tenant_id, name, value) VALUES ($1, $2, 1)
             ON CONFLICT (tenant_id, name) DO UPDATE SET value = counters.value + 1
             RETURNING value`,
            [tenantId, "recall"],
          );
          const seq = Number(counter.rows[0]?.["value"] ?? 1);
          const candidate = `TH-${String(seq).padStart(6, "0")}`;
          if (!takenCodes.has(candidate)) recallCase.code = candidate;
        }
        if (!recallCase.code) {
          throw conflict("RECALL_CODE_EXHAUSTED", "could not allocate a recall code");
        }
        await client.query(
          `INSERT INTO recall_cases
             (id, tenant_id, code, lot_id, lot_code, item_id, reason, status,
              declared_by, declared_at, quarantined_lot_qty, idempotency_key,
              created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           RETURNING *`,
          [
            recallCase.id,
            tenantId,
            recallCase.code,
            recallCase.lotId,
            recallCase.lotCode,
            recallCase.itemId,
            recallCase.reason,
            recallCase.status,
            recallCase.declaredBy,
            recallCase.declaredAt,
            recallCase.quarantinedLotQty,
            recallCase.idempotencyKey,
            recallCase.createdAt,
            recallCase.updatedAt,
          ],
        );
        for (const row of serialRows) {
          await client.query(
            `INSERT INTO recall_serials
               (id, tenant_id, recall_id, serial_id, serial, item_id,
                work_order_id, work_order_code, order_id, order_code,
                customer_id, customer_name, shipment_id, shipment_code,
                shipment_status, delivered_at, status, return_id, return_code,
                position, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
                     $14, $15, $16, $17, $18, $19, $20, $21, $22)
             RETURNING *`,
            [
              row.id,
              tenantId,
              row.recallId,
              row.serialId,
              row.serial,
              row.itemId,
              row.workOrderId,
              row.workOrderCode,
              row.orderId,
              row.orderCode,
              row.customerId,
              row.customerName,
              row.shipmentId,
              row.shipmentCode,
              row.shipmentStatus,
              row.deliveredAt,
              row.status,
              row.returnId,
              row.returnCode,
              row.position,
              row.createdAt,
              row.updatedAt,
            ],
          );
        }
        await this.audit(
          client,
          tenantId,
          actor,
          "recall.declared",
          recallCase.id,
          input.reason,
          {
            code: recallCase.code,
            lotId: recallCase.lotId,
            lotCode: recallCase.lotCode,
            itemId: recallCase.itemId,
            affectedCount: serialRows.length,
            quarantinedLotQty: recallCase.quarantinedLotQty,
          },
          "manufacturing.recall_declared",
        );
      });
    } catch (err: unknown) {
      // A concurrent declare won the one-open-case-per-lot (or caller
      // key) race: fall through to the replay path with the winner.
      if (!isUniqueViolation(err)) throw err;
      ctx = await this.loadCtx(this.pool, tenantId);
      const winner =
        (input.idempotencyKey
          ? ctx.cases.find((c) => c.idempotencyKey === input.idempotencyKey)
          : undefined) ?? ctx.cases.find((c) => c.lotId === input.lotId && c.status === "open");
      if (!winner) throw err;
      await this.applyBlocks(tenantId, ctx, winner, token);
      return this.caseView(ctx, winner);
    }

    ctx = {
      ...ctx,
      cases: [...ctx.cases, recallCase],
      recallSerials: [...ctx.recallSerials, ...serialRows],
    };
    // (4) Block affected serials from shipping in Orders.
    await this.applyBlocks(tenantId, ctx, recallCase, token);
    return this.caseView(ctx, recallCase);
  }

  async listRecalls(tenantId: string): Promise<RecallCase[]> {
    const ctx = await this.loadCtx(this.pool, tenantId);
    return ctx.cases.map((c) => this.caseView(ctx, c));
  }

  async getRecall(tenantId: string, recallId: string): Promise<RecallCase> {
    const ctx = await this.loadCtx(this.pool, tenantId);
    return this.caseView(ctx, this.findCase(ctx, recallId));
  }

  async createReturn(
    tenantId: string,
    recallId: string,
    body: unknown,
    actor: RecallActor,
    token: string,
  ): Promise<RecallReturnResult> {
    const input = parseBody(RecallReturnRequestSchema, body);
    const ctx = await this.loadCtx(this.pool, tenantId);
    const recallCase = this.findCase(ctx, recallId);
    const row = ctx.recallSerials.find(
      (s) => s.recallId === recallCase.id && s.serial === input.serial,
    );
    if (!row) {
      throw notFound(
        "RECALL_SERIAL_NOT_FOUND",
        `serial ${input.serial} is not part of recall ${recallCase.code}`,
      );
    }
    // Replay: already received into quarantine against this case.
    if (row.status === "returned_quarantine" && row.returnId) {
      const result: RecallReturnResult = {
        recallId: recallCase.id,
        serial: row.serial,
        returnId: row.returnId,
        status: row.status,
      };
      if (row.returnCode) result.returnCode = row.returnCode;
      return result;
    }
    if (!row.orderId) {
      throw conflict(
        "RECALL_SERIAL_NOT_SHIPPED",
        `serial ${row.serial} was never shipped, so there is no customer return to receive`,
      );
    }

    let orderReturn;
    try {
      orderReturn = await this.client.createOrderReturn(
        tenantId,
        row.orderId,
        {
          serial: row.serial,
          reason: input.reason ?? `Recall ${recallCase.code}: ${recallCase.reason}`,
          ...(input.warehouseId ? { warehouseId: input.warehouseId } : {}),
        },
        token,
      );
    } catch (err: unknown) {
      throw upstreamFailed(err);
    }

    const ts = nowIso();
    await this.withTransaction(async (client) => {
      await client.query(
        `UPDATE recall_serials SET status = $3, return_id = $4, return_code = $5, updated_at = $6
          WHERE tenant_id = $1 AND id = $2 RETURNING *`,
        [tenantId, row.id, "returned_quarantine", orderReturn.id, orderReturn.code ?? null, ts],
      );
      await this.audit(client, tenantId, actor, "recall.return_received", recallCase.id, null, {
        code: recallCase.code,
        serial: row.serial,
        orderId: row.orderId,
        returnId: orderReturn.id,
        returnCode: orderReturn.code ?? null,
      });
    });

    const result: RecallReturnResult = {
      recallId: recallCase.id,
      serial: row.serial,
      returnId: orderReturn.id,
      status: "returned_quarantine",
    };
    if (orderReturn.code) result.returnCode = orderReturn.code;
    return result;
  }

  /**
   * Record the audited QC disposition of a returned recalled serial
   * (M7 R-4): Orders calls this synchronously from return QC fail
   * (scrap/repair) so every recall case containing the serial marks
   * it `disposed` in the same request — the case must reflect the
   * disposition, never lag behind it. Idempotent: a replay returns
   * the same result and writes no second audit row.
   */
  async recordDisposition(
    tenantId: string,
    body: unknown,
    actor: RecallActor,
  ): Promise<RecallDispositionResult> {
    const input = parseBody(RecallDispositionRequestSchema, body);
    const ctx = await this.loadCtx(this.pool, tenantId);
    const rows = ctx.recallSerials.filter((s) => s.serial === input.serial);
    if (rows.length === 0) {
      throw notFound(
        "RECALL_SERIAL_NOT_FOUND",
        `serial ${input.serial} is not part of any recall case`,
      );
    }
    const pending = rows.filter((s) => s.status !== "disposed");
    if (pending.length > 0) {
      const ts = nowIso();
      await this.withTransaction(async (client) => {
        for (const row of pending) {
          await client.query(
            `UPDATE recall_serials SET status = $3, updated_at = $4
              WHERE tenant_id = $1 AND id = $2 RETURNING *`,
            [tenantId, row.id, "disposed", ts],
          );
          const recallCase = ctx.cases.find((c) => c.id === row.recallId);
          await this.audit(
            client,
            tenantId,
            actor,
            "recall.serial_disposed",
            row.recallId,
            input.reason ?? null,
            {
              code: recallCase?.code ?? null,
              serial: row.serial,
              disposition: input.disposition,
              returnId: input.returnId ?? row.returnId,
            },
          );
        }
      });
    }
    return {
      serial: input.serial,
      status: "disposed",
      recallIds: [...new Set(rows.map((s) => s.recallId))],
    };
  }

  async createRefund(
    tenantId: string,
    recallId: string,
    body: unknown,
    actor: RecallActor,
    token: string,
  ): Promise<RecallRefundResult> {
    const input = parseBody(RecallRefundRequestSchema, body);
    const ctx = await this.loadCtx(this.pool, tenantId);
    const recallCase = this.findCase(ctx, recallId);
    const affected = ctx.recallSerials.some(
      (s) => s.recallId === recallCase.id && s.orderId === input.orderId,
    );
    if (!affected) {
      throw conflict(
        "RECALL_ORDER_NOT_AFFECTED",
        `order ${input.orderId} has no serials in recall ${recallCase.code}`,
      );
    }

    // Finance is idempotent by key, so a replay returns the same
    // refund with its current status; the local link + audit are
    // written only the first time.
    let refund;
    try {
      refund = await this.client.createRefund(
        tenantId,
        {
          orderId: input.orderId,
          amount: input.amount,
          currency: "VND",
          reason: input.reason,
          idempotencyKey: input.idempotencyKey,
          recallId: recallCase.id,
        },
        token,
      );
    } catch (err: unknown) {
      throw upstreamFailed(err);
    }

    const linked = ctx.refundLinks.some((l) => l.idempotencyKey === input.idempotencyKey);
    if (!linked) {
      try {
        await this.withTransaction(async (client) => {
          await client.query(
            `INSERT INTO recall_refunds
               (id, tenant_id, recall_id, order_id, refund_id, amount, idempotency_key, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING *`,
            [
              randomUUID(),
              tenantId,
              recallCase.id,
              input.orderId,
              refund.id,
              input.amount,
              input.idempotencyKey,
              nowIso(),
            ],
          );
          await this.audit(
            client,
            tenantId,
            actor,
            "recall.refund_requested",
            recallCase.id,
            input.reason,
            {
              code: recallCase.code,
              orderId: input.orderId,
              refundId: refund.id,
              amount: input.amount,
              status: refund.status,
            },
          );
        });
      } catch (err: unknown) {
        // Concurrent replay inserted the link first; the refund itself
        // is the same idempotent record either way.
        if (!isUniqueViolation(err)) throw err;
      }
    }

    return {
      recallId: recallCase.id,
      refundId: refund.id,
      orderId: refund.orderId ?? input.orderId,
      amount: Number(refund.amount ?? input.amount),
      status: refund.status,
    };
  }
}
