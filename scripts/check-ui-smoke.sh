#!/bin/bash
# FactoryMesh M0/M1 — UI smoke gate (CI e2e-smoke job).
#
# Unconditionally installs dependencies (M0 lesson: a partial node_modules
# must never skip the install), builds the contracts package (the BFF
# imports its dist), installs Playwright Chromium only when no chromium
# build is cached yet, brings the `core` profile up, waits for health
# (web, platform, Keycloak), runs migrations + the demo seed, runs the
# Playwright suite (@factorymesh/e2e: M0 smoke + M1 m1-ui), prints the
# result, and always tears the stack down again (trap, `down -v`).
# The seed is required: m1-ui.spec.ts asserts on seeded org data
# (KHO-01, NM-01, KHO-04); without it the org page is empty and every
# UI test fails at its first assertion. Exits non-zero on any failure.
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

echo "== building contracts (the BFF imports its dist) =="
pnpm --filter @factorymesh/contracts run build

# Install Playwright Chromium only when no chromium build is cached yet.
if ! ls ~/.cache/ms-playwright 2>/dev/null | grep -qi chromium; then
  echo "== installing Playwright Chromium =="
  pnpm --filter @factorymesh/e2e exec playwright install chromium
else
  echo "== Playwright Chromium already cached, skipping install =="
fi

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
DATABASE_URL="postgres://finance_user:${FINANCE_DB_PASSWORD:-finance-demo}@localhost:5432/finance_db" pnpm --filter @factorymesh/finance run migrate
DATABASE_URL="postgres://purchasing_user:${PURCHASING_DB_PASSWORD:-purchasing-demo}@localhost:5432/purchasing_db" pnpm --filter @factorymesh/purchasing run migrate
DATABASE_URL="postgres://telemetry_user:${TELEMETRY_DB_PASSWORD:-telemetry-demo}@localhost:5432/telemetry_db" pnpm --filter @factorymesh/telemetry run migrate

echo "== seeding demo data =="
node scripts/seed-demo.mjs

echo "== running Playwright smoke suite =="
set +e
E2E_BASE_URL=http://localhost:3000 pnpm --filter @factorymesh/e2e exec playwright test
PLAYWRIGHT_EXIT=$?
set -e
if [ "$PLAYWRIGHT_EXIT" -ne 0 ]; then
  # The saga is async (outbox -> BullMQ -> consumers); when a Playwright
  # test fails waiting on it, the service logs are the only evidence of
  # where the event chain broke. Dump them BEFORE the EXIT trap tears
  # the stack down (down -v destroys the containers and their logs).
  echo "== Playwright failed (exit $PLAYWRIGHT_EXIT); dumping service logs for diagnosis =="
  docker compose -f "$COMPOSE_FILE" --profile core logs --tail=200 orders inventory finance web || true
  exit "$PLAYWRIGHT_EXIT"
fi

echo ""
echo "PASS: UI smoke passed"
