# Brief — M4 Manufacturing (FactoryMesh)

Source: assignment §13 milestone M4, plus §3/§4 (tenants, roles, audit),
§6 (mandatory stack), §7 (architecture), §10 (demo profile), §14 (CI),
and acceptance-matrix.md M4 rows. ADR-003 (tenant+auth) and ADR-005
(platform service) are the governing decisions; the M3 delivery
(purchasing, incoming QC, QC-hold), intervention 1 (box-of-10 unit)
and intervention 2 (over-receipt tolerance) are the base this
milestone builds on. The golden scenario's production leg (produce
200, then 180; machine fails after 60 → pause → move → finish 120;
finished goods 380 with no double-count; 180 serials traceable to the
faulty sensor lot) is the shape M4 must make possible — the recall
itself is M7.

## Outcome

Confirmed order demand becomes work orders pinned to an issued BOM
version; materials are allocated from specific lots, actually
consumed, and reconciled at completion (allocated = consumed +
returned + scrap); every produced unit gets a serial recording the
work order and the material lots it consumed; a machine runs one job
at a time and overlapping schedules are flagged; a machine failure
pauses the job, the job moves to another machine, and completion
totals stay exact; cancelling a running work order keeps the produced
history — end to end, per role, tenant-scoped and audited.

## Requirements

- R-1 (M4): Plan from order demand; split into work orders.
  Production demand derives from confirmed orders (net of usable
  finished-goods stock already reserved for them) and is split into
  work orders. Each work order pins the issued BOM version at
  creation; later BOM edits never change a running work order (the
  BOM-change intervention, assignment §17-3, comes after M4 and
  proves this). Planning and every work-order transition are
  tenant-scoped, role-gated and audited.
- R-2 (M4): Lot allocation, actual consumption, output, scrap,
  returns — reconciled against the BOM at completion. Materials are
  allocated from specific lots (QC-hold stock is never allocated);
  actual consumption is recorded per lot; unused allocated material
  returns to usable stock; scrap is recorded with a reason; finished
  output enters usable finished-goods stock. At completion the
  reconciliation holds per material: allocated = consumed + returned
  - scrap, and output quantity equals the serials issued. A
    completion that does not reconcile is refused, not silently
    adjusted.
- R-3 (M4): One running job per machine; shift-overlap detection.
  A machine has at most one running job; starting a second job on a
  busy machine is refused. A schedule proposal that overlaps an
  existing scheduled/running job on the same machine (including
  across a shift boundary) is flagged before it is accepted.
- R-4 (M4): Machine failure stops the job; move machine /
  reschedule; totals exact. Recording a machine failure pauses the
  running job with the produced-so-far quantity preserved; the job
  can move to another machine (or be rescheduled) and resume;
  completion after the move produces exactly the work-order quantity
  — finished goods are never double-counted across the pause/move.
- R-5 (M4): Cancelling a running work order keeps the produced
  history. Cancel applies to the unproduced remainder only; produced
  serials, consumption records, scrap records and finished stock
  stay intact and queryable — the cancel never deletes produced
  data.
- R-6 (M4): Serial traceability. Every produced unit has a unique
  serial (per tenant) recording its work order and the material lots
  consumed into it. Lookup works both ways: serial → work order +
  lots, and material lot → the exact serials that consumed it. (M7
  recall builds on this; no recall/warranty surface in M4.)
- R-7 (M4): No secrets committed; docs/versions.md stays accurate
  (no new images in M4 — the services use the same node image).
- R-8 (M4): No secrets committed: no tracked .env file and no real
  credential in the tree.

## Exclusions (M4)

No deliveries/payments (M5), IoT/maintenance (M6), recall/warranty
surface (M7 — only the serial/lot traceability data lands here), or
load tests (M8). The BOM-change intervention (assignment §17-3) comes
after M4, not here — M4 pins the issued BOM version on each work
order, which is its precondition. No automatic rescheduling
optimization: move/reschedule is an explicit, audited decision.

## Gate environment (M4, decided from the M0–M3 + intervention experience)

The home VM cannot start Docker containers (its sandbox blocks
setns), so APOS gates run in the GitHub Codespace gate-runner
(4-core/16GB/32GB since the intervention-1 upgrade; see the
checkpoints in workspace/goals/factorymesh/GOAL.md). Docker storage
is bind-mounted onto the /tmp disk with the /tmp default ACL removed
(re-apply every session; neither survives a restart), the compose
cache is pre-warmed outside the gate, and the codespace is stopped
immediately after each session to protect the remaining free
core-hours. The build itself happens on the VM; CI on the PR runs
the integration suites before the gate.
