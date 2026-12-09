#!/bin/bash
# FactoryMesh M8 (GOAL-013) — m8-faults gate (brief-m8 R-3: fault
# injection 1-6 — worker kill, Redis down 60s, payment
# timeout-after-accept, inventory death, poison events, device
# offline — each recovers <=5min after heal with no lost/duplicated
# money, stock or events).
#
# GATE-ONLY, not CI: the suite stops/kills compose services and holds
# Redis down for a real 60s, so it runs in the Codespace gate-runner
# only (quota: expected ~4-6 min of fault time on top of stack boot).
#
# Mirrors scripts/check-m7-recall.sh for stack bring-up: installs
# dependencies, builds contracts + test-support, brings the `core`
# profile up, waits for health, runs migrations for ALL services,
# runs the demo seed, then runs tests/integration/src/m8-faults.spec.ts
# which drives docker compose itself (kill/stop/up per fault) and
# writes the per-fault timeline artifact to
# ${M8_ARTIFACT_DIR:-<repo>/artifacts/m8}/resilience-timeline.{json,md}.
# The timeline is printed here even on failure; the stack is always
# torn down again (trap, `down -v`). Exits non-zero on any failure.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT/infra/compose/docker-compose.yml"
ENV_FILE="$ROOT/infra/compose/.env"
export M8_ARTIFACT_DIR="${M8_ARTIFACT_DIR:-$ROOT/artifacts/m8}"
mkdir -p "$M8_ARTIFACT_DIR"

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

echo "== running m8-faults suite (faults 1-6, drives compose) =="
set +e
pnpm --filter @factorymesh/integration exec vitest run --fileParallelism=false src/m8-faults.spec.ts
rc=$?
set -e

echo ""
echo "== resilience timeline artifact: $M8_ARTIFACT_DIR/resilience-timeline.md =="
if [ -f "$M8_ARTIFACT_DIR/resilience-timeline.md" ]; then
  cat "$M8_ARTIFACT_DIR/resilience-timeline.md"
else
  echo "(no timeline artifact was written — suite failed before fault 1)"
fi

if [ "$rc" -ne 0 ]; then
  echo "FAIL: m8-faults failed (vitest exit $rc)"
  exit "$rc"
fi

echo ""
echo "PASS: m8-faults passed"
