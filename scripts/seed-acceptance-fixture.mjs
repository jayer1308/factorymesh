#!/usr/bin/env node
// FactoryMesh M8 (GOAL-013, R-2) — acceptance fixture seeder.
//
// Seeds the fixed acceptance fixture (docs/fixture-oracle.md) by batch:
//   20 tenants, 10 factories, 50 warehouses (platform org tree),
//   100,000 items, 1,000,000 historical orders (+1 line each),
//   5,000,000 stock movements.
// Counts are exact and asserted by the seeder itself at the end (scoped to
// the fixture tenants); scripts/check-m8-fixture.sh re-asserts them
// independently via psql. Gate-only: NOT wired into CI.
//
// Method: server-side bulk generation. Each batch is one
// INSERT ... SELECT ... FROM generate_series(lo, hi) statement, so rows
// never materialise in this process — peak RSS stays flat regardless of
// scale. Ids are deterministic arithmetic UUIDs (prefix + zero-padded
// series number), never gen_random_uuid(): re-runs and cross-service
// references (item/order/warehouse ids in other databases) are computed,
// not looked up. All values derive from the series number (no random()),
// so the fixture is byte-for-byte reproducible.
//
// Distribution (even, tenant-scoped): 5,000 items, 50,000 orders and
// 250,000 movements per tenant. Tenants 1-10 own one factory each;
// tenants 1-10 own 3 warehouses each, tenants 11-20 own 2 (50 total).
// Every tenant also gets one branch org unit and one customer partner
// (structural rows, not part of the counted fixture). Item codes repeat
// across tenants (ACC-ITEM-00001..05000 in each), matching the variant
// fixture spirit in docs/fixture-oracle.md.
//
// Idempotency / marker: fixture tenants carry codes ACC-T01..ACC-T20.
// If the marker exists the seeder refuses to touch anything: it exits 0
// only when every count is already exact ("already seeded"), otherwise
// exits 1. `--force` first deletes ONLY the fixture scope (rows whose
// tenant_id is one of the 20 deterministic fixture tenant ids, plus the
// fixture tenants themselves, cascading org units) and then re-seeds.
// A crashed/partial seed is therefore recovered with `--force`, never by
// silently topping up. Other tenants' data is never deleted.
//
// Speed: each session sets synchronous_commit=off (seed data is
// reproducible; a crash mid-seed is recovered by --force) and
// statement_timeout=0. Indexes stay in place — the fixture must land in
// the real schema, not a stripped one.
//
// Progress + memory: every batch logs rows done/total, elapsed, rows/s
// and current RSS; peak RSS is sampled every 250 ms and cross-checked
// with getrusage maxrss at exit. The same lines go to stdout and to the
// seed log artifact (--log-file, default ./acceptance-fixture-seed.log),
// which ends with a one-line JSON summary.
//
// Usage:
//   node scripts/seed-acceptance-fixture.mjs [--force] [--dry-run]
//     [--batch-size N] [--log-file PATH]
//     [--items N] [--orders N] [--movements N]   (reduced-scale runs;
//        each must be divisible by 20; defaults are the full fixture)
// Environment (defaults match the compose demo passwords, as seed-demo):
//   PLATFORM_DATABASE_URL   postgres://platform_user:...@localhost:5432/platform_db
//   ORDERS_DATABASE_URL     postgres://orders_user:...@localhost:5432/orders_db
//   INVENTORY_DATABASE_URL  postgres://inventory_user:...@localhost:5432/inventory_db
//
// `pg` is imported dynamically (after --help/--dry-run) so argument
// validation works before `pnpm install`, same pattern as seed-demo.mjs.
import { appendFileSync, writeFileSync } from "node:fs";

// ---------------------------------------------------------------------------
// Fixture shape (fixed by docs/fixture-oracle.md — do not reduce).
// ---------------------------------------------------------------------------
const TENANTS = 20;
const FACTORIES = 10;
const WAREHOUSES = 50;
const DEFAULTS = { items: 100_000, orders: 1_000_000, movements: 5_000_000 };
const DEFAULT_BATCH = 100_000;

// Deterministic UUID prefixes: <prefix>-0000-4000-8000-<12-digit series>.
// Distinct from seed-demo ids (10000000-...) so fixture scope is unambiguous.
const P = {
  tenant: "a1000000",
  branch: "a2000000",
  factory: "a3000000",
  warehouse: "a4000000",
  partner: "a5000000",
  item: "b0000000",
  order: "c0000000",
  orderLine: "c1000000",
  movement: "d0000000",
};
const uuidSql = (prefix, expr) =>
  `('${prefix}-0000-4000-8000-' || lpad((${expr})::text, 12, '0'))::uuid`;
const tenantId = (t) => `${P.tenant}-0000-4000-8000-${String(t).padStart(12, "0")}`;
const FIXTURE_TENANT_IDS = Array.from({ length: TENANTS }, (_, i) => tenantId(i + 1));
const tenantInList = FIXTURE_TENANT_IDS.map((id) => `'${id}'`).join(", ");

// Warehouse global index (1..50) for tenant t (1..20), slot s (0-based):
// tenants 1-10 -> 3 warehouses, tenants 11-20 -> 2. Mirrored in SQL below.
function warehouseIndex(t, s) {
  return t <= 10 ? (t - 1) * 3 + 1 + s : 30 + (t - 11) * 2 + 1 + s;
}
const warehouseCount = (t) => (t <= 10 ? 3 : 2);

// ---------------------------------------------------------------------------
// Args / env
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const opts = {
    force: false,
    dryRun: false,
    batchSize: DEFAULT_BATCH,
    logFile: "acceptance-fixture-seed.log",
    ...DEFAULTS,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--force") opts.force = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--batch-size") opts.batchSize = Number(next());
    else if (a === "--log-file") opts.logFile = next();
    else if (a === "--items") opts.items = Number(next());
    else if (a === "--orders") opts.orders = Number(next());
    else if (a === "--movements") opts.movements = Number(next());
    else throw new Error(`unknown argument: ${a}`);
  }
  for (const k of ["items", "orders", "movements"]) {
    if (!Number.isInteger(opts[k]) || opts[k] <= 0 || opts[k] % TENANTS !== 0) {
      throw new Error(`--${k} must be a positive integer divisible by ${TENANTS}`);
    }
  }
  if (!Number.isInteger(opts.batchSize) || opts.batchSize <= 0) {
    throw new Error("--batch-size must be a positive integer");
  }
  return opts;
}

const URLS = {
  platform:
    process.env.PLATFORM_DATABASE_URL ??
    "postgres://platform_user:platform-demo@localhost:5432/platform_db",
  orders:
    process.env.ORDERS_DATABASE_URL ??
    "postgres://orders_user:orders-demo@localhost:5432/orders_db",
  inventory:
    process.env.INVENTORY_DATABASE_URL ??
    "postgres://inventory_user:inventory-demo@localhost:5432/inventory_db",
};

// ---------------------------------------------------------------------------
// Logging + peak-memory sampling
// ---------------------------------------------------------------------------
const startedAt = Date.now();
let peakRss = 0;
const sampler = setInterval(() => {
  peakRss = Math.max(peakRss, process.memoryUsage().rss);
}, 250);
sampler.unref();

let logFile = null;
function log(line) {
  const stamped = `[fixture +${((Date.now() - startedAt) / 1000).toFixed(1)}s] ${line}`;
  console.log(stamped);
  if (logFile) appendFileSync(logFile, stamped + "\n");
}
const mib = (bytes) => (bytes / 1024 / 1024).toFixed(1);

// ---------------------------------------------------------------------------
// SQL builders. lo/hi are validated integers from this process, never input
// strings, so interpolation is safe; every value derives from series g.
// Per-tenant block layout: tenant of g = ((g-1)/perTenant)+1 (integer div),
// position inside the tenant block = ((g-1)%perTenant)+1.
// ---------------------------------------------------------------------------
function platformSql() {
  const orgRows = [];
  for (let t = 1; t <= TENANTS; t++) {
    orgRows.push(
      `(${uuidSql(P.branch, t)}, ${uuidSql(P.tenant, t)}, 'branch', NULL, ` +
        `'Acceptance branch ${t}', 'ACC-CN-${String(t).padStart(2, "0")}')`,
    );
    if (t <= FACTORIES) {
      orgRows.push(
        `(${uuidSql(P.factory, t)}, ${uuidSql(P.tenant, t)}, 'factory', ` +
          `${uuidSql(P.branch, t)}, 'Acceptance factory ${t}', ` +
          `'ACC-NM-${String(t).padStart(2, "0")}')`,
      );
    }
    for (let s = 0; s < warehouseCount(t); s++) {
      const w = warehouseIndex(t, s);
      const parent = t <= FACTORIES ? uuidSql(P.factory, t) : uuidSql(P.branch, t);
      orgRows.push(
        `(${uuidSql(P.warehouse, w)}, ${uuidSql(P.tenant, t)}, 'warehouse', ${parent}, ` +
          `'Acceptance warehouse ${w}', 'ACC-KHO-${String(w).padStart(2, "0")}')`,
      );
    }
  }
  return [
    `INSERT INTO tenants (id, code, name)
     SELECT ${uuidSql(P.tenant, "g")}, 'ACC-T' || lpad(g::text, 2, '0'),
            'Acceptance tenant ' || g
     FROM generate_series(1, ${TENANTS}) AS g`,
    `INSERT INTO org_units (id, tenant_id, kind, parent_id, name, code)
     VALUES ${orgRows.join(",\n            ")}`,
  ];
}

function itemsSql(lo, hi, perTenant) {
  return `
    INSERT INTO items (id, tenant_id, code, name, base_uom, created_at)
    SELECT ${uuidSql(P.item, "g")},
           ${uuidSql(P.tenant, `((g - 1) / ${perTenant}) + 1`)},
           'ACC-ITEM-' || lpad((((g - 1) % ${perTenant}) + 1)::text, 5, '0'),
           'Acceptance item ' || (((g - 1) % ${perTenant}) + 1),
           'cai',
           timestamptz '2024-01-01 00:00:00+00' + ((g % 730) || ' days')::interval
    FROM generate_series(${lo}, ${hi}) AS g`;
}

function partnersSql() {
  return `
    INSERT INTO partners (id, tenant_id, type, name, code)
    SELECT ${uuidSql(P.partner, "g")}, ${uuidSql(P.tenant, "g")},
           'customer', 'Acceptance customer ' || g,
           'ACC-KH-' || lpad(g::text, 2, '0')
    FROM generate_series(1, ${TENANTS}) AS g`;
}

function ordersSql(lo, hi, perTenant) {
  // Historical orders: mostly closed, some shipped/cancelled, spread over
  // ~2 years. total_amount is a deterministic spread, never random().
  return `
    INSERT INTO sales_orders (id, tenant_id, partner_id, code, status,
                              currency, total_amount, created_at, updated_at)
    SELECT ${uuidSql(P.order, "g")},
           ${uuidSql(P.tenant, `((g - 1) / ${perTenant}) + 1`)},
           ${uuidSql(P.partner, `((g - 1) / ${perTenant}) + 1`)},
           'ACC-DH-' || lpad((((g - 1) % ${perTenant}) + 1)::text, 6, '0'),
           CASE WHEN g % 20 = 0 THEN 'cancelled'
                WHEN g % 5 = 0 THEN 'shipped'
                ELSE 'closed' END,
           'VND',
           ((g::bigint * 7919) % 900 + 100) * 1000,
           timestamptz '2024-01-01 00:00:00+00'
             + ((g % 730) || ' days')::interval
             + ((g % 86400) || ' seconds')::interval,
           timestamptz '2024-01-01 00:00:00+00'
             + ((g % 730) || ' days')::interval
             + ((g % 86400) || ' seconds')::interval
    FROM generate_series(${lo}, ${hi}) AS g`;
}

function orderLinesSql(lo, hi, perTenant, itemsPerTenant) {
  // One line per order, referencing an item of the same tenant.
  // qty_shipped = qty_ordered (closed/shipped history), reserved 0, so
  // the reconciliation CHECKs hold; box-conversion columns stay NULL.
  return `
    INSERT INTO order_lines (id, order_id, item_id, item_code, position,
                             qty_ordered, qty_reserved, qty_shipped,
                             unit_price, line_total)
    SELECT ${uuidSql(P.orderLine, "g")},
           ${uuidSql(P.order, "g")},
           ${uuidSql(
             P.item,
             `(((g - 1) / ${perTenant}) * ${itemsPerTenant})` +
               ` + (((g - 1) % ${itemsPerTenant}) + 1)`,
           )},
           'ACC-ITEM-' || lpad((((g - 1) % ${itemsPerTenant}) + 1)::text, 5, '0'),
           0,
           (g % 50) + 1,
           0,
           (g % 50) + 1,
           ((g::bigint * 104729) % 900 + 100) * 1000,
           ((g % 50) + 1) * (((g::bigint * 104729) % 900 + 100) * 1000)
    FROM generate_series(${lo}, ${hi}) AS g`;
}

function movementsSql(lo, hi, perTenant, itemsPerTenant, ordersPerTenant) {
  // Kind cycle follows the ledger sign convention (0003_m2.sql): receive/
  // reserve positive, ship/release negative, adjust either. Warehouse is
  // one of the tenant's own warehouses (slot = g mod warehouse count);
  // ref points at a deterministic order of the same tenant.
  return `
    INSERT INTO stock_movements (id, tenant_id, item_id, warehouse_id,
                                 kind, qty, ref_type, ref_id, occurred_at)
    SELECT ${uuidSql(P.movement, "g")},
           ${uuidSql(P.tenant, "t")},
           ${uuidSql(P.item, `((t - 1) * ${itemsPerTenant}) + (((g - 1) % ${itemsPerTenant}) + 1)`)},
           ${uuidSql(
             P.warehouse,
             `CASE WHEN t <= 10 THEN (t - 1) * 3 + 1 + ((g - 1) % 3)
                   ELSE 30 + (t - 11) * 2 + 1 + ((g - 1) % 2) END`,
           )},
           (ARRAY['receive','reserve','ship','release','adjust'])[(g % 5) + 1],
           CASE WHEN g % 5 IN (2, 3) THEN -((g % 97) + 1)
                ELSE (g % 97) + 1 END,
           'order',
           ${uuidSql(P.order, `((t - 1) * ${ordersPerTenant}) + (((g - 1) % ${ordersPerTenant}) + 1)`)},
           timestamptz '2024-01-01 00:00:00+00'
             + ((g % 730) || ' days')::interval
             + ((g % 86400) || ' seconds')::interval
    FROM (SELECT g, ((g - 1) / ${perTenant}) + 1 AS t
          FROM generate_series(${lo}, ${hi}) AS g) AS s`;
}

// ---------------------------------------------------------------------------
// Count queries (fixture scope only)
// ---------------------------------------------------------------------------
const COUNT_QUERIES = {
  platform: `
    SELECT
      (SELECT count(*) FROM tenants WHERE code LIKE 'ACC-T%') AS tenants,
      (SELECT count(*) FROM org_units ou JOIN tenants tn ON tn.id = ou.tenant_id
        WHERE tn.code LIKE 'ACC-T%' AND ou.kind = 'factory') AS factories,
      (SELECT count(*) FROM org_units ou JOIN tenants tn ON tn.id = ou.tenant_id
        WHERE tn.code LIKE 'ACC-T%' AND ou.kind = 'warehouse') AS warehouses`,
  inventory: `
    SELECT
      (SELECT count(*) FROM items WHERE tenant_id IN (${tenantInList})) AS items,
      (SELECT count(*) FROM stock_movements
        WHERE tenant_id IN (${tenantInList})) AS movements`,
  orders: `
    SELECT count(*) AS orders FROM sales_orders
    WHERE tenant_id IN (${tenantInList})`,
};

async function readCounts(clients) {
  const counts = {};
  for (const [db, sql] of Object.entries(COUNT_QUERIES)) {
    const { rows } = await clients[db].query(sql);
    for (const [k, v] of Object.entries(rows[0])) counts[k] = Number(v);
  }
  return counts;
}

function expectedCounts(opts) {
  return {
    tenants: TENANTS,
    factories: FACTORIES,
    warehouses: WAREHOUSES,
    items: opts.items,
    orders: opts.orders,
    movements: opts.movements,
  };
}

const countsExact = (counts, expected) =>
  Object.entries(expected).every(([k, v]) => counts[k] === v);

// ---------------------------------------------------------------------------
// Batch runner with progress logging
// ---------------------------------------------------------------------------
async function runBatches(client, label, total, batchSize, sqlForRange) {
  const batches = Math.ceil(total / batchSize);
  const phaseStart = Date.now();
  for (let b = 0; b < batches; b++) {
    const lo = b * batchSize + 1;
    const hi = Math.min(total, (b + 1) * batchSize);
    await client.query(sqlForRange(lo, hi));
    const done = hi;
    const secs = (Date.now() - phaseStart) / 1000;
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
    log(
      `${label} batch ${b + 1}/${batches} rows=${done}/${total} ` +
        `phase=${secs.toFixed(1)}s rate=${Math.round(done / Math.max(secs, 0.001))}/s ` +
        `rss=${mib(process.memoryUsage().rss)}MiB peak=${mib(peakRss)}MiB`,
    );
  }
  return (Date.now() - phaseStart) / 1000;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      "Usage: node scripts/seed-acceptance-fixture.mjs [--force] [--dry-run] " +
        "[--batch-size N] [--log-file PATH] [--items N] [--orders N] [--movements N]",
    );
    return;
  }
  const expected = expectedCounts(opts);
  if (opts.dryRun) {
    console.log(`dry-run plan: ${JSON.stringify(expected)} batch=${opts.batchSize}`);
    console.log("databases: platform (tenants/org), inventory (items/movements), orders");
    return;
  }

  logFile = opts.logFile;
  writeFileSync(logFile, "");
  log(`start fixture ${JSON.stringify(expected)} batch=${opts.batchSize} force=${opts.force}`);

  const { default: pg } = await import("pg");
  const clients = {};
  try {
    for (const [db, url] of Object.entries(URLS)) {
      clients[db] = new pg.Client({ connectionString: url });
      await clients[db].connect();
      await clients[db].query("SET synchronous_commit = off");
      await clients[db].query("SET statement_timeout = 0");
    }

    const before = await readCounts(clients);
    log(`existing fixture counts: ${JSON.stringify(before)}`);
    if (before.tenants > 0 && !opts.force) {
      if (countsExact(before, expected)) {
        log("already seeded with exact counts — nothing to do (use --force to re-seed)");
        return;
      }
      throw new Error(
        "fixture marker exists but counts are not exact " +
          `(${JSON.stringify(before)} vs ${JSON.stringify(expected)}); ` +
          "re-run with --force to delete the fixture scope and re-seed",
      );
    }
    if (opts.force && before.tenants > 0) {
      log("force: deleting fixture scope only (20 deterministic tenant ids)");
      // Order lines cascade from sales_orders; org units cascade from tenants.
      await clients.orders.query(`DELETE FROM sales_orders WHERE tenant_id IN (${tenantInList})`);
      await clients.orders.query(`DELETE FROM partners WHERE tenant_id IN (${tenantInList})`);
      await clients.inventory.query(
        `DELETE FROM stock_movements WHERE tenant_id IN (${tenantInList})`,
      );
      await clients.inventory.query(`DELETE FROM items WHERE tenant_id IN (${tenantInList})`);
      await clients.platform.query(`DELETE FROM tenants WHERE id IN (${tenantInList})`);
      log("force: fixture scope deleted");
    }

    const per = {
      items: opts.items / TENANTS,
      orders: opts.orders / TENANTS,
      movements: opts.movements / TENANTS,
    };
    const phaseSecs = {};

    let t0 = Date.now();
    for (const sql of platformSql()) await clients.platform.query(sql);
    phaseSecs.platform = (Date.now() - t0) / 1000;
    log(
      `platform done tenants=${TENANTS} factories=${FACTORIES} warehouses=${WAREHOUSES} ` +
        `phase=${phaseSecs.platform.toFixed(1)}s rss=${mib(process.memoryUsage().rss)}MiB`,
    );

    phaseSecs.items = await runBatches(
      clients.inventory,
      "items",
      opts.items,
      opts.batchSize,
      (lo, hi) => itemsSql(lo, hi, per.items),
    );

    t0 = Date.now();
    await clients.orders.query(partnersSql());
    phaseSecs.partners = (Date.now() - t0) / 1000;
    phaseSecs.orders = await runBatches(
      clients.orders,
      "orders",
      opts.orders,
      opts.batchSize,
      (lo, hi) => ordersSql(lo, hi, per.orders),
    );
    phaseSecs.orderLines = await runBatches(
      clients.orders,
      "order_lines",
      opts.orders,
      opts.batchSize,
      (lo, hi) => orderLinesSql(lo, hi, per.orders, per.items),
    );

    phaseSecs.movements = await runBatches(
      clients.inventory,
      "movements",
      opts.movements,
      opts.batchSize,
      (lo, hi) => movementsSql(lo, hi, per.movements, per.items, per.orders),
    );

    const counts = await readCounts(clients);
    const wallSecs = (Date.now() - startedAt) / 1000;
    // getrusage maxRSS is KiB on Linux — the authoritative peak.
    const maxRssKiB = process.resourceUsage().maxRSS;
    if (Number.isFinite(maxRssKiB)) peakRss = Math.max(peakRss, maxRssKiB * 1024);
    const summary = {
      fixture: expected,
      counts,
      exact: countsExact(counts, expected),
      batchSize: opts.batchSize,
      wallSeconds: Number(wallSecs.toFixed(1)),
      phaseSeconds: Object.fromEntries(
        Object.entries(phaseSecs).map(([k, v]) => [k, Number(v.toFixed(1))]),
      ),
      peakRssMiB: Number(mib(peakRss)),
    };
    log(`counts after seed: ${JSON.stringify(counts)} exact=${summary.exact}`);
    log(`summary ${JSON.stringify(summary)}`);
    if (!summary.exact) {
      throw new Error(
        `count mismatch: got ${JSON.stringify(counts)}, expected ${JSON.stringify(expected)}`,
      );
    }
    log("PASS acceptance fixture seeded with exact counts");
  } finally {
    clearInterval(sampler);
    for (const client of Object.values(clients)) {
      await client.end().catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error(`[fixture] FAIL: ${err instanceof Error ? err.message : err}`);
  if (logFile) {
    appendFileSync(logFile, `[fixture] FAIL: ${err instanceof Error ? err.message : err}\n`);
  }
  process.exit(1);
});
