#!/bin/bash
# FactoryMesh M8 (GOAL-013, R-2) — acceptance fixture seed check.
#
# Brings up ONLY postgres, migrates platform/orders/inventory, runs the
# acceptance fixture seeder at FULL scale (20 tenants, 10 factories,
# 50 warehouses, 100,000 items, 1,000,000 orders, 5,000,000 stock
# movements), then asserts every count exactly via SQL — independently of
# the seeder's own assertion — and prints the seed log artifact (batch
# progress, wall time, peak RSS of the seeder process).
#
# Gate-only: deliberately NOT wired into CI (package.json integration /
# workflows). The seed itself must finish well inside the 20-minute gate
# check budget on the 4-core gate machine (target <10 min); the seeder
# logs per-batch progress so a slow phase is visible in the gate output.
# Always tears postgres down again (trap, `down -v`), so the fixture
# volume never leaks into another check. Exits non-zero on any failure.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT/infra/compose/docker-compose.yml"
ENV_FILE="$ROOT/infra/compose/.env"
SEED_LOG="$ROOT/acceptance-fixture-seed.log"

# Load demo passwords from .env when the file exists (same file compose reads).
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

cleanup() {
  docker compose -f "$COMPOSE_FILE" --profile core down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT

cd "$ROOT"

# Gate checks run in isolated clones, so install must happen here
# (another check's install does not persist across checks).
echo "== installing dependencies =="
pnpm install --frozen-lockfile

echo "== bringing up postgres =="
docker compose -f "$COMPOSE_FILE" --profile core up -d postgres --wait --wait-timeout 300

echo "== waiting for pg_isready =="
for _ in $(seq 1 60); do
  if docker compose -f "$COMPOSE_FILE" --profile core exec -T postgres pg_isready -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker compose -f "$COMPOSE_FILE" --profile core exec -T postgres pg_isready -U postgres

# Per-service URLs (demo defaults match compose / init-db.sh; .env wins).
export PLATFORM_DATABASE_URL="postgres://platform_user:${PLATFORM_DB_PASSWORD:-platform-demo}@localhost:5432/platform_db"
export ORDERS_DATABASE_URL="postgres://orders_user:${ORDERS_DB_PASSWORD:-orders-demo}@localhost:5432/orders_db"
export INVENTORY_DATABASE_URL="postgres://inventory_user:${INVENTORY_DB_PASSWORD:-inventory-demo}@localhost:5432/inventory_db"

echo "== migrating platform/orders/inventory =="
DATABASE_URL="$PLATFORM_DATABASE_URL" pnpm --filter @factorymesh/platform run migrate
DATABASE_URL="$ORDERS_DATABASE_URL" pnpm --filter @factorymesh/orders run migrate
DATABASE_URL="$INVENTORY_DATABASE_URL" pnpm --filter @factorymesh/inventory run migrate

echo "== seeding acceptance fixture (full scale) =="
SEED_START=$(date +%s)
node scripts/seed-acceptance-fixture.mjs --log-file "$SEED_LOG"
SEED_END=$(date +%s)
echo "seed wall time (check-measured): $((SEED_END - SEED_START))s"

# Independent exact-count assertions via psql inside the postgres
# container, scoped to the fixture tenants (codes ACC-T01..ACC-T20 /
# deterministic tenant ids a1000000-...-000000000001..20).
psql_svc() {
  # $1 = user, $2 = db, $3 = password, rest = psql args
  local user="$1" db="$2" pw="$3"
  shift 3
  docker compose -f "$COMPOSE_FILE" --profile core exec -T postgres \
    env "PGPASSWORD=$pw" psql -U "$user" -d "$db" -v ON_ERROR_STOP=1 "$@"
}

assert_eq() {
  # $1 = label, $2 = expected, $3 = actual
  echo "$1: expected=$2 actual=$3"
  if [ "$2" != "$3" ]; then
    echo "FAIL: $1 count mismatch (expected $2, got $3)"
    exit 1
  fi
}

echo "== asserting exact counts =="
PLATFORM_COUNTS="$(psql_svc platform_user platform_db "${PLATFORM_DB_PASSWORD:-platform-demo}" -tA -F' ' -c "
  SELECT
    (SELECT count(*) FROM tenants WHERE code LIKE 'ACC-T%'),
    (SELECT count(*) FROM org_units ou JOIN tenants tn ON tn.id = ou.tenant_id
      WHERE tn.code LIKE 'ACC-T%' AND ou.kind = 'factory'),
    (SELECT count(*) FROM org_units ou JOIN tenants tn ON tn.id = ou.tenant_id
      WHERE tn.code LIKE 'ACC-T%' AND ou.kind = 'warehouse')")"
read -r TENANTS FACTORIES WAREHOUSES <<<"$PLATFORM_COUNTS"
assert_eq "tenants" 20 "$TENANTS"
assert_eq "factories" 10 "$FACTORIES"
assert_eq "warehouses" 50 "$WAREHOUSES"

# Fixture tenant ids: a1000000-0000-4000-8000-<12-digit 1..20>.
TENANT_IDS="$(for i in $(seq 1 20); do printf "'a1000000-0000-4000-8000-%012d'," "$i"; done | sed 's/,$//')"

ITEMS="$(psql_svc inventory_user inventory_db "${INVENTORY_DB_PASSWORD:-inventory-demo}" -tA -c \
  "SELECT count(*) FROM items WHERE tenant_id IN ($TENANT_IDS)")"
assert_eq "items" 100000 "$ITEMS"

MOVEMENTS="$(psql_svc inventory_user inventory_db "${INVENTORY_DB_PASSWORD:-inventory-demo}" -tA -c \
  "SELECT count(*) FROM stock_movements WHERE tenant_id IN ($TENANT_IDS)")"
assert_eq "stock_movements" 5000000 "$MOVEMENTS"

ORDERS="$(psql_svc orders_user orders_db "${ORDERS_DB_PASSWORD:-orders-demo}" -tA -c \
  "SELECT count(*) FROM sales_orders WHERE tenant_id IN ($TENANT_IDS)")"
assert_eq "orders" 1000000 "$ORDERS"

echo "== seed log artifact ($SEED_LOG) =="
cat "$SEED_LOG"

echo "PASS check-m8-fixture"
