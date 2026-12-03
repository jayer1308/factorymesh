#!/usr/bin/env node
// FactoryMesh M1 — deterministic demo seed.
//
// Seeds the org/catalog slice of the assignment §10 demo profile:
// 3 tenants, org tree (2 factories, 5 warehouses), memberships, partners,
// items (incl. FM-01) and the FM-01 BOM v1. Plain node + `pg`, no other
// dependencies. Deterministic + idempotent: every row is looked up by its
// unique key first and only inserted when missing (or updated in place
// without touching its id), so the script is safe to run multiple times
// AND safe against rows created earlier with different (random) ids —
// e.g. W1's native-testing rows in the shared local database. Never
// deletes rows: other tenants/org units created by tests are left alone.
//
// Usage:
//   node scripts/seed-demo.mjs [--dry-run] [--help]
// Environment (defaults match the compose demo passwords):
//   PLATFORM_DATABASE_URL      postgres://platform_user:platform-demo@localhost:5432/platform_db
//   ORDERS_DATABASE_URL        postgres://orders_user:orders-demo@localhost:5432/orders_db
//   INVENTORY_DATABASE_URL     postgres://inventory_user:inventory-demo@localhost:5432/inventory_db
//   MANUFACTURING_DATABASE_URL postgres://manufacturing_user:manufacturing-demo@localhost:5432/manufacturing_db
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
// `pg` is imported dynamically inside main() (after --help/--dry-run are
// handled) so argument/env validation works even before `pnpm install`.
import { createHash } from "node:crypto";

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
  {
    key: "platform",
    url: dbUrl(
      "PLATFORM_DATABASE_URL",
      "postgres://platform_user:platform-demo@localhost:5432/platform_db",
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
    key: "inventory",
    url: dbUrl(
      "INVENTORY_DATABASE_URL",
      "postgres://inventory_user:inventory-demo@localhost:5432/inventory_db",
    ),
  },
  {
    key: "manufacturing",
    url: dbUrl(
      "MANUFACTURING_DATABASE_URL",
      "postgres://manufacturing_user:manufacturing-demo@localhost:5432/manufacturing_db",
    ),
  },
];

function usage() {
  console.log(
    "Usage: node scripts/seed-demo.mjs [--dry-run] [--help]\n" +
      "\n" +
      "Seeds the deterministic M1 demo data (3 tenants, org tree, memberships,\n" +
      "partners, items incl. FM-01, FM-01 BOM v1). Idempotent: safe to re-run.\n" +
      "\n" +
      "  --dry-run   Validate arguments/env and print what would be seeded,\n" +
      "              without connecting to any database.\n" +
      "  --only=a,b  Seed only the named databases (platform, orders,\n" +
      "              inventory, manufacturing). Default: all four.\n" +
      "  --help      Show this help.\n" +
      "\n" +
      "Database URLs come from PLATFORM_DATABASE_URL, ORDERS_DATABASE_URL,\n" +
      "INVENTORY_DATABASE_URL and MANUFACTURING_DATABASE_URL (defaults match\n" +
      "the compose demo passwords).",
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
      const known = ["platform", "orders", "inventory", "manufacturing"];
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
  for (const [componentId, qty] of [
    [fm02Id, 1],
    [fm03Id, 1],
  ]) {
    await upsertRow(client, {
      keySql: "SELECT id FROM bom_lines WHERE bom_version_id = $1 AND component_item_id = $2",
      keyParams: [versionId, componentId],
      insertSql:
        "INSERT INTO bom_lines (id, bom_version_id, component_item_id, qty, uom) VALUES ($1, $2, $3, $4, 'cai')",
      insertParams: [
        deterministicUuid(`bom-line:${versionId}:${componentId}`),
        versionId,
        componentId,
        qty,
      ],
      updateSql: "UPDATE bom_lines SET qty = $1, uom = 'cai' WHERE id = $2",
      updateParams: [qty],
    });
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
    manufacturing: (client) => seedManufacturing(client, Client),
  };
  let Client;
  try {
    ({ Client } = await import("pg"));
  } catch {
    console.error("Cannot load the 'pg' package. Run `pnpm install --frozen-lockfile` first.");
    process.exit(1);
  }
  for (const db of DATABASES) {
    if (opts.only && !opts.only.includes(db.key)) continue;
    const client = new Client({ connectionString: db.url });
    try {
      await client.connect();
    } catch (err) {
      console.error(
        `Cannot connect to ${db.key} database (${db.url.replace(/:\/\/[^@]+@/, "://***@")}): ${err.message}`,
      );
      console.error("Is the stack up (docker compose --profile core up) and have migrations run?");
      process.exit(1);
    }
    try {
      await seeders[db.key](client);
      await verifyCounts(client, db.key);
    } catch (err) {
      console.error(`Seeding ${db.key} failed: ${err.message}`);
      process.exit(1);
    } finally {
      await client.end();
    }
  }
  console.log("PASS: demo seed complete (3 tenants, 2 factories, 5 warehouses, FM-01 present)");
}

main().catch((err) => {
  console.error(`seed failed: ${err.message}`);
  process.exit(1);
});
