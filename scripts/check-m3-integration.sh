#!/bin/bash
# FactoryMesh M3 — combined integration run (CI `pnpm integration`).
#
# Boots the `core` profile ONCE, runs migrations + the demo seed, then
# runs all M3 API suites in sequence on the one stack, prints
# PASS/FAIL, and always tears the stack down again (trap, `down -v`).
# The per-check gate scripts (scripts/check-m3-*.sh) stay separate; this
# script is the shared-boot path for CI. Exits non-zero on any failure.
#
# Suite order matters: m3-seed runs first — it asserts the seeded
# purchasing slice (PR-001/PR-002, PO-001) by code, and every later
# suite creates its own PRs/POs with server-generated codes, so the
# seed assertions stay valid. All suites read their stock baselines
# at runtime, so they tolerate the earlier suites' stock changes.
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
wait_for "manufacturing :3003/health" "http://localhost:3003/health"
wait_for "finance :3004/health" "http://localhost:3004/health"
wait_for "purchasing :3009/health" "http://localhost:3009/health"

echo "== running migrations =="
DATABASE_URL=postgres://platform_user:platform-demo@localhost:5432/platform_db pnpm --filter @factorymesh/platform run migrate
DATABASE_URL=postgres://orders_user:orders-demo@localhost:5432/orders_db pnpm --filter @factorymesh/orders run migrate
DATABASE_URL=postgres://inventory_user:inventory-demo@localhost:5432/inventory_db pnpm --filter @factorymesh/inventory run migrate
DATABASE_URL=postgres://manufacturing_user:manufacturing-demo@localhost:5432/manufacturing_db pnpm --filter @factorymesh/manufacturing run migrate
DATABASE_URL=postgres://finance_user:finance-demo@localhost:5432/finance_db pnpm --filter @factorymesh/finance run migrate
DATABASE_URL=postgres://purchasing_user:purchasing-demo@localhost:5432/purchasing_db pnpm --filter @factorymesh/purchasing run migrate

echo "== seeding demo data =="
node scripts/seed-demo.mjs

for suite in m3-seed m3-purchasing m3-qc-hold m3-reject m3-over-receipt m3-cancel; do
  echo "== running $suite suite =="
  pnpm --filter @factorymesh/integration exec vitest run --fileParallelism=false "src/$suite.spec.ts"
done

echo ""
echo "PASS: all M3 integration suites passed"
