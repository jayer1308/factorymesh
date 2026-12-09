import type { Pool } from "pg";

/**
 * In-memory fake of the purchasing DB, answering the exact SQL the
 * purchasing code issues (same pattern as the orders fake-db). Rows are
 * plain objects with snake_case columns, dates as Date objects. The
 * store is exposed so tests can assert on audit rows and outbox events.
 */

export type Row = Record<string, unknown>;

export interface FakeDb {
  prs: Row[];
  prLines: Row[];
  pos: Row[];
  poLines: Row[];
  receipts: Row[];
  receiptLines: Row[];
  auditLog: Row[];
  outbox: Row[];
  overReceiptPolicies: Row[];
}

const FIXED_NOW = new Date("2026-12-04T00:00:00.000Z");

export function createFakeDb(): FakeDb {
  return {
    prs: [],
    prLines: [],
    pos: [],
    poLines: [],
    receipts: [],
    receiptLines: [],
    auditLog: [],
    outbox: [],
    overReceiptPolicies: [],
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

/** Fake pg Pool answering the purchasing SQL. */
export function fakePool(db: FakeDb): Pool {
  const seq: Record<string, number> = {};
  // UUID-shaped ids so contract Zod schemas (z.string().uuid()) accept
  // them, while staying deterministic per table.
  const nextId = (table: string): string => {
    seq[table] = (seq[table] ?? 0) + 1;
    // Keep the numeric part small: the raw char-code hash overflows
    // JS number precision for long table names ("receipt-line" hashes
    // to ~3e18, and String() of the product renders in scientific
    // notation, which is not a UUID). Modulo keeps it < 1e12.
    const tableNo = Math.abs([...table].reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 0)) % 1000;
    const suffix = String(tableNo * 1000000000 + seq[table])
      .padStart(12, "0")
      .slice(-12);
    return `00000000-0000-4000-8000-${suffix}`;
  };

  const query = async (
    sql: string,
    params: unknown[] = [],
  ): Promise<{ rows: Row[]; rowCount: number }> => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    const [p0, p1, p2, p3, p4, p5, p6, p7, p8, p9, p10, p11, p12, p13, p14] = params as unknown[];

    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(normalized)) return { rows: [], rowCount: 0 };

    // -- purchase requisitions -------------------------------------------
    if (normalized.startsWith("INSERT INTO purchase_requisitions")) {
      const row: Row = {
        id: nextId("pr"),
        tenant_id: p0,
        supplier_id: p1,
        code: p2,
        status: "draft",
        requested_by: p3,
        approved_by: null,
        total_amount: p4,
        created_at: FIXED_NOW,
        updated_at: FIXED_NOW,
      };
      db.prs.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO pr_lines")) {
      const row: Row = {
        id: nextId("pr-line"),
        pr_id: p0,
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
      db.prLines.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (
      normalized.startsWith("SELECT * FROM purchase_requisitions WHERE tenant_id = $1 AND id = $2")
    ) {
      const rows = db.prs.filter((r) => r["tenant_id"] === p0 && r["id"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM purchase_requisitions WHERE tenant_id = $1")) {
      const rows = [...db.prs]
        .filter((r) => r["tenant_id"] === p0)
        .sort((a, b) => String(a["id"]).localeCompare(String(b["id"])));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM pr_lines WHERE pr_id = $1")) {
      const rows = db.prLines
        .filter((r) => r["pr_id"] === p0)
        .sort(
          (a, b) =>
            (a["position"] == null ? Number.MAX_SAFE_INTEGER : Number(a["position"])) -
              (b["position"] == null ? Number.MAX_SAFE_INTEGER : Number(b["position"])) ||
            String(a["id"]).localeCompare(String(b["id"])),
        );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("UPDATE purchase_requisitions SET status = 'approved'")) {
      const row = db.prs.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "approved";
      row["approved_by"] = p1;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE purchase_requisitions SET status = 'converted'")) {
      const row = db.prs.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = "converted";
      row["updated_at"] = FIXED_NOW;
      return { rows: [], rowCount: 1 };
    }

    // -- purchase orders --------------------------------------------------
    if (normalized.startsWith("INSERT INTO purchase_orders")) {
      const row: Row = {
        id: nextId("po"),
        tenant_id: p0,
        pr_id: p1,
        supplier_id: p2,
        code: p3,
        status: "open",
        total_amount: p4,
        created_at: FIXED_NOW,
        updated_at: FIXED_NOW,
      };
      db.pos.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO po_lines")) {
      const row: Row = {
        id: nextId("po-line"),
        po_id: p0,
        pr_line_id: p1,
        item_id: p2,
        item_code: p3,
        position: p4 ?? null,
        qty_ordered: p5,
        qty_received: 0,
        qty_qc_passed: 0,
        qty_qc_failed: 0,
        qty_cancelled: 0,
        unit_price: p6,
        line_total: p7,
        uom: p8 ?? null,
        conversion_factor: p9 ?? null,
        uom_qty: p10 ?? null,
        base_qty: p11 ?? null,
      };
      db.poLines.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT * FROM purchase_orders WHERE tenant_id = $1 AND id = $2")) {
      const rows = db.pos.filter((r) => r["tenant_id"] === p0 && r["id"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM purchase_orders WHERE tenant_id = $1")) {
      const rows = [...db.pos]
        .filter((r) => r["tenant_id"] === p0)
        .sort((a, b) => String(a["id"]).localeCompare(String(b["id"])));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM po_lines WHERE po_id = $1")) {
      const rows = db.poLines
        .filter((r) => r["po_id"] === p0)
        .sort(
          (a, b) =>
            (a["position"] == null ? Number.MAX_SAFE_INTEGER : Number(a["position"])) -
              (b["position"] == null ? Number.MAX_SAFE_INTEGER : Number(b["position"])) ||
            String(a["id"]).localeCompare(String(b["id"])),
        );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("UPDATE purchase_orders SET status = $2")) {
      const row = db.pos.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = p1;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE po_lines SET qty_received = $2")) {
      const row = db.poLines.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["qty_received"] = p1;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE po_lines SET qty_cancelled = $2")) {
      const row = db.poLines.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["qty_cancelled"] = p1;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE po_lines SET qty_qc_passed = $2")) {
      const row = db.poLines.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["qty_qc_passed"] = p1;
      row["qty_qc_failed"] = p2;
      return { rows: [row], rowCount: 1 };
    }

    // -- receipts ---------------------------------------------------------
    if (normalized.startsWith("INSERT INTO receipts")) {
      const row: Row = {
        id: nextId("receipt"),
        tenant_id: p0,
        po_id: p1,
        code: p2,
        status: "pending_qc",
        created_at: FIXED_NOW,
        updated_at: FIXED_NOW,
      };
      db.receipts.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO receipt_lines")) {
      const row: Row = {
        id: nextId("receipt-line"),
        receipt_id: p0,
        po_line_id: p1,
        item_id: p2,
        warehouse_id: p3,
        position: p4 ?? null,
        qty_received: p5,
        uom: p6 ?? null,
        conversion_factor: p7 ?? null,
        uom_qty: p8 ?? null,
        base_qty: p9 ?? null,
        qty_ordered: p10 ?? null,
        qty_over_received: p11 ?? null,
        over_receipt_reason: p12 ?? null,
        tolerance_policy_version: p13 ?? null,
        tolerance_percent: p14 ?? null,
        qty_qc_passed: 0,
        qty_qc_failed: 0,
        qty_disposed: 0,
        qc_result: "pending",
        disposition: null,
        decided_by: null,
        reason: null,
        created_at: FIXED_NOW,
        updated_at: FIXED_NOW,
      };
      db.receiptLines.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT * FROM receipts WHERE tenant_id = $1 AND id = $2")) {
      const rows = db.receipts.filter((r) => r["tenant_id"] === p0 && r["id"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM receipts WHERE tenant_id = $1 AND po_id = $2")) {
      const rows = db.receipts
        .filter((r) => r["tenant_id"] === p0 && r["po_id"] === p1)
        .sort((a, b) => String(a["id"]).localeCompare(String(b["id"])));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM receipts WHERE tenant_id = $1")) {
      const rows = [...db.receipts]
        .filter((r) => r["tenant_id"] === p0)
        .sort((a, b) => String(a["id"]).localeCompare(String(b["id"])));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM receipt_lines WHERE receipt_id = $1")) {
      const rows = db.receiptLines
        .filter((r) => r["receipt_id"] === p0)
        .sort(
          (a, b) =>
            (a["position"] == null ? Number.MAX_SAFE_INTEGER : Number(a["position"])) -
              (b["position"] == null ? Number.MAX_SAFE_INTEGER : Number(b["position"])) ||
            String(a["id"]).localeCompare(String(b["id"])),
        );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("UPDATE receipt_lines SET qc_result = $2")) {
      const row = db.receiptLines.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["qc_result"] = p1;
      row["qty_qc_passed"] = p2;
      row["qty_qc_failed"] = p3;
      row["decided_by"] = p4;
      row["reason"] = p5;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE receipt_lines SET disposition = $2")) {
      const row = db.receiptLines.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["disposition"] = p1;
      row["qty_disposed"] = p2;
      row["decided_by"] = p3;
      row["reason"] = p4;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE receipts SET status = $2")) {
      const row = db.receipts.find((r) => r["id"] === p0);
      if (!row) return { rows: [], rowCount: 0 };
      row["status"] = p1;
      row["updated_at"] = FIXED_NOW;
      return { rows: [row], rowCount: 1 };
    }

    // -- over-receipt policy ----------------------------------------------
    if (normalized.startsWith("INSERT INTO over_receipt_policies")) {
      // Upsert: version starts at 1, increments on every change.
      const existing = db.overReceiptPolicies.find((r) => r["tenant_id"] === p0);
      if (existing) {
        existing["tolerance_percent"] = p1;
        existing["max_over_qty"] = p2 ?? null;
        existing["version"] = Number(existing["version"]) + 1;
        existing["updated_by"] = p3;
        existing["updated_at"] = FIXED_NOW;
        return { rows: [existing], rowCount: 1 };
      }
      const row: Row = {
        tenant_id: p0,
        tolerance_percent: p1,
        max_over_qty: p2 ?? null,
        version: 1,
        updated_by: p3,
        created_at: FIXED_NOW,
        updated_at: FIXED_NOW,
      };
      db.overReceiptPolicies.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT * FROM over_receipt_policies WHERE tenant_id = $1")) {
      const rows = db.overReceiptPolicies.filter((r) => r["tenant_id"] === p0);
      return { rows, rowCount: rows.length };
    }

    // -- audit log --------------------------------------------------------
    if (normalized.startsWith("INSERT INTO audit_log")) {
      const row: Row = {
        id: nextId("audit"),
        tenant_id: p0,
        actor_user_id: p1,
        actor_role: p2,
        action: p3,
        resource_type: p4,
        resource_id: p5,
        reason: p6,
        correlation_id: p7,
        details: maybeParse(p8 ?? null),
        occurred_at: FIXED_NOW,
      };
      db.auditLog.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (
      normalized.startsWith("SELECT * FROM audit_log WHERE tenant_id = $1 AND resource_id = $2")
    ) {
      const rows = db.auditLog
        .filter((r) => r["tenant_id"] === p0 && r["resource_id"] === p1)
        .sort((a, b) => String(b["id"]).localeCompare(String(a["id"])))
        .slice(0, Number(p2 ?? 100));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM audit_log WHERE tenant_id = $1")) {
      const rows = db.auditLog
        .filter((r) => r["tenant_id"] === p0)
        .sort((a, b) => String(b["id"]).localeCompare(String(a["id"])))
        .slice(0, Number(p1 ?? 100));
      return { rows, rowCount: rows.length };
    }

    // -- outbox -----------------------------------------------------------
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
