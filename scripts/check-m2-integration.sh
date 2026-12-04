#!/bin/bash
# FactoryMesh M2 — combined integration run (CI `pnpm integration`).
#
# Boots the `core` profile ONCE, runs migrations + the demo seed, then
# runs all M1 + M2 API suites in sequence on the one stack, prints
# PASS/FAIL, and always tears the stack down again (trap, `down -v`).
# The per-check gate scripts (scripts/check-m2-*.sh) stay separate; this
# script is the shared-boot path for CI. Exits non-zero on any failure.
#
# Suite order matters:
# - m1-seed, then m2-seed: both assert pristine seeded counts, so they run
#   before any suite that ships or reserves stock.
# - m2-sales, m2-shortage, m2-saga, m2-contention: each reads its stock
#   baselines at runtime, so they tolerate the earlier suites' stock
#   changes; contention runs on the FM-02 fixture, which only m2-sales
#   touches (and m2-contention re-reads its baseline).
# - m1-org, m1-catalog, m1-isolation, m1-access last: m1-access revokes a
#   membership and a session, so it runs last (M1 pattern).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT/infra/compose/docker-compose.yml"
ENV_FILE="$ROOT/infra/compose/.env"

cleanup() {
  docker compose -f "$COMPOSE_FILE" --profile core down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT

# Demo passwords from .env when present, else the compose defaults.
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

wait_for() {
  local name="$1" url="$2"
  echo "== waiting for $name =="
  for _ in $(seq 1 120); do
    if curl -fsS --max-time 5 "$url" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  echo "FAIL: $name did not become ready: $url"
  exit 1
}

cd "$ROOT"

echo "== installing dependencies =="
pnpm install --frozen-lockfile

echo "== building test-support (integration suites import its dist) =="
pnpm --filter @factorymesh/test-support run build

echo "== building contracts (integration suites import its dist) =="
pnpm --filter @factorymesh/contracts run build

echo "== bringing up core profile =="
docker compose -f "$COMPOSE_FILE" --profile core up -d --wait --build --wait-timeout 600

wait_for "web :3000/health" "http://localhost:3000/health"
wait_for "platform :3008/health" "http://localhost:3008/health"
wait_for "keycloak :9000/health/ready" "http://localhost:9000/health/ready"
wait_for "orders :3001/health" "http://localhost:3001/health"
wait_for "inventory :3002/health" "http://localhost:3002/health"
wait_for "finance :3004/health" "http://localhost:3004/health"

echo "== running migrations =="
DATABASE_URL="postgres://platform_user:${PLATFORM_DB_PASSWORD:-platform-demo}@localhost:5432/platform_db" pnpm --filter @factorymesh/platform run migrate
DATABASE_URL="postgres://orders_user:${ORDERS_DB_PASSWORD:-orders-demo}@localhost:5432/orders_db" pnpm --filter @factorymesh/orders run migrate
DATABASE_URL="postgres://inventory_user:${INVENTORY_DB_PASSWORD:-inventory-demo}@localhost:5432/inventory_db" pnpm --filter @factorymesh/inventory run migrate
DATABASE_URL="postgres://manufacturing_user:${MANUFACTURING_DB_PASSWORD:-manufacturing-demo}@localhost:5432/manufacturing_db" pnpm --filter @factorymesh/manufacturing run migrate
DATABASE_URL="postgres://finance_user:${FINANCE_DB_PASSWORD:-finance-demo}@localhost:5432/finance_db" pnpm --filter @factorymesh/finance run migrate

echo "== seeding demo data =="
node scripts/seed-demo.mjs

for suite in m1-seed m2-seed m2-sales m2-shortage m2-saga m2-contention m1-org m1-catalog m1-isolation m1-access; do
  echo "== running $suite suite =="
  pnpm --filter @factorymesh/integration exec vitest run --fileParallelism=false "src/$suite.spec.ts"
done

echo ""
echo "PASS: all M1+M2 integration suites passed"
