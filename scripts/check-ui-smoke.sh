#!/bin/bash
# FactoryMesh M0 — UI smoke gate.
#
# Installs dependencies if needed, installs Playwright Chromium only when no
# chromium build is cached yet, brings the `core` profile up, waits for the
# web BFF, runs the Playwright smoke suite (@factorymesh/e2e), prints the
# result, and always tears the stack down again (trap, `down -v`).
# Exits non-zero on any failure.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT/infra/compose/docker-compose.yml"

cleanup() {
  docker compose -f "$COMPOSE_FILE" --profile core down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT

cd "$ROOT"

if [ ! -d "$ROOT/node_modules" ]; then
  echo "== installing dependencies =="
  pnpm install --frozen-lockfile
fi

# Install Playwright Chromium only when no chromium build is cached yet.
if ! ls ~/.cache/ms-playwright 2>/dev/null | grep -qi chromium; then
  echo "== installing Playwright Chromium =="
  pnpm --filter @factorymesh/e2e exec playwright install chromium
else
  echo "== Playwright Chromium already cached, skipping install =="
fi

echo "== bringing up core profile =="
docker compose -f "$COMPOSE_FILE" --profile core up -d --wait --build --wait-timeout 600

echo "== waiting for web :3000 =="
for _ in $(seq 1 120); do
  if curl -fsS --max-time 5 http://localhost:3000/health >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
curl -fsS --max-time 10 http://localhost:3000/health >/dev/null

echo "== running Playwright smoke suite =="
E2E_BASE_URL=http://localhost:3000 pnpm --filter @factorymesh/e2e exec playwright test

echo ""
echo "PASS: UI smoke passed"
