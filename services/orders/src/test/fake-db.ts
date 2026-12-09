import type { Pool } from "pg";

/**
 * In-memory fake of the orders DB, answering the exact SQL the M2 sales
 * code issues (same pattern as the partners specs). Rows are plain
 * objects with snake_case columns, jsonb columns stored parsed, dates
 * as Date objects. The store is exposed so tests can seed saga rows
 * with a step_started_at in the past (timeout sweeper).
 */

export type Row = Record<string, unknown>;

export interface FakeDb {
  quotes: Row[];
  quoteLines: Row[];
  orders: Row[];
  orderLines: Row[];
  revisions: Row[];
  demands: Row[];
  sagas: Row[];
  outbox: Row[];
  inbox: Row[];
  auditLog: Row[];
  shipments: Row[];
  shipmentLines: Row[];
  shipmentSerials: Row[];
  orderReturns: Row[];
  counters: Row[];
}

const FIXED_NOW = new Date("2026-12-04T00:00:00.000Z");

export function createFakeDb(): FakeDb {
  return {
    quotes: [],
    quoteLines: [],
    orders: [],
    orderLines: [],
    revisions: [],
    demands: [],
    sagas: [],
    outbox: [],
    inbox: [],
    auditLog: [],
    shipments: [],
    shipmentLines: [],
    shipmentSerials: [],
    orderReturns: [],
    counters: [],
  };
}

function maybeParse(value: unknown): unknown {
  if (typeof value === "string" && (value.startsWith("{") || value.startsWith("["))) {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

/** Fake pg Pool answering the sales/saga/relay SQL. */
export function fakePool(db: FakeDb): Pool {
  const seq: Record<string, number> = {};
  // UUID-shaped ids so contract Zod schemas (z.string().uuid()) accept
  // them, while staying deterministic per table.
  const nextId = (table: string): string => {
    seq[table] = (seq[table] ?? 0) + 1;
    const tableNo = Math.abs([...table].reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 0));
    const suffix = String(tableNo * 100000 + seq[table])
      .padStart(12, "0")
      .slice(-12);
    return `00000000-0000-4000-8000-${suffix}`;
  };

  const query = async (
    sql: string,
    params: unknown[] = [],
  ): Promise<{ rows: Row[]; rowCount: number }> => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    const [p0, p1, p2, p3, p4, p5, p6, p7, p8, p9, p10] = params as unknown[];

    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(normalized)) return { rows: [], rowCount: 0 };
    if (normalized.startsWith("SELECT pg_advisory_xact_lock")) {
      return { rows: [{ pg_advisory_xact_lock: "" }], rowCount: 1 };
    }

    // -- quotes ---------------------------------------------------------
    if (normalized.startsWith("INSERT INTO quotes")) {
      const row: Row = {
        id: nextId("quote"),
        tenant_id: p0,
        partner_id: p1,
        code: p2,
        status: "draft",
        currency: p3,
        total_amount: p4,
        created_at: FIXED_NOW,
        updated_at: FIXED_NOW,
      };
      db.quotes.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO quote_lines")) {
      const row: Row = {
        id: nextId("quote-line"),
        quote_id: p0,
        item_id: p1,
        item_code: p2,
        position: p3 ?? null,
        qty: p4,
        unit_price: p5,
        line_total: p6,
        uom: p7 ?? null,
        conversion_factor: p8 ?? null,
        uom_qty: p9 ?? null,
        base_qty: p10 ?? null,
      };
      db.quoteLines.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT * FROM quotes WHERE tenant_id = $1 AND id = $2")) {
      const rows = db.quotes.filter((r) => r["tenant_id"] === p0 && r["id"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM quotes WHERE tenant_id = $1")) {
      const rows = [...db.quotes]
        .filter((r) => r["tenant_id"] === p0)
        .sort((a, b) => String(a["id"]).localeCompare(String(b["id"])));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM quote_lines WHERE quote_id = $1")) {
      const rows = db.quoteLines
        .filter((r) => r["quote_id"] === p0)
        .sort(
          (a, b) =>
            (a["position"] == null ? Number.MAX_SAFE_INTEGER : Number(a["position"])) -
              (b["position"] == null ? Number.MAX_SAFE_INTEGER : Number(b["position"])) ||
            String(a["id"]).localeCompare(String(b["id"])),
        );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("UPDATE quotes SET status = 'confirmed'")) {
      const row = db.quotes.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "confirmed";
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }

    // -- orders ---------------------------------------------------------
    if (normalized.startsWith("SELECT id FROM quotes WHERE tenant_id = $1 AND id = $2")) {
      const rows = db.quotes.filter((r) => r["tenant_id"] === p0 && r["id"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("INSERT INTO sales_orders")) {
      const row: Row = {
        id: nextId("order"),
        tenant_id: p0,
        partner_id: p1,
        quote_id: p2,
        code: p3,
        status: "draft",
        currency: p4,
        total_amount: p5,
        current_revision: 1,
        shortage: false,
        created_at: FIXED_NOW,
        updated_at: FIXED_NOW,
      };
      db.orders.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO order_lines")) {
      const row: Row = {
        id: nextId("line"),
        order_id: p0,
        item_id: p1,
        item_code: p2,
        position: p3,
        qty_ordered: p4,
        qty_reserved: 0,
        qty_shipped: 0,
        qty_returned: 0,
        qty_cancelled: 0,
        unit_price: p5,
        line_total: p6,
        uom: p7 ?? null,
        conversion_factor: p8 ?? null,
        uom_qty: p9 ?? null,
        base_qty: p10 ?? null,
        reservation_id: null,
      };
      db.orderLines.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO order_revisions")) {
      // Two call shapes: create (VALUES ($1, 1, $2, $3): 3 params) and
      // revise (VALUES ($1, $2, $3, $4): 4 params).
      const fourParams = params.length === 4;
      const row: Row = {
        id: nextId("revision"),
        order_id: p0,
        revision: fourParams ? p1 : 1,
        lines: maybeParse(fourParams ? p2 : p1),
        total_amount: fourParams ? p3 : p2,
        created_at: FIXED_NOW,
      };
      db.revisions.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT * FROM sales_orders WHERE tenant_id = $1 AND id = $2")) {
      const rows = db.orders.filter((r) => r["tenant_id"] === p0 && r["id"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM sales_orders WHERE tenant_id = $1")) {
      const rows = [...db.orders]
        .filter((r) => r["tenant_id"] === p0)
        .sort((a, b) => String(a["id"]).localeCompare(String(b["id"])));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM sales_orders WHERE id = $1")) {
      const rows = db.orders.filter((r) => r["id"] === p0);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT id FROM sales_orders WHERE tenant_id = $1 AND id = $2")) {
      const rows = db.orders.filter((r) => r["tenant_id"] === p0 && r["id"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM order_lines WHERE order_id = $1 ORDER BY")) {
      const rows = db.orderLines
        .filter((r) => r["order_id"] === p0)
        .sort(
          (a, b) =>
            Number(a["position"]) - Number(b["position"]) ||
            String(a["id"]).localeCompare(String(b["id"])),
        );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT reservation_id FROM order_lines WHERE order_id = $1 AND")) {
      const rows = db.orderLines.filter(
        (r) => r["order_id"] === p0 && r["reservation_id"] !== null,
      );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT reservation_id FROM order_lines WHERE order_id = $1")) {
      const rows = db.orderLines.filter((r) => r["order_id"] === p0);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("UPDATE sales_orders SET status = 'confirmed'")) {
      const row = db.orders.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "confirmed";
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE sales_orders SET total_amount = $1")) {
      const row = db.orders.find((r) => r["id"] === p2);
      if (!row) return { rows: [], rowCount: 0 };
      row["total_amount"] = p0;
      row["current_revision"] = p1;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE sales_orders SET status = $1")) {
      const row = db.orders.find((r) => r["id"] === p1);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = p0;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE sales_orders SET status = 'reserved'")) {
      const row = db.orders.find((r) => r["id"] === p0);
      if (!row || row["status"] !== "confirmed") return { rows: [], rowCount: 0 };
      row["status"] = "reserved";
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE sales_orders SET shortage = true")) {
      const row = db.orders.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["shortage"] = true;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE order_lines SET item_id = $1")) {
      const row = db.orderLines.find((r) => r["id"] === params[11]);
      if (!row) return { rows: [], rowCount: 0 };
      row["item_id"] = p0;
      row["item_code"] = p1;
      row["position"] = p2;
      row["qty_ordered"] = p3;
      row["qty_reserved"] = p4;
      row["unit_price"] = p5;
      row["line_total"] = p6;
      row["uom"] = p7 ?? null;
      row["conversion_factor"] = p8 ?? null;
      row["uom_qty"] = p9 ?? null;
      row["base_qty"] = p10 ?? null;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("DELETE FROM order_lines WHERE id = $1")) {
      const index = db.orderLines.findIndex((r) => r["id"] === p0);
      if (index === -1) return { rows: [], rowCount: 0 };
      db.orderLines.splice(index, 1);
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE order_lines SET qty_shipped = qty_shipped + $1")) {
      const row = db.orderLines.find((r) => r["id"] === p1);
      if (!row) return { rows: [], rowCount: 0 };
      row["qty_shipped"] = Number(row["qty_shipped"]) + Number(p0);
      // Shipping consumes the reservation (same invariant as the real
      // SQL: reserved must stay <= ordered - shipped - cancelled).
      row["qty_reserved"] = Math.max(Number(row["qty_reserved"]) - Number(p0), 0);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE order_lines SET qty_cancelled = qty_ordered")) {
      const rows = db.orderLines.filter((r) => r["order_id"] === p0);
      for (const row of rows) {
        row["qty_cancelled"] =
          Number(row["qty_ordered"]) - Number(row["qty_shipped"]) - Number(row["qty_returned"]);
        row["qty_reserved"] = 0;
      }
      return { rows: [], rowCount: rows.length };
    }
    if (normalized.startsWith("UPDATE order_lines SET qty_reserved = LEAST")) {
      const row = db.orderLines.find((r) => r["id"] === p2);
      if (!row) return { rows: [], rowCount: 0 };
      const max =
        Number(row["qty_ordered"]) - Number(row["qty_shipped"]) - Number(row["qty_cancelled"]);
      row["qty_reserved"] = Math.min(Number(row["qty_reserved"]) + Number(p0), max);
      row["reservation_id"] = p1;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE order_lines SET qty_reserved = 0, reservation_id = NULL")) {
      // Two shapes share this prefix: applyReservationReleased filters
      // by order AND reservation ($1, $2); the saga sweeper clears every
      // line of the order ($1 only). Real Postgres applies each WHERE
      // clause as written; mirror that here.
      const rows = normalized.includes("AND reservation_id")
        ? db.orderLines.filter((r) => r["order_id"] === p0 && r["reservation_id"] === p1)
        : db.orderLines.filter((r) => r["order_id"] === p0);
      for (const row of rows) {
        row["qty_reserved"] = 0;
        row["reservation_id"] = null;
      }
      return { rows: [], rowCount: rows.length };
    }

    // -- revisions / demands -------------------------------------------
    if (normalized.startsWith("SELECT * FROM order_revisions WHERE order_id = $1 AND revision")) {
      const rows = db.revisions.filter((r) => r["order_id"] === p0 && r["revision"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM order_revisions WHERE order_id = $1")) {
      const rows = db.revisions
        .filter((r) => r["order_id"] === p0)
        .sort((a, b) => Number(a["revision"]) - Number(b["revision"]));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM demands WHERE tenant_id = $1")) {
      const rows = db.demands
        .filter((r) => r["tenant_id"] === p0 && (p1 === undefined || r["order_id"] === p1))
        .sort((a, b) => String(a["id"]).localeCompare(String(b["id"])));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT id FROM demands WHERE order_id = $1")) {
      const rows = db.demands.filter(
        (r) => r["order_id"] === p0 && r["item_id"] === p1 && r["status"] === "open",
      );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("INSERT INTO demands")) {
      const row: Row = {
        id: nextId("demand"),
        tenant_id: p0,
        order_id: p1,
        order_line_id: p2,
        item_id: p3,
        qty: p4,
        kind: p5,
        reason: p6,
        status: "open",
        created_at: FIXED_NOW,
      };
      db.demands.push(row);
      return { rows: [row], rowCount: 1 };
    }

    // -- sagas ----------------------------------------------------------
    if (normalized.startsWith("SELECT * FROM saga_instances WHERE correlation_id = $1")) {
      const rows = db.sagas.filter((r) => r["correlation_id"] === p0);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM saga_instances WHERE order_id = $1 ORDER BY")) {
      const rows = db.sagas
        .filter((r) => r["order_id"] === p0)
        .sort(
          (a, b) =>
            new Date(a["step_started_at"] as Date).getTime() -
              new Date(b["step_started_at"] as Date).getTime() ||
            String(a["id"]).localeCompare(String(b["id"])),
        )
        .slice(0, 1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM saga_instances WHERE order_id = $1 AND status")) {
      const rows = db.sagas
        .filter((r) => r["order_id"] === p0 && r["status"] === "in_progress")
        .sort(
          (a, b) =>
            new Date(a["step_started_at"] as Date).getTime() -
              new Date(b["step_started_at"] as Date).getTime() ||
            String(a["id"]).localeCompare(String(b["id"])),
        )
        .slice(0, 1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM saga_instances WHERE status = 'in_progress'")) {
      const cutoff = new Date(p0 as string).getTime();
      const rows = db.sagas
        .filter(
          (r) =>
            r["status"] === "in_progress" &&
            new Date(r["step_started_at"] as Date).getTime() < cutoff,
        )
        .sort(
          (a, b) =>
            new Date(a["step_started_at"] as Date).getTime() -
            new Date(b["step_started_at"] as Date).getTime(),
        );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM saga_instances WHERE id = $1")) {
      const rows = db.sagas.filter((r) => r["id"] === p0);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT status FROM saga_instances WHERE order_id = $1")) {
      const rows = db.sagas
        .filter((r) => r["order_id"] === p0)
        .sort(
          (a, b) =>
            new Date(b["step_started_at"] as Date).getTime() -
              new Date(a["step_started_at"] as Date).getTime() ||
            String(b["id"]).localeCompare(String(a["id"])),
        )
        .slice(0, 1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("INSERT INTO saga_instances")) {
      const row: Row = {
        id: nextId("saga"),
        tenant_id: p0,
        order_id: p1,
        correlation_id: p2,
        status: "in_progress",
        current_step: "reserve",
        reservation_id: null,
        payment_id: null,
        failure_reason: null,
        // Real wall-clock time: the sweeper compares this against now,
        // so a fixed past date would make every saga look timed out.
        step_started_at: new Date(),
        updated_at: FIXED_NOW,
      };
      db.sagas.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE saga_instances SET reservation_id = $1")) {
      const row = db.sagas.find((r) => r["id"] === p1);
      if (!row) return { rows: [], rowCount: 0 };
      row["reservation_id"] = p0;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE saga_instances SET current_step = 'pay'")) {
      const row = db.sagas.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["current_step"] = "pay";
      row["step_started_at"] = new Date();
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE saga_instances SET status = 'shortage'")) {
      const row = db.sagas.find((r) => r["id"] === p1);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "shortage";
      row["failure_reason"] = p0;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE saga_instances SET status = 'completed', current_step")) {
      const row = db.sagas.find((r) => r["id"] === p1);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "completed";
      row["current_step"] = "done";
      row["payment_id"] = p0;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE saga_instances SET status = 'completed'")) {
      const row = db.sagas.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "completed";
      row["current_step"] = "done";
      return { rows: [row], rowCount: 1 };
    }
    if (
      normalized.startsWith(
        "UPDATE saga_instances SET status = 'failed', failure_reason = $1, updated_at",
      )
    ) {
      const row = db.sagas.find((r) => r["id"] === p1);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "failed";
      row["failure_reason"] = p0;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE saga_instances SET status = 'failed', failure_reason = $1")) {
      const row = db.sagas.find((r) => r["id"] === p1);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "failed";
      row["failure_reason"] = p0;
      return { rows: [row], rowCount: 1 };
    }
    if (
      normalized.startsWith(
        "UPDATE saga_instances SET status = 'failed', failure_reason = 'order cancelled'",
      )
    ) {
      const row = db.sagas.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "failed";
      row["failure_reason"] = "order cancelled";
      return { rows: [row], rowCount: 1 };
    }

    // -- outbox / inbox -------------------------------------------------
    if (normalized.startsWith("INSERT INTO outbox")) {
      const row: Row = {
        id: nextId("outbox"),
        event_id: p0,
        aggregate_type: p1,
        aggregate_id: p2,
        event_type: p3,
        payload: maybeParse(p4),
        created_at: FIXED_NOW,
        published_at: null,
      };
      db.outbox.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT id, event_id, event_type, payload FROM outbox")) {
      const rows = db.outbox
        .filter((r) => r["published_at"] === null)
        .sort(
          (a, b) =>
            new Date(a["created_at"] as Date).getTime() -
            new Date(b["created_at"] as Date).getTime(),
        )
        .slice(0, 100);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("UPDATE outbox SET published_at = now()")) {
      const row = db.outbox.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["published_at"] = new Date();
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT payload FROM inbox WHERE event_id = $1")) {
      const rows = db.inbox.filter((r) => r["event_id"] === p0);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("INSERT INTO inbox")) {
      // Two call shapes: ship idempotency (VALUES ($1, 'ship', $2):
      // 2 params) and consumer dedup (VALUES ($1, $2, $3): 3 params).
      const eventType = params.length === 3 ? p1 : "ship";
      const payloadValue = params.length === 3 ? p2 : p1;
      if (db.inbox.some((r) => r["event_id"] === p0)) {
        return { rows: [], rowCount: 0 };
      }
      const row: Row = {
        id: nextId("inbox"),
        event_id: p0,
        event_type: eventType,
        payload: maybeParse(payloadValue),
        processed_at: FIXED_NOW,
      };
      db.inbox.push(row);
      return { rows: [row], rowCount: 1 };
    }

    // -- audit ----------------------------------------------------------
    if (normalized.startsWith("INSERT INTO audit_log")) {
      // Conversion insert inlines the action literal; params are
      // (tenant, actor_user_id, actor_role, resource_type, resource_id,
      // details). Delivery audit passes the action as a param:
      // (tenant, actor_user_id, actor_role, action, resource_type,
      // resource_id, reason, details).
      const delivery = params.length === 8;
      const row: Row = {
        id: nextId("audit"),
        tenant_id: p0,
        actor_user_id: p1,
        actor_role: p2,
        action: delivery ? p3 : "unit_conversion.recorded",
        resource_type: delivery ? p4 : p3,
        resource_id: delivery ? p5 : p4,
        reason: delivery ? p6 : null,
        correlation_id: null,
        details: maybeParse(delivery ? params[7] : p5),
        occurred_at: FIXED_NOW,
      };
      db.auditLog.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT * FROM audit_log WHERE tenant_id = $1 AND resource_id")) {
      const rows = db.auditLog
        .filter((r) => r["tenant_id"] === p0 && r["resource_id"] === p1)
        .slice(0, Number(p2 ?? 100));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM audit_log WHERE tenant_id = $1")) {
      const rows = db.auditLog.filter((r) => r["tenant_id"] === p0).slice(0, Number(p1 ?? 100));
      return { rows, rowCount: rows.length };
    }

    // -- delivery (M5) --------------------------------------------------
    if (normalized.startsWith("INSERT INTO counters")) {
      let row = db.counters.find((r) => r["tenant_id"] === p0 && r["name"] === p1);
      if (!row) {
        row = { tenant_id: p0, name: p1, value: 0 };
        db.counters.push(row);
      }
      row["value"] = Number(row["value"]) + 1;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT code FROM shipments")) {
      const rows = db.shipments.filter((r) => r["tenant_id"] === p0);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT code FROM order_returns")) {
      const rows = db.orderReturns.filter((r) => r["tenant_id"] === p0);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("INSERT INTO shipments")) {
      const row: Row = {
        id: nextId("ship"),
        tenant_id: p0,
        order_id: p1,
        code: p2,
        status: "in_transit",
        carrier: p3,
        tracking_code: p4,
        idempotency_key: p5,
        request_payload: maybeParse(p6),
        pod_receiver_name: null,
        pod_delivered_at: null,
        pod_evidence_ref: null,
        failure_reason: null,
        attempts: 0,
        created_at: FIXED_NOW,
        updated_at: FIXED_NOW,
      };
      db.shipments.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT * FROM shipments WHERE tenant_id = $1 AND idempotency_key")) {
      const rows = db.shipments.filter((r) => r["tenant_id"] === p0 && r["idempotency_key"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM shipments WHERE tenant_id = $1 AND id = $2")) {
      const rows = db.shipments.filter((r) => r["tenant_id"] === p0 && r["id"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM shipments WHERE tenant_id = $1 AND order_id = $2")) {
      const rows = db.shipments.filter((r) => r["tenant_id"] === p0 && r["order_id"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM shipments WHERE tenant_id = $1")) {
      const rows = db.shipments.filter((r) => r["tenant_id"] === p0);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("INSERT INTO shipment_lines")) {
      const row: Row = {
        id: nextId("sline"),
        tenant_id: p0,
        shipment_id: p1,
        order_line_id: p2,
        item_id: p3,
        position: p4,
        qty: p5,
        reservation_id: p6,
        warehouse_id: p7,
        created_at: FIXED_NOW,
      };
      db.shipmentLines.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT * FROM shipment_lines WHERE shipment_id = $1")) {
      const rows = db.shipmentLines
        .filter((r) => r["shipment_id"] === p0)
        .sort((a, b) => Number(a["position"]) - Number(b["position"]));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM shipment_lines WHERE id = $1")) {
      const rows = db.shipmentLines.filter((r) => r["id"] === p0);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("INSERT INTO shipment_serials")) {
      const row: Row = {
        id: nextId("sser"),
        tenant_id: p0,
        shipment_id: p1,
        shipment_line_id: p2,
        serial: p3,
        active: true,
        created_at: FIXED_NOW,
      };
      db.shipmentSerials.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT serial FROM shipment_serials")) {
      const serials = p1 as string[];
      const rows = db.shipmentSerials.filter(
        (r) => r["tenant_id"] === p0 && serials.includes(r["serial"] as string) && r["active"],
      );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM shipment_serials WHERE shipment_id = $1")) {
      const rows = db.shipmentSerials.filter((r) => r["shipment_id"] === p0);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM shipment_serials WHERE tenant_id = $1 AND serial")) {
      const rows = db.shipmentSerials.filter((r) => r["tenant_id"] === p0 && r["serial"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("UPDATE shipment_serials SET active = false WHERE tenant_id")) {
      const rows = db.shipmentSerials.filter(
        (r) => r["tenant_id"] === p0 && r["serial"] === p1 && r["shipment_id"] === p2,
      );
      for (const row of rows) row["active"] = false;
      return { rows: [], rowCount: rows.length };
    }
    if (normalized.startsWith("UPDATE shipment_serials SET active = false WHERE shipment_id")) {
      const rows = db.shipmentSerials.filter((r) => r["shipment_id"] === p0);
      for (const row of rows) row["active"] = false;
      return { rows: [], rowCount: rows.length };
    }
    if (normalized.startsWith("UPDATE shipments SET status = 'delivered'")) {
      const row = db.shipments.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "delivered";
      row["pod_receiver_name"] = p1;
      row["pod_delivered_at"] = p2;
      row["pod_evidence_ref"] = p3;
      row["failure_reason"] = null;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE shipments SET status = 'waiting'")) {
      const row = db.shipments.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "waiting";
      row["failure_reason"] = p1;
      row["attempts"] = Number(row["attempts"]) + 1;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE shipments SET status = 'in_transit'")) {
      const row = db.shipments.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "in_transit";
      row["failure_reason"] = null;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE shipments SET status = 'returned_to_stock'")) {
      const row = db.shipments.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "returned_to_stock";
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE order_lines SET qty_shipped = GREATEST")) {
      const row = db.orderLines.find((r) => r["id"] === p1);
      if (!row) return { rows: [], rowCount: 0 };
      row["qty_shipped"] = Math.max(Number(row["qty_shipped"]) - Number(p0), 0);
      row["qty_reserved"] = Number(row["qty_reserved"]) + Number(p0);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO order_returns")) {
      const row: Row = {
        id: p0,
        tenant_id: p1,
        order_id: p2,
        shipment_id: p3,
        shipment_line_id: p4,
        order_line_id: p5,
        item_id: p6,
        warehouse_id: p7,
        code: p8,
        serial: p9,
        reason: p10,
        status: "quarantine",
        qc_outcome: null,
        disposition: null,
        created_at: FIXED_NOW,
        updated_at: FIXED_NOW,
      };
      db.orderReturns.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT * FROM order_returns WHERE tenant_id = $1 AND serial")) {
      const rows = db.orderReturns.filter((r) => r["tenant_id"] === p0 && r["serial"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM order_returns WHERE tenant_id = $1 AND id = $2")) {
      const rows = db.orderReturns.filter((r) => r["tenant_id"] === p0 && r["id"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM order_returns WHERE tenant_id = $1 AND order_id")) {
      const rows = db.orderReturns.filter((r) => r["tenant_id"] === p0 && r["order_id"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM order_returns WHERE tenant_id = $1")) {
      const rows = db.orderReturns.filter((r) => r["tenant_id"] === p0);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("UPDATE order_returns SET status = $2")) {
      const row = db.orderReturns.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = p1;
      row["qc_outcome"] = p2;
      row["disposition"] = p3;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }

    throw new Error(`fake pool: unhandled SQL: ${sql}`);
  };

  const client = {
    query,
    release: () => undefined,
  };
  const pool = {
    query,
    connect: async () => client,
  };
  return pool as unknown as Pool;
}
