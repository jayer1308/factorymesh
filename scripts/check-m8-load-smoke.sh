#!/bin/bash
# FactoryMesh M8 (GOAL-013, R-6 / CHK-7) — load harness scaled smoke.
#
# LOAD HONESTY: the acceptance bar (API 100 VU x 20 min, p95 read
# <=500 ms, p95 write <=1 s, errors <1%; IoT 100 devices x 1 msg/s x
# 30 min) is specified for 8 vCPU / 16 GiB (docs/fixture-oracle.md).
# This VM (1.5 shared CPUs) and the gate Codespace (4 cores) are below
# that budget, so the bar is NOT EVALUABLE here. This script runs the
# real k6 harness at scaled size (API 10 VU x 60 s; IoT 5 devices x
# 20 s), prints the measured p95 / error rate / readings delta, and
# asserts only that the harness ran with a sane error rate. It never
# claims, lowers, or fabricates the acceptance bar.
#
# Self-preparing (gate checks run in isolated clones; APOS beta.2
# auto-prepares npm only, not pnpm — intervention 4 lesson): installs
# dependencies, builds contracts, brings up the minimal proven stack
# subset for the authenticated order + telemetry flows (postgres,
# redis, keycloak, platform, orders, inventory, finance, telemetry,
# mosquitto — no web/mailpit/manufacturing/purchasing/simulator
# containers), migrates all seven service DBs, seeds demo data, runs
# k6 from the pinned grafana/k6 image (compose profile "load"), and
# always tears down (trap, down -v). Exits non-zero on any failure.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT/infra/compose/docker-compose.yml"
ENV_FILE="$ROOT/infra/compose/.env"
TENANT_ID="10000000-0000-4000-8000-000000000001"
SERVICES="postgres redis keycloak platform orders inventory finance telemetry mosquitto"
OUT_DIR="$(mktemp -d)"

cleanup() {
  docker compose -f "$COMPOSE_FILE" --profile core --profile load down -v >/dev/null 2>&1 || true
  rm -rf "$OUT_DIR"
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

echo "== NOT EVALUABLE: acceptance load bar needs 8 vCPU/16 GiB; this is a scaled smoke =="
echo "== installing dependencies =="
pnpm install --frozen-lockfile

echo "== building contracts (migrations/services import its dist) =="
pnpm --filter @factorymesh/contracts run build

echo "== bringing up minimal stack subset =="
# shellcheck disable=SC2086
docker compose -f "$COMPOSE_FILE" --profile core up -d --wait --build --wait-timeout 600 $SERVICES

wait_for "platform :3008/health" "http://localhost:3008/health"
wait_for "keycloak :9000/health/ready" "http://localhost:9000/health/ready"
wait_for "orders :3001/health" "http://localhost:3001/health"
wait_for "inventory :3002/health" "http://localhost:3002/health"
wait_for "finance :3004/health" "http://localhost:3004/health"
wait_for "telemetry :3005/health" "http://localhost:3005/health"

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

# Demo owner password: read from test-support (single source), never
# echoed, passed to k6 via env only.
LOAD_PASSWORD="$(python3 - <<'PY'
import re, sys
src = open("packages/test-support/src/auth.ts").read()
m = re.search(r'ownerT1:\s*\{[^}]*password:\s*"([^"]+)"', src)
if not m:
    sys.exit("ownerT1 demo password not found in packages/test-support/src/auth.ts")
print(m.group(1))
PY
)"
export LOAD_PASSWORD

echo "== API load smoke: 10 VU x 60s (warm-up 10s), 60/25/15 mix =="
# --user 0: gate checks run in an isolated worktree under /tmp,
# whose default ACL makes the bind-mounted /scripts unreadable
# to the k6 image user (stat permission denied, CHK-7 gate RED).
# Root in the throwaway smoke container only reads the scripts.
docker compose -f "$COMPOSE_FILE" --profile load run --rm -T --user 0 \
  -e LOAD_PROFILE=smoke -e VUS=10 -e DURATION_SECONDS=60 -e WARMUP_SECONDS=10 \
  -e LOAD_PASSWORD -e TENANT_ID="$TENANT_ID" \
  k6 run /scripts/api-load.js 2>&1 | tee "$OUT_DIR/api.log"

python3 - "$OUT_DIR/api.log" <<'PY'
import re, sys
log = open(sys.argv[1]).read()
m = re.search(r"LOADSMOKE .*iterations=(\d+) errorRate=([\d.]+) "
              r"p95ListMs=([\d.]+) p95DetailMs=([\d.]+) p95WriteMs=([\d.]+)", log)
if not m:
    sys.exit("FAIL: no LOADSMOKE measured line in k6 output (harness did not report)")
iterations, error_rate = int(m.group(1)), float(m.group(2))
print(f"measured: iterations={iterations} errorRate={error_rate} "
      f"p95ListMs={m.group(3)} p95DetailMs={m.group(4)} p95WriteMs={m.group(5)}")
if iterations <= 0:
    sys.exit("FAIL: k6 ran zero iterations")
if error_rate >= 0.05:
    sys.exit(f"FAIL: scaled-smoke error rate {error_rate} >= 0.05 (harness/stack unhealthy)")
print("PASS: API harness ran at scaled size with sane error rate")
PY

echo "== IoT load smoke: 5 devices x 1 msg/s x 20s (simulator publishes, k6 measures) =="
# start-seq from the clock so a rerun on a lived-in DB is not deduped away.
START_SEQ=$(( $(date +%s) % 1000000 + 1000 ))
pnpm --filter @factorymesh/telemetry run simulator -- \
  --broker mqtt://localhost:1883 --tenant "$TENANT_ID" \
  --devices 5 --prefix load-sim --machine-prefix LOAD-MAY \
  --seconds 20 --interval-ms 1000 --seed 42 --start-seq "$START_SEQ" \
  >"$OUT_DIR/simulator.log" 2>&1 &
SIM_PID=$!
docker compose -f "$COMPOSE_FILE" --profile load run --rm -T --user 0 \
  -e LOAD_PROFILE=smoke -e DEVICES=5 -e DURATION_SECONDS=20 \
  -e LOAD_PASSWORD -e TENANT_ID="$TENANT_ID" \
  k6 run /scripts/iot-load.js 2>&1 | tee "$OUT_DIR/iot.log"
wait "$SIM_PID"
cat "$OUT_DIR/simulator.log"

python3 - "$OUT_DIR/iot.log" <<'PY'
import re, sys
log = open(sys.argv[1]).read()
m = re.search(r"IOTLOAD .*expectedUnique=(\d+) readingsDelta=(\d+) "
              r"duplicatesDelta=(\d+) quarantinedDelta=(\d+)", log)
if not m:
    sys.exit("FAIL: no IOTLOAD measured line in k6 output (harness did not report)")
expected, readings = int(m.group(1)), int(m.group(2))
print(f"measured: expectedUnique={expected} readingsDelta={readings} "
      f"duplicatesDelta={m.group(3)} quarantinedDelta={m.group(4)}")
if readings < expected * 0.9:
    sys.exit(f"FAIL: readings delta {readings} < 90% of expected {expected}")
print("PASS: IoT harness ran at scaled size, ingestion kept up")
PY

echo ""
echo "NOT EVALUABLE: scaled smoke measured above; the acceptance load bar"
echo "(100 VU x 20 min p95 read <=500ms/write <=1s/errors <1%; IoT 100 devices"
echo "x 1 msg/s x 30 min) requires 8 vCPU/16 GiB and is NOT claimed here."
echo "PASS: m8 load smoke (scaled) passed"
