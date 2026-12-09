# Brief — M7 Recall and warranty (FactoryMesh)

Source: assignment §13 milestone M7, plus §3/§4 (tenants, roles,
audit), §6 (mandatory stack), §7 (architecture), §10 (demo profile),
§14 (CI), and acceptance-matrix.md M7 rows. ADR-003 (tenant+auth) and
ADR-005 (platform service) are the governing decisions; M4 serial/lot
traceability, M5 shipments/returns/money ledger are the base. The
golden scenario's recall leg is the shape M7 must make possible: all
180 passed batch-1 sensors later found faulty; the system finds
exactly the 180 serials (100 from the first order, 80 from the later
order) plus related delivery docs from an independent fixture/oracle;
return + refund 10 affected units → net collected 490M, 10 units
quarantined, not sellable. No hardcoding tenant/serial/money/golden
answers — expectations derive from the fixture the test itself
builds, seed-determined variants included.

## Outcome

Declaring a material lot faulty opens a recall that finds exactly
the serials that consumed it, grouped by order, shipment and
customer; the faulty lot and its serials are blocked from allocation
and shipping immediately; recalled units return into quarantine and
refund through the approved money-ledger flow; warranty is managed
by serial with eligibility, repair/replace and parts history;
returned goods are never resalable before physical receipt and QC —
end to end, per role, tenant-scoped and audited.

## Requirements

- R-1 (M7): Recall from a material lot finds exact serials +
  customers. Declaring a lot faulty (role-gated, reason required,
  audited) opens a recall case listing exactly the serials that
  consumed that lot — no more, no fewer — grouped by work order,
  sales order, shipment and customer, with delivery documents
  referenced. Serials that consumed other lots, and units not yet
  produced, are never listed. The expected set in tests is computed
  independently from the fixture (oracle), including a
  seed-determined variant.
- R-2 (M7): Faulty lot blocked immediately. From the moment a lot
  is declared faulty: allocating it to a work order is refused,
  shipping a serial that consumed it is refused, and its remaining
  stock is quarantined (not usable, not allocatable). The block is
  effective without waiting for any batch job.
- R-3 (M7): Warranty by serial. Each shipped serial has a warranty
  record (start = delivery/POD time, term, eligibility state).
  A warranty claim by serial checks eligibility (in term, not
  voided), then repair or replace is recorded with parts history
  (parts consumed, lots where applicable, technician/role, times);
  a replaced unit's serial linkage (old → new) is preserved; an
  out-of-term or voided claim is refused with reason. All audited.
- R-4 (M7): Returned goods not resalable before physical receipt +
  QC. A unit under return/recall transit, or received but not yet
  QC-passed, cannot be allocated, shipped or sold; attempts are
  refused. Only physical receipt + QC pass (M5 flow) returns it to
  usable stock; recalled faulty units never return to usable stock
  via QC pass alone — disposition is scrap/repair with audited
  decision.
- R-5 (M7): Recall return + refund through the ledger. Recalled
  units returned by customers are received into quarantine against
  the recall case; the refund goes through the M5 approved-refund
  flow and append-only ledger (net collected exact); refund without
  approval or beyond collected is refused (M5 rules unchanged).
- R-6 (M7): No secrets committed; docs/versions.md stays accurate
  (no new images in M7).
- R-7 (M7): No secrets committed: no tracked .env file and no real
  credential in the tree.

## Exclusions (M7)

No M8 load/acceptance runs. No customer notification sending (email
is a simulated adapter; recall notice content/state may be recorded,
nothing real is sent). No regulatory reporting integration.
Interventions 4–9 come at their scheduled points, not here.

## Gate environment (M7, decided from the M0–M6 + intervention experience)

The home VM cannot start Docker containers (its sandbox blocks
setns), so APOS gates run in the GitHub Codespace gate-runner
(4-core/16GB/32GB; see the checkpoints in
workspace/goals/factorymesh/GOAL.md). Docker storage is bind-mounted
onto the /tmp disk with the /tmp default ACL removed (re-apply every
session; neither survives a restart), the compose cache is
pre-warmed outside the gate, and the codespace is stopped
immediately after each session to protect the remaining free
core-hours. The build itself happens on the VM; CI on the PR runs
the integration suites before the gate.
