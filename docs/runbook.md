# FactoryMesh runbook — fresh install, upgrade, backup/restore, operations

M8 (GOAL-013, R-5). Written to be followed from docs alone; the fresh-agent
handover record is `docs/handover-m8.md`. Pinned versions live in
`docs/versions.md`; compose layout and the port map in
`infra/compose/README.md`. Demo credentials only — every password below is a
committed demo default, never a real secret. No `.env` file is tracked.

## Environment honesty (read first)

- **Acceptance budget vs this environment.** The load bar (100 VU, p95 read
  ≤500 ms, p95 write ≤1 s, errors <1%; IoT 100 devices × 1 msg/s × 30 min)
  is specified for 8 vCPU / 16 GiB (`docs/fixture-oracle.md`). The build VM
  (1.5 shared CPUs) and the gate Codespace (4 cores / 16 GB) are below it:
  the bar is **NOT EVALUABLE** here. `scripts/check-m8-load-smoke.sh` runs
  the harness scaled and records measured numbers; it never claims the bar.
- **This VM cannot run the stack.** Docker on the build VM cannot start
  containers (seccomp blocks `setns`); code is built and unit-tested on the
  VM, and every Docker gate runs in the Codespace gate-runner. A normal
  Docker host (below) runs everything directly.
- **Host networking everywhere.** Compose services use
  `network_mode: host` with fixed ports (the VM has no iptables/bridge).
  There is deliberately no `ports:` section. Consequence: only one stack
  per host, and every port in the map must be free before `up`.
- **Simulators only.** Payment/shipping/email/device integrations are
  simulators; there is no production deployment in M8. Keycloak runs
  `start-dev` with the demo realm imported from
  `infra/compose/keycloak/realm.json`; Mosquitto allows anonymous publish.
  Both must be hardened before any shared/acceptance environment.

## Fresh install (Docker host)

Prerequisites: Docker with Compose v2 (with `--wait-timeout` support),
Node.js v24.22.1, git, curl, internet access for image pulls, and pnpm
10.34.9 (pinned in `docs/versions.md` / root `package.json`). If pnpm is
not installed: `npm install -g pnpm@10.34.9` or run it via
`npx --yes pnpm@10.34.9`. Core ports that must be free: 3000-3005, 3008,
3009, 5432, 6379, 8080, 9000, 1025, 8025, 1883, 9001. Allow several GB of
disk for images, build cache and the `pgdata` volume.

```sh
git clone https://github.com/jayer1308/factorymesh.git   # public repo, no auth needed
cd factorymesh
git checkout main   # the ref this runbook ships on; use the release tag/commit you intend to run
pnpm install --frozen-lockfile
pnpm --filter @factorymesh/contracts run build
cp infra/compose/.env.example infra/compose/.env   # demo credentials only
docker compose -f infra/compose/docker-compose.yml --profile core up -d --wait --build --wait-timeout 600
```

If you changed passwords in `infra/compose/.env`, source it **before** the
migration block (`set -a; source infra/compose/.env; set +a`) so the
`${...:-demo}` defaults pick up your values, and export the seven
`<SERVICE>_DATABASE_URL` overrides for the seed (it otherwise assumes demo
defaults): `PLATFORM_DATABASE_URL`, `ORDERS_DATABASE_URL`,
`INVENTORY_DATABASE_URL`, `MANUFACTURING_DATABASE_URL`,
`FINANCE_DATABASE_URL`, `PURCHASING_DATABASE_URL`,
`TELEMETRY_DATABASE_URL`, each
`postgres://<svc>_user:<password>@localhost:5432/<svc>_db` (URL-encode
special characters in passwords). Note `DEMO_*_PASSWORD` in `.env.example`
is documentation only — the Keycloak realm hardcodes demo user passwords;
changing them there has no effect.

Then run migrations for all seven service databases (each service owns its
DB/user; `init-db.sh` created them on first boot of the empty `pgdata`
volume) and seed the deterministic demo data:

```sh
DATABASE_URL="postgres://platform_user:${PLATFORM_DB_PASSWORD:-platform-demo}@localhost:5432/platform_db" pnpm --filter @factorymesh/platform run migrate
DATABASE_URL="postgres://orders_user:${ORDERS_DB_PASSWORD:-orders-demo}@localhost:5432/orders_db" pnpm --filter @factorymesh/orders run migrate
DATABASE_URL="postgres://inventory_user:${INVENTORY_DB_PASSWORD:-inventory-demo}@localhost:5432/inventory_db" pnpm --filter @factorymesh/inventory run migrate
DATABASE_URL="postgres://manufacturing_user:${MANUFACTURING_DB_PASSWORD:-manufacturing-demo}@localhost:5432/manufacturing_db" pnpm --filter @factorymesh/manufacturing run migrate
DATABASE_URL="postgres://finance_user:${FINANCE_DB_PASSWORD:-finance-demo}@localhost:5432/finance_db" pnpm --filter @factorymesh/finance run migrate
DATABASE_URL="postgres://purchasing_user:${PURCHASING_DB_PASSWORD:-purchasing-demo}@localhost:5432/purchasing_db" pnpm --filter @factorymesh/purchasing run migrate
DATABASE_URL="postgres://telemetry_user:${TELEMETRY_DB_PASSWORD:-telemetry-demo}@localhost:5432/telemetry_db" pnpm --filter @factorymesh/telemetry run migrate
node scripts/seed-demo.mjs
```

Verify (all should answer 200; the loop exits non-zero if any fail):

```sh
fail=0
for p in 3000 3001 3002 3003 3004 3005 3008 3009; do curl -fsS http://localhost:$p/health >/dev/null && echo ":$p ok" || { echo ":$p FAIL"; fail=1; }; done
curl -fsS http://localhost:9000/health/ready >/dev/null && echo "keycloak ok" || fail=1
test "$fail" -eq 0
```

Seed sanity: the seed log must not contain `tables not present — skipping`
for core slices (a skipped slice means migrations were missed); exit 0
alone does not prove the seed was complete.

Open the web UI at `http://localhost:3000`. Demo users (one per role) are
defined in `packages/test-support/src/auth.ts` and imported into Keycloak
from the realm file; the tenant owner is `owner-t1@demo.local`.

Optional profiles:

```sh
# IoT simulator container (Mosquitto is already in core since M6)
docker compose -f infra/compose/docker-compose.yml --profile core --profile iot up -d --wait --build --wait-timeout 600
# Observability: otel-collector :4317/:4318, prometheus :9090, grafana :3007
docker compose -f infra/compose/docker-compose.yml --profile core --profile observability up -d --wait --build --wait-timeout 600
# Load harness only (pinned k6; see scripts/load/README.md) — run, not up.
# Requires the seeded stack above; LOAD_PASSWORD is the demo owner password
# from packages/test-support/src/auth.ts.
docker compose -f infra/compose/docker-compose.yml --profile load run --rm -e LOAD_PASSWORD=<demo-owner-password> k6 run /scripts/api-load.js
```

Reset to a clean slate (destroys all data volumes; next `up` re-runs
`init-db.sh`, then migrations + seed again):

```sh
docker compose -f infra/compose/docker-compose.yml --profile core --profile iot --profile observability down -v
```

## Fresh install (Codespace gate-runner)

The gate Codespace is quota-limited (free core-hours) and its disk is too
small for Docker's default storage. The proven recipe, re-applied **every
session** (nothing survives a restart):

1. **Docker-on-/tmp**: bind-mount Docker's storage onto the larger `/tmp`
   disk before starting/using Docker, and remove the `/tmp` default ACL
   (via `python3` `os.removexattr` — `setfacl` is not installed) so
   container file creation does not inherit broken permissions.
2. Move the **pnpm store onto /tmp** as well (same disk pressure).
3. **Pre-warm the build cache outside the gate** (`docker compose build`
   for the needed services) so gate checks do not cold-rebuild inside
   their timeouts; a cold rebuild once exceeded the 20-minute check
   timeout and a full disk corrupted the BuildKit cache (intervention 1).
4. Run the gate, then **stop the Codespace immediately after** the session
   to protect remaining core-hours. Check quota before starting heavy
   suites; keep check scripts as light as their evidence allows.

Exact mount commands are session-specific (device paths differ); the four
steps above are the invariant part — this section is a recipe summary for
the gate operator, not a copy-paste script for a fresh Codespace. Gate
execution itself is APOS (`apos package submit <GOAL> WP-MAIN --commit
<sha>` from `main`, then `apos outcome close`); see `docs/interventions.md`
gate notes for recorded sessions. If Docker storage fills mid-gate,
expect cache-corruption-looking failures with zero assertion failures —
that is environmental, not a product finding; record it as such.

## Upgrade

1. **Back up first** (next section). Migrations are forward-only and
   additive; there are no down-migrations, so rollback = restore the
   backup on the previous commit.
2. Fetch the new commit/tag, then:

   ```sh
   pnpm install --frozen-lockfile
   pnpm --filter @factorymesh/contracts run build
   docker compose -f infra/compose/docker-compose.yml --profile core up -d --wait --build --wait-timeout 600
   ```

3. Re-run all seven migration commands from Fresh install. Migration
   chains are re-runnable on a lived-in database (intervention 9 fixed the
   inventory kind-constraint chain; every other `ADD CONSTRAINT` is
   `IF NOT EXISTS`-guarded) — running them twice is safe and expected.
4. Verify health (Operations below), spot-check money/stock aggregates
   against the pre-upgrade backup comparison, and record commit SHA +
   image versions with the upgrade note.
5. New images must be pinned in `docs/versions.md` with digest;
   `node scripts/check-versions.mjs` enforces compose ↔ versions parity.

## Backup and restore

What is backup data: the seven service PostgreSQL databases (money,
stock, genealogy serial↔lot, and pending events — pending events live in
the service outboxes in PostgreSQL, not in Redis) plus the `filedata`
volume (web uploads). What is **not**: Keycloak state (realm re-imported
from `infra/compose/keycloak/realm.json` at startup; demo sessions are not
data) and Redis (queue/cache; in-flight jobs are re-driven from outboxes
after restore — verify no duplicate money/stock after the first drain).

Backup (quiesce writers first so the seven dumps are mutually
consistent):

Run from the repo root. Never commit the backup directory.

```sh
BACKUP_DIR="backup-$(date +%Y%m%d%H%M%S)"; mkdir -p "$BACKUP_DIR"; cd "$BACKUP_DIR"
docker compose -f ../infra/compose/docker-compose.yml --profile core --profile iot stop web orders inventory manufacturing finance telemetry platform purchasing simulator
for db in platform_db orders_db inventory_db manufacturing_db finance_db purchasing_db telemetry_db; do
  docker compose -f ../infra/compose/docker-compose.yml --profile core exec -T postgres \
    pg_dump -U postgres -d "$db" --format=custom > "$db.dump"
done
docker compose -f ../infra/compose/docker-compose.yml --profile core cp web:/data/files ./filedata
sha256sum *.dump > SHA256SUMS
cd ..
docker compose -f infra/compose/docker-compose.yml --profile core up -d --wait --wait-timeout 600   # restart the stack
```

Restore into a fresh environment (from the repo root, dumps in
`$BACKUP_DIR`):

```sh
docker compose -f infra/compose/docker-compose.yml --profile core up -d --wait postgres
# first boot runs init-db.sh, creating the per-service roles the dumps reference
for db in platform_db orders_db inventory_db manufacturing_db finance_db purchasing_db telemetry_db; do
  docker compose -f infra/compose/docker-compose.yml --profile core exec -T postgres \
    pg_restore -U postgres -d "$db" --exit-on-error < "$BACKUP_DIR/$db.dump"
done
docker compose -f infra/compose/docker-compose.yml --profile core up -d --wait --build --wait-timeout 600
docker compose -f infra/compose/docker-compose.yml --profile core cp "$BACKUP_DIR/filedata/." web:/data/files
```

Then re-run the seven migration commands (no-op if current) and compare
money sums, stock/lot sums, serial↔lot genealogy and unpublished outbox
ids against the source (queries in `docs/restore-comparison.md`) before
opening traffic.

`scripts/check-m8-backup.sh` is the executable proof of exactly this
(dump all seven, restore into brand-new empty databases, exact table +
invariant comparison, restored-DB boot smoke). Its honest scope note:
host networking prevents a second full stack on one host, so the gate
proves archive completeness at the database level; a cold-host install is
this runbook.

## Operations / health checks

| Check                                                                            | Command / endpoint                                                                                                                       | Expect        |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| Stack state                                                                      | `docker compose -f infra/compose/docker-compose.yml --profile core ps`                                                                   | all `healthy` |
| Web BFF                                                                          | `curl -fsS localhost:3000/health`                                                                                                        | 200           |
| Orders / inventory / manufacturing / finance / telemetry / platform / purchasing | `curl -fsS localhost:<3001\|3002\|3003\|3004\|3005\|3008\|3009>/health` (+ `/ready` where exposed)                                       | 200           |
| Keycloak                                                                         | `curl -fsS localhost:9000/health/ready` (management port; app port 8080)                                                                 | 200           |
| Postgres                                                                         | `docker compose -f infra/compose/docker-compose.yml --profile core exec -T postgres pg_isready -U postgres`                              | accepting     |
| Redis                                                                            | `docker compose -f infra/compose/docker-compose.yml --profile core exec -T redis redis-cli ping`                                         | `PONG`        |
| Mailpit UI                                                                       | `http://localhost:8025/`                                                                                                                 | loads         |
| Mosquitto                                                                        | `docker compose -f infra/compose/docker-compose.yml --profile core exec -T mosquitto mosquitto_pub -h localhost -p 1883 -t health -m ok` | exit 0        |
| Observability (profile on)                                                       | Prometheus `localhost:9090/-/healthy`, Grafana `localhost:3007/api/health`, OTel `localhost:13133/`                                      | 200           |

Routine ops notes:

- Logs: `docker compose -f infra/compose/docker-compose.yml --profile core logs -f <service>`.
- Pending events: unpublished outbox rows per service DB are the backlog
  signal; a growing backlog with healthy services means a consumer/relay
  is down — check Redis first, then the consuming service's logs. Replay
  is safe by design (idempotency keys, dedup), never hand-edit outbox rows.
- Disk: `pgdata` + Docker build cache are the growth items; on the
  Codespace, disk-full presents as BuildKit cache corruption (see above).
- Load smoke on demand: `bash scripts/check-m8-load-smoke.sh` (scaled,
  NOT EVALUABLE bar — see `scripts/load/README.md`).

## Troubleshooting

- **`pnpm install` fails / dangling pnpm store symlink.** Seen in the
  intervention-4 gate: the pnpm store was moved (e.g. onto `/tmp`) and a
  later session inherited a symlink to a vanished store. Repair: remove
  `node_modules` (and any stale store symlink), then
  `pnpm install --frozen-lockfile` fresh; in the Codespace keep the store
  on `/tmp` deliberately and re-create it each session.
- **Gate check passes locally, fails in the gate (missing deps/dist).**
  Each gate check runs in an **isolated clone** and APOS beta.2
  auto-prepares npm only, not pnpm — an earlier check's install does
  **not** persist. Every check script must self-prepare: `pnpm install
--frozen-lockfile` + build contracts/test-support before use. Fix the
  script; never hand-confirm a machine check green. (The install command
  is `pnpm install --frozen-lockfile` on one line.)
- **Containers will not start on the build VM.** Expected: seccomp blocks
  `setns`. Build/unit-test on the VM; run Docker gates in the Codespace
  (Docker-on-/tmp recipe above) or on a normal Docker host.
- **Port already in use on `up`.** Host networking + fixed ports: another
  stack (or a leftover container) owns the port. `docker compose ... down`
  the old stack (add `-v` only if data loss is intended) or stop the
  conflicting process; do not add `ports:` mappings — they are ignored
  under host networking.
- **Keycloak healthy but login fails.** Realm import happens at startup
  (`--import-realm`); a `pgdata`-style volume is not involved, but a
  half-started Keycloak (JVM capped at 512 MB, 60 s start period) can
  answer TCP before the realm exists. Wait for
  `localhost:9000/health/ready`, then retry; demo users are in
  `packages/test-support/src/auth.ts`.
- **Seed fails loudly listing missing columns.** Migrations were not run
  (or ran against different passwords than compose). Re-run the seven
  migration commands with the same env the stack was started with, then
  seed again. The seed is deterministic and idempotent by identity.
- **Image pull / build network failures in the sandbox.** Pulls go
  through the egress proxy; Dockerfiles probe the proxy host and fall back
  to direct strict-SSL installs off-sandbox. Never commit proxy
  credentials — the compose build args carry only the credential-less
  proxy host URL.
- **Load numbers look bad at scaled size.** Scaled smoke numbers are
  harness evidence, not the acceptance bar (NOT EVALUABLE below
  8 vCPU/16 GiB). Record them with commit SHA, machine size, commands and
  raw output; do not tune the bar to the machine.
