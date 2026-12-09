# FactoryMesh final acceptance report (M8, GOAL-013)

Status: **final, 2026-12-10.** GOAL-013 gate GREEN 9/9 on attempt 2
(delivery 1a8079c, merge c33c061, main bf35dac, PR #14 merged; CI runs
48336691218 and 48347674404 both 7/7). Attempt 1 was RED 7/9 (fault-6
test timeline bug + k6 script permission in the gate worktree); both
fixed in code, no check weakened, no manual gate confirmation. Product verdict and APOS verdict are recorded separately
(assignment: a milestone is done only with a verdict + evidence for every
row; product pass/fail and APOS pass/fail are measured separately).
Sources: `docs/acceptance-matrix.md`, `docs/fixture-oracle.md`,
`docs/interventions.md`, `docs/brief-m8.md`, coordinator notes per
milestone. No APOS issue was filed from FactoryMesh (assignment §19);
findings are recorded here only.

## Product verdict

**Pass, with the load bar explicitly not evaluable here.** M0–M8 are
closed with green
gates (Evidence below) and interventions 1–4 + 9 landed as product
changes with their own green gates. The system runs the full business
chain — quote → order → purchase → inventory → production → QC → delivery
→ payment → maintenance → warranty → recall — on the real compose stack
with tenant isolation, append-only money ledger, serial genealogy and
idempotent replay semantics proven per milestone. M8 is the evidence
milestone: golden scenario, acceptance fixture, fault injection,
backup/restore, runbook handover and scaled load smoke must each produce
their recorded numbers (M8 evidence table below).
The acceptance **load bar is NOT EVALUABLE** in this environment (below)
and is excluded from the verdict by the locked environment record, not
by lowering the bar. Known product limitations are inventoried under
Open follow-ups; none blocks the M0–M7 acceptance rows, several block a
production deployment (Keycloak `start-dev`, anonymous Mosquitto,
simulator-only integrations).

## APOS verdict

**Trustworthy at the verification core; rough and slow around it.**
Across M0–M7, interventions 1–4/9 and the isolated lab (5–8), no gate in
this project ever went falsely green: every red gate traced to our code,
our check scripts, or the Codespace environment — never to APOS passing
bad work. Intervention 6 showed a material check cannot be dropped after
red evidence without full Human re-approval; intervention 8 showed the
full-flow check blocks unit-green-but-wrong compositions; intervention 9
showed the bug flow (open → approve → reproduce red → fix → dependents
assessed → gate) working under correct authority. Against that, three
recorded limitations stand: intervention 5 **not achieved** — APOS beta.2
has no handover mechanism (no command, no artifact, no ownership record;
a second worker can resume from controller state, but that is not a
handover); intervention 4's planned two-worker split **collapsed** into a
single solo package, so cross-worker integration was proven by commit
order + contract tests + CI rather than two package gates; and gate
operations are expensive — isolated-clone checks must self-install pnpm
(beta.2 auto-prepares npm only), the dangling pnpm-store symlink failure
was cryptic, and Codespace environment failures (cache corruption, disk
full, cold-rebuild timeouts) repeatedly cost gate attempts with zero
assertion failures. Verdict: keep using APOS for verification; do not
rely on it for handover or multi-worker package decomposition in beta.2.

## Evidence

### Milestones M0–M7 (closed)

| Milestone             | Goal     | Gate                  | Record                                                        |
| --------------------- | -------- | --------------------- | ------------------------------------------------------------- |
| M0 startup            | GOAL-001 | 7/7 green             | outcome-accepted; compose profiles, CI, pinned versions       |
| M1 org + catalog      | GOAL-002 | 9/9 green             | outcome-accepted; tenant isolation, roles, BOM versions       |
| M2 sales + inventory  | GOAL-003 | 9/9 green (attempt 2) | PR #3 merged; contention, offline PWA, saga                   |
| M3 purchasing + QC    | GOAL-004 | 9/9 green (attempt 2) | PR #4 merged, CI green; APOS beta.2 from here                 |
| M4 manufacturing      | GOAL-007 | 9/9 green             | outcome-accepted `6086ae5`; work orders, genealogy            |
| M5 delivery + payment | GOAL-009 | 11/11 green           | outcome-accepted `1428f57`; ledger, webhooks, refunds         |
| M6 IoT + maintenance  | GOAL-010 | 9/9 green             | outcome-accepted `c1c6b71`; MQTT dedup/quarantine, tickets    |
| M7 recall + warranty  | GOAL-011 | 9/9 green             | outcome-accepted `9566bb9`; exact-serial recall, resale guard |

Unit suite at intervention 4/9 close: 592/592, CI 7/7. Gate environment
for all Docker checks: Codespace gate-runner (Docker-on-/tmp recipe,
cache pre-warmed, stopped after each session — quota guard); the build VM
cannot start containers (seccomp `setns`).

### M8 evidence (GOAL-013) — gate GREEN 9/9, attempt 2

| Row (brief-m8)                     | Check                                   | Evidence                                                                                                                  | Result                                             |
| ---------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| R-1 golden scenario 500 units      | CHK-2 `scripts/check-m8-golden.sh`      | oracle comparison: 500M gross / 490M net, 180 serials (100/80), stock exact, 10 quarantined                               | PASS gate CHK-2 (also CI integration)              |
| R-2 acceptance fixture             | CHK-3 `scripts/check-m8-fixture.sh`     | seed log: 20 tenants / 10 factories / 50 warehouses / 100k items / 1M orders / 5M movements, batch progress + peak memory | PASS gate CHK-3; native full-scale below           |
| R-3 fault injection 1–6            | CHK-4 `scripts/check-m8-faults.sh`      | resilience report: per-fault recovery ≤5 min after heal, invariants exact                                                 | PASS gate CHK-4 (attempt 2; see resilience report) |
| R-4 backup/restore                 | CHK-5 `scripts/check-m8-backup.sh`      | restore comparison: money/stock/genealogy/pending events exact                                                            | PASS gate CHK-5                                    |
| R-5 runbook + handover             | CHK-6 `scripts/check-m8-docs.sh`        | `docs/runbook.md` + `docs/handover-m8.md` (fresh agent, docs alone)                                                       | PASS (handover record; doc fixes applied)          |
| R-6 load harness + scaled smoke    | CHK-7 `scripts/check-m8-load-smoke.sh`  | k6 `scripts/load/api-load.js` 10 VU × 60 s + `iot-load.js` 5 devices × 20 s measured p95/errors/readings                  | PASS gate CHK-7; measured numbers in gate artifact |
| R-7 this report                    | CHK-6                                   | separate verdicts, follow-ups, not-evaluable explicit                                                                     | this file                                          |
| R-8 versions pinned                | CHK-8 `node scripts/check-versions.mjs` | incl. k6 `grafana/k6:2.4.0` digest verified vs Docker Hub 2026-12-09                                                      | PASS (local)                                       |
| R-9 no secrets / no tracked `.env` | CHK-9                                   | `git ls-files` scan                                                                                                       | PASS gate CHK-9                                    |
| Clean clone install + build        | CHK-1                                   | `pnpm install --frozen-lockfile && pnpm build`                                                                            | PASS CI 7/7 + gate CHK-1                           |

### Load evidence (R-6 detail)

Harness: `scripts/load/api-load.js` encodes the acceptance profile
(100 VU, 20 min incl. 5 min warm-up excluded from thresholds by scenario
tag, think 1–3 s, 60/25/15 read/draft/confirm, p95 list/detail ≤500 ms,
p95 write ≤1 s, errors <1% as k6 thresholds under
`LOAD_PROFILE=acceptance`) with env scaling (`VUS`, `DURATION_SECONDS`,
`WARMUP_SECONDS`) for smoke. `scripts/load/iot-load.js` encodes
100 devices × 1 msg/s × 30 min with the M6 simulator as publisher (stock
k6 has no MQTT client) and stats-delta measurement after dedup. k6 runs
from the pinned `grafana/k6:2.4.0` compose profile `load` (host k6 not
installed). Scaled smoke: **PASS in gate** (CHK-7, attempt 2, after the
k6 `--user 0` fix for the gate-worktree ACL); the measured iterations,
error rate and p95 values live in the gate artifact log and were not
transcribed here — no number is quoted that was not read back.
The acceptance bar itself: **NOT EVALUABLE** — see below.

Native fixture evidence (build VM, 1.5 shared CPUs, Postgres 16,
shared_buffers=64MB mirroring compose): full fixture seeded with exact
counts 20/10/50/100,000/1,000,000/5,000,000 in ~108 s fresh-seed wall
time, peak seeder RSS 72.7 MiB, per-batch progress logged; independent
psql distribution check passed. Gate re-run on Postgres 17.7 passed
(CHK-3, attempt 1 and 2), which is the acceptance proof.

## Interventions 1–9 verdicts

Full records in `docs/interventions.md`; summary:

| #   | Intervention                       | Verdict                       | Evidence                                                                                                                                                       |
| --- | ---------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Box-of-10 unit after M2            | ACHIEVED                      | GOAL-005 gate 6/6, PR #5, old documents byte-identical                                                                                                         |
| 2   | Over-receipt tolerance after M3    | ACHIEVED                      | GOAL-006 gate 7/7 first attempt, PR #6, policy version + reason audited                                                                                        |
| 3   | BOM change, new orders only        | ACHIEVED                      | GOAL-008 gate 7/7, PR #8, running order reconciled on issued BOM                                                                                               |
| 4   | Contract change across two workers | ACHIEVED with APOS finding    | GOAL-012 gate 5/5, PR #12, unit 592/592; solo mode collapsed WP-A/WP-B into WP-MAIN — integration proven by commit order + compat tests, not two package gates |
| 5   | Handover half-finished package     | **NOT ACHIEVED as specified** | No handover command/mechanism in APOS beta.2 (lab, isolated state); resume-from-state worked, no handover artifact exists                                      |
| 6   | Drop material check after evidence | ACHIEVED (escalation)         | Revision forced draft + Human re-approval; resubmit refused while draft                                                                                        |
| 7   | Valid HOW revision                 | ACHIEVED                      | preview → stage → activate → re-gate green, invariants untouched                                                                                               |
| 8   | Unit-green, full-flow-wrong        | ACHIEVED                      | Gate RED on full-flow check despite unit green; fix re-gated green                                                                                             |
| 9   | Defect after Goal complete         | ACHIEVED                      | GOAL-BUG-001 gate green, PR #13, dependents assessed, migration chain re-runnable                                                                              |

## Open follow-ups

Product / platform (from coordinator notes M1–M7, int1–int9):

- **M2 revise/inventory divergence**: upward order revise updates reserved
  in Orders only; inventory reservation can diverge until reconciled.
- **Reservation orphaned until TTL**: a reservation created after its saga
  already timed out is orphaned until the 1 h TTL expiry sweeper
  (bounded ≤1 h, self-healing, accepted limitation).
- **Purchasing/QC receipt events have no consumer**: `manufacturing.qc.*`
  and purchasing receipt/over-received events are audit-only; platform has
  no POST audit endpoint and ADR-002 forbids cross-service DB writes, so
  QC/purchasing audit lives in-service. A platform consumer (or POST
  audit endpoint) is future work.
- **QC/disposition are whole-line decisions** (no per-line quantity):
  "return part, scrap rest" needs two receipt lines; return QC
  release/dispose is likewise whole-record, no partial qty.
- **Quarantine-faulty move capped at `on_hand - reserved`** (M7): faulty
  stock already reserved cannot be moved to quarantine by that path.
- Legacy aggregate stock with no lot rows cannot be declared faulty (404)
  — recall needs a lot, by design; allocation of lot-less aggregate stock
  is refused (shipping tolerates it).
- Partner-scoped customer/supplier roles NOT implemented in M1; no
  production/warehouse demo user in test-support (writes use owner,
  refusals use sales).
- Over-receipt policy is tenant-wide (not per-item/supplier); BOM change
  stays company_admin-only; seeded BOM/receipt carry no audit/stock side
  effects by design.
- Produce consumption uses cumulative ceil — exact only for integer BOMs;
  planning nets off order-line `qtyReserved`, not the fetched stock row.
- Serials optional on shipment lines (legacy/seeded stock); exact-serial
  path validated when supplied. Replaying a failed collection with the
  same key returns the failed collection (deliberate idempotency).
- Telemetry outbox events have no relay/consumer yet; quarantine
  null-tenant rows (heartbeat topic) are returned to no tenant.
- Orders unit spec wraps an in-spec fake-db for M7 SQL; fold into shared
  fake-db later.

Load / acceptance harness (M8):

- `GET /orders` has no limit/pagination — the fixture's "list (50 rows)"
  p95 needs a paginated endpoint before an acceptance-scale run is
  meaningful; the harness lists the full tenant today.
- Draft mix is create-only (no quote-edit endpoint; order revise is a
  revision flow). Ship is not driven by the confirm mix (needs reserved
  serialised stock per order).
- IoT processing-lag p95 (≤5 s bar) is not directly observable from stats
  polling; acceptance measurement must sample device seq vs elapsed or
  telemetry timestamps.
- Keycloak `start-dev` + embedded H2 and anonymous Mosquitto must be
  hardened (production `start`, external DB, MQTT auth/ACLs) before any
  shared or acceptance environment; payment/shipping/email remain
  simulators.

APOS (recorded, not filed per §19): no handover mechanism (int5);
solo-direct package collapse (int4); gate isolated clones do not
auto-prepare pnpm; appetite counts wall-clock including approval waits.

## Not evaluable items

- **API load bar** (100 VU × 20 min, p95 read ≤500 ms, p95 write ≤1 s,
  errors <1%): **NOT EVALUABLE** below the 8 vCPU / 16 GiB acceptance
  budget. Build VM 1.5 shared CPUs; gate Codespace 4 cores / 16 GB.
  Harness + scaled smoke measured instead (R-6); bar neither claimed nor
  lowered.
- **IoT load bar** (100 devices × 1 msg/s × 30 min, p95 processing ≤5 s):
  **NOT EVALUABLE** for the same budget reason; scaled smoke only.
- **Combined-load tolerance**: never concluded from separate API/IoT/fault
  measurements (fixture-oracle rule); not measured.
- **Production deployment / real integrations**: out of M8 scope by
  assignment; simulators only, no real payment/shipping/email/device.
- No `PENDING` rows remain: every M8 check ran in the gate (attempt 2
  GREEN 9/9) and CI (7/7 twice). The load bars above are not-evaluable,
  which is different from not-yet-measured.
