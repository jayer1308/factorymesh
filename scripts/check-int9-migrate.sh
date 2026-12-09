#!/bin/bash
# FactoryMesh Intervention 9 (GOAL-BUG-001) — inventory migration chain
# re-run on a lived-in DB (AC-1).
#
# Defect: the migrate runner re-runs every drizzle/*.sql file in order.
# 0004/0005/0006 each drop stock_movements_kind_check and re-add a
# narrower kind set than 0007 (which added faulty_lot_quarantine), so
# re-running the chain on a DB that already contains a
# faulty_lot_quarantine movement failed constraint validation and a
# lived-in inventory service could not restart/redeploy.
#
# This check starts only postgres, migrates a fresh inventory DB,
# inserts representative movement kinds (including
# faulty_lot_quarantine), re-runs the full chain (must exit 0),
# proves an unknown kind is still refused, and proves the inserted
# rows are untouched. Always tears postgres down again (trap,
# `down -v`). Exits non-zero on any failure.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT/infra/compose/docker-compose.yml"
ENV_FILE="$ROOT/infra/compose/.env"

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

export DATABASE_URL="postgres://inventory_user:${INVENTORY_DB_PASSWORD:-inventory-demo}@localhost:5432/inventory_db"

psql_inventory() {
  docker compose -f "$COMPOSE_FILE" --profile core exec -T postgres \
    env "PGPASSWORD=${INVENTORY_DB_PASSWORD:-inventory-demo}" \
    psql -U inventory_user -d inventory_db -v ON_ERROR_STOP=1 "$@"
}

echo "== migrate run 1 (fresh DB) =="
pnpm --filter @factorymesh/inventory run migrate

echo "== insert representative movement kinds =="
psql_inventory -q <<'EOSQL'
INSERT INTO stock_movements (tenant_id, item_id, warehouse_id, kind, qty, ref_type, ref_id)
VALUES
  (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'receive', 10, 'check', 'int9'),
  (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'qc_hold', 2, 'check', 'int9'),
  (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'production_output', 5, 'check', 'int9'),
  (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'return_quarantine', 1, 'check', 'int9'),
  (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'faulty_lot_quarantine', 3, 'check', 'int9');
EOSQL

echo "== migrate run 2 (lived-in DB, full chain re-run) =="
pnpm --filter @factorymesh/inventory run migrate

echo "== unknown kind must be refused =="
if psql_inventory -q -c "INSERT INTO stock_movements (tenant_id, item_id, warehouse_id, kind, qty, ref_type, ref_id) VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'bogus_kind', 1, 'check', 'int9')" 2>/dev/null; then
  echo "FAIL: unknown movement kind was accepted"
  exit 1
fi
echo "unknown kind refused"

echo "== inserted rows untouched =="
ROWS="$(psql_inventory -tA -c "SELECT count(*) FROM stock_movements WHERE ref_id = 'int9'")"
if [ "$ROWS" != "5" ]; then
  echo "FAIL: expected 5 int9 movement rows, got $ROWS"
  exit 1
fi

echo "PASS check-int9-migrate"
