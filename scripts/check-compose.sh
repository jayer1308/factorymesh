#!/bin/bash
# FactoryMesh M0 — core compose gate.
#
# Brings the `core` profile up (building service images), checks every
# service's /health (+ /ready where the service exposes it), Keycloak's
# readiness endpoint, Redis PING, and Mailpit's UI, prints a PASS/FAIL
# table, and always tears the stack down again (trap, `down -v`).
#
# Base images must already be present in the daemon (the coordinator loads
# them); service images are built here. Exits non-zero on any failure.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT/infra/compose/docker-compose.yml"

cleanup() {
  docker compose -f "$COMPOSE_FILE" --profile core down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "== bringing up core profile =="
docker compose -f "$COMPOSE_FILE" --profile core up -d --wait --build --wait-timeout 600

FAILURES=0
declare -a ROWS

check_url() {
  local name="$1" url="$2"
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$url" || true)"
  if [ "$code" = "200" ]; then
    ROWS+=("PASS | $name | $url -> 200")
  else
    ROWS+=("FAIL | $name | $url -> ${code:-unreachable}")
    FAILURES=$((FAILURES + 1))
  fi
}

# Five business services: /health and /ready. Web: /health only.
for entry in "orders 3001" "inventory 3002" "manufacturing 3003" "finance 3004" "telemetry 3005"; do
  name="${entry%% *}"
  port="${entry##* }"
  check_url "$name /health" "http://localhost:$port/health"
  check_url "$name /ready" "http://localhost:$port/ready"
done
check_url "web /health" "http://localhost:3000/health"

# Keycloak readiness on the management port (9000).
check_url "keycloak /health/ready" "http://localhost:9000/health/ready"

# Mailpit UI.
check_url "mailpit UI" "http://localhost:8025/"

# Redis PING via the container (expect PONG).
if [ "$(docker compose -f "$COMPOSE_FILE" --profile core exec -T redis redis-cli ping 2>/dev/null)" = "PONG" ]; then
  ROWS+=("PASS | redis ping | redis-cli ping -> PONG")
else
  ROWS+=("FAIL | redis ping | redis-cli ping -> not PONG")
  FAILURES=$((FAILURES + 1))
fi

echo ""
echo "== results =="
printf '%s\n' "${ROWS[@]}"

if [ "$FAILURES" -gt 0 ]; then
  echo ""
  echo "FAIL: $FAILURES check(s) failed"
  exit 1
fi
echo ""
echo "PASS: all core checks passed"
