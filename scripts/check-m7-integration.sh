#!/bin/bash
# FactoryMesh M7 (GOAL-011) — combined integration run
# (CI `pnpm integration`, after check-m6-integration.sh).
#
# Mirrors scripts/check-m6-integration.sh: boots the `core` profile
# ONCE (Mosquitto is in the core profile for M6), runs migrations
# for ALL services including telemetry + the demo seed, then runs
# all m7 API suites in sequence on the one stack, prints PASS/FAIL,
# and always tears the stack down again (trap, `down -v`). The
# per-check gate scripts (scripts/check-m7-*.sh) stay separate.
# Exits non-zero on any failure.
#
# Suite order: m7-seed first (asserts the seeded recall case
# TH-000001 and its warranty record), then m7-recall, m7-block,
# m7-warranty, m7-resale, m7-refund. Every later suite builds its
# own finished item/component/lots/orders under unique per-run
# codes and reads stock/money baselines at runtime, so they
# tolerate sharing the stack.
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
wait_for "telemetry :3005/health" "http://localhost:3005/health"

echo "== running migrations =="
DATABASE_URL=postgres://platform_user:platform-demo@localhost:5432/platform_db pnpm --filter @factorymesh/platform run migrate
DATABASE_URL=postgres://orders_user:orders-demo@localhost:5432/orders_db pnpm --filter @factorymesh/orders run migrate
DATABASE_URL=postgres://inventory_user:inventory-demo@localhost:5432/inventory_db pnpm --filter @factorymesh/inventory run migrate
DATABASE_URL=postgres://manufacturing_user:manufacturing-demo@localhost:5432/manufacturing_db pnpm --filter @factorymesh/manufacturing run migrate
DATABASE_URL=postgres://finance_user:finance-demo@localhost:5432/finance_db pnpm --filter @factorymesh/finance run migrate
DATABASE_URL=postgres://purchasing_user:purchasing-demo@localhost:5432/purchasing_db pnpm --filter @factorymesh/purchasing run migrate
DATABASE_URL=postgres://telemetry_user:telemetry-demo@localhost:5432/telemetry_db pnpm --filter @factorymesh/telemetry run migrate

echo "== seeding demo data =="
node scripts/seed-demo.mjs

for suite in m7-seed m7-recall m7-block m7-warranty m7-resale m7-refund; do
  echo "== running $suite suite =="
  pnpm --filter @factorymesh/integration exec vitest run --fileParallelism=false "src/$suite.spec.ts"
done

echo ""
echo "PASS: all M7 integration suites passed"
