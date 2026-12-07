#!/bin/bash
# FactoryMesh M0 — PostgreSQL first-boot initialisation.
#
# Runs once, as the superuser, from /docker-entrypoint-initdb.d (see
# docker-compose.yml). Creates one database + one login role per business
# service and isolates them: a service role can CONNECT to its own database
# only, never to another service's database.
#
# Passwords come from the container environment (ORDERS_DB_PASSWORD, ...),
# never from this file. Demo defaults are per-service "<service>-demo" and
# must match the DATABASE_URL defaults in docker-compose.yml.
#
# Why REVOKE ... FROM PUBLIC matters: a fresh database grants CONNECT to
# PUBLIC, so a per-user `REVOKE CONNECT ... FROM <user>` alone would NOT
# isolate anything (the user keeps the privilege via PUBLIC). The isolation
# is therefore: REVOKE CONNECT FROM PUBLIC on each service database, then
# GRANT CONNECT + CREATE on that database to its own role only. The
# `postgres` maintenance database is deliberately left untouched.
#
# Idempotent-ish: every CREATE is guarded by an existence check, so a
# re-run on an already-initialised data directory is a no-op.
set -e

: "${POSTGRES_USER:=postgres}"
: "${POSTGRES_DB:=postgres}"

SERVICES="orders inventory manufacturing finance telemetry platform purchasing"

for svc in $SERVICES; do
  pw_var="$(printf '%s_DB_PASSWORD' "$(printf '%s' "$svc" | tr 'a-z' 'A-Z')")"
  pw="${!pw_var:-${svc}-demo}"

  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    -v db="${svc}_db" -v usr="${svc}_user" -v pw="$pw" <<'EOSQL'
-- Create the database if it does not exist yet. CREATE DATABASE cannot run
-- inside a transaction block, so it is generated and executed via \gexec.
SELECT format('CREATE DATABASE %I', :'db')
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'db')\gexec

-- Create the login role if it does not exist yet. Generated and executed
-- via \gexec, the same pattern as CREATE DATABASE above. NOTE: psql does
-- NOT interpolate :'var' inside a dollar-quoted DO block — the literal
-- text reaches the server and fails with a syntax error — so the role
-- must be created this way, never via DO $$ ... :'usr' ... $$.
SELECT format('CREATE USER %I WITH LOGIN PASSWORD %L', :'usr', :'pw')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'usr')\gexec

-- Isolate: nobody except the owning role may connect to this database.
REVOKE CONNECT ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT, CREATE ON DATABASE :"db" TO :"usr";
EOSQL

  # The owning role also needs USAGE + CREATE on its own database's public
  # schema. PostgreSQL 15+ no longer lets non-owners create objects in
  # public, and CONNECT + CREATE ON DATABASE alone does not cover it:
  # without this grant `pnpm migrate` fails with "permission denied for
  # schema public". This must run connected to the service database
  # itself (the grant targets that database's public schema).
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "${svc}_db" \
    -v usr="${svc}_user" <<'EOSQL'
GRANT USAGE, CREATE ON SCHEMA public TO :"usr";
EOSQL
done

# Defence in depth: also revoke any direct CONNECT grant each role might
# hold on the other services' databases (no-op with a warning when there is
# nothing to revoke; ON_ERROR_STOP does not trip on warnings).
for svc in $SERVICES; do
  for other in $SERVICES; do
    if [ "$svc" != "$other" ]; then
      psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
        -v usr="${svc}_user" -v db="${other}_db" <<'EOSQL'
REVOKE CONNECT ON DATABASE :"db" FROM :"usr";
EOSQL
    fi
  done
done
