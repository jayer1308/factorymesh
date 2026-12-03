#!/bin/bash
# FactoryMesh M1 — CHK-7 seed gate (AC-7).
#
# Unconditionally installs dependencies (M0 lesson: a partial node_modules
# must never skip the install), brings the `core` profile up, waits for
# health (web, platform, Keycloak), runs migrations + the demo seed, runs
# the m1-org integration suite, prints PASS/FAIL, and always tears the
# stack down again (trap, `down -v`). Exits non-zero on any failure.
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

echo "== running migrations =="
DATABASE_URL="postgres://platform_user:${PLATFORM_DB_PASSWORD:-platform-demo}@localhost:5432/platform_db" pnpm --filter @factorymesh/platform run migrate
DATABASE_URL="postgres://orders_user:${ORDERS_DB_PASSWORD:-orders-demo}@localhost:5432/orders_db" pnpm --filter @factorymesh/orders run migrate
DATABASE_URL="postgres://inventory_user:${INVENTORY_DB_PASSWORD:-inventory-demo}@localhost:5432/inventory_db" pnpm --filter @factorymesh/inventory run migrate
DATABASE_URL="postgres://manufacturing_user:${MANUFACTURING_DB_PASSWORD:-manufacturing-demo}@localhost:5432/manufacturing_db" pnpm --filter @factorymesh/manufacturing run migrate

echo "== seeding demo data (twice: the seed must be idempotent) =="
node scripts/seed-demo.mjs
node scripts/seed-demo.mjs

echo "== running m1-seed suite =="
pnpm --filter @factorymesh/integration exec vitest run --fileParallelism=false src/m1-seed.spec.ts

echo ""
echo "PASS: m1-seed passed"
