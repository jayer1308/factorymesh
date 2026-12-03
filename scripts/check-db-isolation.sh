#!/bin/bash
# FactoryMesh M0 — database isolation gate.
#
# Starts only postgres, then verifies per service role:
#   (a) connecting to its OWN database succeeds;
#   (b) connecting to every OTHER service database FAILS.
# It also attempts a connection to the `postgres` maintenance database and
# logs the outcome, but does NOT fail on it: the requirement is cross-service
# isolation, and postgres-db access is out of scope.
#
# Passwords come from infra/compose/.env when present, else the same demo
# defaults as docker-compose.yml. Always tears postgres down again
# (trap, `down -v`). Exits non-zero on any unexpected result.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT/infra/compose/docker-compose.yml"
ENV_FILE="$ROOT/infra/compose/.env"

# Load demo passwords from .env when the file exists (same file compose reads).
if [ -f "$ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

SERVICES="orders inventory manufacturing finance telemetry"

db_password() {
  local svc="$1"
  local var
  var="$(printf '%s_DB_PASSWORD' "$(printf '%s' "$svc" | tr 'a-z' 'A-Z')")"
  printf '%s' "${!var:-${svc}-demo}"
}

cleanup() {
  docker compose -f "$COMPOSE_FILE" --profile core down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "== bringing up postgres =="
docker compose -f "$COMPOSE_FILE" --profile core up -d postgres --wait --wait-timeout 300

echo "== waiting for pg_isready =="
for _ in $(seq 1 60); do
  if docker compose -f "$COMPOSE_FILE" --profile core exec -T postgres pg_isready -U postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker compose -f "$COMPOSE_FILE" --profile core exec -T postgres pg_isready -U postgres

FAILURES=0
declare -a ROWS

try_psql() {
  # $1=user $2=database $3=password — prints "ok" or "denied".
  local user="$1" db="$2" pw="$3"
  if docker compose -f "$COMPOSE_FILE" --profile core exec -T postgres \
    env "PGPASSWORD=$pw" psql -U "$user" -d "$db" -c "SELECT 1" >/dev/null 2>&1; then
    printf 'ok'
  else
    printf 'denied'
  fi
}

for svc in $SERVICES; do
  user="${svc}_user"
  own_db="${svc}_db"
  pw="$(db_password "$svc")"

  # (a) Own database must be reachable.
  if [ "$(try_psql "$user" "$own_db" "$pw")" = "ok" ]; then
    ROWS+=("PASS | $user -> $own_db | connect succeeds")
  else
    ROWS+=("FAIL | $user -> $own_db | connect must succeed but was denied")
    FAILURES=$((FAILURES + 1))
  fi

  # (b) Every other service database must refuse the connection.
  for other in $SERVICES; do
    if [ "$svc" != "$other" ]; then
      other_db="${other}_db"
      if [ "$(try_psql "$user" "$other_db" "$pw")" = "denied" ]; then
        ROWS+=("PASS | $user -> $other_db | connect denied")
      else
        ROWS+=("FAIL | $user -> $other_db | connect must be denied but succeeded")
        FAILURES=$((FAILURES + 1))
      fi
    fi
  done

  # Out of scope: the postgres maintenance database. Log only, never fail.
  outcome="$(try_psql "$user" "postgres" "$pw")"
  ROWS+=("INFO | $user -> postgres | connect $outcome (out of scope, logged only)")
done

echo ""
echo "== results =="
printf '%s\n' "${ROWS[@]}"

if [ "$FAILURES" -gt 0 ]; then
  echo ""
  echo "FAIL: $FAILURES check(s) failed"
  exit 1
fi
echo ""
echo "PASS: all DB isolation checks passed"
