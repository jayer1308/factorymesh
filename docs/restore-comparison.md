# Restore comparison — M8 backup/restore (R-4)

Status: **harness ready, gate run pending.** No comparison numbers
are recorded in this file yet, because none have been measured:
every value below must be copied from the gate-run artifact
(`artifacts/m8/restore-comparison-run.md`, printed by
`scripts/check-m8-backup.sh`), never estimated. When the gate runs,
paste the artifact into "Gate run results", record the run
date/commit, and update the verdict line. Until then the honest
verdict is NOT YET EVALUATED.

## What "fresh environment" means here

Every compose service uses host networking with fixed ports, so a
second compose project cannot run beside the first on one host. The
fresh environment is therefore a set of brand-new **empty** databases
(`<svc>_db_m8restore_<suffix>` — no schema, no rows) created in the
same PostgreSQL cluster and restored solely from `pg_dump`
custom-format archives. That proves the archives are complete and
self-contained at the database level; it does not prove a cold-host
install (that is the runbook, R-5). An app-boot smoke — the orders
image started against the restored `orders_db` on :3099 and checked
healthy — closes most of the remaining gap.

Scope notes:

- All 7 service databases are dumped/restored/compared: `orders`,
  `inventory`, `manufacturing`, `finance`, `telemetry`, `platform`,
  `purchasing` (the `SERVICES` list in `infra/compose/init-db.sh`).
- Target-cluster roles (`<svc>_user`) must pre-exist; `init-db.sh`
  creates them on first boot. The dump restores object ownership
  and ACLs onto those roles.
- Keycloak state is out of scope: the realm is re-imported from
  `infra/compose/keycloak/realm.json` at startup; demo sessions are
  not backup data.
- Redis is not backed up: pending events live in the service
  outboxes (PostgreSQL), which are in scope and compared explicitly.

## How the evidence is produced

`bash scripts/check-m8-backup.sh` (gate-only, not CI):

1. Boots the core stack, migrates all services, runs the demo seed —
   meaningful state: a paid collection + signed ledger entry, stock
   and lots, serials `SEED-TH-001..003` consuming lot `LOT-SEED-TH`,
   an open recall case, orders in varied states.
2. Stops Redis and plants one unpublished outbox marker in each of
   `orders` / `inventory` / `finance`, so pending-event evidence
   exists and cannot drain before the dump.
3. Quiesces all app services (consistent dump; no writers).
4. `pg_dump --format=custom` per database; records bytes + sha256.
5. Restores each archive into its fresh empty database with
   `pg_restore --exit-on-error`.
6. Compares **exactly**, source vs restored:
   - every public table in every database: row count + md5 of all
     rows (ordered row text) — a full-content fingerprint;
   - named invariants: finance money sums by ledger kind /
     collection status / payment status; inventory stock, lot and
     movement sums; manufacturing serial↔lot genealogy lines
     (`serial|lot_code|qty`); orders by status; unpublished outbox
     event ids per database.
7. Boots the orders image against the restored `orders_db` (:3099)
   and waits for `/health`.
8. Drops the restored databases, writes the comparison artifact,
   and tears the stack down. On mismatch the artifact and the diff
   are printed and the script exits non-zero.

## Gate run results

<!-- Fill ONLY from artifacts/m8/restore-comparison-run.md after a
     real gate run. Include: date, commit, gate attempt, the
     per-database table, the invariant blocks, and the boot-smoke
     line. Do not edit numbers. -->

_Not yet run. Verdict: NOT YET EVALUATED._

| database             | dump bytes | dump sha256 (first 16) | tables | fingerprint |
| -------------------- | ---------: | ---------------------- | -----: | ----------- |
| _(pending gate run)_ |            |                        |        |             |
