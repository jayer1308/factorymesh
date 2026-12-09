#!/bin/bash
# FactoryMesh M8 (GOAL-013) — combined integration run for the
# golden scenario (coordinator wires this into `pnpm integration`
# after check-m7-integration.sh).
#
# Mirrors scripts/check-m7-integration.sh: self-installs pnpm when
# it is not on PATH, boots the `core` profile ONCE, runs
# migrations for ALL 7 services including telemetry + the demo
# seed, then runs the m8-golden suite on the one stack, prints
# PASS/FAIL, and always tears the stack down again (trap,
# `down -v`). The per-check gate script
# (scripts/check-m8-golden.sh) stays separate. Exits non-zero on
# any failure.
#
# The golden suite self-isolates (unique items/customer/supplier,
# runtime baselines), so it tolerates sharing the stack; it is
# heavy (500 units, 380 serials), so per the M8 brief it stays
# gate/CI-light — coordinator decides the wiring.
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

# Self-install pnpm when it is not on PATH (gate/CI images may ship
# node+npm only); pinned to the packageManager version.
export PATH="$HOME/.npm-global/bin:$PATH"
if ! command -v pnpm >/dev/null 2>&1; then
  echo "== installing pnpm (not on PATH) =="
  npm install -g --prefix "$HOME/.npm-global" pnpm@10.34.9
fi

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

for suite in m8-golden; do
  echo "== running $suite suite =="
  pnpm --filter @factorymesh/integration exec vitest run --fileParallelism=false "src/$suite.spec.ts"
done

echo ""
echo "PASS: all M8 integration suites passed"
