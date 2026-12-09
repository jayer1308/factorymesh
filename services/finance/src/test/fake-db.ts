import type { Pool } from "pg";

/**
 * In-memory fake of the finance DB, answering the exact SQL the M2
 * payments code issues (same pattern as the orders fake-db), extended
 * for M5: provider_charges, collections, money_ledger_entries,
 * refund_requests, webhook_events and finance_audit_log are answered
 * generically (INSERT ... (cols) VALUES ($n...), UPDATE ... SET
 * col = $n WHERE id = $m, SELECT * FROM t WHERE col = $n AND ...),
 * unique constraints raise pg-style 23505 errors, and
 * pg_advisory_xact_lock really serializes concurrent transactions
 * (released on COMMIT/ROLLBACK) so the concurrent-refund unit test
 * exercises the same interleaving the real lock prevents.
 */

export type Row = Record<string, unknown>;

export interface FakeFinanceDb {
  payments: Row[];
  outbox: Row[];
  inbox: Row[];
  providerCharges: Row[];
  collections: Row[];
  ledgerEntries: Row[];
  refunds: Row[];
  webhookEvents: Row[];
  auditLog: Row[];
}

const FIXED_NOW = new Date("2026-12-04T00:00:00.000Z");

export function createFakeFinanceDb(): FakeFinanceDb {
  return {
    payments: [],
    outbox: [],
    inbox: [],
    providerCharges: [],
    collections: [],
    ledgerEntries: [],
    refunds: [],
    webhookEvents: [],
    auditLog: [],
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

/** M5 tables: SQL name -> fake array + column defaults + uniques. */
const M5_TABLES: Record<
  string,
  {
    key: keyof FakeFinanceDb;
    defaults: Record<string, unknown>;
    uniques: string[][];
  }
> = {
  provider_charges: {
    key: "providerCharges",
    defaults: { collection_id: null, last_sequence: null },
    uniques: [["reference"]],
  },
  collections: {
    key: "collections",
    defaults: {
      provider_charge_id: null,
      ledger_entry_id: null,
      order_total_snapshot: null,
      reconciled: false,
    },
    uniques: [["tenant_id", "idempotency_key"]],
  },
  money_ledger_entries: {
    key: "ledgerEntries",
    defaults: {
      collection_id: null,
      refund_id: null,
      payment_id: null,
      order_total_snapshot: null,
      idempotency_key: null,
    },
    uniques: [["tenant_id", "idempotency_key"]],
  },
  refund_requests: {
    key: "refunds",
    defaults: {
      ledger_entry_id: null,
      approved_by: null,
      approved_at: null,
      rejection_reason: null,
    },
    uniques: [["tenant_id", "idempotency_key"]],
  },
  webhook_events: {
    key: "webhookEvents",
    defaults: { order_id: null, collection_id: null, provider_reference: null, sequence: null },
    uniques: [["event_id"]],
  },
  finance_audit_log: {
    key: "auditLog",
    defaults: { tenant_id: null, actor_id: null, entity_id: null, detail: null },
    uniques: [],
  },
};

function uniqueViolation(table: string): Error & { code: string } {
  const err = new Error(
    `duplicate key value violates unique constraint "${table}_unique"`,
  ) as Error & { code: string };
  err.code = "23505";
  return err;
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return String(a) === String(b);
}

/** Fake pg Pool answering the payments/relay/ledger SQL. */
export function fakeFinancePool(db: FakeFinanceDb): Pool {
  const seq: Record<string, number> = {};
  const tableIndex: Record<string, number> = {};
  let tick = 0;
  const nextId = (table: string): string => {
    seq[table] = (seq[table] ?? 0) + 1;
    // Small per-table index (not a hash of the name: long M5 table
    // names overflowed into scientific notation, colliding ids and
    // breaking UUID shape).
    tableIndex[table] ??= Object.keys(tableIndex).length + 1;
    const suffix = String((tableIndex[table] as number) * 1000000 + seq[table]).padStart(12, "0");
    return `00000000-0000-4000-8000-${suffix}`;
  };
  /** Ticking clock so "latest snapshot" ordering is deterministic. */
  const now = (): Date => new Date(FIXED_NOW.getTime() + ++tick * 1000);

  // Advisory-lock manager: one FIFO queue per lock key. A client holds
  // its locks until COMMIT/ROLLBACK (xact semantics); re-acquiring a
  // lock the same client already holds is a no-op (pg reentrancy).
  const lockTails = new Map<string, Promise<void>>();
  interface ClientState {
    held: Map<string, () => void>;
  }
  const acquireLock = async (state: ClientState, key: string): Promise<void> => {
    if (state.held.has(key)) return;
    const previous = lockTails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    lockTails.set(
      key,
      previous.then(() => mine),
    );
    state.held.set(key, release);
    await previous;
  };
  const releaseLocks = (state: ClientState): void => {
    for (const release of state.held.values()) release();
    state.held.clear();
  };

  const queryFor =
    (state: ClientState) =>
    async (sql: string, params: unknown[] = []): Promise<{ rows: Row[]; rowCount: number }> => {
      const normalized = sql.replace(/\s+/g, " ").trim();
      const [p0, p1, p2, p3, p4, p5, p6] = params as unknown[];

      if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(normalized)) {
        if (normalized !== "BEGIN") releaseLocks(state);
        return { rows: [], rowCount: 0 };
      }
      if (normalized.startsWith("SELECT pg_advisory_xact_lock")) {
        await acquireLock(state, `${String(p0)}|${String(p1)}`);
        return { rows: [{ pg_advisory_xact_lock: "" }], rowCount: 1 };
      }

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

      // --- M5 generic table handling ---------------------------------
      const insertMatch = /^INSERT INTO (\w+) \(([^)]+)\) VALUES \(([^)]+)\)/.exec(normalized);
      if (insertMatch && M5_TABLES[insertMatch[1] as string]) {
        const table = insertMatch[1] as string;
        const spec = M5_TABLES[table] as (typeof M5_TABLES)[string];
        const cols = (insertMatch[2] as string).split(",").map((c) => c.trim());
        const placeholders = (insertMatch[3] as string).split(",").map((c) => c.trim());
        const row: Row = {
          id: nextId(table),
          ...spec.defaults,
          created_at: now(),
          updated_at: now(),
        };
        cols.forEach((col, i) => {
          const ph = placeholders[i] as string;
          if (ph === "now()") row[col] = now();
          else if (/^\$\d+$/.test(ph)) {
            const value = params[Number(ph.slice(1)) - 1];
            // Only jsonb columns round-trip as objects; a text column
            // holding JSON (request_fingerprint) stays a string.
            row[col] = col === "detail" || col === "payload" ? maybeParse(value) : value;
          } else if (/^'[^']*'$/.test(ph)) row[col] = ph.slice(1, -1);
          else if (/^-?\d+$/.test(ph)) row[col] = Number(ph);
          else if (ph === "true" || ph === "false") row[col] = ph === "true";
          else throw new Error(`fake pool: unhandled VALUES token ${ph} in ${sql}`);
        });
        const rows = db[spec.key] as Row[];
        for (const unique of spec.uniques) {
          if (unique.some((col) => row[col] === null || row[col] === undefined)) continue;
          if (rows.some((r) => unique.every((col) => valuesEqual(r[col], row[col])))) {
            throw uniqueViolation(table);
          }
        }
        rows.push(row);
        return { rows: [row], rowCount: 1 };
      }

      const updateMatch = /^UPDATE (\w+) SET (.+?) WHERE (.+?)( RETURNING \*)?$/.exec(normalized);
      if (updateMatch && M5_TABLES[updateMatch[1] as string]) {
        const table = updateMatch[1] as string;
        const spec = M5_TABLES[table] as (typeof M5_TABLES)[string];
        const assignments = (updateMatch[2] as string).split(",").map((a) => a.trim());
        const conditions = parseConditions(updateMatch[3] as string, params);
        const matched = (db[spec.key] as Row[]).filter((r) =>
          conditions.every(([col, value]) => valuesEqual(r[col], value)),
        );
        for (const row of matched) {
          for (const assignment of assignments) {
            const eq = /^(\w+) = (.+)$/.exec(assignment);
            if (!eq) throw new Error(`fake pool: unhandled SET ${assignment} in ${sql}`);
            const col = eq[1] as string;
            const token = eq[2] as string;
            if (token === "now()") row[col] = now();
            else if (/^\$\d+$/.test(token)) row[col] = params[Number(token.slice(1)) - 1];
            else if (/^'[^']*'$/.test(token)) row[col] = token.slice(1, -1);
            else if (token === "true" || token === "false") row[col] = token === "true";
            else throw new Error(`fake pool: unhandled SET token ${token} in ${sql}`);
          }
          if ("updated_at" in row) row["updated_at"] = now();
        }
        return { rows: matched, rowCount: matched.length };
      }

      const selectMatch =
        /^SELECT \* FROM (\w+)(?: WHERE (.+?))?(?: ORDER BY ([\w, ]+?))?( FOR UPDATE)?$/.exec(
          normalized,
        );
      if (selectMatch && M5_TABLES[selectMatch[1] as string]) {
        const spec = M5_TABLES[selectMatch[1] as string] as (typeof M5_TABLES)[string];
        const conditions = selectMatch[2] ? parseConditions(selectMatch[2], params) : [];
        let rows = (db[spec.key] as Row[]).filter((r) =>
          conditions.every(([col, value]) => valuesEqual(r[col], value)),
        );
        if (selectMatch[3]) {
          const order = selectMatch[3] as string;
          const desc = /\bDESC\b/i.test(order);
          rows = [...rows].sort((a, b) => {
            const av = a["created_at"] as Date;
            const bv = b["created_at"] as Date;
            const diff = new Date(av).getTime() - new Date(bv).getTime();
            return desc ? -diff : diff;
          });
        }
        return { rows, rowCount: rows.length };
      }

      throw new Error(`fake pool: unhandled SQL: ${sql}`);
    };

  function parseConditions(where: string, params: unknown[]): Array<[string, unknown]> {
    return where.split(" AND ").map((part) => {
      const m = /^(\w+) = \$(\d+)$/.exec(part.trim());
      if (!m) throw new Error(`fake pool: unhandled WHERE condition ${part}`);
      return [m[1] as string, params[Number(m[2]) - 1]] as [string, unknown];
    });
  }

  const poolState: ClientState = { held: new Map() };
  const pool = {
    query: queryFor(poolState),
    connect: async () => {
      const state: ClientState = { held: new Map() };
      return { query: queryFor(state), release: () => releaseLocks(state) };
    },
  };
  return pool as unknown as Pool;
}
