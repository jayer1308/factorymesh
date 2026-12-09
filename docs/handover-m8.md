# M8 runbook handover record (R-5)

A fresh agent followed `docs/runbook.md` from docs alone on the build
VM (branch `apos/GOAL-013`, 2026-12-09), reading only the runbook and
files it references for commands. It did not read coordinator notes or
briefs, and edited no repo files. Docker cannot start containers on
this VM, so the Docker-host path was followed up to the Docker step
and verified by inspection beyond it.

## What worked

- Prerequisites verified: Node v24.22.1 (pin matches), Docker 29.1.3 +
  Compose v2.40.3 present, git/curl present.
- `pnpm --filter @factorymesh/contracts run build` exit 0; contracts
  typecheck exit 0; full workspace build (`pnpm -r run build`, 18
  projects incl. web) exit 0 in 73 s.
- `infra/compose/.env` is really read by Compose when invoked with
  `-f infra/compose/docker-compose.yml` from the repo root (verified on
  a `/tmp` copy with a probe value).
- Compose profiles `core`/`iot`/`observability`/`load` all resolve
  (`config --services` exit 0); core is exactly 13 services including
  purchasing and mosquitto.
- All seven `@factorymesh/*` service packages exist with
  `migrate: tsx scripts/migrate.ts`; the seven runbook migration
  commands name them correctly. Seed script syntax OK and reads
  `<SERVICE>_DATABASE_URL` overrides as documented.
- `node scripts/check-versions.mjs` exit 0 (9/9 image digests match
  Docker Hub, compose ↔ versions parity).
- Runbook ports match compose (web 3000, orders 3001, inventory 3002,
  manufacturing 3003, finance 3004, telemetry 3005, platform 3008,
  purchasing 3009, Keycloak 8080/9000, postgres 5432, redis 6379,
  mailpit 8025, mosquitto 1883, grafana 3007, prometheus 9090).
- Docker stop point is honest: no daemon socket on the VM, health
  curls refused as expected, and the runbook's seccomp/`setns`
  explanation matches reality. Next steps on a Docker host/Codespace
  are unambiguous: compose up → seven migrations → seed → verify.

## What was missing

Blockers for "followed from docs alone" found by the fresh agent:

1. Clone step named no branch/tag — a clean clone of the default
   branch would not contain the runbook or `scripts/check-m8-*.sh`.
2. Prerequisites pinned pnpm but gave no install command; pnpm and
   corepack were both absent on the VM (agent worked around via
   `npx --yes pnpm@10.34.9`). Also missing: git/curl, RAM/disk,
   Compose version floor, internet, full core port list.
   `pnpm install --frozen-lockfile` exited 255 on the VM
   (pre-existing `node_modules` ownership EPERM chown) — a VM quirk,
   but the documented command did not exit 0 here.
3. Codespace section was a recipe summary without executable commands
   (create/stop, quota check, bind-mount + ACL removal, pnpm store,
   pre-warm list, gate command; APOS never mentioned).
4. Backup block never restarted the stack after dumping, did not stop
   the IoT simulator, and never backed up the `filedata` volume it
   declared as backup data. Restore was prose, not commands.
5. `PURCHASING_DB_PASSWORD` missing from `infra/compose/.env.example`
   (6 of 7 service passwords). `DEMO_*_PASSWORD` entries are dead
   config (realm hardcodes demo passwords) with no warning. Changing
   DB passwords broke the seed path (seed assumes demo defaults)
   without a documented fix; the env-source note sat after the
   migration block.
6. Load-harness command omitted required `LOAD_PASSWORD` and the
   seeded-stack precondition.
7. `infra/compose/README.md` (the runbook's port-map reference) was
   stale: M0 title, no purchasing 3009, mosquitto listed as iot-only,
   core list missing purchasing+mosquitto, "start-dev M0-only,
   production required before M8" contradicting the runbook, start
   commands without `--build`/migrations/seed.
8. No post-seed verification (seed slices can skip silently; exit 0
   does not prove completeness); health verify loop swallowed failures
   (no `set -e`, exit code from last command only).
9. Minor: ops table ellipses (`docker compose ...`), host
   `mosquitto_pub` not in prerequisites, no outbox-backlog query,
   optional profiles without `--build`, versions.md titled "(M0)",
   Keycloak runtime users lost on container recreation not stated.

## Fixes applied

Coordinator applied the fresh agent's priority fixes to the docs in
the same delivery (the agent itself edited nothing):

- Runbook prerequisites: pnpm install command, git/curl/internet,
  Compose floor, full core port list, disk guidance; clone step now
  checks out `main` explicitly and notes the repo is public.
- Env/password guidance moved before the migration block, with the
  seven `<SERVICE>_DATABASE_URL` seed overrides and URL-encoding note;
  `DEMO_*_PASSWORD` dead-config warning added.
  `PURCHASING_DB_PASSWORD` added to `.env.example`.
- Verify loop accumulates failures and exits non-zero; seed-skip
  sanity note added.
- Optional profiles gained `--build --wait-timeout 600`; load command
  now passes `-e LOAD_PASSWORD=...` with the seeded-stack precondition.
- Codespace section explicitly labelled a recipe summary (not
  copy-paste) and names the APOS gate commands.
- Backup block: named `BACKUP_DIR`, stops simulator too, backs up
  `filedata` (`web:/data/files`, verified against compose), writes
  `SHA256SUMS`, restarts the stack, warns against committing backups.
  Restore rewritten as copy-paste commands (postgres-only up,
  per-DB `pg_restore` via compose exec, filedata restore, migrate,
  comparison pointer).
- Ops table: full compose commands (no ellipses), mosquitto check via
  compose exec, outbox backlog SQL signal.
- `infra/compose/README.md`: retitled, purchasing 3009 + mosquitto
  core in port map/profile lists, start commands synced with runbook,
  Keycloak section corrected to demo-only start-dev as the M8 state
  with runtime-user loss stated. `docs/versions.md` title de-M0'd.

Verdict: the Docker-host fresh-install path was correct on paths,
ports and package/service names and honest about VM/Codespace/load
limits, and the real build on the VM was green — but a fresh agent
could not complete it from docs alone before these fixes (pnpm
install, clone ref, Codespace commands, backup restart/filedata,
restore commands, stale `.env.example`/compose README). After the
fixes above, remaining known limits are the documented ones: the
Codespace recipe is a summary for the gate operator, and the full
Docker path still needs a Docker host or Codespace to execute.
