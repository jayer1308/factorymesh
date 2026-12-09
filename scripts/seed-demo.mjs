#!/usr/bin/env node
// FactoryMesh M1+M2+M3+M4+M5 — deterministic demo seed.
//
// Seeds the org/catalog slice of the assignment §10 demo profile (M1:
// 3 tenants, org tree, memberships, partners, items incl. FM-01 and the
// FM-01 BOM v1) plus the M2 sales slice (quotes, orders in varied states,
// FM-01 stock 120 on hand in KHO-01, a live reservation, a contention
// fixture of 10 FM-02 units) plus the M3 purchasing slice (PRs, POs and
// receipts for FM-01) plus the M4 manufacturing slice (GOAL-007:
// machines MAY-01/MAY-02, FM-03 stock 100 + seed lots for FM-01/02/03
// in KHO-01, and planned work order WO-000001 for 5x FM-01 pinned to
// BOM v1 with its material snapshot, no allocation) plus the M5
// delivery/payment slice (GOAL-009: delivered shipment GH-000001 for
// DH-002 with POD, return RT-000001 in quarantine, FM-01 quarantine
// level 1 in KHO-01, a 4,500,000 VND deposit + ledger entry and a
// pending 500,000 VND refund for DH-001) plus the M6 IoT/maintenance
// slice (GOAL-010: device sim-may-01 on MAY-01, threshold rule
// TEMP-HIGH v1, readings seq 1..5 ending in a breach, device state at
// seq 5 and open ticket BT-000001) plus the M7 recall/warranty slice
// (GOAL-011: faulty sensor lot LOT-SEED-TH, completed WO-000002 with
// serials SEED-TH-001..003, open recall case TH-000001 grouped on
// DH-002/GH-000001, active 12-month warranty for SEED-TH-002).
// Plain node +
// `pg`, no other dependencies.
// Deterministic + idempotent: every row is looked up by its unique key
// first and only inserted when missing (or updated in place without
// touching its id), so the script is safe to run multiple times AND safe
// against rows created earlier with different (random) ids — e.g. W1's
// native-testing rows in the shared local database. Never deletes rows:
// other tenants/org units created by tests are left alone.
//
// Usage:
//   node scripts/seed-demo.mjs [--dry-run] [--help]
// Environment (defaults match the compose demo passwords):
//   PLATFORM_DATABASE_URL      postgres://platform_user:platform-demo@localhost:5432/platform_db
//   ORDERS_DATABASE_URL        postgres://orders_user:orders-demo@localhost:5432/orders_db
//   INVENTORY_DATABASE_URL     postgres://inventory_user:inventory-demo@localhost:5432/inventory_db
//   MANUFACTURING_DATABASE_URL postgres://manufacturing_user:manufacturing-demo@localhost:5432/manufacturing_db
//   PURCHASING_DATABASE_URL    postgres://purchasing_user:purchasing-demo@localhost:5432/purchasing_db
//   FINANCE_DATABASE_URL       postgres://finance_user:finance-demo@localhost:5432/finance_db
//   TELEMETRY_DATABASE_URL     postgres://telemetry_user:telemetry-demo@localhost:5432/telemetry_db
//
// Demo-only credentials and data. Never put real secrets here.
//
// SCHEMA NOTES:
//   Platform tables VERIFIED against the live local database (W1's
//   0001_init.sql, 2026-12-04): tenants(id uuid, code text UNIQUE, name),
//   org_units(id uuid, tenant_id, kind, parent_id, name, code,
//   UNIQUE(tenant_id, code), kind CHECK branch|factory|warehouse|location),
//   memberships(id uuid, tenant_id NULLABLE, keycloak_user_id TEXT, role,
//   status DEFAULT 'active' CHECK active|revoked,
//   UNIQUE(tenant_id, keycloak_user_id)).
//   Catalog tables (partners/items/boms/bom_versions/bom_lines) follow
//   the coordinator contract + M0 snake_case conventions and are NOT yet
//   verified against the W2 migrations (no local catalog DB exists in
//   this worktree, base b57b891) — if a W2 migration names a column
//   differently, only the SQL strings in this file need to change; the
//   seeded identities and counts do not.
//   M2 sales tables (quotes, quote_lines, sales_orders, order_lines,
//   stock, reservations, stock_movements) use exactly the table/column
//   names the M2 coordinator contract names, plus the M1 snake_case
//   conventions (id uuid PK, created_at DEFAULT now()). They are NOT yet
//   verified against the W1/W2 migrations (separate worktrees) — the
//   seed FAILS LOUDLY in its preflight, listing any missing column, if a
//   migration names something differently; reconcile at merge time
//   against the merged branch. If the sales tables do not exist at all
//   (a pre-M2 database), the sales slice is skipped with a warning so
//   the M1 seed keeps working.
// `pg` is imported dynamically inside main() (after --help/--dry-run are
// handled) so argument/env validation works even before `pnpm install`.
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// Fixed identities (coordinator contract — do not change).
// ---------------------------------------------------------------------------
const TENANTS = [
  { id: "10000000-0000-4000-8000-000000000001", code: "APHAT", name: "An Phat Irrigation" },
  { id: "10000000-0000-4000-8000-000000000002", code: "MEKONG", name: "Mekong AgriTech" },
  { id: "10000000-0000-4000-8000-000000000003", code: "SGFARM", name: "Saigon Smart Farm" },
];
const T1 = TENANTS[0].id;
const T2 = TENANTS[1].id;
const T3 = TENANTS[2].id;

// Fixed Keycloak user ids (realm `factorymesh`, contract — do not change).
const USERS = {
  admin: "00000000-0000-4000-8000-000000000001",
  ownerT1: "00000000-0000-4000-8000-000000000002",
  salesT1: "00000000-0000-4000-8000-000000000003",
  execT1: "00000000-0000-4000-8000-000000000004",
  ownerT2: "00000000-0000-4000-8000-000000000005",
  ownerT3: "00000000-0000-4000-8000-000000000006",
  invited: "00000000-0000-4000-8000-000000000007",
};

// Org tree: [tenantId, kind, code, name, parentCode|null].
// T1: branch CN-01; factories NM-01, NM-02; warehouses KHO-01..03; one
// location under each warehouse. T2/T3: branch CN-01 + one warehouse each.
const ORG_UNITS = [
  [T1, "branch", "CN-01", "Chi nhanh An Phat", null],
  [T1, "factory", "NM-01", "Nha may 01", "CN-01"],
  [T1, "factory", "NM-02", "Nha may 02", "CN-01"],
  [T1, "warehouse", "KHO-01", "Kho 01", "NM-01"],
  [T1, "warehouse", "KHO-02", "Kho 02", "NM-01"],
  [T1, "warehouse", "KHO-03", "Kho 03", "NM-02"],
  [T1, "location", "VT-01", "Vi tri 01", "KHO-01"],
  [T1, "location", "VT-02", "Vi tri 02", "KHO-02"],
  [T1, "location", "VT-03", "Vi tri 03", "KHO-03"],
  [T2, "branch", "CN-01", "Chi nhanh Mekong", null],
  [T2, "warehouse", "KHO-04", "Kho 04", "CN-01"],
  [T3, "branch", "CN-01", "Chi nhanh Saigon", null],
  [T3, "warehouse", "KHO-05", "Kho 05", "CN-01"],
];

// Memberships: [tenantId|null, keycloakUserId, role].
const MEMBERSHIPS = [
  [null, USERS.admin, "platform_admin"],
  [T1, USERS.ownerT1, "company_admin"],
  [T1, USERS.salesT1, "sales"],
  [T1, USERS.execT1, "executive"],
  [T2, USERS.ownerT2, "company_admin"],
  [T3, USERS.ownerT3, "company_admin"],
];

// Partners: [tenantId, type, code, name].
const PARTNERS = [
  [T1, "customer", "KH-01", "Nong trai An Phat"],
  [T1, "customer", "KH-02", "HTX Rau sach Dong Nai"],
  [T1, "supplier", "NCC-01", "Cong ty Vat tu Nong nghiep Sai Gon"],
  [T1, "supplier", "NCC-02", "Cong ty Thiet bi Tuoi Tieu Chuan"],
  [T2, "customer", "KH-01", "Nong trai Mekong"],
  [T2, "supplier", "NCC-01", "Vat tu Mekong"],
  [T3, "customer", "KH-01", "Nong trai Sai Gon"],
  [T3, "supplier", "NCC-01", "Vat tu Sai Gon"],
];

// Items: T1 gets 100 (FM-01..FM-05 named, ITEM-006..ITEM-100 generated);
// FM-01 is also seeded in T2 and T3 (same code, different tenant).
const NAMED_ITEMS = [
  ["FM-01", "Bo dieu khien tuoi thong minh FM-01"],
  ["FM-02", "Cam bien do am dat FM-02"],
  ["FM-03", "Van dien tu FM-03"],
  ["FM-04", "May bom FM-04"],
  ["FM-05", "Bo gateway FM-05"],
];

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

/** Deterministic UUID (v4-shaped) from a stable string key. */
function deterministicUuid(key) {
  const hash = createHash("sha256").update(key).digest("hex");
  return (
    `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-` +
    `${((parseInt(hash.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, "0")}` +
    `${hash.slice(18, 20)}-${hash.slice(20, 32)}`
  );
}

function dbUrl(envName, fallback) {
  return process.env[envName] ?? fallback;
}

const DATABASES = [
  // Order matters: inventory BEFORE orders — the M2 sales slice in the
  // orders DB resolves item ids from the inventory DB, and the inventory
  // sales slice resolves warehouse ids from the platform DB.
  {
    key: "platform",
    url: dbUrl(
      "PLATFORM_DATABASE_URL",
      "postgres://platform_user:platform-demo@localhost:5432/platform_db",
    ),
  },
  {
    key: "inventory",
    url: dbUrl(
      "INVENTORY_DATABASE_URL",
      "postgres://inventory_user:inventory-demo@localhost:5432/inventory_db",
    ),
  },
  {
    key: "orders",
    url: dbUrl(
      "ORDERS_DATABASE_URL",
      "postgres://orders_user:orders-demo@localhost:5432/orders_db",
    ),
  },
  {
    key: "finance",
    url: dbUrl(
      "FINANCE_DATABASE_URL",
      "postgres://finance_user:finance-demo@localhost:5432/finance_db",
    ),
  },
  {
    key: "manufacturing",
    url: dbUrl(
      "MANUFACTURING_DATABASE_URL",
      "postgres://manufacturing_user:manufacturing-demo@localhost:5432/manufacturing_db",
    ),
  },
  {
    key: "purchasing",
    url: dbUrl(
      "PURCHASING_DATABASE_URL",
      "postgres://purchasing_user:purchasing-demo@localhost:5432/purchasing_db",
    ),
  },
  {
    key: "telemetry",
    url: dbUrl(
      "TELEMETRY_DATABASE_URL",
      "postgres://telemetry_user:telemetry-demo@localhost:5432/telemetry_db",
    ),
  },
];

function usage() {
  console.log(
    "Usage: node scripts/seed-demo.mjs [--dry-run] [--help]\n" +
      "\n" +
      "Seeds the deterministic M1 demo data (3 tenants, org tree, memberships,\n" +
      "partners, items incl. FM-01, FM-01 BOM v1) plus the M2 sales slice\n" +
      "(quotes, orders, FM-01 stock 120 on hand in KHO-01) plus the M3\n" +
      "purchasing slice (PRs, POs and receipts for FM-01) plus the M4\n" +
      "manufacturing slice (machines, seed lots, WO-000001) plus the M5\n" +
      "delivery/payment slice (GH-000001 delivered, RT-000001 quarantine,\n" +
      "DH-001 deposit 4,500,000 + pending refund 500,000) plus the M6\n" +
      "IoT/maintenance slice (device sim-may-01, rule TEMP-HIGH, ticket\n" +
      "BT-000001) plus the M7 recall/warranty slice (recall TH-000001\n" +
      "for LOT-SEED-TH, warranty for SEED-TH-002). Idempotent.\n" +
      "\n" +
      "  --dry-run   Validate arguments/env and print what would be seeded,\n" +
      "              without connecting to any database.\n" +
      "  --only=a,b  Seed only the named databases (platform, orders,\n" +
      "              inventory, finance, manufacturing, purchasing,\n" +
      "              telemetry). Default: all.\n" +
      "  --help      Show this help.\n" +
      "\n" +
      "Database URLs come from PLATFORM_DATABASE_URL, ORDERS_DATABASE_URL,\n" +
      "INVENTORY_DATABASE_URL, MANUFACTURING_DATABASE_URL and\n" +
      "PURCHASING_DATABASE_URL, FINANCE_DATABASE_URL and\n" +
      "TELEMETRY_DATABASE_URL (defaults match the compose demo passwords).",
  );
}

function parseArgs(argv) {
  const opts = { dryRun: false, only: null };
  for (const arg of argv) {
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg.startsWith("--only=")) {
      opts.only = arg
        .slice("--only=".length)
        .split(",")
        .map((s) => s.trim());
      const known = [
        "platform",
        "orders",
        "inventory",
        "finance",
        "manufacturing",
        "purchasing",
        "telemetry",
      ];
      for (const key of opts.only) {
        if (!known.includes(key)) {
          console.error(`Unknown database in --only: ${key} (expected one of ${known.join(", ")})`);
          process.exit(2);
        }
      }
    } else if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      usage();
      process.exit(2);
    }
  }
  return opts;
}

// ---------------------------------------------------------------------------
// M2 sales slice (coordinator contract — frozen).
//
// Quotes: [tenantId, code, partnerCode, status, lines: [itemCode, qty, unitPrice]].
// Orders: [tenantId, code, quoteCode|null, partnerCode, status,
//   lines: [itemCode, qtyOrdered, qtyReserved, qtyShipped, qtyReturned,
//   qtyCancelled, unitPrice]].
// Stock: [tenantId, itemCode, warehouseCode, onHand, reserved].
//
// FM-01/KHO-01 on_hand=120 is the golden-scenario number, AFTER the
// DH-002 shipment: 128 received, 8 shipped, 22 still reserved (10 for
// DH-001 + 12 remaining on DH-002). FM-02/KHO-01 on_hand=10 is the
// contention fixture for CHK-3 (100 concurrent reserves on 10 units).
// No seeded demand: every seeded order is covered by stock, so no
// shortage arises from the seed itself.
// ---------------------------------------------------------------------------
const QUOTES = [
  [T1, "BG-001", "KH-01", "draft", [["FM-01", 5, 1500000]]],
  [T1, "BG-002", "KH-02", "confirmed", [["FM-01", 10, 1500000]]],
  [T1, "BG-003", "KH-01", "converted", [["FM-01", 10, 1500000]]],
  [T2, "BG-001", "KH-01", "draft", [["FM-01", 2, 1500000]]],
  [T3, "BG-001", "KH-01", "draft", [["FM-01", 2, 1500000]]],
];
const ORDERS = [
  [T1, "DH-001", "BG-003", "KH-01", "reserved", [["FM-01", 10, 10, 0, 0, 0, 1500000]]],
  [T1, "DH-002", null, "KH-02", "partially_shipped", [["FM-01", 20, 12, 8, 0, 0, 1500000]]],
  [T1, "DH-003", null, "KH-01", "draft", [["FM-01", 5, 0, 0, 0, 0, 1500000]]],
];
const STOCK = [
  [T1, "FM-01", "KHO-01", 120, 22],
  [T1, "FM-02", "KHO-01", 10, 0],
];

/** Structured sales plan (pure: shared by dry-run, the seeders and unit tests). */
function salesPlan() {
  const quotes = QUOTES.map(([tenantId, code, partnerCode, status, lines]) => ({
    tenantId,
    code,
    partnerCode,
    status,
    lines: lines.map(([itemCode, qty, unitPrice]) => ({ itemCode, qty, unitPrice })),
    totalAmount: lines.reduce((sum, [, qty, unitPrice]) => sum + qty * unitPrice, 0),
  }));
  const orders = ORDERS.map(([tenantId, code, quoteCode, partnerCode, status, lines]) => ({
    tenantId,
    code,
    quoteCode,
    partnerCode,
    status,
    lines: lines.map(([itemCode, ordered, reserved, shipped, returned, cancelled, unitPrice]) => ({
      itemCode,
      ordered,
      reserved,
      shipped,
      returned,
      cancelled,
      unitPrice,
    })),
    totalAmount: lines.reduce(
      (sum, [, ordered, , , , , unitPrice]) => sum + ordered * unitPrice,
      0,
    ),
  }));
  const stock = STOCK.map(([tenantId, itemCode, warehouseCode, onHand, reserved]) => ({
    tenantId,
    itemCode,
    warehouseCode,
    onHand,
    reserved,
  }));
  return { quotes, orders, stock };
}

// ---------------------------------------------------------------------------
// M3 purchasing slice (coordinator contract — frozen).
//
// PRs: [tenantId, code, supplierCode, status, requestedByKey, lines:
//   [itemCode, qty, unitPrice]]. POs: [tenantId, code, prCode,
//   supplierCode, status, lines: [itemCode, qtyOrdered, qtyReceived,
//   qtyQcPassed, qtyQcFailed, qtyCancelled, unitPrice]]. Receipts:
//   [tenantId, code, poCode, warehouseCode, status, lines: [itemCode,
//   qtyReceived, qtyQcPassed, qtyQcFailed, qcResult]].
//
// Table/column names are exactly the purchasing migration's
// (services/purchasing/drizzle/0001_init.sql): purchase_requisitions,
// pr_lines, purchase_orders, po_lines, receipts, receipt_lines.
// Supplier ids resolve from the orders DB partners table (NCC-01/02
// are the supplier master data); item ids from the inventory DB;
// warehouse ids from the platform DB — same cross-DB lookup pattern
// as seedSalesOrders / seedManufacturing.
//
// NOTE on stock: the seeded receipt (RC-001, 20 FM-01 QC-passed) does
// NOT adjust inventory stock rows. The M2 stock fixture (FM-01 120 on
// hand / 22 reserved in KHO-01) stays authoritative; the purchasing
// slice is a record of the flow (PR approved -> PO partially received
// -> receipt inspected), not a second stock ledger. The m3-seed suite
// asserts the PR/PO quantities via the API, never stock totals.
// ---------------------------------------------------------------------------
const PURCHASE_REQUISITIONS = [
  [T1, "PR-001", "NCC-01", "approved", "ownerT1", [["FM-01", 50, 1400000]]],
  [T1, "PR-002", "NCC-02", "draft", "ownerT1", [["FM-02", 10, 900000]]],
  // Intervention 1 (GOAL-005): one box-of-10 document — a draft PR for
  // 2 boxes of FM-01 (qty = boxes, unitPrice per box; the line records
  // uomQty 2 / baseQty 20). Seeded only when pr_lines has the int1
  // conversion columns; skipped (logged) on a pre-int1 database.
  [T1, "PR-003", "NCC-01", "draft", "ownerT1", [["FM-01", 2, 14000000, "box-of-10"]]],
  [T2, "PR-001", "NCC-01", "draft", "ownerT2", [["FM-01", 5, 1400000]]],
];
const PURCHASE_ORDERS = [
  [T1, "PO-001", "PR-001", "NCC-01", "partially_received", [["FM-01", 50, 20, 20, 0, 0, 1400000]]],
];
const RECEIPTS = [[T1, "RC-001", "PO-001", "KHO-01", "inspected", [["FM-01", 20, 20, 0, "pass"]]]];

/** Structured purchasing plan (pure: shared by dry-run, the seeders and unit tests). */
function purchasingPlan() {
  const prs = PURCHASE_REQUISITIONS.map(
    ([tenantId, code, supplierCode, status, requestedByKey, lines]) => ({
      tenantId,
      code,
      supplierCode,
      status,
      requestedByKey,
      lines: lines.map(([itemCode, qty, unitPrice, uom]) =>
        uom
          ? {
              itemCode,
              qty,
              unitPrice,
              uom,
              conversionFactor: 10,
              uomQty: qty,
              baseQty: qty * 10,
            }
          : { itemCode, qty, unitPrice },
      ),
      // qty * unitPrice holds for box lines too (boxes x price per box).
      totalAmount: lines.reduce((sum, [, qty, unitPrice]) => sum + qty * unitPrice, 0),
    }),
  );
  const pos = PURCHASE_ORDERS.map(([tenantId, code, prCode, supplierCode, status, lines]) => ({
    tenantId,
    code,
    prCode,
    supplierCode,
    status,
    lines: lines.map(([itemCode, ordered, received, qcPassed, qcFailed, cancelled, unitPrice]) => ({
      itemCode,
      ordered,
      received,
      qcPassed,
      qcFailed,
      cancelled,
      unitPrice,
    })),
    totalAmount: lines.reduce(
      (sum, [, ordered, , , , , unitPrice]) => sum + ordered * unitPrice,
      0,
    ),
  }));
  const receipts = RECEIPTS.map(([tenantId, code, poCode, warehouseCode, status, lines]) => ({
    tenantId,
    code,
    poCode,
    warehouseCode,
    status,
    lines: lines.map(([itemCode, received, qcPassed, qcFailed, qcResult]) => ({
      itemCode,
      received,
      qcPassed,
      qcFailed,
      qcResult,
    })),
  }));
  return { prs, pos, receipts };
}

// ---------------------------------------------------------------------------
// M4 manufacturing slice (GOAL-007).
//
// Machines: [tenantId, code, name] (status active, no current job).
// Stock lots: [tenantId, itemCode, warehouseCode, lotCode, qtyOnHand]
// in the INVENTORY database; allocated and QC-hold reset to 0 on
// reseed. The lot quantities mirror the aggregate stock fixture
// (FM-01 120, FM-02 10 — the contention fixture, unchanged) plus
// FM-03 100, whose aggregate stock row this slice also seeds.
// Work order: WO-000001 planned, 5x FM-01 in KHO-01, pinned to the
// seeded BOM v1 with material snapshot rows (FM-02 x5, FM-03 x5) and
// NO allocation, so seeding never disturbs the stock fixtures.
// The machines / work_orders / stock_lots tables land with the M4
// migrations (W1): each part is seeded only when its table exists and
// skipped with a log line on a pre-M4 database, like the M2/M3 slices.
// Column names follow the M4 API shapes in snake_case; the seeders
// introspect information_schema and only write columns that exist, so
// a naming variant in the migration does not break the seed.
// ---------------------------------------------------------------------------
const MACHINES = [
  [T1, "MAY-01", "May lap rap 01"],
  [T1, "MAY-02", "May lap rap 02"],
];
const STOCK_LOTS = [
  [T1, "FM-01", "KHO-01", "LOT-FM01-SEED", 120],
  [T1, "FM-02", "KHO-01", "LOT-FM02-SEED", 10],
  [T1, "FM-03", "KHO-01", "LOT-FM03-SEED", 100],
];
// Aggregate FM-03 stock seeded by the M4 slice (FM-01/FM-02 aggregate
// rows stay owned by the M2 sales slice above).
const FM03_STOCK = {
  tenantId: T1,
  itemCode: "FM-03",
  warehouseCode: "KHO-01",
  onHand: 100,
  reserved: 0,
};
const WORK_ORDER = {
  tenantId: T1,
  code: "WO-000001",
  itemCode: "FM-01",
  warehouseCode: "KHO-01",
  bomVersion: 1,
  qtyPlanned: 5,
  status: "planned",
  materials: [
    { componentItemCode: "FM-02", qtyPerUnit: 1, qtyRequired: 5, uom: "cai" },
    { componentItemCode: "FM-03", qtyPerUnit: 1, qtyRequired: 5, uom: "cai" },
  ],
};

/** Structured manufacturing plan (pure: shared by dry-run, seeders, tests). */
function manufacturingPlan() {
  return {
    machines: MACHINES.map(([tenantId, code, name]) => ({
      tenantId,
      code,
      name,
      status: "active",
    })),
    stockLots: STOCK_LOTS.map(([tenantId, itemCode, warehouseCode, lotCode, qtyOnHand]) => ({
      tenantId,
      itemCode,
      warehouseCode,
      lotCode,
      qtyOnHand,
      qtyAllocated: 0,
      qtyQcHold: 0,
    })),
    fm03Stock: { ...FM03_STOCK },
    workOrder: {
      ...WORK_ORDER,
      qtyProduced: 0,
      qtyCancelled: 0,
      materials: WORK_ORDER.materials.map((m) => ({ ...m })),
    },
  };
}

// ---------------------------------------------------------------------------
// M5 delivery/payment slice (GOAL-009).
//
// Shipment GH-000001: the 8 units DH-002 already shipped in the M2
// fixture (order line qty_shipped=8), now recorded as a delivered
// shipment with POD. Serials are [] — the legacy seeded stock has no
// manufacturing serials, so no shipment_serials rows are seeded.
// Return RT-000001: one unit back from DH-002/GH-000001, serial
// SEED-RETURN-001, sitting in quarantine (stock.quarantine=1 for
// FM-01/KHO-01; on_hand/reserved fixtures are untouched).
// Money for DH-001 (total 10 x 1,500,000 = 15,000,000): a paid deposit
// collection of 4,500,000 with its signed +4,500,000 ledger entry, and
// a pending refund of 500,000 (no ledger entry — pending moves no
// money). The M5 tables land with the W1/W2 migrations (orders
// 0005_m5, inventory 0006_m5, finance 0004_m5): each part is seeded
// only when its table/columns exist and skipped with a log line on a
// pre-M5 database, like the M2/M3/M4 slices. Column names follow those
// migrations; the seeders introspect information_schema and only write
// columns that exist, so a naming variant does not break the seed.
// ---------------------------------------------------------------------------
const DELIVERY = {
  tenantId: T1,
  shipment: {
    code: "GH-000001",
    orderCode: "DH-002",
    status: "delivered",
    qty: 8,
    serials: [],
    // attempts counts FAILED attempts (delivery.service fail path).
    attempts: 0,
    podReceiverName: "Khách hàng KH-02",
    podDeliveredAt: "2026-12-09T09:00:00.000Z",
    podEvidenceRef: "POD-SEED-001",
  },
  orderReturn: {
    code: "RT-000001",
    orderCode: "DH-002",
    shipmentCode: "GH-000001",
    serial: "SEED-RETURN-001",
    reason: "Khách trả hàng mẫu",
    status: "quarantine",
    itemCode: "FM-01",
    warehouseCode: "KHO-01",
    quarantineQty: 1,
  },
  collection: {
    orderCode: "DH-001",
    amount: 4500000,
    currency: "VND",
    kind: "deposit",
    status: "paid",
    providerReference: "SEED-DEPOSIT-001",
    orderTotalSnapshot: 15000000,
    idempotencyKey: "seed-collection-dh001-deposit",
  },
  ledgerEntry: {
    orderCode: "DH-001",
    kind: "deposit",
    amount: 4500000,
    currency: "VND",
    reference: "SEED-DEPOSIT-001",
    orderTotalSnapshot: 15000000,
    idempotencyKey: "seed-ledger-dh001-deposit",
  },
  refund: {
    orderCode: "DH-001",
    amount: 500000,
    currency: "VND",
    reason: "Hoàn tiền mẫu",
    status: "pending",
    idempotencyKey: "seed-refund-dh001-pending",
  },
};

/** Structured delivery/payment plan (pure: shared by dry-run, seeders, tests). */
function deliveryPlan() {
  return {
    tenantId: DELIVERY.tenantId,
    shipment: { ...DELIVERY.shipment, serials: [...DELIVERY.shipment.serials] },
    orderReturn: { ...DELIVERY.orderReturn },
    collection: { ...DELIVERY.collection },
    ledgerEntry: { ...DELIVERY.ledgerEntry },
    refund: { ...DELIVERY.refund },
  };
}

// ---------------------------------------------------------------------------
// M6 IoT/maintenance slice (GOAL-010).
//
// Device sim-may-01 on machine MAY-01 (T1) with threshold rule
// TEMP-HIGH v1 (temperature > 80, effective long before the readings),
// five readings seq 1..5 whose last temperature (86) breaches the
// rule, device state pinned at seq 5, and the resulting open
// maintenance ticket BT-000001 (one breach). The ticket code counter
// is advanced past 1 (GREATEST, never rewound) and the duplicates
// counter starts at 0. The telemetry tables land with the M6
// migration: every part is seeded only when its table exists and
// skipped with a log line on a pre-M6 database (older check scripts
// seed against a telemetry DB that has no M6 tables yet), like the
// M2-M5 slices. Column names follow the M6 contracts in snake_case;
// the seeder introspects information_schema (names AND types, since a
// device_id column may be the text device id or a uuid FK) and only
// writes columns that exist. Unlike the reset-to-baseline slices,
// telemetry rows are insert-if-missing only: re-seeding a live stack
// must never regress device state, reopen a resolved ticket or zero
// the duplicates count.
// ---------------------------------------------------------------------------
const TELEMETRY = {
  tenantId: T1,
  device: {
    deviceId: "sim-may-01",
    machineCode: "MAY-01",
    name: "Cảm biến máy MAY-01",
    createdAt: "2026-12-09T07:00:00.000Z",
  },
  rule: {
    code: "TEMP-HIGH",
    name: "Nhiệt độ cao",
    metric: "temperature",
    operator: ">",
    threshold: 80,
    version: 1,
    effectiveFrom: "2026-01-01T00:00:00.000Z",
  },
  // seq, temperature, measuredAt (receivedAt = measuredAt + 2s).
  readings: [
    { seq: 1, temperature: 62, measuredAt: "2026-12-09T08:00:00.000Z" },
    { seq: 2, temperature: 65, measuredAt: "2026-12-09T08:01:00.000Z" },
    { seq: 3, temperature: 68, measuredAt: "2026-12-09T08:02:00.000Z" },
    { seq: 4, temperature: 74, measuredAt: "2026-12-09T08:03:00.000Z" },
    { seq: 5, temperature: 86, measuredAt: "2026-12-09T08:04:00.000Z" },
  ],
  ticket: {
    code: "BT-000001",
    status: "open",
    title: "Nhiệt độ máy MAY-01 vượt ngưỡng",
    breachCount: 1,
  },
  // Per-tenant code/stat counters (GREATEST upsert, never rewound).
  counters: [
    { name: "ticket", atLeast: 1 },
    { name: "duplicates", atLeast: 0 },
  ],
};

/** Structured telemetry plan (pure: shared by dry-run, seeders, tests). */
function telemetryPlan() {
  const readings = TELEMETRY.readings.map((r) => ({
    seq: r.seq,
    temperature: r.temperature,
    status: "running",
    counter: r.seq,
    measuredAt: r.measuredAt,
    receivedAt: new Date(Date.parse(r.measuredAt) + 2000).toISOString(),
  }));
  const last = readings[readings.length - 1];
  return {
    tenantId: TELEMETRY.tenantId,
    device: { ...TELEMETRY.device },
    rule: { ...TELEMETRY.rule },
    readings,
    deviceState: { ...last },
    ticket: {
      ...TELEMETRY.ticket,
      deviceId: TELEMETRY.device.deviceId,
      machineCode: TELEMETRY.device.machineCode,
      ruleCode: TELEMETRY.rule.code,
      ruleVersion: TELEMETRY.rule.version,
      metric: TELEMETRY.rule.metric,
      operator: TELEMETRY.rule.operator,
      threshold: TELEMETRY.rule.threshold,
      firstBreachAt: last.measuredAt,
      lastBreachAt: last.measuredAt,
      maxValue: last.temperature,
    },
    counters: TELEMETRY.counters.map((c) => ({ ...c })),
    duplicates: 0,
  };
}

// ---------------------------------------------------------------------------
// M7 recall/warranty slice (GOAL-011).
//
// Faulty sensor lot LOT-SEED-TH (FM-02, KHO-01, fully consumed: 0 on
// hand, 0 left to quarantine, faulty_at set) fed completed work order
// WO-000002 (3x FM-01, BOM v1) minting serials SEED-TH-001..003, each
// with a serial_consumed_lots row against the lot. Open recall case
// TH-000001 snapshots the three serials as affected, grouped on the
// seeded delivered order DH-002 / shipment GH-000001 / customer KH-02
// (POD 2026-12-09, the M5 delivery slice). Warranty for SEED-TH-002
// is active, 12 months from POD (a recall does not void warranty).
// WO-000002 is a SEPARATE work order on purpose: WO-000001 stays
// planned with qty_produced 0 (m4-seed asserts exactly that), and the
// work_order counter advances GREATEST to 2 so service-allocated
// codes never collide. Likewise the recall counter advances GREATEST
// to 1. The M7 tables/columns land with the M7 migrations
// (manufacturing recall_cases/recall_serials/warranty_records,
// inventory stock_lots.faulty_at): each part is seeded only when its
// table/columns exist and skipped with a log line on a pre-M7
// database, like the M2-M6 slices. Rows are insert-if-missing only:
// re-seeding a live stack must never reopen a closed case, regress a
// returned/disposed serial or void a warranty.
// ---------------------------------------------------------------------------
const RECALL = {
  tenantId: T1,
  lot: {
    code: "LOT-SEED-TH",
    itemCode: "FM-02",
    warehouseCode: "KHO-01",
    qtyOnHand: 0,
    faultyQuarantinedQty: 0,
  },
  workOrder: {
    code: "WO-000002",
    itemCode: "FM-01",
    warehouseCode: "KHO-01",
    bomVersion: 1,
    qtyPlanned: 3,
    qtyProduced: 3,
    qtyCancelled: 0,
    status: "completed",
  },
  serials: ["SEED-TH-001", "SEED-TH-002", "SEED-TH-003"],
  producedAt: "2026-12-08T08:00:00.000Z",
  recall: {
    code: "TH-000001",
    reason: "Cảm biến FM-02 lô LOT-SEED-TH lỗi hàng loạt",
    status: "open",
    declaredAt: "2026-12-09T10:00:00.000Z",
    quarantinedLotQty: 0,
    orderCode: "DH-002",
    shipmentCode: "GH-000001",
    shipmentStatus: "delivered",
    customerCode: "KH-02",
    customerName: "HTX Rau sach Dong Nai",
    deliveredAt: "2026-12-09T09:00:00.000Z",
  },
  warranty: {
    serial: "SEED-TH-002",
    termMonths: 12,
    deliveredAt: "2026-12-09T09:00:00.000Z",
    expiresAt: "2027-12-09T09:00:00.000Z",
    status: "active",
  },
  counters: [
    { name: "recall", atLeast: 1 },
    { name: "work_order", atLeast: 2 },
  ],
};

/** Structured recall/warranty plan (pure: shared by dry-run, seeders, tests). */
function recallPlan() {
  return {
    tenantId: RECALL.tenantId,
    lot: { ...RECALL.lot },
    workOrder: { ...RECALL.workOrder },
    serials: [...RECALL.serials],
    producedAt: RECALL.producedAt,
    recall: { ...RECALL.recall, affectedCount: RECALL.serials.length },
    warranty: { ...RECALL.warranty },
    counters: RECALL.counters.map((c) => ({ ...c })),
  };
}

// Planned rows (shared by dry-run output and the real seed).
function plan() {
  const items = [];
  for (const [code, name] of NAMED_ITEMS) items.push({ tenantId: T1, code, name });
  for (let n = 6; n <= 100; n += 1) {
    const code = `ITEM-${String(n).padStart(3, "0")}`;
    items.push({ tenantId: T1, code, name: `Vat tu demo ${code}` });
  }
  items.push({ tenantId: T2, code: "FM-01", name: "Bo dieu khien tuoi thong minh FM-01" });
  items.push({ tenantId: T3, code: "FM-01", name: "Bo dieu khien tuoi thong minh FM-01" });
  return { items };
}

// Lookup-first upsert: find the row by its unique key; if it exists,
// update the non-key columns in place (never the id — other rows may
// reference it); otherwise insert with the deterministic id. Returns the
// row's actual id. This is what makes the seed safe against pre-existing
// rows created with random ids.
async function upsertRow(
  client,
  { keySql, keyParams, insertSql, insertParams, updateSql, updateParams },
) {
  const found = await client.query(keySql, keyParams);
  if (found.rows.length > 0) {
    if (updateSql) await client.query(updateSql, [...updateParams, found.rows[0].id]);
    return found.rows[0].id;
  }
  await client.query(insertSql, insertParams);
  const again = await client.query(keySql, keyParams);
  return again.rows[0].id;
}

/** Column names of a public table, or null when the table is absent. */
async function tableColumns(client, table) {
  const res = await client.query(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
    [table],
  );
  if (res.rows.length === 0) return null;
  return new Set(res.rows.map((r) => r.column_name));
}

/**
 * Lookup-first upsert for the M4 tables, whose exact column set is
 * owned by the W1 migrations: `values` maps candidate column names to
 * values and only columns that actually exist are written (aliases
 * such as lot_code/code or qty_allocated/allocated can both be
 * offered). `keyColumns` must all exist and be present in `values`;
 * the caller checks that and skips gracefully otherwise. Identifiers
 * come only from our own literals intersected with information_schema.
 */
async function upsertAdaptive(client, table, columns, keyColumns, values) {
  const entries = Object.entries(values).filter(([col]) => columns.has(col));
  const keyEntries = keyColumns.map((col) => [col, values[col]]);
  const where = keyEntries.map(([col], i) => `${col} = $${i + 1}`).join(" AND ");
  const found = await client.query(
    `SELECT id FROM ${table} WHERE ${where}`,
    keyEntries.map(([, v]) => v),
  );
  if (found.rows.length > 0) {
    const updates = entries.filter(([col]) => col !== "id" && !keyColumns.includes(col));
    if (updates.length > 0) {
      const set = updates.map(([col], i) => `${col} = $${i + 1}`).join(", ");
      await client.query(`UPDATE ${table} SET ${set} WHERE id = $${updates.length + 1}`, [
        ...updates.map(([, v]) => v),
        found.rows[0].id,
      ]);
    }
    return found.rows[0].id;
  }
  const cols = entries.map(([col]) => col);
  const placeholders = entries.map((_, i) => `$${i + 1}`).join(", ");
  await client.query(
    `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`,
    entries.map(([, v]) => v),
  );
  const again = await client.query(
    `SELECT id FROM ${table} WHERE ${where}`,
    keyEntries.map(([, v]) => v),
  );
  return again.rows[0].id;
}

async function seedPlatform(client) {
  for (const tenant of TENANTS) {
    await upsertRow(client, {
      keySql: "SELECT id FROM tenants WHERE code = $1",
      keyParams: [tenant.code],
      insertSql: "INSERT INTO tenants (id, code, name) VALUES ($1, $2, $3)",
      insertParams: [tenant.id, tenant.code, tenant.name],
      updateSql: "UPDATE tenants SET name = $1 WHERE id = $2",
      updateParams: [tenant.name],
    });
  }
  // Parents first: branches, then factories, warehouses, locations.
  // Parent ids are resolved from the rows actually in the DB, so a
  // branch created earlier with a random id still links up correctly.
  const kindOrder = { branch: 0, factory: 1, warehouse: 2, location: 3 };
  const sorted = [...ORG_UNITS].sort((a, b) => kindOrder[a[1]] - kindOrder[b[1]]);
  const resolvedIds = new Map(); // `${tenantId}:${code}` -> actual id
  for (const [tenantId, kind, code, name, parentCode] of sorted) {
    const parentId = parentCode ? resolvedIds.get(`${tenantId}:${parentCode}`) : null;
    const id = await upsertRow(client, {
      keySql: "SELECT id FROM org_units WHERE tenant_id = $1 AND code = $2",
      keyParams: [tenantId, code],
      insertSql:
        "INSERT INTO org_units (id, tenant_id, kind, parent_id, name, code) VALUES ($1, $2, $3, $4, $5, $6)",
      insertParams: [
        deterministicUuid(`org-unit:${tenantId}:${code}`),
        tenantId,
        kind,
        parentId,
        name,
        code,
      ],
      updateSql: "UPDATE org_units SET kind = $1, parent_id = $2, name = $3 WHERE id = $4",
      updateParams: [kind, parentId, name],
    });
    resolvedIds.set(`${tenantId}:${code}`, id);
  }
  for (const [tenantId, keycloakUserId, role] of MEMBERSHIPS) {
    const keySql =
      tenantId === null
        ? "SELECT id FROM memberships WHERE tenant_id IS NULL AND keycloak_user_id = $1"
        : "SELECT id FROM memberships WHERE tenant_id = $1 AND keycloak_user_id = $2";
    const keyParams = tenantId === null ? [keycloakUserId] : [tenantId, keycloakUserId];
    await upsertRow(client, {
      keySql,
      keyParams,
      insertSql:
        "INSERT INTO memberships (id, tenant_id, keycloak_user_id, role, status) VALUES ($1, $2, $3, $4, 'active')",
      insertParams: [
        deterministicUuid(`membership:${tenantId ?? "platform"}:${keycloakUserId}`),
        tenantId,
        keycloakUserId,
        role,
      ],
      // Reset to the demo baseline: active with the seeded role.
      updateSql: "UPDATE memberships SET role = $1, status = 'active' WHERE id = $2",
      updateParams: [role],
    });
  }
}

async function seedOrders(client) {
  for (const [tenantId, type, code, name] of PARTNERS) {
    await upsertRow(client, {
      keySql: "SELECT id FROM partners WHERE tenant_id = $1 AND code = $2",
      keyParams: [tenantId, code],
      insertSql:
        "INSERT INTO partners (id, tenant_id, type, name, code) VALUES ($1, $2, $3, $4, $5)",
      insertParams: [deterministicUuid(`partner:${tenantId}:${code}`), tenantId, type, name, code],
      updateSql: "UPDATE partners SET type = $1, name = $2 WHERE id = $3",
      updateParams: [type, name],
    });
  }
}

async function seedInventory(client, { items }) {
  for (const item of items) {
    await upsertRow(client, {
      keySql: "SELECT id FROM items WHERE tenant_id = $1 AND code = $2",
      keyParams: [item.tenantId, item.code],
      insertSql:
        "INSERT INTO items (id, tenant_id, code, name, base_uom) VALUES ($1, $2, $3, $4, 'cai')",
      insertParams: [
        deterministicUuid(`item:${item.tenantId}:${item.code}`),
        item.tenantId,
        item.code,
        item.name,
      ],
      updateSql: "UPDATE items SET name = $1, base_uom = 'cai' WHERE id = $2",
      updateParams: [item.name],
    });
  }
}

async function itemId(client, tenantId, code) {
  const res = await client.query("SELECT id FROM items WHERE tenant_id = $1 AND code = $2", [
    tenantId,
    code,
  ]);
  if (res.rows.length === 0) throw new Error(`seed item missing: ${code} in tenant ${tenantId}`);
  return res.rows[0].id;
}

async function seedManufacturing(client, Client) {
  // Items live in the INVENTORY database, not manufacturing: the item-id
  // lookups must run against the inventory connection. (Before this fix
  // they ran on the manufacturing client and the seed died here with
  // `relation "items" does not exist`.)
  const inventoryUrl = DATABASES.find((d) => d.key === "inventory")?.url;
  if (!inventoryUrl) throw new Error("seed inventory database URL missing");
  const inv = new Client({ connectionString: inventoryUrl });
  await inv.connect();
  let fm01Id;
  let fm02Id;
  let fm03Id;
  try {
    fm01Id = await itemId(inv, T1, "FM-01");
    fm02Id = await itemId(inv, T1, "FM-02");
    fm03Id = await itemId(inv, T1, "FM-03");
  } finally {
    await inv.end();
  }
  const bomId = await upsertRow(client, {
    keySql: "SELECT id FROM boms WHERE tenant_id = $1 AND item_id = $2",
    keyParams: [T1, fm01Id],
    insertSql: "INSERT INTO boms (id, tenant_id, item_id) VALUES ($1, $2, $3)",
    insertParams: [deterministicUuid(`bom:${T1}:FM-01`), T1, fm01Id],
    updateSql: null,
    updateParams: [],
  });
  const versionId = await upsertRow(client, {
    keySql: "SELECT id FROM bom_versions WHERE bom_id = $1 AND version = 1",
    keyParams: [bomId],
    insertSql: "INSERT INTO bom_versions (id, bom_id, version) VALUES ($1, $2, 1)",
    insertParams: [deterministicUuid(`bom-version:${bomId}:1`), bomId],
    updateSql: null,
    updateParams: [],
  });
  // bom_lines.position exists from manufacturing migration 0005 (int3);
  // older DBs seeded before it keep NULL positions (reads sort NULLS LAST).
  const bomLineCols = await client.query(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'bom_lines'",
  );
  const bomLinesHavePosition = bomLineCols.rows.some((row) => row.column_name === "position");
  for (const [index, [componentId, qty]] of [
    [fm02Id, 1],
    [fm03Id, 1],
  ].entries()) {
    await upsertRow(client, {
      keySql: "SELECT id FROM bom_lines WHERE bom_version_id = $1 AND component_item_id = $2",
      keyParams: [versionId, componentId],
      insertSql: bomLinesHavePosition
        ? "INSERT INTO bom_lines (id, bom_version_id, component_item_id, qty, uom, position) VALUES ($1, $2, $3, $4, 'cai', $5)"
        : "INSERT INTO bom_lines (id, bom_version_id, component_item_id, qty, uom) VALUES ($1, $2, $3, $4, 'cai')",
      insertParams: bomLinesHavePosition
        ? [
            deterministicUuid(`bom-line:${versionId}:${componentId}`),
            versionId,
            componentId,
            qty,
            index,
          ]
        : [deterministicUuid(`bom-line:${versionId}:${componentId}`), versionId, componentId, qty],
      updateSql: bomLinesHavePosition
        ? "UPDATE bom_lines SET qty = $1, uom = 'cai', position = $2 WHERE id = $3"
        : "UPDATE bom_lines SET qty = $1, uom = 'cai' WHERE id = $2",
      updateParams: bomLinesHavePosition ? [qty, index] : [qty],
    });
  }
  const itemIds = new Map([
    ["FM-01", fm01Id],
    ["FM-02", fm02Id],
    ["FM-03", fm03Id],
  ]);
  await seedProductionManufacturing(client, Client, {
    itemIds,
    bomId,
    bomVersionId: versionId,
  });
  await seedRecallManufacturing(client, Client, { itemIds, bomId, bomVersionId: versionId });
}

// ---------------------------------------------------------------------------
// M2 sales seeders.
// ---------------------------------------------------------------------------

// Columns the seed needs, per sales table (coordinator contract names).
const SALES_COLUMNS = {
  quotes: ["id", "tenant_id", "partner_id", "code", "status", "total_amount", "currency"],
  quote_lines: ["id", "quote_id", "item_id", "qty", "unit_price"],
  sales_orders: [
    "id",
    "tenant_id",
    "quote_id",
    "partner_id",
    "code",
    "status",
    "total_amount",
    "currency",
  ],
  order_lines: [
    "id",
    "order_id",
    "item_id",
    "qty_ordered",
    "qty_reserved",
    "qty_shipped",
    "qty_returned",
    "qty_cancelled",
    "unit_price",
  ],
  stock: ["id", "tenant_id", "item_id", "warehouse_id", "on_hand", "reserved"],
  reservations: [
    "id",
    "tenant_id",
    "item_id",
    "warehouse_id",
    "order_id",
    "order_line_id",
    "qty",
    "status",
    "expires_at",
    "correlation_id",
  ],
  stock_movements: [
    "id",
    "tenant_id",
    "item_id",
    "warehouse_id",
    "kind",
    "qty",
    "ref_type",
    "ref_id",
  ],
};

/**
 * Preflight for one database's sales tables. Returns "present" when every
 * table exists with every required column, "absent" when NONE of the
 * tables exist (pre-M2 database — the caller skips the slice), and throws
 * listing the missing tables/columns otherwise (partial migration =
 * contract drift; fail loudly instead of seeding partial data).
 */
async function assertSalesTables(client, tables) {
  const missingTables = [];
  const missingColumns = [];
  for (const table of Object.keys(tables)) {
    const res = await client.query(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1",
      [table],
    );
    if (res.rows.length === 0) {
      missingTables.push(table);
      continue;
    }
    const present = new Set(res.rows.map((r) => r.column_name));
    for (const col of tables[table]) {
      if (!present.has(col)) missingColumns.push(`${table}.${col}`);
    }
  }
  if (missingTables.length === Object.keys(tables).length) return "absent";
  if (missingTables.length > 0) {
    throw new Error(
      `sales tables missing (contract drift): ${missingTables.join(", ")} — ` +
        "did the W1/W2 migrations run?",
    );
  }
  if (missingColumns.length > 0) {
    throw new Error(
      `sales columns missing (contract drift vs W1/W2 migrations): ${missingColumns.join(", ")}`,
    );
  }
  return "present";
}

async function partnerId(client, tenantId, code) {
  const res = await client.query("SELECT id FROM partners WHERE tenant_id = $1 AND code = $2", [
    tenantId,
    code,
  ]);
  if (res.rows.length === 0) {
    throw new Error(`seed partner missing: ${code} in tenant ${tenantId}`);
  }
  return res.rows[0].id;
}

async function warehouseId(platformClient, tenantId, code) {
  const res = await platformClient.query(
    "SELECT id FROM org_units WHERE tenant_id = $1 AND code = $2",
    [tenantId, code],
  );
  if (res.rows.length === 0) {
    throw new Error(`seed warehouse missing: ${code} in tenant ${tenantId}`);
  }
  return res.rows[0].id;
}

async function seedSalesOrders(client, Client) {
  const state = await assertSalesTables(client, {
    quotes: SALES_COLUMNS.quotes,
    quote_lines: SALES_COLUMNS.quote_lines,
    sales_orders: SALES_COLUMNS.sales_orders,
    order_lines: SALES_COLUMNS.order_lines,
  });
  if (state === "absent") {
    console.log("  orders: sales tables not present (pre-M2 DB) — skipping sales slice");
    return;
  }
  // Item ids live in the INVENTORY database (same pattern as seedManufacturing).
  const inventoryUrl = DATABASES.find((d) => d.key === "inventory")?.url;
  if (!inventoryUrl) throw new Error("seed inventory database URL missing");
  const inv = new Client({ connectionString: inventoryUrl });
  await inv.connect();
  const itemIds = new Map();
  try {
    for (const code of ["FM-01", "FM-02"]) {
      itemIds.set(code, await itemId(inv, T1, code));
    }
  } finally {
    await inv.end();
  }
  const planned = salesPlan();
  const quoteIds = new Map(); // `${tenantId}:${code}` -> actual id
  for (const quote of planned.quotes) {
    const partner = await partnerId(client, quote.tenantId, quote.partnerCode);
    const id = await upsertRow(client, {
      keySql: "SELECT id FROM quotes WHERE tenant_id = $1 AND code = $2",
      keyParams: [quote.tenantId, quote.code],
      insertSql:
        "INSERT INTO quotes (id, tenant_id, partner_id, code, status, total_amount, currency) VALUES ($1, $2, $3, $4, $5, $6, 'VND')",
      insertParams: [
        deterministicUuid(`quote:${quote.tenantId}:${quote.code}`),
        quote.tenantId,
        partner,
        quote.code,
        quote.status,
        quote.totalAmount,
      ],
      updateSql: "UPDATE quotes SET partner_id = $1, status = $2, total_amount = $3 WHERE id = $4",
      updateParams: [partner, quote.status, quote.totalAmount],
    });
    quoteIds.set(`${quote.tenantId}:${quote.code}`, id);
    for (const line of quote.lines) {
      await upsertRow(client, {
        keySql: "SELECT id FROM quote_lines WHERE quote_id = $1 AND item_id = $2",
        keyParams: [id, itemIds.get(line.itemCode)],
        insertSql:
          "INSERT INTO quote_lines (id, quote_id, item_id, qty, unit_price) VALUES ($1, $2, $3, $4, $5)",
        insertParams: [
          deterministicUuid(`quote-line:${id}:${line.itemCode}`),
          id,
          itemIds.get(line.itemCode),
          line.qty,
          line.unitPrice,
        ],
        updateSql: "UPDATE quote_lines SET qty = $1, unit_price = $2 WHERE id = $3",
        updateParams: [line.qty, line.unitPrice],
      });
    }
  }
  for (const order of planned.orders) {
    const partner = await partnerId(client, order.tenantId, order.partnerCode);
    const quoteId = order.quoteCode ? quoteIds.get(`${order.tenantId}:${order.quoteCode}`) : null;
    const id = await upsertRow(client, {
      keySql: "SELECT id FROM sales_orders WHERE tenant_id = $1 AND code = $2",
      keyParams: [order.tenantId, order.code],
      insertSql:
        "INSERT INTO sales_orders (id, tenant_id, quote_id, partner_id, code, status, total_amount, currency) VALUES ($1, $2, $3, $4, $5, $6, $7, 'VND')",
      insertParams: [
        deterministicUuid(`order:${order.tenantId}:${order.code}`),
        order.tenantId,
        quoteId,
        partner,
        order.code,
        order.status,
        order.totalAmount,
      ],
      updateSql:
        "UPDATE sales_orders SET quote_id = $1, partner_id = $2, status = $3, total_amount = $4 WHERE id = $5",
      updateParams: [quoteId, partner, order.status, order.totalAmount],
    });
    for (const line of order.lines) {
      await upsertRow(client, {
        keySql: "SELECT id FROM order_lines WHERE order_id = $1 AND item_id = $2",
        keyParams: [id, itemIds.get(line.itemCode)],
        insertSql:
          "INSERT INTO order_lines (id, order_id, item_id, qty_ordered, qty_reserved, qty_shipped, qty_returned, qty_cancelled, unit_price) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        insertParams: [
          deterministicUuid(`order-line:${id}:${line.itemCode}`),
          id,
          itemIds.get(line.itemCode),
          line.ordered,
          line.reserved,
          line.shipped,
          line.returned,
          line.cancelled,
          line.unitPrice,
        ],
        updateSql:
          "UPDATE order_lines SET qty_ordered = $1, qty_reserved = $2, qty_shipped = $3, qty_returned = $4, qty_cancelled = $5, unit_price = $6 WHERE id = $7",
        updateParams: [
          line.ordered,
          line.reserved,
          line.shipped,
          line.returned,
          line.cancelled,
          line.unitPrice,
        ],
      });
    }
  }
}

async function seedSalesInventory(client, Client) {
  const state = await assertSalesTables(client, {
    stock: SALES_COLUMNS.stock,
    reservations: SALES_COLUMNS.reservations,
    stock_movements: SALES_COLUMNS.stock_movements,
  });
  if (state === "absent") {
    console.log("  inventory: sales tables not present (pre-M2 DB) — skipping sales slice");
    return;
  }
  // Warehouse ids live in the PLATFORM database (org_units).
  const platformUrl = DATABASES.find((d) => d.key === "platform")?.url;
  if (!platformUrl) throw new Error("seed platform database URL missing");
  const plat = new Client({ connectionString: platformUrl });
  await plat.connect();
  let kho01Id;
  try {
    kho01Id = await warehouseId(plat, T1, "KHO-01");
  } finally {
    await plat.end();
  }
  const planned = salesPlan();
  const fm01Id = await itemId(client, T1, "FM-01");
  const fm02Id = await itemId(client, T1, "FM-02");
  const itemIds = new Map([
    ["FM-01", fm01Id],
    ["FM-02", fm02Id],
  ]);
  for (const row of planned.stock) {
    await upsertRow(client, {
      keySql: "SELECT id FROM stock WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3",
      keyParams: [row.tenantId, itemIds.get(row.itemCode), kho01Id],
      insertSql:
        "INSERT INTO stock (id, tenant_id, item_id, warehouse_id, on_hand, reserved) VALUES ($1, $2, $3, $4, $5, $6)",
      insertParams: [
        deterministicUuid(`stock:${row.tenantId}:${row.itemCode}:KHO-01`),
        row.tenantId,
        itemIds.get(row.itemCode),
        kho01Id,
        row.onHand,
        row.reserved,
      ],
      // Reset to the demo baseline: the seeded stock numbers are the fixture.
      updateSql: "UPDATE stock SET on_hand = $1, reserved = $2 WHERE id = $3",
      updateParams: [row.onHand, row.reserved],
    });
  }
  // Live reservations for the seeded orders (DH-001: 10, DH-002: 12).
  // Order/line ids are deterministic, so no orders-DB lookup is needed.
  const reservations = [
    { orderCode: "DH-001", qty: 10 },
    { orderCode: "DH-002", qty: 12 },
  ];
  for (const { orderCode, qty } of reservations) {
    const orderId = deterministicUuid(`order:${T1}:${orderCode}`);
    const lineId = deterministicUuid(`order-line:${orderId}:FM-01`);
    const id = deterministicUuid(`reservation:${orderId}:FM-01`);
    await upsertRow(client, {
      keySql: "SELECT id FROM reservations WHERE id = $1",
      keyParams: [id],
      insertSql:
        "INSERT INTO reservations (id, tenant_id, item_id, warehouse_id, order_id, order_line_id, qty, status, expires_at, correlation_id) VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', now() + interval '1 hour', $8)",
      insertParams: [id, T1, fm01Id, kho01Id, orderId, lineId, qty, `seed-${orderCode}-FM-01`],
      updateSql:
        "UPDATE reservations SET qty = $1, status = 'active', expires_at = now() + interval '1 hour', correlation_id = $2 WHERE id = $3",
      updateParams: [qty, `seed-${orderCode}-FM-01`],
    });
  }
  // Append-only movements, keyed by deterministic id so re-runs do not duplicate.
  const movements = [
    {
      key: "receive-FM-01",
      itemCode: "FM-01",
      kind: "receive",
      qty: 128,
      refType: "seed",
      refId: deterministicUuid("seed-receive:FM-01"),
    },
    {
      key: "reserve-DH-001",
      itemCode: "FM-01",
      kind: "reserve",
      qty: 10,
      refType: "order",
      refId: deterministicUuid(`order:${T1}:DH-001`),
    },
    {
      key: "reserve-DH-002",
      itemCode: "FM-01",
      kind: "reserve",
      qty: 12,
      refType: "order",
      refId: deterministicUuid(`order:${T1}:DH-002`),
    },
    {
      key: "ship-DH-002",
      itemCode: "FM-01",
      kind: "ship",
      qty: -8,
      refType: "order",
      refId: deterministicUuid(`order:${T1}:DH-002`),
    },
    {
      key: "receive-FM-02",
      itemCode: "FM-02",
      kind: "receive",
      qty: 10,
      refType: "seed",
      refId: deterministicUuid("seed-receive:FM-02"),
    },
  ];
  for (const m of movements) {
    await upsertRow(client, {
      keySql: "SELECT id FROM stock_movements WHERE id = $1",
      keyParams: [deterministicUuid(`stock-movement:${m.key}`)],
      insertSql:
        "INSERT INTO stock_movements (id, tenant_id, item_id, warehouse_id, kind, qty, ref_type, ref_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
      insertParams: [
        deterministicUuid(`stock-movement:${m.key}`),
        T1,
        itemIds.get(m.itemCode),
        kho01Id,
        m.kind,
        m.qty,
        m.refType,
        m.refId,
      ],
      updateSql: null,
      updateParams: [],
    });
  }
  await seedProductionInventory(client, kho01Id);
  await seedDeliveryInventory(client, kho01Id);
  await seedRecallInventory(client, kho01Id);
}

// ---------------------------------------------------------------------------
// M3 purchasing seeders.
// ---------------------------------------------------------------------------

// Columns the seed needs, per purchasing table (purchasing 0001_init.sql).
const PURCHASING_COLUMNS = {
  purchase_requisitions: [
    "id",
    "tenant_id",
    "supplier_id",
    "code",
    "status",
    "requested_by",
    "approved_by",
    "total_amount",
  ],
  pr_lines: ["id", "pr_id", "item_id", "item_code", "qty", "unit_price", "line_total"],
  purchase_orders: ["id", "tenant_id", "pr_id", "supplier_id", "code", "status", "total_amount"],
  po_lines: [
    "id",
    "po_id",
    "pr_line_id",
    "item_id",
    "item_code",
    "qty_ordered",
    "qty_received",
    "qty_qc_passed",
    "qty_qc_failed",
    "qty_cancelled",
    "unit_price",
    "line_total",
  ],
  receipts: ["id", "tenant_id", "po_id", "code", "status"],
  receipt_lines: [
    "id",
    "receipt_id",
    "po_line_id",
    "item_id",
    "warehouse_id",
    "qty_received",
    "qty_qc_passed",
    "qty_qc_failed",
    "qty_disposed",
    "qc_result",
    "disposition",
    "decided_by",
    "reason",
  ],
};

/** True when pr_lines carries the Intervention 1 conversion columns. */
async function hasBoxColumns(client) {
  const res = await client.query(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'pr_lines'",
  );
  const present = new Set(res.rows.map((r) => r.column_name));
  return ["uom", "conversion_factor", "uom_qty", "base_qty"].every((c) => present.has(c));
}

async function seedPurchasing(client, Client) {
  const state = await assertSalesTables(client, PURCHASING_COLUMNS);
  if (state === "absent") {
    console.log("  purchasing: tables not present (pre-M3 DB) — skipping purchasing slice");
    return "skipped";
  }
  // Supplier ids live in the ORDERS database (partners), item ids in
  // the INVENTORY database, warehouse ids in the PLATFORM database
  // (same cross-DB lookup pattern as seedManufacturing).
  const ordersUrl = DATABASES.find((d) => d.key === "orders")?.url;
  const inventoryUrl = DATABASES.find((d) => d.key === "inventory")?.url;
  const platformUrl = DATABASES.find((d) => d.key === "platform")?.url;
  if (!ordersUrl || !inventoryUrl || !platformUrl) {
    throw new Error("seed orders/inventory/platform database URL missing");
  }
  const ord = new Client({ connectionString: ordersUrl });
  const inv = new Client({ connectionString: inventoryUrl });
  const plat = new Client({ connectionString: platformUrl });
  await ord.connect();
  await inv.connect();
  await plat.connect();
  const supplierIds = new Map();
  const itemIds = new Map();
  let kho01Id;
  try {
    for (const [tenantId, code] of [
      [T1, "NCC-01"],
      [T1, "NCC-02"],
      [T2, "NCC-01"],
    ]) {
      supplierIds.set(`${tenantId}:${code}`, await partnerId(ord, tenantId, code));
    }
    for (const code of ["FM-01", "FM-02"]) {
      itemIds.set(code, await itemId(inv, T1, code));
    }
    kho01Id = await warehouseId(plat, T1, "KHO-01");
  } finally {
    await ord.end();
    await inv.end();
    await plat.end();
  }
  const planned = purchasingPlan();
  const boxColumns = await hasBoxColumns(client);
  const prIds = new Map(); // `${tenantId}:${code}` -> actual id
  const prLineIds = new Map(); // `${prId}:${itemCode}` -> actual id
  for (const pr of planned.prs) {
    if (pr.lines.some((l) => l.uom) && !boxColumns) {
      console.log(
        `  purchasing: pr_lines has no box-of-10 columns (pre-int1 DB) — skipping ${pr.code}`,
      );
      continue;
    }
    const supplier = supplierIds.get(`${pr.tenantId}:${pr.supplierCode}`);
    const requestedBy = USERS[pr.requestedByKey];
    const approvedBy = pr.status === "draft" ? null : USERS.ownerT1;
    const id = await upsertRow(client, {
      keySql: "SELECT id FROM purchase_requisitions WHERE tenant_id = $1 AND code = $2",
      keyParams: [pr.tenantId, pr.code],
      insertSql:
        "INSERT INTO purchase_requisitions (id, tenant_id, supplier_id, code, status, requested_by, approved_by, total_amount) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
      insertParams: [
        deterministicUuid(`pr:${pr.tenantId}:${pr.code}`),
        pr.tenantId,
        supplier,
        pr.code,
        pr.status,
        requestedBy,
        approvedBy,
        pr.totalAmount,
      ],
      updateSql:
        "UPDATE purchase_requisitions SET supplier_id = $1, status = $2, requested_by = $3, approved_by = $4, total_amount = $5 WHERE id = $6",
      updateParams: [supplier, pr.status, requestedBy, approvedBy, pr.totalAmount],
    });
    prIds.set(`${pr.tenantId}:${pr.code}`, id);
    for (const line of pr.lines) {
      // DB qty is always the BASE quantity; a box line additionally
      // records the conversion (NULLs on base lines when columns exist).
      const baseQty = line.baseQty ?? line.qty;
      const lineTotal = line.qty * line.unitPrice;
      const lineId = await upsertRow(client, {
        keySql: "SELECT id FROM pr_lines WHERE pr_id = $1 AND item_id = $2",
        keyParams: [id, itemIds.get(line.itemCode)],
        insertSql: boxColumns
          ? "INSERT INTO pr_lines (id, pr_id, item_id, item_code, qty, unit_price, line_total, uom, conversion_factor, uom_qty, base_qty) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)"
          : "INSERT INTO pr_lines (id, pr_id, item_id, item_code, qty, unit_price, line_total) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        insertParams: [
          deterministicUuid(`pr-line:${id}:${line.itemCode}`),
          id,
          itemIds.get(line.itemCode),
          line.itemCode,
          baseQty,
          line.unitPrice,
          lineTotal,
          ...(boxColumns
            ? [
                line.uom ?? null,
                line.conversionFactor ?? null,
                line.uomQty ?? null,
                line.baseQty ?? null,
              ]
            : []),
        ],
        updateSql: boxColumns
          ? "UPDATE pr_lines SET qty = $1, unit_price = $2, line_total = $3, uom = $4, conversion_factor = $5, uom_qty = $6, base_qty = $7 WHERE id = $8"
          : "UPDATE pr_lines SET qty = $1, unit_price = $2, line_total = $3 WHERE id = $4",
        updateParams: [
          baseQty,
          line.unitPrice,
          lineTotal,
          ...(boxColumns
            ? [
                line.uom ?? null,
                line.conversionFactor ?? null,
                line.uomQty ?? null,
                line.baseQty ?? null,
              ]
            : []),
        ],
      });
      prLineIds.set(`${id}:${line.itemCode}`, lineId);
    }
  }
  const poIds = new Map(); // `${tenantId}:${code}` -> actual id
  const poLineIds = new Map(); // `${poId}:${itemCode}` -> actual id
  for (const po of planned.pos) {
    const supplier = supplierIds.get(`${po.tenantId}:${po.supplierCode}`);
    const prId = prIds.get(`${po.tenantId}:${po.prCode}`);
    const id = await upsertRow(client, {
      keySql: "SELECT id FROM purchase_orders WHERE tenant_id = $1 AND code = $2",
      keyParams: [po.tenantId, po.code],
      insertSql:
        "INSERT INTO purchase_orders (id, tenant_id, pr_id, supplier_id, code, status, total_amount) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      insertParams: [
        deterministicUuid(`po:${po.tenantId}:${po.code}`),
        po.tenantId,
        prId,
        supplier,
        po.code,
        po.status,
        po.totalAmount,
      ],
      updateSql:
        "UPDATE purchase_orders SET pr_id = $1, supplier_id = $2, status = $3, total_amount = $4 WHERE id = $5",
      updateParams: [prId, supplier, po.status, po.totalAmount],
    });
    poIds.set(`${po.tenantId}:${po.code}`, id);
    for (const line of po.lines) {
      const lineId = await upsertRow(client, {
        keySql: "SELECT id FROM po_lines WHERE po_id = $1 AND item_id = $2",
        keyParams: [id, itemIds.get(line.itemCode)],
        insertSql:
          "INSERT INTO po_lines (id, po_id, pr_line_id, item_id, item_code, qty_ordered, qty_received, qty_qc_passed, qty_qc_failed, qty_cancelled, unit_price, line_total) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
        insertParams: [
          deterministicUuid(`po-line:${id}:${line.itemCode}`),
          id,
          prLineIds.get(`${prId}:${line.itemCode}`) ?? null,
          itemIds.get(line.itemCode),
          line.itemCode,
          line.ordered,
          line.received,
          line.qcPassed,
          line.qcFailed,
          line.cancelled,
          line.unitPrice,
          line.ordered * line.unitPrice,
        ],
        updateSql:
          "UPDATE po_lines SET qty_ordered = $1, qty_received = $2, qty_qc_passed = $3, qty_qc_failed = $4, qty_cancelled = $5, unit_price = $6, line_total = $7 WHERE id = $8",
        updateParams: [
          line.ordered,
          line.received,
          line.qcPassed,
          line.qcFailed,
          line.cancelled,
          line.unitPrice,
          line.ordered * line.unitPrice,
        ],
      });
      poLineIds.set(`${id}:${line.itemCode}`, lineId);
    }
  }
  for (const receipt of planned.receipts) {
    const poId = poIds.get(`${receipt.tenantId}:${receipt.poCode}`);
    const id = await upsertRow(client, {
      keySql: "SELECT id FROM receipts WHERE tenant_id = $1 AND code = $2",
      keyParams: [receipt.tenantId, receipt.code],
      insertSql:
        "INSERT INTO receipts (id, tenant_id, po_id, code, status) VALUES ($1, $2, $3, $4, $5)",
      insertParams: [
        deterministicUuid(`receipt:${receipt.tenantId}:${receipt.code}`),
        receipt.tenantId,
        poId,
        receipt.code,
        receipt.status,
      ],
      updateSql: "UPDATE receipts SET po_id = $1, status = $2 WHERE id = $3",
      updateParams: [poId, receipt.status],
    });
    for (const line of receipt.lines) {
      await upsertRow(client, {
        keySql: "SELECT id FROM receipt_lines WHERE receipt_id = $1 AND item_id = $2",
        keyParams: [id, itemIds.get(line.itemCode)],
        insertSql:
          "INSERT INTO receipt_lines (id, receipt_id, po_line_id, item_id, warehouse_id, qty_received, qty_qc_passed, qty_qc_failed, qty_disposed, qc_result, disposition, decided_by, reason) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, NULL, NULL, NULL)",
        insertParams: [
          deterministicUuid(`receipt-line:${id}:${line.itemCode}`),
          id,
          poLineIds.get(`${poId}:${line.itemCode}`),
          itemIds.get(line.itemCode),
          kho01Id,
          line.received,
          line.qcPassed,
          line.qcFailed,
          line.qcResult,
        ],
        updateSql:
          "UPDATE receipt_lines SET qty_received = $1, qty_qc_passed = $2, qty_qc_failed = $3, qc_result = $4 WHERE id = $5",
        updateParams: [line.received, line.qcPassed, line.qcFailed, line.qcResult],
      });
    }
  }
  return "seeded";
}

// ---------------------------------------------------------------------------
// M4 manufacturing seeders (GOAL-007). Each table is seeded only when it
// exists; a pre-M4 database logs a skip and keeps the earlier slices.
// ---------------------------------------------------------------------------

/**
 * Inventory half: FM-03 aggregate stock (100 in KHO-01) plus the seed
 * lots. Runs inside seedSalesInventory, so the stock table is known
 * present; stock_lots is guarded separately. Lot quantities reset to
 * the baseline (allocated / QC-hold 0) on reseed, like the M2 stock
 * fixture. FM-02's aggregate 10 fixture is never touched here.
 */
async function seedProductionInventory(client, kho01Id) {
  const planned = manufacturingPlan();
  const fm03Id = await itemId(client, T1, "FM-03");
  await upsertRow(client, {
    keySql: "SELECT id FROM stock WHERE tenant_id = $1 AND item_id = $2 AND warehouse_id = $3",
    keyParams: [planned.fm03Stock.tenantId, fm03Id, kho01Id],
    insertSql:
      "INSERT INTO stock (id, tenant_id, item_id, warehouse_id, on_hand, reserved) VALUES ($1, $2, $3, $4, $5, $6)",
    insertParams: [
      deterministicUuid(`stock:${T1}:FM-03:KHO-01`),
      planned.fm03Stock.tenantId,
      fm03Id,
      kho01Id,
      planned.fm03Stock.onHand,
      planned.fm03Stock.reserved,
    ],
    updateSql: "UPDATE stock SET on_hand = $1, reserved = $2 WHERE id = $3",
    updateParams: [planned.fm03Stock.onHand, planned.fm03Stock.reserved],
  });

  const columns = await tableColumns(client, "stock_lots");
  if (!columns) {
    console.log("  inventory: stock_lots not present (pre-M4 DB) — skipping seed lots");
    return;
  }
  const lotCodeColumn = columns.has("lot_code") ? "lot_code" : columns.has("code") ? "code" : null;
  if (!columns.has("tenant_id") || !lotCodeColumn) {
    console.log("  inventory: stock_lots lacks tenant_id/lot_code — skipping seed lots");
    return;
  }
  for (const lot of planned.stockLots) {
    const item = await itemId(client, lot.tenantId, lot.itemCode);
    await upsertAdaptive(client, "stock_lots", columns, ["tenant_id", lotCodeColumn], {
      id: deterministicUuid(`stock-lot:${lot.tenantId}:${lot.lotCode}`),
      tenant_id: lot.tenantId,
      item_id: item,
      warehouse_id: kho01Id,
      lot_code: lot.lotCode,
      code: lot.lotCode,
      // stock_lots.source_type is NOT NULL CHECK (receipt|work_order).
      source_type: "receipt",
      source_id: null,
      qty_on_hand: lot.qtyOnHand,
      on_hand: lot.qtyOnHand,
      qty_allocated: 0,
      allocated_qty: 0,
      allocated: 0,
      qty_qc_hold: 0,
      qc_hold_qty: 0,
      qc_hold: 0,
    });
  }
}

/**
 * Manufacturing half: machines MAY-01/MAY-02 and planned work order
 * WO-000001 (5x FM-01, KHO-01, pinned to seeded BOM v1) with its
 * material snapshot and no allocation. Warehouse id resolves from the
 * platform DB, item ids were resolved by seedManufacturing.
 */
async function seedProductionManufacturing(client, Client, { itemIds, bomId, bomVersionId }) {
  const planned = manufacturingPlan();

  const machineColumns = await tableColumns(client, "machines");
  if (!machineColumns) {
    console.log("  manufacturing: machines not present (pre-M4 DB) — skipping machines");
  } else if (!machineColumns.has("tenant_id") || !machineColumns.has("code")) {
    console.log("  manufacturing: machines lacks tenant_id/code — skipping machines");
  } else {
    for (const machine of planned.machines) {
      await upsertAdaptive(client, "machines", machineColumns, ["tenant_id", "code"], {
        id: deterministicUuid(`machine:${machine.tenantId}:${machine.code}`),
        tenant_id: machine.tenantId,
        code: machine.code,
        name: machine.name,
        status: machine.status,
        current_work_order_id: null,
      });
    }
  }

  const woColumns = await tableColumns(client, "work_orders");
  if (!woColumns) {
    console.log("  manufacturing: work_orders not present (pre-M4 DB) — skipping WO-000001");
    return;
  }
  if (!woColumns.has("tenant_id") || !woColumns.has("code")) {
    console.log("  manufacturing: work_orders lacks tenant_id/code — skipping WO-000001");
    return;
  }
  const platformUrl = DATABASES.find((d) => d.key === "platform")?.url;
  if (!platformUrl) throw new Error("seed platform database URL missing");
  const plat = new Client({ connectionString: platformUrl });
  await plat.connect();
  let kho01Id;
  try {
    kho01Id = await warehouseId(plat, T1, planned.workOrder.warehouseCode);
  } finally {
    await plat.end();
  }
  const wo = planned.workOrder;
  const workOrderId = await upsertAdaptive(
    client,
    "work_orders",
    woColumns,
    ["tenant_id", "code"],
    {
      id: deterministicUuid(`work-order:${wo.tenantId}:${wo.code}`),
      tenant_id: wo.tenantId,
      code: wo.code,
      item_id: itemIds.get(wo.itemCode),
      warehouse_id: kho01Id,
      bom_id: bomId,
      bom_version_id: bomVersionId,
      bom_version: wo.bomVersion,
      qty_planned: wo.qtyPlanned,
      qty_produced: wo.qtyProduced,
      qty_cancelled: wo.qtyCancelled,
      status: wo.status,
      machine_id: null,
      scheduled_start: null,
      scheduled_end: null,
    },
  );

  // Keep the service's code counter in step with the seeded
  // WO-000001, so the first service-allocated work order code does
  // not collide with it on UNIQUE (tenant_id, code). GREATEST keeps
  // re-seeding a live DB from rewinding the counter.
  const counterColumns = await tableColumns(client, "counters");
  if (
    counterColumns?.has("tenant_id") &&
    counterColumns.has("name") &&
    counterColumns.has("value")
  ) {
    await client.query(
      `INSERT INTO counters (tenant_id, name, value) VALUES ($1, 'work_order', 1)
       ON CONFLICT (tenant_id, name) DO UPDATE SET value = GREATEST(counters.value, 1)`,
      [wo.tenantId],
    );
  }

  // Material snapshot rows (table name per the M4 migration; first
  // existing candidate wins, absent table = skip with a log line).
  let materialTable = null;
  let materialColumns = null;
  for (const candidate of [
    "work_order_materials",
    "work_order_material",
    "wo_materials",
    "work_order_lines",
  ]) {
    materialColumns = await tableColumns(client, candidate);
    if (materialColumns) {
      materialTable = candidate;
      break;
    }
  }
  if (!materialTable) {
    console.log("  manufacturing: no work-order materials table (pre-M4 DB) — skipping snapshot");
    return;
  }
  const componentColumn = materialColumns.has("component_item_id")
    ? "component_item_id"
    : materialColumns.has("item_id")
      ? "item_id"
      : null;
  if (!materialColumns.has("work_order_id") || !componentColumn) {
    console.log(
      `  manufacturing: ${materialTable} lacks work_order_id/component — skipping snapshot`,
    );
    return;
  }
  for (const material of wo.materials) {
    const componentId = itemIds.get(material.componentItemCode);
    await upsertAdaptive(
      client,
      materialTable,
      materialColumns,
      ["work_order_id", componentColumn],
      {
        id: deterministicUuid(`work-order-material:${workOrderId}:${material.componentItemCode}`),
        tenant_id: wo.tenantId,
        work_order_id: workOrderId,
        component_item_id: componentId,
        item_id: componentId,
        qty_per_unit: material.qtyPerUnit,
        qty_required: material.qtyRequired,
        uom: material.uom,
      },
    );
  }
}

// ---------------------------------------------------------------------------
// M5 delivery/payment seeders (GOAL-009). Each table is seeded only
// when it exists; a pre-M5 database logs a skip and keeps the earlier
// slices. All upserts are lookup-first (by code / idempotency key), so
// re-running never duplicates rows and never rewrites ids.
// ---------------------------------------------------------------------------

/** Advance a per-tenant code counter without ever rewinding it. */
async function advanceCounter(client, tenantId, name, atLeast) {
  const counterColumns = await tableColumns(client, "counters");
  if (
    counterColumns?.has("tenant_id") &&
    counterColumns.has("name") &&
    counterColumns.has("value")
  ) {
    await client.query(
      `INSERT INTO counters (tenant_id, name, value) VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, name) DO UPDATE SET value = GREATEST(counters.value, $3)`,
      [tenantId, name, atLeast],
    );
  }
}

/**
 * Orders half: delivered shipment GH-000001 (+ its qty-8 line, no
 * serials) and quarantine return RT-000001 for DH-002. The order line
 * and warehouse ids are resolved from the rows actually in the DB.
 */
async function seedDeliveryOrders(client, Client) {
  const planned = deliveryPlan();
  const shipmentColumns = await tableColumns(client, "shipments");
  if (!shipmentColumns) {
    console.log("  orders: shipments not present (pre-M5 DB) — skipping delivery slice");
    return;
  }
  if (!shipmentColumns.has("tenant_id") || !shipmentColumns.has("code")) {
    console.log("  orders: shipments lacks tenant_id/code — skipping delivery slice");
    return;
  }
  const orderRes = await client.query(
    "SELECT o.id AS order_id, l.id AS line_id, l.item_id AS item_id " +
      "FROM sales_orders o JOIN order_lines l ON l.order_id = o.id " +
      "WHERE o.tenant_id = $1 AND o.code = $2 ORDER BY l.id LIMIT 1",
    [planned.tenantId, planned.shipment.orderCode],
  );
  if (orderRes.rows.length === 0) {
    console.log(
      `  orders: seeded order ${planned.shipment.orderCode} not present — skipping delivery slice`,
    );
    return;
  }
  const { order_id: orderId, line_id: orderLineId, item_id: itemId } = orderRes.rows[0];

  const platformUrl = DATABASES.find((d) => d.key === "platform")?.url;
  if (!platformUrl) throw new Error("seed platform database URL missing");
  const plat = new Client({ connectionString: platformUrl });
  await plat.connect();
  let kho01Id;
  try {
    kho01Id = await warehouseId(plat, planned.tenantId, planned.orderReturn.warehouseCode);
  } finally {
    await plat.end();
  }

  const shipment = planned.shipment;
  const shipmentId = await upsertAdaptive(
    client,
    "shipments",
    shipmentColumns,
    ["tenant_id", "code"],
    {
      id: deterministicUuid(`shipment:${planned.tenantId}:${shipment.code}`),
      tenant_id: planned.tenantId,
      order_id: orderId,
      code: shipment.code,
      status: shipment.status,
      carrier: null,
      tracking_code: null,
      attempts: shipment.attempts,
      pod_receiver_name: shipment.podReceiverName,
      pod_delivered_at: shipment.podDeliveredAt,
      pod_evidence_ref: shipment.podEvidenceRef,
      failure_reason: null,
    },
  );
  // Keep the service's code counter in step with GH-000001 (GREATEST
  // keeps re-seeding a live DB from rewinding it).
  await advanceCounter(client, planned.tenantId, "shipment", 1);

  let shipmentLineId = null;
  const lineColumns = await tableColumns(client, "shipment_lines");
  if (!lineColumns) {
    console.log("  orders: shipment_lines not present (pre-M5 DB) — skipping shipment line");
  } else {
    const lineIdColumn = lineColumns.has("order_line_id")
      ? "order_line_id"
      : lineColumns.has("line_id")
        ? "line_id"
        : null;
    if (!lineColumns.has("shipment_id") || !lineIdColumn) {
      console.log("  orders: shipment_lines lacks shipment_id/order_line_id — skipping line");
    } else {
      shipmentLineId = await upsertAdaptive(
        client,
        "shipment_lines",
        lineColumns,
        ["shipment_id", lineIdColumn],
        {
          id: deterministicUuid(`shipment-line:${shipmentId}:${orderLineId}`),
          tenant_id: planned.tenantId,
          shipment_id: shipmentId,
          order_line_id: orderLineId,
          line_id: orderLineId,
          item_id: itemId,
          position: 0,
          qty: shipment.qty,
          reservation_id: null,
          warehouse_id: kho01Id,
        },
      );
    }
  }

  const ret = planned.orderReturn;
  const returnColumns = await tableColumns(client, "order_returns");
  if (!returnColumns) {
    console.log("  orders: order_returns not present (pre-M5 DB) — skipping RT-000001");
    return;
  }
  const returnKey =
    returnColumns.has("tenant_id") && returnColumns.has("code")
      ? ["tenant_id", "code"]
      : returnColumns.has("tenant_id") && returnColumns.has("serial")
        ? ["tenant_id", "serial"]
        : null;
  if (!returnKey) {
    console.log("  orders: order_returns lacks tenant_id/code|serial — skipping RT-000001");
    return;
  }
  await upsertAdaptive(client, "order_returns", returnColumns, returnKey, {
    id: deterministicUuid(`order-return:${planned.tenantId}:${ret.code}`),
    tenant_id: planned.tenantId,
    order_id: orderId,
    shipment_id: shipmentId,
    shipment_line_id: shipmentLineId,
    order_line_id: orderLineId,
    line_id: orderLineId,
    item_id: itemId,
    warehouse_id: kho01Id,
    code: ret.code,
    serial: ret.serial,
    reason: ret.reason,
    status: ret.status,
    qc_outcome: null,
    disposition: null,
  });
  await advanceCounter(client, planned.tenantId, "order_return", 1);
}

/**
 * Inventory half: FM-01/KHO-01 quarantine level 1 (the RT-000001 unit)
 * when stock.quarantine exists, plus its quarantine record so a later
 * QC release/dispose by serial finds the unit. on_hand/reserved are
 * never touched here — quarantined units are not usable stock.
 */
async function seedDeliveryInventory(client, kho01Id) {
  const planned = deliveryPlan();
  const ret = planned.orderReturn;
  const stockColumns = await tableColumns(client, "stock");
  if (!stockColumns?.has("quarantine")) {
    console.log("  inventory: stock.quarantine not present (pre-M5 DB) — skipping quarantine");
    return;
  }
  const fm01Id = await itemId(client, planned.tenantId, ret.itemCode);
  await client.query(
    "UPDATE stock SET quarantine = $1 WHERE tenant_id = $2 AND item_id = $3 AND warehouse_id = $4",
    [ret.quarantineQty, planned.tenantId, fm01Id, kho01Id],
  );

  const recordColumns = await tableColumns(client, "quarantine_records");
  if (!recordColumns) {
    console.log("  inventory: quarantine_records not present (pre-M5 DB) — skipping record");
    return;
  }
  if (!recordColumns.has("tenant_id") || !recordColumns.has("serial")) {
    console.log("  inventory: quarantine_records lacks tenant_id/serial — skipping record");
    return;
  }
  await upsertAdaptive(client, "quarantine_records", recordColumns, ["tenant_id", "serial"], {
    id: deterministicUuid(`quarantine-record:${planned.tenantId}:${ret.serial}`),
    tenant_id: planned.tenantId,
    serial: ret.serial,
    item_id: fm01Id,
    warehouse_id: kho01Id,
    qty: ret.quarantineQty,
    status: "quarantine",
    disposition: null,
    idempotency_key: `seed-return-${ret.code.toLowerCase()}`,
    release_key: null,
    dispose_key: null,
  });
}

/**
 * Finance half: DH-001 deposit collection (paid) + its signed ledger
 * entry + a pending refund. Guarded on the M5 finance tables; the
 * order id resolves from the orders DB (deterministic id as fallback
 * when the orders DB is unreachable in a finance-only run).
 */
async function seedFinance(client, Client) {
  const planned = deliveryPlan();
  const collectionColumns = await tableColumns(client, "collections");
  const ledgerColumns = await tableColumns(client, "money_ledger_entries");
  const refundColumns = await tableColumns(client, "refund_requests");
  if (!collectionColumns && !ledgerColumns && !refundColumns) {
    console.log("  finance: M5 money tables not present (pre-M5 DB) — skipping money slice");
    return "skipped";
  }

  let orderId = deterministicUuid(`order:${planned.tenantId}:${planned.collection.orderCode}`);
  const ordersUrl = DATABASES.find((d) => d.key === "orders")?.url;
  if (ordersUrl) {
    const ord = new Client({ connectionString: ordersUrl });
    try {
      await ord.connect();
      const res = await ord.query(
        "SELECT id FROM sales_orders WHERE tenant_id = $1 AND code = $2",
        [planned.tenantId, planned.collection.orderCode],
      );
      if (res.rows.length > 0) orderId = res.rows[0].id;
    } catch {
      // Orders DB unreachable (finance-only run): the deterministic
      // seeded order id is the fallback, like the inventory slice.
    } finally {
      await ord.end().catch(() => {});
    }
  }

  let collectionId = null;
  if (!collectionColumns) {
    console.log("  finance: collections not present (pre-M5 DB) — skipping deposit collection");
  } else if (!collectionColumns.has("tenant_id") || !collectionColumns.has("idempotency_key")) {
    console.log("  finance: collections lacks tenant_id/idempotency_key — skipping deposit");
  } else {
    const c = planned.collection;
    collectionId = await upsertAdaptive(
      client,
      "collections",
      collectionColumns,
      ["tenant_id", "idempotency_key"],
      {
        id: deterministicUuid(`collection:${planned.tenantId}:${c.idempotencyKey}`),
        tenant_id: planned.tenantId,
        order_id: orderId,
        amount: c.amount,
        currency: c.currency,
        kind: c.kind,
        status: c.status,
        provider_reference: c.providerReference,
        provider_charge_id: null,
        idempotency_key: c.idempotencyKey,
        request_fingerprint: JSON.stringify({
          orderId,
          amount: c.amount,
          currency: c.currency,
          kind: c.kind,
        }),
        order_total_snapshot: c.orderTotalSnapshot,
        reconciled: false,
      },
    );
  }

  let ledgerEntryId = null;
  if (!ledgerColumns) {
    console.log("  finance: money_ledger_entries not present (pre-M5 DB) — skipping ledger");
  } else if (!ledgerColumns.has("tenant_id") || !ledgerColumns.has("idempotency_key")) {
    console.log("  finance: money_ledger_entries lacks tenant_id/idempotency_key — skipping");
  } else {
    const e = planned.ledgerEntry;
    ledgerEntryId = await upsertAdaptive(
      client,
      "money_ledger_entries",
      ledgerColumns,
      ["tenant_id", "idempotency_key"],
      {
        id: deterministicUuid(`money-ledger:${planned.tenantId}:${e.idempotencyKey}`),
        tenant_id: planned.tenantId,
        order_id: orderId,
        kind: e.kind,
        amount: e.amount,
        currency: e.currency,
        reference: e.reference,
        collection_id: collectionId,
        refund_id: null,
        payment_id: null,
        order_total_snapshot: e.orderTotalSnapshot,
        idempotency_key: e.idempotencyKey,
      },
    );
  }

  // Cross-link collection -> ledger entry once both rows exist.
  if (collectionId && ledgerEntryId && collectionColumns?.has("ledger_entry_id")) {
    await client.query("UPDATE collections SET ledger_entry_id = $1 WHERE id = $2", [
      ledgerEntryId,
      collectionId,
    ]);
  }

  if (!refundColumns) {
    console.log("  finance: refund_requests not present (pre-M5 DB) — skipping pending refund");
  } else if (!refundColumns.has("tenant_id") || !refundColumns.has("idempotency_key")) {
    console.log("  finance: refund_requests lacks tenant_id/idempotency_key — skipping refund");
  } else {
    const r = planned.refund;
    await upsertAdaptive(
      client,
      "refund_requests",
      refundColumns,
      ["tenant_id", "idempotency_key"],
      {
        id: deterministicUuid(`refund:${planned.tenantId}:${r.idempotencyKey}`),
        tenant_id: planned.tenantId,
        order_id: orderId,
        amount: r.amount,
        currency: r.currency,
        reason: r.reason,
        status: r.status,
        idempotency_key: r.idempotencyKey,
        request_fingerprint: JSON.stringify({ orderId, amount: r.amount, reason: r.reason }),
        ledger_entry_id: null,
        approved_by: null,
        approved_at: null,
        rejection_reason: null,
      },
    );
  }
  return "seeded";
}

// ---------------------------------------------------------------------------
// M6 telemetry seeders (GOAL-010). Same guard pattern as M4/M5: each
// table is seeded only when it exists (information_schema), so seeding
// a pre-M6 telemetry database (outbox only) skips this slice instead
// of failing. Rows are insert-if-missing by their unique key, so
// running the seed twice yields exactly one device/rule/state/ticket
// and five readings, and a live stack is never regressed.
// ---------------------------------------------------------------------------

/** First existing table from `candidates`, with column names + types. */
async function tableInfo(client, candidates) {
  for (const table of candidates) {
    const res = await client.query(
      "SELECT c.column_name, c.data_type FROM information_schema.columns c " +
        "JOIN information_schema.tables t ON t.table_schema = c.table_schema " +
        "AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE' " +
        "WHERE c.table_schema = 'public' AND c.table_name = $1",
      [table],
    );
    if (res.rows.length > 0) {
      return {
        table,
        columns: new Set(res.rows.map((r) => r.column_name)),
        types: new Map(res.rows.map((r) => [r.column_name, r.data_type])),
      };
    }
  }
  return null;
}

/** First candidate column that exists on the table, or null. */
function pickColumn(info, candidates) {
  return candidates.find((col) => info.columns.has(col)) ?? null;
}

/**
 * Lookup-first insert: return the existing row for `keyColumns`
 * untouched, otherwise insert `values` (only columns that exist) and
 * return the new row. Unlike upsertAdaptive this never updates, so
 * live telemetry state/tickets survive a reseed.
 */
async function insertIfMissing(client, info, keyColumns, values) {
  const entries = Object.entries(values).filter(([col]) => info.columns.has(col));
  const where = keyColumns.map((col, i) => `${col} = $${i + 1}`).join(" AND ");
  const keyParams = keyColumns.map((col) => values[col]);
  const found = await client.query(`SELECT * FROM ${info.table} WHERE ${where}`, keyParams);
  if (found.rows.length > 0) return found.rows[0];
  const cols = entries.map(([col]) => col);
  const placeholders = entries.map((_, i) => `$${i + 1}`).join(", ");
  await client.query(
    `INSERT INTO ${info.table} (${cols.join(", ")}) VALUES (${placeholders})`,
    entries.map(([, v]) => v),
  );
  const again = await client.query(`SELECT * FROM ${info.table} WHERE ${where}`, keyParams);
  return again.rows[0] ?? null;
}

/**
 * The device-reference column/value for a telemetry table: a uuid
 * device_id is an FK to the device row, a text one carries the
 * device id itself (the M6 contract shape).
 */
function deviceRef(info, planned, deviceRowId) {
  const column = pickColumn(info, ["device_id", "device_code"]);
  if (!column) return null;
  const value =
    column === "device_id" && info.types.get(column) === "uuid"
      ? deviceRowId
      : planned.device.deviceId;
  return { column, value };
}

async function seedTelemetry(client) {
  const planned = telemetryPlan();
  const devices = await tableInfo(client, ["devices", "telemetry_devices", "device_registry"]);
  const rules = await tableInfo(client, [
    "threshold_rules",
    "alert_rules",
    "telemetry_threshold_rules",
  ]);
  const readings = await tableInfo(client, ["readings", "telemetry_readings", "device_readings"]);
  const state = await tableInfo(client, ["device_state", "device_states", "current_device_state"]);
  const tickets = await tableInfo(client, ["tickets", "maintenance_tickets"]);
  if (!devices && !rules && !readings && !state && !tickets) {
    console.log("  telemetry: M6 tables not present (pre-M6 DB) — skipping telemetry slice");
    return "skipped";
  }

  let deviceRowId = deterministicUuid(
    `telemetry-device:${planned.tenantId}:${planned.device.deviceId}`,
  );
  const deviceColumn = devices ? pickColumn(devices, ["device_id", "device_code", "code"]) : null;
  if (!devices || !devices.columns.has("tenant_id") || !deviceColumn) {
    console.log("  telemetry: devices table/columns not present — skipping device sim-may-01");
  } else {
    const row = await insertIfMissing(client, devices, ["tenant_id", deviceColumn], {
      id: deviceRowId,
      tenant_id: planned.tenantId,
      device_id: planned.device.deviceId,
      device_code: planned.device.deviceId,
      code: planned.device.deviceId,
      machine_code: planned.device.machineCode,
      machine_id: planned.device.machineCode,
      name: planned.device.name,
      display_name: planned.device.name,
      created_at: planned.device.createdAt,
      updated_at: planned.device.createdAt,
    });
    if (row?.id) deviceRowId = row.id;
  }

  let ruleRowId = deterministicUuid(
    `threshold-rule:${planned.tenantId}:${planned.rule.code}:v${planned.rule.version}`,
  );
  if (!rules || !rules.columns.has("tenant_id") || !rules.columns.has("code")) {
    console.log("  telemetry: threshold rules table/columns not present — skipping TEMP-HIGH");
  } else {
    const versionColumn = pickColumn(rules, ["version", "rule_version"]);
    const keyColumns = versionColumn ? ["tenant_id", "code", versionColumn] : ["tenant_id", "code"];
    const row = await insertIfMissing(client, rules, keyColumns, {
      id: ruleRowId,
      tenant_id: planned.tenantId,
      code: planned.rule.code,
      name: planned.rule.name,
      metric: planned.rule.metric,
      metric_name: planned.rule.metric,
      operator: planned.rule.operator,
      comparison_operator: planned.rule.operator,
      comparison: planned.rule.operator,
      threshold: planned.rule.threshold,
      threshold_value: planned.rule.threshold,
      value: planned.rule.threshold,
      limit_value: planned.rule.threshold,
      version: planned.rule.version,
      rule_version: planned.rule.version,
      effective_from: planned.rule.effectiveFrom,
      effective_at: planned.rule.effectiveFrom,
      valid_from: planned.rule.effectiveFrom,
      created_at: planned.rule.effectiveFrom,
      updated_at: planned.rule.effectiveFrom,
    });
    if (row?.id) ruleRowId = row.id;
  }

  const readingValues = (reading) => ({
    tenant_id: planned.tenantId,
    device_code: planned.device.deviceId,
    machine_code: planned.device.machineCode,
    seq: reading.seq,
    sequence: reading.seq,
    sequence_number: reading.seq,
    status: reading.status,
    state: reading.status,
    temperature: reading.temperature,
    temperature_c: reading.temperature,
    value: reading.temperature,
    counter: reading.counter,
    production_counter: reading.counter,
    counter_value: reading.counter,
    measured_at: reading.measuredAt,
    measured_time: reading.measuredAt,
    received_at: reading.receivedAt,
    received_time: reading.receivedAt,
    ingested_at: reading.receivedAt,
    topic: `factorymesh/${planned.tenantId}/devices/${planned.device.deviceId}/telemetry`,
    payload: JSON.stringify({
      deviceId: planned.device.deviceId,
      tenantId: planned.tenantId,
      machineCode: planned.device.machineCode,
      seq: reading.seq,
      measuredAt: reading.measuredAt,
      status: reading.status,
      temperature: reading.temperature,
      counter: reading.counter,
    }),
    created_at: reading.receivedAt,
    updated_at: reading.receivedAt,
  });

  const readingsRef = readings ? deviceRef(readings, planned, deviceRowId) : null;
  const seqColumn = readings ? pickColumn(readings, ["seq", "sequence", "sequence_number"]) : null;
  if (!readings || !readings.columns.has("tenant_id") || !readingsRef || !seqColumn) {
    console.log("  telemetry: readings table/columns not present — skipping seed readings");
  } else {
    for (const reading of planned.readings) {
      await insertIfMissing(client, readings, ["tenant_id", readingsRef.column, seqColumn], {
        id: deterministicUuid(
          `telemetry-reading:${planned.tenantId}:${planned.device.deviceId}:${reading.seq}`,
        ),
        ...readingValues(reading),
        [readingsRef.column]: readingsRef.value,
      });
    }
  }

  const stateRef = state ? deviceRef(state, planned, deviceRowId) : null;
  if (!state || !state.columns.has("tenant_id") || !stateRef) {
    console.log("  telemetry: device_state table/columns not present — skipping device state");
  } else {
    await insertIfMissing(client, state, ["tenant_id", stateRef.column], {
      id: deterministicUuid(`device-state:${planned.tenantId}:${planned.device.deviceId}`),
      ...readingValues(planned.deviceState),
      [stateRef.column]: stateRef.value,
      last_seen_at: planned.deviceState.receivedAt,
      last_received_at: planned.deviceState.receivedAt,
      duplicates: planned.duplicates,
      duplicate_count: planned.duplicates,
      duplicates_count: planned.duplicates,
      quarantined: 0,
      quarantine_count: 0,
    });
  }

  const ticketRef = tickets ? deviceRef(tickets, planned, deviceRowId) : null;
  if (!tickets || !tickets.columns.has("tenant_id") || !tickets.columns.has("code")) {
    console.log("  telemetry: tickets table/columns not present — skipping BT-000001");
  } else {
    const t = planned.ticket;
    await insertIfMissing(client, tickets, ["tenant_id", "code"], {
      id: deterministicUuid(`maintenance-ticket:${planned.tenantId}:${t.code}`),
      tenant_id: planned.tenantId,
      code: t.code,
      ...(ticketRef ? { [ticketRef.column]: ticketRef.value } : {}),
      device_code: t.deviceId,
      machine_code: t.machineCode,
      rule_code: t.ruleCode,
      rule_id: ruleRowId,
      threshold_rule_id: ruleRowId,
      rule_version: t.ruleVersion,
      version: t.ruleVersion,
      metric: t.metric,
      metric_name: t.metric,
      operator: t.operator,
      comparison_operator: t.operator,
      threshold: t.threshold,
      threshold_value: t.threshold,
      status: t.status,
      title: t.title,
      name: t.title,
      description: t.title,
      reason: t.title,
      first_breach_at: t.firstBreachAt,
      first_breached_at: t.firstBreachAt,
      breach_started_at: t.firstBreachAt,
      last_breach_at: t.lastBreachAt,
      last_breached_at: t.lastBreachAt,
      breach_count: t.breachCount,
      breaches: t.breachCount,
      max_value: t.maxValue,
      peak_value: t.maxValue,
      max_temperature: t.maxValue,
      breach_value: t.maxValue,
      resolved_at: null,
      resolved_by: null,
      resolution_note: null,
      closed_at: null,
      closed_by: null,
      close_note: null,
      created_at: t.firstBreachAt,
      updated_at: t.lastBreachAt,
    });
  }

  // Ticket code counter past BT-000001 + duplicates at 0 (GREATEST
  // upsert: a live counter is never rewound by a reseed).
  for (const counter of planned.counters) {
    await advanceCounter(client, planned.tenantId, counter.name, counter.atLeast);
  }
  // If ingestion stats live in their own table, seed the tenant row
  // (insert-if-missing: never zero a live duplicates count).
  const stats = await tableInfo(client, ["telemetry_stats", "ingestion_stats", "device_stats"]);
  if (stats?.columns.has("tenant_id") && stats.columns.has("duplicates")) {
    await insertIfMissing(client, stats, ["tenant_id"], {
      id: deterministicUuid(`telemetry-stats:${planned.tenantId}`),
      tenant_id: planned.tenantId,
      duplicates: planned.duplicates,
      duplicate_count: planned.duplicates,
      quarantined: 0,
      quarantine_count: 0,
      created_at: planned.device.createdAt,
      updated_at: planned.device.createdAt,
    });
  }
  return "seeded";
}

// ---------------------------------------------------------------------------
// M7 recall/warranty seeders (GOAL-011). Insert-if-missing only (see
// the RECALL plan note): a live case/serial/warranty is never
// regressed by a reseed. Each half is guarded on its M7
// tables/columns, so a pre-M7 database skips with a log line.
// ---------------------------------------------------------------------------

/**
 * Inventory half: the faulty LOT-SEED-TH stock lot (FM-02, KHO-01,
 * fully consumed so qty_on_hand 0 and nothing left to quarantine;
 * faulty_at/faulty_reason/recall_id mark the declaration). Guarded
 * on stock_lots.faulty_at, the M7 inventory migration marker, so
 * pre-M7 seeds keep exactly the three M4 seed lots. The aggregate
 * FM-02 stock fixture (10 on hand, contention) is never touched.
 */
async function seedRecallInventory(client, kho01Id) {
  const planned = recallPlan();
  const lots = await tableInfo(client, ["stock_lots"]);
  if (!lots?.columns.has("faulty_at")) {
    console.log("  inventory: stock_lots.faulty_at not present (pre-M7 DB) — skipping LOT-SEED-TH");
    return "skipped";
  }
  const lotCodeColumn = pickColumn(lots, ["lot_code", "code"]);
  if (!lots.columns.has("tenant_id") || !lotCodeColumn) {
    console.log("  inventory: stock_lots lacks tenant_id/lot_code — skipping LOT-SEED-TH");
    return "skipped";
  }
  const fm02Id = await itemId(client, planned.tenantId, planned.lot.itemCode);
  await insertIfMissing(client, lots, ["tenant_id", lotCodeColumn], {
    id: deterministicUuid(`stock-lot:${planned.tenantId}:${planned.lot.code}`),
    tenant_id: planned.tenantId,
    item_id: fm02Id,
    warehouse_id: kho01Id,
    lot_code: planned.lot.code,
    code: planned.lot.code,
    source_type: "receipt",
    source_id: null,
    qty_on_hand: planned.lot.qtyOnHand,
    on_hand: planned.lot.qtyOnHand,
    qty_allocated: 0,
    allocated_qty: 0,
    qty_qc_hold: 0,
    qc_hold_qty: 0,
    faulty_at: planned.recall.declaredAt,
    faulty_reason: planned.recall.reason,
    recall_id: deterministicUuid(`recall-case:${planned.tenantId}:${planned.recall.code}`),
    faulty_quarantined_qty: planned.lot.faultyQuarantinedQty,
    created_at: planned.producedAt,
    updated_at: planned.recall.declaredAt,
  });
  return "seeded";
}

/**
 * Manufacturing half: completed WO-000002 + SEED-TH-001..003 serials
 * (+ consumed-lot rows), open recall TH-000001 with its three
 * affected-serial snapshots, and the SEED-TH-002 warranty. The
 * order/shipment/customer snapshot resolves from the orders DB
 * (DH-002/GH-000001/KH-02) with deterministic-id fallbacks, and the
 * lot id from the inventory DB, so a manufacturing-only run still
 * seeds a coherent case.
 */
async function seedRecallManufacturing(client, Client, { itemIds, bomId, bomVersionId }) {
  const planned = recallPlan();
  const cases = await tableInfo(client, ["recall_cases"]);
  const warranty = await tableInfo(client, ["warranty_records"]);
  if (!cases || !warranty) {
    console.log(
      "  manufacturing: recall_cases/warranty_records not present (pre-M7 DB) — skipping recall slice",
    );
    return "skipped";
  }
  const workOrders = await tableInfo(client, ["work_orders"]);
  const serialsTable = await tableInfo(client, ["serials"]);
  if (!workOrders || !serialsTable) {
    console.log("  manufacturing: work_orders/serials not present — skipping recall slice");
    return "skipped";
  }

  const platformUrl = DATABASES.find((d) => d.key === "platform")?.url;
  if (!platformUrl) throw new Error("seed platform database URL missing");
  const plat = new Client({ connectionString: platformUrl });
  await plat.connect();
  let kho01Id;
  try {
    kho01Id = await warehouseId(plat, planned.tenantId, planned.workOrder.warehouseCode);
  } finally {
    await plat.end();
  }

  // Snapshot ids: actual seeded rows when reachable, else the
  // deterministic ids the M2/M5 seeders insert.
  let orderId = deterministicUuid(`order:${planned.tenantId}:${planned.recall.orderCode}`);
  let shipmentId = deterministicUuid(`shipment:${planned.tenantId}:${planned.recall.shipmentCode}`);
  let customerId = deterministicUuid(`partner:${planned.tenantId}:${planned.recall.customerCode}`);
  let customerName = planned.recall.customerName;
  const ordersUrl = DATABASES.find((d) => d.key === "orders")?.url;
  if (ordersUrl) {
    const ord = new Client({ connectionString: ordersUrl });
    try {
      await ord.connect();
      const orderRes = await ord.query(
        "SELECT o.id AS order_id, o.partner_id AS partner_id, p.name AS partner_name " +
          "FROM sales_orders o LEFT JOIN partners p ON p.id = o.partner_id " +
          "WHERE o.tenant_id = $1 AND o.code = $2",
        [planned.tenantId, planned.recall.orderCode],
      );
      if (orderRes.rows.length > 0) {
        orderId = orderRes.rows[0].order_id;
        if (orderRes.rows[0].partner_id) customerId = orderRes.rows[0].partner_id;
        if (orderRes.rows[0].partner_name) customerName = orderRes.rows[0].partner_name;
      }
      const shipmentRes = await ord.query(
        "SELECT id FROM shipments WHERE tenant_id = $1 AND code = $2",
        [planned.tenantId, planned.recall.shipmentCode],
      );
      if (shipmentRes.rows.length > 0) shipmentId = shipmentRes.rows[0].id;
    } catch {
      // Orders DB unreachable / pre-M5: deterministic fallbacks stand.
    } finally {
      await ord.end().catch(() => {});
    }
  }
  let lotId = deterministicUuid(`stock-lot:${planned.tenantId}:${planned.lot.code}`);
  const inventoryUrl = DATABASES.find((d) => d.key === "inventory")?.url;
  if (inventoryUrl) {
    const inv = new Client({ connectionString: inventoryUrl });
    try {
      await inv.connect();
      const lotRes = await inv.query(
        "SELECT id FROM stock_lots WHERE tenant_id = $1 AND lot_code = $2",
        [planned.tenantId, planned.lot.code],
      );
      if (lotRes.rows.length > 0) lotId = lotRes.rows[0].id;
    } catch {
      // Inventory DB unreachable / pre-M4 lots: deterministic id stands.
    } finally {
      await inv.end().catch(() => {});
    }
  }

  const wo = planned.workOrder;
  const workOrderRow = await insertIfMissing(client, workOrders, ["tenant_id", "code"], {
    id: deterministicUuid(`work-order:${planned.tenantId}:${wo.code}`),
    tenant_id: planned.tenantId,
    code: wo.code,
    item_id: itemIds.get(wo.itemCode),
    warehouse_id: kho01Id,
    bom_id: bomId,
    bom_version_id: bomVersionId,
    bom_version: wo.bomVersion,
    qty_planned: wo.qtyPlanned,
    qty_produced: wo.qtyProduced,
    qty_cancelled: wo.qtyCancelled,
    status: wo.status,
    machine_id: null,
    scheduled_start: null,
    scheduled_end: null,
    created_at: planned.producedAt,
    updated_at: planned.producedAt,
  });
  const workOrderId =
    workOrderRow?.id ?? deterministicUuid(`work-order:${planned.tenantId}:${wo.code}`);

  const consumedLots = await tableInfo(client, ["serial_consumed_lots"]);
  const serialIds = new Map();
  for (const serial of planned.serials) {
    const row = await insertIfMissing(client, serialsTable, ["tenant_id", "serial"], {
      id: deterministicUuid(`serial:${planned.tenantId}:${serial}`),
      tenant_id: planned.tenantId,
      serial,
      work_order_id: workOrderId,
      produce_event_id: null,
      item_id: itemIds.get(wo.itemCode),
      warehouse_id: kho01Id,
      produced_at: planned.producedAt,
      created_at: planned.producedAt,
    });
    const serialId = row?.id ?? deterministicUuid(`serial:${planned.tenantId}:${serial}`);
    serialIds.set(serial, serialId);
    if (consumedLots) {
      await insertIfMissing(client, consumedLots, ["tenant_id", "serial_id", "lot_id"], {
        id: deterministicUuid(`serial-consumed-lot:${serial}:${planned.lot.code}`),
        tenant_id: planned.tenantId,
        serial_id: serialId,
        allocation_id: null,
        item_id: itemIds.get(planned.lot.itemCode),
        lot_id: lotId,
        lot_code: planned.lot.code,
        qty: 1,
        created_at: planned.producedAt,
      });
    }
  }

  const recall = planned.recall;
  const caseRow = await insertIfMissing(client, cases, ["tenant_id", "code"], {
    id: deterministicUuid(`recall-case:${planned.tenantId}:${recall.code}`),
    tenant_id: planned.tenantId,
    code: recall.code,
    lot_id: lotId,
    lot_code: planned.lot.code,
    item_id: itemIds.get(planned.lot.itemCode),
    reason: recall.reason,
    status: recall.status,
    declared_by: USERS.ownerT1,
    declared_at: recall.declaredAt,
    quarantined_lot_qty: recall.quarantinedLotQty,
    idempotency_key: `seed-recall-${recall.code.toLowerCase()}`,
    created_at: recall.declaredAt,
    updated_at: recall.declaredAt,
  });
  const recallId =
    caseRow?.id ?? deterministicUuid(`recall-case:${planned.tenantId}:${recall.code}`);

  const recallSerials = await tableInfo(client, ["recall_serials"]);
  if (!recallSerials) {
    console.log("  manufacturing: recall_serials not present — skipping TH-000001 serials");
  } else {
    for (const [position, serial] of planned.serials.entries()) {
      await insertIfMissing(client, recallSerials, ["recall_id", "serial"], {
        id: deterministicUuid(`recall-serial:${recall.code}:${serial}`),
        tenant_id: planned.tenantId,
        recall_id: recallId,
        serial_id: serialIds.get(serial),
        serial,
        item_id: itemIds.get(wo.itemCode),
        work_order_id: workOrderId,
        work_order_code: wo.code,
        order_id: orderId,
        order_code: recall.orderCode,
        customer_id: customerId,
        customer_name: customerName,
        shipment_id: shipmentId,
        shipment_code: recall.shipmentCode,
        shipment_status: recall.shipmentStatus,
        delivered_at: recall.deliveredAt,
        status: "affected",
        return_id: null,
        return_code: null,
        position,
        created_at: recall.declaredAt,
        updated_at: recall.declaredAt,
      });
    }
  }

  const w = planned.warranty;
  await insertIfMissing(client, warranty, ["tenant_id", "serial"], {
    id: deterministicUuid(`warranty:${planned.tenantId}:${w.serial}`),
    tenant_id: planned.tenantId,
    serial: w.serial,
    item_id: itemIds.get(wo.itemCode),
    order_id: orderId,
    shipment_id: shipmentId,
    customer_id: customerId,
    delivered_at: w.deliveredAt,
    term_months: w.termMonths,
    expires_at: w.expiresAt,
    status: w.status,
    void_reason: null,
    replaced_by_serial: null,
    replaces_serial: null,
    created_at: w.deliveredAt,
    updated_at: w.deliveredAt,
  });

  // Code counters past TH-000001 / WO-000002 (GREATEST, never rewound).
  for (const counter of planned.counters) {
    await advanceCounter(client, planned.tenantId, counter.name, counter.atLeast);
  }
  return "seeded";
}

// Presence-based verification for the seeded M7 slice (assert the
// SEEDED rows exist, never exact table totals; pre-M7 tables skip).
async function verifyRecallCounts(client, key) {
  const planned = recallPlan();
  const count = async (sql, params = []) => {
    const res = await client.query(sql, params);
    return Number(res.rows[0].count);
  };
  const mustBe = (actual, expected, what) => {
    if (actual !== expected) {
      throw new Error(`seed verification failed: expected ${expected} ${what}, got ${actual}`);
    }
  };
  if (key === "inventory") {
    const lots = await tableInfo(client, ["stock_lots"]);
    if (lots?.columns.has("faulty_at")) {
      const lotCodeColumn = pickColumn(lots, ["lot_code", "code"]);
      const faulty = await count(
        `SELECT COUNT(*) AS count FROM stock_lots WHERE tenant_id = $1 AND ${lotCodeColumn} = $2 AND faulty_at IS NOT NULL`,
        [planned.tenantId, planned.lot.code],
      );
      console.log(`  inventory: faulty seed lots=${faulty}`);
      mustBe(faulty, 1, "seeded faulty lot LOT-SEED-TH");
    }
  } else if (key === "manufacturing") {
    if (await tableColumns(client, "recall_cases")) {
      const cases = await count(
        "SELECT COUNT(*) AS count FROM recall_cases WHERE tenant_id = $1 AND code = $2",
        [planned.tenantId, planned.recall.code],
      );
      console.log(`  manufacturing: recall_cases=${cases}`);
      mustBe(cases, 1, "seeded recall case TH-000001");
      if (await tableColumns(client, "recall_serials")) {
        const serials = await count(
          "SELECT COUNT(*) AS count FROM recall_serials rs JOIN recall_cases rc ON rc.id = rs.recall_id " +
            "WHERE rc.tenant_id = $1 AND rc.code = $2 AND rs.serial IN ('SEED-TH-001','SEED-TH-002','SEED-TH-003')",
          [planned.tenantId, planned.recall.code],
        );
        console.log(`  manufacturing: recall_serials=${serials}`);
        mustBe(serials, planned.serials.length, "seeded TH-000001 affected serials");
      }
    }
    if (await tableColumns(client, "warranty_records")) {
      const records = await count(
        "SELECT COUNT(*) AS count FROM warranty_records WHERE tenant_id = $1 AND serial = $2 AND status = 'active' AND term_months = $3",
        [planned.tenantId, planned.warranty.serial, planned.warranty.termMonths],
      );
      console.log(`  manufacturing: warranty_records=${records}`);
      mustBe(records, 1, "seeded warranty SEED-TH-002 active 12mo");
    }
    if (await tableColumns(client, "serials")) {
      const serials = await count(
        "SELECT COUNT(*) AS count FROM serials WHERE tenant_id = $1 AND serial IN ('SEED-TH-001','SEED-TH-002','SEED-TH-003')",
        [planned.tenantId],
      );
      // Only assert once the M7 slice is present (recall_cases above):
      // on a pre-M7 DB the seed serials are intentionally absent.
      if (await tableColumns(client, "recall_cases")) {
        mustBe(serials, planned.serials.length, "seeded serials SEED-TH-001..003");
      }
    }
  }
}

// Presence-based verification for the seeded telemetry slice (assert
// the SEEDED rows exist, never exact table totals; pre-M6 tables skip).
async function verifyTelemetryCounts(client) {
  const planned = telemetryPlan();
  const countWhere = async (info, conditions) => {
    const entries = Object.entries(conditions).filter(([col]) => info.columns.has(col));
    const where = entries.map(([col], i) => `${col} = $${i + 1}`).join(" AND ");
    const res = await client.query(
      `SELECT COUNT(*) AS count FROM ${info.table} WHERE ${where}`,
      entries.map(([, v]) => v),
    );
    return Number(res.rows[0].count);
  };
  const mustBe = (actual, expected, what) => {
    if (actual !== expected) {
      throw new Error(`seed verification failed: expected ${expected} ${what}, got ${actual}`);
    }
  };
  const devices = await tableInfo(client, ["devices", "telemetry_devices", "device_registry"]);
  const deviceColumn = devices ? pickColumn(devices, ["device_id", "device_code", "code"]) : null;
  let deviceRowId = deterministicUuid(
    `telemetry-device:${planned.tenantId}:${planned.device.deviceId}`,
  );
  if (devices?.columns.has("tenant_id") && deviceColumn) {
    const count = await countWhere(devices, {
      tenant_id: planned.tenantId,
      [deviceColumn]: planned.device.deviceId,
    });
    console.log(`  telemetry: devices=${count}`);
    mustBe(count, 1, "seeded device sim-may-01");
    const res = await client.query(
      `SELECT * FROM ${devices.table} WHERE tenant_id = $1 AND ${deviceColumn} = $2`,
      [planned.tenantId, planned.device.deviceId],
    );
    if (res.rows[0]?.id) deviceRowId = res.rows[0].id;
  }
  const rules = await tableInfo(client, [
    "threshold_rules",
    "alert_rules",
    "telemetry_threshold_rules",
  ]);
  if (rules?.columns.has("tenant_id") && rules.columns.has("code")) {
    const versionColumn = pickColumn(rules, ["version", "rule_version"]);
    const count = await countWhere(rules, {
      tenant_id: planned.tenantId,
      code: planned.rule.code,
      ...(versionColumn ? { [versionColumn]: planned.rule.version } : {}),
    });
    console.log(`  telemetry: threshold_rules=${count}`);
    mustBe(count, 1, "seeded threshold rule TEMP-HIGH v1");
  }
  const readings = await tableInfo(client, ["readings", "telemetry_readings", "device_readings"]);
  const readingsRef = readings ? deviceRef(readings, planned, deviceRowId) : null;
  const seqColumn = readings ? pickColumn(readings, ["seq", "sequence", "sequence_number"]) : null;
  if (readings?.columns.has("tenant_id") && readingsRef && seqColumn) {
    const res = await client.query(
      `SELECT COUNT(*) AS count FROM ${readings.table} ` +
        `WHERE tenant_id = $1 AND ${readingsRef.column} = $2 AND ${seqColumn} BETWEEN 1 AND 5`,
      [planned.tenantId, readingsRef.value],
    );
    const count = Number(res.rows[0].count);
    console.log(`  telemetry: readings=${count}`);
    mustBe(count, planned.readings.length, "seeded readings seq 1..5 for sim-may-01");
  }
  const state = await tableInfo(client, ["device_state", "device_states", "current_device_state"]);
  const stateRef = state ? deviceRef(state, planned, deviceRowId) : null;
  if (state?.columns.has("tenant_id") && stateRef) {
    const count = await countWhere(state, {
      tenant_id: planned.tenantId,
      [stateRef.column]: stateRef.value,
    });
    console.log(`  telemetry: device_state=${count}`);
    mustBe(count, 1, "seeded device state for sim-may-01");
  }
  const tickets = await tableInfo(client, ["tickets", "maintenance_tickets"]);
  if (tickets?.columns.has("tenant_id") && tickets.columns.has("code")) {
    const count = await countWhere(tickets, {
      tenant_id: planned.tenantId,
      code: planned.ticket.code,
    });
    console.log(`  telemetry: maintenance_tickets=${count}`);
    mustBe(count, 1, "seeded maintenance ticket BT-000001");
  }
}

// Presence-based verification for the seeded purchasing slice (same
// rule as verifySalesCounts: assert the SEEDED rows exist, never exact
// table totals).
async function verifyPurchasingCounts(client) {
  const count = async (sql, params = []) => {
    const res = await client.query(sql, params);
    return Number(res.rows[0].count);
  };
  const mustBe = (actual, expected, what) => {
    if (actual !== expected) {
      throw new Error(`seed verification failed: expected ${expected} ${what}, got ${actual}`);
    }
  };
  const state = await assertSalesTables(client, PURCHASING_COLUMNS);
  if (state === "absent") return;
  const boxColumns = await hasBoxColumns(client);
  const prs = await count(
    boxColumns
      ? "SELECT COUNT(*) AS count FROM purchase_requisitions WHERE tenant_id = $1 AND code IN ('PR-001','PR-002','PR-003')"
      : "SELECT COUNT(*) AS count FROM purchase_requisitions WHERE tenant_id = $1 AND code IN ('PR-001','PR-002')",
    [T1],
  );
  const pos = await count(
    "SELECT COUNT(*) AS count FROM purchase_orders WHERE tenant_id = $1 AND code = 'PO-001'",
    [T1],
  );
  const receipts = await count(
    "SELECT COUNT(*) AS count FROM receipts WHERE tenant_id = $1 AND code = 'RC-001'",
    [T1],
  );
  const poLines = await count(
    "SELECT COUNT(*) AS count FROM po_lines l JOIN purchase_orders o ON o.id = l.po_id WHERE o.tenant_id = $1 AND o.code = 'PO-001'",
    [T1],
  );
  console.log(`  purchasing: prs=${prs} pos=${pos} receipts=${receipts} po_lines=${poLines}`);
  mustBe(prs, boxColumns ? 3 : 2, "seeded T1 PRs");
  mustBe(pos, 1, "seeded T1 POs");
  mustBe(receipts, 1, "seeded T1 receipts");
  mustBe(poLines, 1, "seeded T1 PO lines");
}

// Presence-based verification for the seeded sales slice (same rule as
// verifyCounts: assert the SEEDED rows exist, never exact table totals).
async function verifySalesCounts(client, key) {
  const count = async (sql, params = []) => {
    const res = await client.query(sql, params);
    return Number(res.rows[0].count);
  };
  const mustBe = (actual, expected, what) => {
    if (actual !== expected) {
      throw new Error(`seed verification failed: expected ${expected} ${what}, got ${actual}`);
    }
  };
  if (key === "orders") {
    const state = await assertSalesTables(client, {
      quotes: SALES_COLUMNS.quotes,
      quote_lines: SALES_COLUMNS.quote_lines,
      sales_orders: SALES_COLUMNS.sales_orders,
      order_lines: SALES_COLUMNS.order_lines,
    });
    if (state === "absent") return;
    const quotes = await count(
      "SELECT COUNT(*) AS count FROM quotes WHERE tenant_id = $1 AND code IN ('BG-001','BG-002','BG-003')",
      [T1],
    );
    const orders = await count(
      "SELECT COUNT(*) AS count FROM sales_orders WHERE tenant_id = $1 AND code IN ('DH-001','DH-002','DH-003')",
      [T1],
    );
    const lines = await count(
      "SELECT COUNT(*) AS count FROM order_lines l JOIN sales_orders o ON o.id = l.order_id WHERE o.tenant_id = $1 AND o.code IN ('DH-001','DH-002','DH-003')",
      [T1],
    );
    console.log(`  orders: sales quotes=${quotes} orders=${orders} order_lines=${lines}`);
    mustBe(quotes, 3, "seeded T1 quotes");
    mustBe(orders, 3, "seeded T1 orders");
    mustBe(lines, 3, "seeded T1 order lines");
  } else if (key === "inventory") {
    const state = await assertSalesTables(client, {
      stock: SALES_COLUMNS.stock,
      reservations: SALES_COLUMNS.reservations,
      stock_movements: SALES_COLUMNS.stock_movements,
    });
    if (state === "absent") return;
    const fm01 = await client.query(
      "SELECT on_hand, reserved FROM stock s JOIN items i ON i.id = s.item_id WHERE s.tenant_id = $1 AND i.code = 'FM-01'",
      [T1],
    );
    if (fm01.rows.length === 0) {
      throw new Error("seed verification failed: no FM-01 stock row");
    }
    const row = fm01.rows[0];
    console.log(`  inventory: FM-01 stock on_hand=${row.on_hand} reserved=${row.reserved}`);
    mustBe(Number(row.on_hand), 120, "FM-01 on_hand");
    mustBe(Number(row.reserved), 22, "FM-01 reserved");
    const fm02 = await count(
      "SELECT COUNT(*) AS count FROM stock s JOIN items i ON i.id = s.item_id WHERE s.tenant_id = $1 AND i.code = 'FM-02' AND s.on_hand = 10 AND s.reserved = 0",
      [T1],
    );
    mustBe(fm02, 1, "FM-02 contention stock row (10 on hand, 0 reserved)");
    const reservations = await count(
      "SELECT COUNT(*) AS count FROM reservations WHERE tenant_id = $1 AND status = 'active'",
      [T1],
    );
    console.log(`  inventory: active reservations=${reservations}`);
    mustBe(reservations, 2, "seeded active reservations");
    // M4 slice: FM-03 aggregate 100 (seeded unconditionally with the
    // stock table) and, when stock_lots exists, the three seed lots.
    const fm03 = await count(
      "SELECT COUNT(*) AS count FROM stock s JOIN items i ON i.id = s.item_id WHERE s.tenant_id = $1 AND i.code = 'FM-03' AND s.on_hand = 100",
      [T1],
    );
    mustBe(fm03, 1, "FM-03 stock row (100 on hand)");
    const lotColumns = await tableColumns(client, "stock_lots");
    if (lotColumns) {
      const lotCodeColumn = lotColumns.has("lot_code") ? "lot_code" : "code";
      const lots = await count(
        `SELECT COUNT(*) AS count FROM stock_lots WHERE tenant_id = $1 AND ${lotCodeColumn} IN ('LOT-FM01-SEED','LOT-FM02-SEED','LOT-FM03-SEED')`,
        [T1],
      );
      console.log(`  inventory: seed lots=${lots}`);
      mustBe(lots, 3, "seeded stock lots");
    }
  }
}

// Presence-based verification: assert the SEEDED rows exist (right codes,
// right tenants), never exact table totals — the database may also hold
// rows created by other workers' native testing (e.g. W1's KE-A1), and the
// seed must not fail on those.
async function verifyCounts(client, key) {
  const count = async (sql, params = []) => {
    const res = await client.query(sql, params);
    return Number(res.rows[0].count);
  };
  const mustBe = (actual, expected, what) => {
    if (actual !== expected) {
      throw new Error(`seed verification failed: expected ${expected} ${what}, got ${actual}`);
    }
  };
  if (key === "platform") {
    const tenants = await count(
      "SELECT COUNT(*) AS count FROM tenants WHERE code IN ('APHAT','MEKONG','SGFARM')",
    );
    const factories = await count(
      "SELECT COUNT(*) AS count FROM org_units WHERE tenant_id = $1 AND kind = 'factory' AND code IN ('NM-01','NM-02')",
      [T1],
    );
    const warehouses = await count(
      "SELECT COUNT(*) AS count FROM org_units WHERE kind = 'warehouse' AND code IN ('KHO-01','KHO-02','KHO-03','KHO-04','KHO-05')",
    );
    console.log(`  platform: tenants=${tenants} factories=${factories} warehouses=${warehouses}`);
    mustBe(tenants, 3, "seeded tenants");
    mustBe(factories, 2, "seeded factories");
    mustBe(warehouses, 5, "seeded warehouses");
  } else if (key === "orders") {
    const partners = await count(
      "SELECT COUNT(*) AS count FROM partners WHERE (tenant_id, code) IN (($1,'KH-01'),($1,'KH-02'),($1,'NCC-01'),($1,'NCC-02'),($2,'KH-01'),($2,'NCC-01'),($3,'KH-01'),($3,'NCC-01'))",
      [T1, T2, T3],
    );
    console.log(`  orders: partners=${partners}`);
    mustBe(partners, PARTNERS.length, "seeded partners");
  } else if (key === "inventory") {
    const items = await count("SELECT COUNT(*) AS count FROM items WHERE tenant_id = $1", [T1]);
    const fm01 = await count("SELECT COUNT(*) AS count FROM items WHERE code = 'FM-01'");
    console.log(`  inventory: items(T1)=${items} FM-01 rows=${fm01}`);
    if (items < 100)
      throw new Error(`seed verification failed: expected >= 100 T1 items, got ${items}`);
    mustBe(fm01, 3, "FM-01 rows (one per tenant)");
  } else if (key === "manufacturing") {
    const versions = await count(
      "SELECT COUNT(*) AS count FROM bom_versions v JOIN boms b ON b.id = v.bom_id WHERE b.tenant_id = $1 AND v.version = 1",
      [T1],
    );
    const lines = await count(
      "SELECT COUNT(*) AS count FROM bom_lines l JOIN bom_versions v ON v.id = l.bom_version_id JOIN boms b ON b.id = v.bom_id WHERE b.tenant_id = $1 AND v.version = 1",
      [T1],
    );
    console.log(`  manufacturing: bom_versions=${versions} bom_lines=${lines}`);
    mustBe(versions, 1, "seeded FM-01 BOM v1");
    mustBe(lines, 2, "seeded FM-01 BOM lines");
    // M4 slice, only when the M4 tables exist (pre-M4 DB skips).
    if (await tableColumns(client, "machines")) {
      const machines = await count(
        "SELECT COUNT(*) AS count FROM machines WHERE tenant_id = $1 AND code IN ('MAY-01','MAY-02')",
        [T1],
      );
      console.log(`  manufacturing: machines=${machines}`);
      mustBe(machines, 2, "seeded machines MAY-01/MAY-02");
    }
    if (await tableColumns(client, "work_orders")) {
      const workOrders = await count(
        "SELECT COUNT(*) AS count FROM work_orders WHERE tenant_id = $1 AND code = 'WO-000001'",
        [T1],
      );
      console.log(`  manufacturing: work_orders=${workOrders}`);
      mustBe(workOrders, 1, "seeded work order WO-000001");
      for (const candidate of [
        "work_order_materials",
        "work_order_material",
        "wo_materials",
        "work_order_lines",
      ]) {
        if (await tableColumns(client, candidate)) {
          const materials = await count(
            `SELECT COUNT(*) AS count FROM ${candidate} m JOIN work_orders w ON w.id = m.work_order_id WHERE w.tenant_id = $1 AND w.code = 'WO-000001'`,
            [T1],
          );
          console.log(`  manufacturing: work_order_materials=${materials}`);
          mustBe(materials, 2, "seeded WO-000001 material snapshot rows");
          break;
        }
      }
    }
  }
}

// Presence-based verification for the seeded M5 slice (same rule as
// verifySalesCounts: assert the SEEDED rows exist, never exact totals;
// pre-M5 tables skip).
async function verifyDeliveryCounts(client, key) {
  const count = async (sql, params = []) => {
    const res = await client.query(sql, params);
    return Number(res.rows[0].count);
  };
  const mustBe = (actual, expected, what) => {
    if (actual !== expected) {
      throw new Error(`seed verification failed: expected ${expected} ${what}, got ${actual}`);
    }
  };
  const planned = deliveryPlan();
  if (key === "orders") {
    if (await tableColumns(client, "shipments")) {
      const shipments = await count(
        "SELECT COUNT(*) AS count FROM shipments WHERE tenant_id = $1 AND code = 'GH-000001' AND status = 'delivered'",
        [T1],
      );
      console.log(`  orders: shipments=${shipments}`);
      mustBe(shipments, 1, "seeded shipment GH-000001 delivered");
      if (await tableColumns(client, "shipment_lines")) {
        const lines = await count(
          "SELECT COUNT(*) AS count FROM shipment_lines l JOIN shipments sh ON sh.id = l.shipment_id WHERE sh.tenant_id = $1 AND sh.code = 'GH-000001' AND l.qty = 8",
          [T1],
        );
        mustBe(lines, 1, "seeded GH-000001 line qty 8");
      }
    }
    if (await tableColumns(client, "order_returns")) {
      const returns = await count(
        "SELECT COUNT(*) AS count FROM order_returns WHERE tenant_id = $1 AND serial = 'SEED-RETURN-001' AND status = 'quarantine'",
        [T1],
      );
      console.log(`  orders: order_returns=${returns}`);
      mustBe(returns, 1, "seeded return RT-000001 in quarantine");
    }
  } else if (key === "inventory") {
    const stockColumns = await tableColumns(client, "stock");
    if (stockColumns?.has("quarantine")) {
      const quarantine = await count(
        "SELECT COUNT(*) AS count FROM stock s JOIN items i ON i.id = s.item_id WHERE s.tenant_id = $1 AND i.code = 'FM-01' AND s.quarantine = 1",
        [T1],
      );
      console.log(`  inventory: FM-01 quarantine rows=${quarantine}`);
      mustBe(quarantine, 1, "FM-01 quarantine level 1");
    }
  } else if (key === "finance") {
    if (await tableColumns(client, "collections")) {
      const collections = await count(
        "SELECT COUNT(*) AS count FROM collections WHERE tenant_id = $1 AND idempotency_key = $2 AND amount = 4500000 AND kind = 'deposit'",
        [T1, planned.collection.idempotencyKey],
      );
      console.log(`  finance: collections=${collections}`);
      mustBe(collections, 1, "seeded DH-001 deposit collection 4,500,000");
    }
    if (await tableColumns(client, "money_ledger_entries")) {
      const entries = await count(
        "SELECT COUNT(*) AS count FROM money_ledger_entries WHERE tenant_id = $1 AND idempotency_key = $2 AND amount = 4500000",
        [T1, planned.ledgerEntry.idempotencyKey],
      );
      console.log(`  finance: money_ledger_entries=${entries}`);
      mustBe(entries, 1, "seeded DH-001 ledger entry +4,500,000");
    }
    if (await tableColumns(client, "refund_requests")) {
      const refunds = await count(
        "SELECT COUNT(*) AS count FROM refund_requests WHERE tenant_id = $1 AND idempotency_key = $2 AND amount = 500000 AND status = 'pending'",
        [T1, planned.refund.idempotencyKey],
      );
      console.log(`  finance: refund_requests=${refunds}`);
      mustBe(refunds, 1, "seeded DH-001 pending refund 500,000");
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const planned = plan();

  // Validate env: every URL must parse as a postgres URL.
  for (const db of DATABASES) {
    let parsed;
    try {
      parsed = new URL(db.url);
    } catch {
      console.error(`Invalid ${db.key} database URL (does not parse as a URL).`);
      process.exit(2);
    }
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      console.error(`Invalid ${db.key} database URL: expected a postgres:// URL.`);
      process.exit(2);
    }
  }

  if (opts.dryRun) {
    console.log("dry-run: seed plan (no database connection made)");
    console.log(`  tenants: ${TENANTS.length} (${TENANTS.map((t) => t.code).join(", ")})`);
    console.log(
      `  org_units: ${ORG_UNITS.length} ` +
        `(factories=${ORG_UNITS.filter((u) => u[1] === "factory").length}, ` +
        `warehouses=${ORG_UNITS.filter((u) => u[1] === "warehouse").length}, ` +
        `locations=${ORG_UNITS.filter((u) => u[1] === "location").length}, ` +
        `branches=${ORG_UNITS.filter((u) => u[1] === "branch").length})`,
    );
    console.log(`  memberships: ${MEMBERSHIPS.length}`);
    console.log(`  partners: ${PARTNERS.length}`);
    console.log(`  items: ${planned.items.length} (FM-01 in 3 tenants)`);
    console.log("  boms: 1 (FM-01 v1, lines FM-02 x1, FM-03 x1)");
    const sales = salesPlan();
    console.log(
      `  sales quotes: ${sales.quotes.length} (T1 BG-001 draft, BG-002 confirmed, BG-003 converted; T2/T3 BG-001 draft)`,
    );
    console.log(
      `  sales orders: ${sales.orders.length} (T1 DH-001 reserved, DH-002 partially_shipped, DH-003 draft)`,
    );
    console.log(
      `  sales stock: FM-01/KHO-01 on_hand=120 reserved=22; FM-02/KHO-01 on_hand=10 reserved=0 (contention fixture)`,
    );
    console.log("  sales reservations: 2 active (DH-001 x10, DH-002 x12)");
    const purchasing = purchasingPlan();
    console.log(
      `  purchasing PRs: ${purchasing.prs.length} (T1 PR-001 approved, PR-002 draft, PR-003 draft box-of-10; T2 PR-001 draft)`,
    );
    console.log(
      `  purchasing POs: ${purchasing.pos.length} (T1 PO-001 partially_received, FM-01 50 ordered / 20 received / 20 QC-passed)`,
    );
    console.log(
      `  purchasing receipts: ${purchasing.receipts.length} (T1 RC-001 inspected, FM-01 x20 into KHO-01)`,
    );
    const manufacturing = manufacturingPlan();
    console.log(
      `  manufacturing machines: ${manufacturing.machines.length} (T1 MAY-01, MAY-02 active)`,
    );
    console.log(
      "  manufacturing stock: FM-03/KHO-01 on_hand=100; seed lots LOT-FM01-SEED x120, LOT-FM02-SEED x10, LOT-FM03-SEED x100 (allocated/QC-hold 0)",
    );
    console.log(
      "  manufacturing work order: WO-000001 planned, 5x FM-01 in KHO-01, BOM v1, materials FM-02 x5 + FM-03 x5, no allocation",
    );
    const delivery = deliveryPlan();
    console.log(
      `  delivery shipment: ${delivery.shipment.code} delivered for ${delivery.shipment.orderCode} (qty ${delivery.shipment.qty}, serials [], POD ${delivery.shipment.podEvidenceRef})`,
    );
    console.log(
      `  delivery return: ${delivery.orderReturn.code} quarantine serial ${delivery.orderReturn.serial} (FM-01/KHO-01 quarantine ${delivery.orderReturn.quarantineQty})`,
    );
    console.log(
      `  finance DH-001: deposit ${delivery.collection.amount} VND (order total snapshot ${delivery.collection.orderTotalSnapshot}), ledger +${delivery.ledgerEntry.amount}, pending refund ${delivery.refund.amount} VND`,
    );
    const telemetry = telemetryPlan();
    console.log(
      `  telemetry device: ${telemetry.device.deviceId} on ${telemetry.device.machineCode} (${telemetry.device.name})`,
    );
    console.log(
      `  telemetry rule: ${telemetry.rule.code} v${telemetry.rule.version} ${telemetry.rule.metric} ${telemetry.rule.operator} ${telemetry.rule.threshold} effective ${telemetry.rule.effectiveFrom}`,
    );
    console.log(
      `  telemetry readings: seq 1..${telemetry.readings.length} temps ${telemetry.readings.map((r) => r.temperature).join(", ")} (last breaches), device state at seq ${telemetry.deviceState.seq}, duplicates ${telemetry.duplicates}`,
    );
    console.log(
      `  telemetry ticket: ${telemetry.ticket.code} ${telemetry.ticket.status} for ${telemetry.ticket.deviceId}/${telemetry.ticket.machineCode} (${telemetry.ticket.ruleCode} v${telemetry.ticket.ruleVersion}, max ${telemetry.ticket.maxValue})`,
    );
    const recall = recallPlan();
    console.log(
      `  recall lot: ${recall.lot.code} (${recall.lot.itemCode}/${recall.lot.warehouseCode}) faulty, qty_on_hand=${recall.lot.qtyOnHand}, faulty_quarantined_qty=${recall.lot.faultyQuarantinedQty}`,
    );
    console.log(
      `  recall work order: ${recall.workOrder.code} ${recall.workOrder.status}, ${recall.workOrder.qtyProduced}x ${recall.workOrder.itemCode}, serials ${recall.serials.join(", ")}`,
    );
    console.log(
      `  recall case: ${recall.recall.code} ${recall.recall.status}, ${recall.recall.affectedCount} affected serials on ${recall.recall.orderCode}/${recall.recall.shipmentCode}/${recall.recall.customerCode}`,
    );
    console.log(
      `  warranty: ${recall.warranty.serial} ${recall.warranty.status}, ${recall.warranty.termMonths} months, ${recall.warranty.deliveredAt} -> ${recall.warranty.expiresAt}`,
    );
    for (const db of DATABASES) {
      const masked = db.url.replace(/:\/\/[^@]+@/, "://***@");
      console.log(`  ${db.key}: ${masked}`);
    }
    console.log("dry-run: OK");
    return;
  }

  const seeders = {
    platform: seedPlatform,
    orders: seedOrders,
    inventory: (client) => seedInventory(client, planned),
    finance: (client) => seedFinance(client, Client),
    manufacturing: (client) => seedManufacturing(client, Client),
    purchasing: (client) => seedPurchasing(client, Client),
    telemetry: (client) => seedTelemetry(client),
  };
  let Client;
  try {
    ({ Client } = await import("pg"));
  } catch {
    console.error("Cannot load the 'pg' package. Run `pnpm install --frozen-lockfile` first.");
    process.exit(1);
  }
  let purchasingSlice = "seeded";
  let financeSlice = "seeded";
  let telemetrySlice = "seeded";
  for (const db of DATABASES) {
    if (opts.only && !opts.only.includes(db.key)) continue;
    const client = new Client({ connectionString: db.url });
    try {
      await client.connect();
    } catch (err) {
      // The purchasing database only exists on an M3 stack (W1's
      // compose + migrations). On a pre-M3 stack the seed must keep
      // working for the other slices, so a failed purchasing connect
      // is a warning, not a failure.
      if (db.key === "purchasing") {
        console.log(
          `  purchasing: database unreachable (${db.url.replace(/:\/\/[^@]+@/, "://***@")}) — skipping purchasing slice (pre-M3 stack?)`,
        );
        purchasingSlice = "skipped";
        continue;
      }
      // Same rule for finance: the seed never connected to it before
      // M5, so an unreachable finance DB warns instead of failing.
      if (db.key === "finance") {
        console.log(
          `  finance: database unreachable (${db.url.replace(/:\/\/[^@]+@/, "://***@")}) — skipping money slice (pre-M5 stack?)`,
        );
        financeSlice = "skipped";
        continue;
      }
      // Same rule for telemetry: the seed never connected to it before
      // M6, so an unreachable telemetry DB warns instead of failing
      // (older check scripts seed without the M6 stack).
      if (db.key === "telemetry") {
        console.log(
          `  telemetry: database unreachable (${db.url.replace(/:\/\/[^@]+@/, "://***@")}) — skipping telemetry slice (pre-M6 stack?)`,
        );
        telemetrySlice = "skipped";
        continue;
      }
      console.error(
        `Cannot connect to ${db.key} database (${db.url.replace(/:\/\/[^@]+@/, "://***@")}): ${err.message}`,
      );
      console.error("Is the stack up (docker compose --profile core up) and have migrations run?");
      process.exit(1);
    }
    try {
      const seederResult = await seeders[db.key](client);
      if (db.key === "purchasing" && seederResult === "skipped") {
        purchasingSlice = "skipped";
      }
      if (db.key === "finance" && seederResult === "skipped") {
        financeSlice = "skipped";
      }
      if (db.key === "telemetry" && seederResult === "skipped") {
        telemetrySlice = "skipped";
      }
      await verifyCounts(client, db.key);
      if (db.key === "orders") {
        await seedSalesOrders(client, Client);
        await verifySalesCounts(client, "orders");
        await seedDeliveryOrders(client, Client);
        await verifyDeliveryCounts(client, "orders");
      }
      if (db.key === "inventory") {
        await seedSalesInventory(client, Client);
        await verifySalesCounts(client, "inventory");
        await verifyDeliveryCounts(client, "inventory");
        await verifyRecallCounts(client, "inventory");
      }
      if (db.key === "manufacturing") {
        await verifyRecallCounts(client, "manufacturing");
      }
      if (db.key === "finance") {
        await verifyDeliveryCounts(client, "finance");
      }
      if (db.key === "purchasing") {
        await verifyPurchasingCounts(client);
      }
      if (db.key === "telemetry") {
        await verifyTelemetryCounts(client);
      }
    } catch (err) {
      console.error(`Seeding ${db.key} failed: ${err.message}`);
      process.exit(1);
    } finally {
      await client.end();
    }
  }
  console.log(
    `PASS: demo seed complete (3 tenants, 2 factories, 5 warehouses, FM-01 present, sales slice seeded, purchasing slice ${purchasingSlice}, finance slice ${financeSlice}, manufacturing slice seeded where M4 tables exist, delivery slice seeded where M5 tables exist, telemetry slice ${telemetrySlice}, recall/warranty slice seeded where M7 tables exist)`,
  );
}

// Exported for unit tests (scripts/seed-demo.test.mjs). Importing this
// module must NOT run the seed — main() only runs when invoked directly.
export {
  deliveryPlan,
  deterministicUuid,
  manufacturingPlan,
  plan,
  purchasingPlan,
  recallPlan,
  salesPlan,
  telemetryPlan,
};

const invokedAsMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedAsMain) {
  main().catch((err) => {
    console.error(`seed failed: ${err.message}`);
    process.exit(1);
  });
}
