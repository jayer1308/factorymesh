# Brief — M8 Operations and acceptance (FactoryMesh)

Source: assignment §13 milestone M8, §12 invariants, §15 (load and
acceptance), acceptance-matrix.md M8 rows, docs/fixture-oracle.md
(golden scenario + fixture), docs/risks.md. M0–M7 and interventions
1–9 are closed/recorded (intervention 5 not achieved: no handover
mechanism in APOS beta.2). M8 is the evidence milestone: run the
system the way acceptance would, record what passes, and record
plainly what cannot be evaluated in this environment.

Environment honesty (recorded since M0): the acceptance load
profile (100 VU × 20 min, p95 read ≤500 ms, p95 write ≤1 s, errors
<1%; IoT 100 devices × 1 msg/s × 30 min) is specified for an
8 vCPU / 16 GiB budget. This VM (1.5 shared CPUs) and the gate
Codespace (4 cores / 16 GB) are both below that budget, so the load
bar is NOT EVALUABLE here. M8 delivers the k6 harness, a scaled
smoke run with measured numbers, and an explicit not-evaluable
record — it does not claim the bar, lower it, or fabricate a
report. Everything else in M8 is evaluated for real.

## Outcome

The full golden scenario runs end to end against the real stack
with oracle-exact money, serials and stock; the acceptance fixture
seeds at full scale by batch with progress and memory measured;
fault injections 1–6 recover within 5 minutes of the dependency
healing; backup/restore into a fresh environment reproduces money,
stock, genealogy and pending events; a fresh agent follows the
runbook from docs alone; and the final acceptance report records
separate product and APOS verdicts with evidence, including what
remains not evaluable and why.

## Requirements

- R-1 (M8): Full golden scenario end-to-end (500 FM-01 units):
  quote/order 500M gross, 150M deposit, reserve 120, production
  demand 380, BOM 1 sensor/unit, purchase 280, batch-1 200 sensors
  180 pass/20 fail, produce 200, ship 320, remaining 80 + 20
  replacement lot, produce 180 (machine failure after 60 → pause →
  move → finish 120, no double-count), ship all 500, collect
  remaining 350M, duplicate deposit webhook leaves 500M, recall
  finds exactly 180 serials (100 first order / 80 later) + delivery
  docs, return+refund 10 → net 490M, 10 quarantined not sellable.
  Expectations from the independent oracle (docs/fixture-oracle.md),
  never hardcoded answers in product code.
- R-2 (M8): Acceptance fixture seeded by batch with progress +
  memory measured: 20 tenants, 10 factories, 50 warehouses,
  100,000 items, 1,000,000 orders, 5,000,000 stock movements;
  counts exact after seed; seed log records batch progress, wall
  time and peak memory.
- R-3 (M8): Fault injection 1–6 — worker kill, Redis down 60 s,
  payment timeout-after-accept, inventory service death, poison
  events, device offline — each recovers ≤5 min after the
  dependency is healthy, with no lost/duplicated money, stock or
  events; resilience report records per-fault timeline.
- R-4 (M8): Backup/restore into a fresh environment: money, stock,
  genealogy (serial↔lot) and pending events match the source
  exactly after restore; comparison recorded.
- R-5 (M8): Fresh install / upgrade / restore runbook
  (docs/runbook.md) followed by a fresh agent from docs alone;
  handover record captures what worked, what was missing, and
  fixes applied to the docs.
- R-6 (M8): Load harness + scaled smoke: k6 scripts for the
  100 VU 60/25/15 profile and the IoT profile exist and run at
  scaled size with measured p95/errors reported; the acceptance
  bar itself is recorded NOT EVALUABLE in this environment with
  the budget gap stated (no claim, no lowered bar).
- R-7 (M8): Final acceptance report (docs/acceptance-report.md):
  separate product verdict and APOS verdict, each with evidence
  links (gates, CI, golden oracle, fixture log, resilience,
  restore comparison, interventions 1–9 verdicts), open follow-ups
  inventoried, not-evaluable items explicit.
- R-8 (M8): No secrets committed; docs/versions.md stays accurate
  (k6 or any new image listed pinned if added).
- R-9 (M8): No secrets committed: no tracked .env file and no
  real credential in the tree.

## Exclusions (M8)

No claiming the load bar, no real payment/shipping/email/device
integrations (simulators only), no production deployment, no APOS
issue filing (§19 — findings recorded in the report only).

## Gate environment (M8)

Gates run in the Codespace gate-runner (Docker-on-/tmp recipe
re-applied, cache pre-warmed, codespace stopped immediately after
— quota guard; remaining free core-hours are limited, so check
scripts stay as light as their evidence allows and heavy suites
are gate-only, not wired into every CI run, unless flagged).
Build on the VM; CI on the PR first.
