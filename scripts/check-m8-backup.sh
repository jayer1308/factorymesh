#!/bin/bash
# FactoryMesh M8 (GOAL-013) — m8-backup gate (brief-m8 R-4:
# backup/restore into a fresh environment; money, stock, genealogy
# (serial<->lot) and pending events match the source exactly).
#
# GATE-ONLY, not CI (full stack boot + dump/restore of all 7 service
# databases).
#
# "Fresh environment" semantics, honestly scoped: every compose
# service uses host networking with fixed ports, so a second compose
# project cannot run beside the first on one host. The fresh
# environment here is therefore a set of brand-new EMPTY databases
# (<svc>_db_m8restore_<suffix>, no schema, no rows) created in the
# same PostgreSQL cluster, restored solely from pg_dump custom-format
# archives, and compared against the quiesced source. That proves the
# archives are complete and self-contained at the database level; it
# does not prove a cold-host install (that is the runbook, R-5). A
# restored-DB app-boot smoke (orders image against the restored
# orders_db on :3099) closes most of the remaining gap. Roles
# (<svc>_user) must pre-exist in the target cluster — init-db.sh
# creates them on first boot; the dump restores object ownership/ACLs
# onto those roles. Keycloak state is NOT in scope: its realm is
# re-imported from infra/compose/keycloak/realm.json at startup and
# demo sessions are not backup data. Redis is not backed up either:
# pending events live in the service outboxes (PostgreSQL), which IS
# in scope and compared explicitly.
#
# Flow: bring up core, migrate, seed-demo (money collection + ledger,
# stock + lots, serials SEED-TH-001..003 <-> LOT-SEED-TH, recall),
# stop Redis and plant one unpublished outbox marker per
# orders/inventory/finance (pending-event evidence that cannot drain
# before the dump), quiesce all app services, pg_dump all 7 service
# DBs, restore into fresh DBs, then compare EXACTLY:
#   - every public table in every DB: row count + md5 of all rows
#     (ordered row text), source vs restored;
#   - named invariants: finance money sums by kind/status, inventory
#     stock/lot/movement sums, manufacturing serial<->lot genealogy
#     lines, unpublished outbox event ids per DB.
# Comparison artifact: ${M8_ARTIFACT_DIR:-<repo>/artifacts/m8}/
# restore-comparison-run.md (printed here, kept on failure too).
# Restored DBs are dropped after a successful compare + boot smoke;
# the stack is always torn down (trap, `down -v`).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT/infra/compose/docker-compose.yml"
ENV_FILE="$ROOT/infra/compose/.env"
ARTIFACT_DIR="${M8_ARTIFACT_DIR:-$ROOT/artifacts/m8}"
mkdir -p "$ARTIFACT_DIR"
REPORT="$ARTIFACT_DIR/restore-comparison-run.md"
SUFFIX="$(date +%Y%m%d%H%M%S)$RANDOM"
WORK="$(mktemp -d)"
SERVICES="orders inventory manufacturing finance telemetry platform purchasing"
APP_SERVICES="web orders purchasing inventory manufacturing finance telemetry platform"
BOOT_CONTAINER="m8-restore-orders-$SUFFIX"

cleanup() {
  docker rm -f "$BOOT_CONTAINER" >/dev/null 2>&1 || true
  docker compose -f "$COMPOSE_FILE" --profile core down -v >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# Demo passwords from .env when present, else the compose defaults.
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

compose() {
  docker compose -f "$COMPOSE_FILE" --profile core "$@"
}

# Read-only SQL as the cluster superuser inside the postgres container.
psql_db() {
  local db="$1" sql="$2"
  compose exec -T postgres psql -U postgres -d "$db" -v ON_ERROR_STOP=1 -Atc "$sql"
}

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

echo "== bringing up core profile =="
compose up -d --wait --build --wait-timeout 600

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

echo "== seeding demo data (money, stock/lots, serial<->lot genealogy, recall) =="
node scripts/seed-demo.mjs

echo "== planting pending outbox markers (Redis stopped so they cannot drain) =="
compose stop redis
for svc in orders inventory finance; do
  psql_db "${svc}_db" \
    "INSERT INTO outbox (event_id, aggregate_type, aggregate_id, event_type, payload)
     VALUES ('m8-backup-$SUFFIX-$svc', 'm8-backup-marker', 'm8-backup-$SUFFIX',
             'm8.backup.marker',
             '{\"eventId\":\"m8-backup-$SUFFIX-$svc\",\"marker\":\"$SUFFIX\"}'::jsonb)
     ON CONFLICT (event_id) DO NOTHING" >/dev/null
  pending="$(psql_db "${svc}_db" \
    "SELECT count(*) FROM outbox WHERE event_id = 'm8-backup-$SUFFIX-$svc' AND published_at IS NULL")"
  if [ "$pending" != "1" ]; then
    echo "FAIL: pending marker for $svc not planted (count=$pending)"
    exit 1
  fi
done
echo "pending markers planted in orders/inventory/finance outboxes"

echo "== quiescing app services for a consistent dump =="
# shellcheck disable=SC2086
compose stop $APP_SERVICES

{
  echo "# M8 restore comparison (gate run artifact)"
  echo ""
  echo "Run suffix: $SUFFIX · started: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "Source: seeded core stack, quiesced. Target: fresh empty databases"
  echo "<svc>_db_m8restore_$SUFFIX in the same cluster (host networking"
  echo "forbids a second compose project on one host — see script header)."
  echo ""
  echo "| database | dump bytes | dump sha256 (first 16) | tables | fingerprint |"
  echo "|---|---:|---|---:|---|"
} >"$REPORT"

# Exact fingerprint of one database: one "table|count|md5" line per
# public base table, md5 over every row's text in sorted order. Seed
# scale is small, so hashing full row text is cheap and exact.
fingerprint() {
  local db="$1" table
  psql_db "$db" \
    "SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
      ORDER BY table_name" |
    while IFS= read -r table; do
      [ -n "$table" ] || continue
      printf '%s|' "$table"
      psql_db "$db" \
        "SELECT count(*) || '|' ||
                coalesce(md5(string_agg(t::text, E'\\n' ORDER BY t::text)), 'empty')
           FROM \"$table\" t"
    done
}

# Named invariants per database (the R-4 evidence a human reads).
invariants() {
  local svc="$1" db="$2"
  case "$svc" in
    finance)
      psql_db "$db" "SELECT 'ledger|' || kind || '|' || count(*) || '|' || sum(amount)
                       FROM money_ledger_entries GROUP BY kind ORDER BY kind"
      psql_db "$db" "SELECT 'collections|' || status || '|' || count(*) || '|' || sum(amount)
                       FROM collections GROUP BY status ORDER BY status"
      psql_db "$db" "SELECT 'payments|' || status || '|' || count(*) || '|' || sum(amount)
                       FROM payments GROUP BY status ORDER BY status"
      ;;
    inventory)
      psql_db "$db" "SELECT 'stock|rows=' || count(*) || '|on_hand=' || coalesce(sum(on_hand),0)
                            || '|reserved=' || coalesce(sum(reserved),0) FROM stock"
      psql_db "$db" "SELECT 'stock_lots|rows=' || count(*) || '|qty_on_hand=' || coalesce(sum(qty_on_hand),0)
                            || '|qty_allocated=' || coalesce(sum(qty_allocated),0)
                            || '|qty_qc_hold=' || coalesce(sum(qty_qc_hold),0) FROM stock_lots"
      psql_db "$db" "SELECT 'movements|' || kind || '|' || count(*) || '|' || sum(qty)
                       FROM stock_movements GROUP BY kind ORDER BY kind"
      ;;
    manufacturing)
      psql_db "$db" "SELECT 'genealogy|' || s.serial || '|' || scl.lot_code || '|' || scl.qty
                       FROM serial_consumed_lots scl
                       JOIN serials s ON s.id = scl.serial_id
                      ORDER BY s.serial, scl.lot_code"
      psql_db "$db" "SELECT 'serials|rows=' || count(*) FROM serials"
      psql_db "$db" "SELECT 'recall_serials|rows=' || count(*) FROM recall_serials"
      ;;
    orders)
      psql_db "$db" "SELECT 'orders|' || status || '|' || count(*)
                       FROM sales_orders GROUP BY status ORDER BY status"
      ;;
  esac
  # Pending events: every service DB has an outbox with published_at.
  psql_db "$db" "SELECT 'pending_outbox|' || event_id FROM outbox
                  WHERE published_at IS NULL ORDER BY event_id"
}

failures=0
for svc in $SERVICES; do
  src="${svc}_db"
  dst="${svc}_db_m8restore_$SUFFIX"
  dump="$WORK/$src.dump"

  echo "== $svc: pg_dump $src =="
  compose exec -T postgres pg_dump -U postgres -d "$src" --format=custom >"$dump"
  bytes="$(stat -c %s "$dump")"
  sha="$(sha256sum "$dump" | cut -c1-16)"
  if [ "$bytes" -eq 0 ]; then
    echo "FAIL: empty dump for $src"
    failures=$((failures + 1))
    continue
  fi

  echo "== $svc: restore into fresh $dst =="
  psql_db postgres "DROP DATABASE IF EXISTS \"$dst\" WITH (FORCE)" >/dev/null
  psql_db postgres "CREATE DATABASE \"$dst\"" >/dev/null
  compose exec -T postgres pg_restore -U postgres -d "$dst" --exit-on-error <"$dump"

  fingerprint "$src" >"$WORK/$svc.src.fp"
  fingerprint "$dst" >"$WORK/$svc.dst.fp"
  invariants "$svc" "$src" >"$WORK/$svc.src.inv"
  invariants "$svc" "$dst" >"$WORK/$svc.dst.inv"
  tables="$(wc -l <"$WORK/$svc.src.fp" | tr -d ' ')"

  verdict="MATCH"
  if ! diff -u "$WORK/$svc.src.fp" "$WORK/$svc.dst.fp" >"$WORK/$svc.fp.diff"; then
    verdict="MISMATCH (fingerprint)"
    failures=$((failures + 1))
    echo "FAIL: $svc fingerprint mismatch:"
    cat "$WORK/$svc.fp.diff"
  fi
  if ! diff -u "$WORK/$svc.src.inv" "$WORK/$svc.dst.inv" >"$WORK/$svc.inv.diff"; then
    verdict="MISMATCH (invariants)"
    failures=$((failures + 1))
    echo "FAIL: $svc invariant mismatch:"
    cat "$WORK/$svc.inv.diff"
  fi
  echo "| $src -> $dst | $bytes | $sha | $tables | $verdict |" >>"$REPORT"
  {
    echo ""
    echo "## $svc invariants (source = restored: $verdict)"
    echo ""
    echo '```'
    cat "$WORK/$svc.src.inv"
    echo '```'
  } >>"$REPORT"
  echo "$svc: $verdict ($tables tables, dump $bytes bytes)"
done

if [ "$failures" -ne 0 ]; then
  echo "" >>"$REPORT"
  echo "RESULT: FAIL ($failures mismatch(es)) — restored DBs kept until teardown." >>"$REPORT"
  echo "== restore comparison artifact: $REPORT =="
  cat "$REPORT"
  echo "FAIL: m8-backup comparison failed"
  exit 1
fi

echo "== app-boot smoke: orders image against restored orders_db on :3099 =="
orders_image="$(compose images -q orders | head -n 1)"
if [ -z "$orders_image" ]; then
  echo "FAIL: could not resolve orders image id"
  exit 1
fi
docker run -d --name "$BOOT_CONTAINER" --network host \
  -e DATABASE_URL="postgres://orders_user:${ORDERS_DB_PASSWORD:-orders-demo}@localhost:5432/orders_db_m8restore_$SUFFIX" \
  -e REDIS_URL="redis://localhost:6379" \
  -e INVENTORY_URL="http://localhost:3002" \
  -e MANUFACTURING_URL="http://localhost:3003" \
  -e PORT="3099" \
  "$orders_image" >/dev/null
boot_ok=0
for _ in $(seq 1 60); do
  if curl -fsS --max-time 5 "http://localhost:3099/health" >/dev/null 2>&1; then
    boot_ok=1
    break
  fi
  sleep 1
done
if [ "$boot_ok" -ne 1 ]; then
  echo "FAIL: orders did not become healthy against restored DB; container logs:"
  docker logs "$BOOT_CONTAINER" 2>&1 | tail -n 50 || true
  exit 1
fi
echo "orders healthy against restored orders_db"
docker rm -f "$BOOT_CONTAINER" >/dev/null

echo "== dropping restored databases =="
for svc in $SERVICES; do
  psql_db postgres "DROP DATABASE IF EXISTS \"${svc}_db_m8restore_$SUFFIX\" WITH (FORCE)" >/dev/null
done

{
  echo ""
  echo "App-boot smoke: orders image healthy on :3099 against restored orders_db."
  echo ""
  echo "RESULT: PASS — money, stock, genealogy and pending events exact after restore."
} >>"$REPORT"

echo ""
echo "== restore comparison artifact: $REPORT =="
cat "$REPORT"
echo ""
echo "PASS: m8-backup passed"
