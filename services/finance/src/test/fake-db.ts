import type { Pool } from "pg";

/**
 * In-memory fake of the finance DB, answering the exact SQL the M2
 * payments code issues (same pattern as the orders fake-db).
 */

export type Row = Record<string, unknown>;

export interface FakeFinanceDb {
  payments: Row[];
  outbox: Row[];
  inbox: Row[];
}

const FIXED_NOW = new Date("2026-12-04T00:00:00.000Z");

export function createFakeFinanceDb(): FakeFinanceDb {
  return { payments: [], outbox: [], inbox: [] };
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

/** Fake pg Pool answering the payments/relay SQL. */
export function fakeFinancePool(db: FakeFinanceDb): Pool {
  const seq: Record<string, number> = {};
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
    const [p0, p1, p2, p3, p4, p5, p6] = params as unknown[];

    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(normalized)) return { rows: [], rowCount: 0 };

    if (normalized.startsWith("INSERT INTO payments")) {
      const row: Row = {
        id: nextId("payment"),
        tenant_id: p0,
        order_id: p1,
        amount: p2,
        currency: p3,
        status: "paid",
        adapter: p4,
        reference: p5,
        correlation_id: p6,
        created_at: FIXED_NOW,
      };
      db.payments.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT * FROM payments WHERE order_id = $1 AND correlation_id")) {
      const rows = db.payments.filter((r) => r["order_id"] === p0 && r["correlation_id"] === p1);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM payments WHERE tenant_id = $1 AND id = $2")) {
      const rows = db.payments.filter((r) => r["tenant_id"] === p0 && r["id"] === p1);
      return { rows, rowCount: rows.length };
    }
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
    if (normalized.startsWith("INSERT INTO inbox")) {
      if (db.inbox.some((r) => r["event_id"] === p0)) {
        return { rows: [], rowCount: 0 };
      }
      const row: Row = {
        id: nextId("inbox"),
        event_id: p0,
        event_type: p1,
        payload: maybeParse(p2),
        processed_at: FIXED_NOW,
      };
      db.inbox.push(row);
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
