# infra/compose — FactoryMesh stack

Docker Compose profiles for FactoryMesh (M0-M8). Full operator
instructions: `docs/runbook.md`.

## Why host networking?

The VM this runs on has **no iptables** and `dockerd` runs with
`--iptables=false --bridge=none`, so Docker cannot publish container ports
to the host. Every service therefore uses `network_mode: host` and listens
on a distinct host port. There is intentionally **no `ports:` section**
anywhere in `docker-compose.yml` — with host networking it would be ignored.

## Port map

| Service          | Host port                                                                       | Notes                            |
| ---------------- | ------------------------------------------------------------------------------- | -------------------------------- |
| web (BFF)        | 3000                                                                            |                                  |
| orders           | 3001                                                                            |                                  |
| inventory        | 3002                                                                            |                                  |
| manufacturing    | 3003                                                                            |                                  |
| finance          | 3004                                                                            |                                  |
| telemetry        | 3005                                                                            |                                  |
| simulator health | 3006                                                                            | iot profile                      |
| grafana          | 3007                                                                            | observability profile            |
| platform         | 3008                                                                            | tenants, org tree, members       |
| purchasing       | 3009                                                                            | purchasing + incoming QC         |
| postgres         | 5432                                                                            |                                  |
| redis            | 6379                                                                            |                                  |
| keycloak         | 8080                                                                            | management (health/metrics) 9000 |
| mailpit          | 1025 (SMTP) / 8025 (UI)                                                         |                                  |
| mosquitto        | 1883 (MQTT) / 9001 (WS)                                                         | core + iot profiles              |
| otel-collector   | 4317 (OTLP gRPC) / 4318 (OTLP HTTP) / 8889 (Prometheus export) / 13133 (health) | observability profile            |
| prometheus       | 9090                                                                            | observability profile            |

## Start

```sh
cp infra/compose/.env.example infra/compose/.env   # demo credentials only
docker compose -f infra/compose/docker-compose.yml --profile core up -d --wait --build --wait-timeout 600
docker compose -f infra/compose/docker-compose.yml --profile core --profile iot up -d --wait --build --wait-timeout 600
docker compose -f infra/compose/docker-compose.yml --profile core --profile iot --profile observability up -d --wait --build --wait-timeout 600
# then migrations + seed: see docs/runbook.md
```

Profiles:

- `core` — web, keycloak, orders, inventory, manufacturing, finance,
  telemetry, platform, purchasing, mosquitto, postgres, redis, mailpit.
- `iot` — adds simulator (mosquitto is already in core since M6).
- `load` — pinned k6 harness only (run, not up; see scripts/load/README.md).
- `observability` — adds otel-collector, prometheus, grafana.

Or run the gate checks from the repo root:

```sh
pnpm integration   # compose up + /health + /ready checks, then DB isolation
pnpm e2e-smoke     # compose up + Playwright smoke against the web UI
```

## Memory tuning

The stack is tuned for a small VM, not for the acceptance budget (8 vCPU /
16 GiB). Postgres runs with `shared_buffers=64MB` and `max_connections=50`;
Redis is capped at 128 MB (`allkeys-lru`, no AOF); Keycloak's JVM is capped
at 512 MB (`JAVA_OPTS_APPEND=-Xms256m -Xmx512m`). If services are OOM-killed,
raise these in `docker-compose.yml` (and record the change).

## Egress proxy and image builds

Image pulls and in-image builds go through the MITM egress proxy. The
compose file passes only the credential-less proxy host URL
(`http://hatch-egress-proxy:3128`) as build args — the proxy password
rotates and must never be committed. The Dockerfiles probe the proxy host
with `nc` before using it: when the proxy answers (the sandbox), the
install runs through it with certificate verification disabled for that
step only (`npm_config_strict_ssl=false`, because the proxy MITMs TLS);
when the proxy does not answer (for example GitHub Actions runners) the
install runs direct with strict SSL. No secret file is needed anywhere.

## Service images provide wget via busybox

The `/health` healthchecks of the five business services, web, and the
simulator use `wget` inside the container. It comes from busybox, which
is part of the `node:24-alpine` base image — the Dockerfiles do not need
to install it. The same applies to mailpit (Alpine, has wget),
prometheus (busybox, has wget), and grafana (Alpine, has wget). Two
images do **not** have any HTTP client, and their healthchecks are
adapted — do not "fix" them back to curl:

- **Keycloak**: the image has no curl/wget. Its healthcheck is a bash
  `/dev/tcp` probe of the management port (9000). The real readiness
  endpoint is still `http://localhost:9000/health/ready`
  (`KC_HEALTH_ENABLED=true`) and is curled from the host by
  `scripts/check-compose.sh`.
- **OTel Collector**: the contrib image is `FROM scratch` — no shell, no
  curl, no wget at all — so it has no in-container healthcheck. Probe its
  readiness from the host at `http://localhost:13133/`.

## Keycloak: start-dev (demo only)

`keycloak` runs `start-dev` with an embedded H2 database and the demo
realm imported at startup. This remained the M8 state (simulators/demo
only, no production deployment); production `start` mode (explicit
hostname, TLS, external PostgreSQL database) is required before any
shared/acceptance environment. Runtime-created Keycloak users/sessions do
not survive container recreation.

## Database isolation

`init-db.sh` (mounted into `/docker-entrypoint-initdb.d`, runs once on
first boot of an empty `pgdata` volume) creates one database + one login
role per service (`orders_db` / `orders_user`, and so on), revokes CONNECT
from PUBLIC on each service database, and grants CONNECT + CREATE on a
database to its own role only. Passwords come from the environment
(`ORDERS_DB_PASSWORD`, … — see `.env.example`); nothing is hardcoded.
Verify with `bash scripts/check-db-isolation.sh`.

## Reset

```sh
docker compose -f infra/compose/docker-compose.yml --profile core --profile iot --profile observability down -v
```

`down -v` removes the `pgdata` and `filedata` volumes. The next `up`
re-runs `init-db.sh` on a fresh database. (The gate scripts do this
automatically via a trap.)
