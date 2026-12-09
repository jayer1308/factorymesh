# Brief — M5 Delivery and payment (FactoryMesh)

Source: assignment §13 milestone M5, plus §3/§4 (tenants, roles,
audit), §6 (mandatory stack), §7 (architecture), §10 (demo profile),
§14 (CI), and acceptance-matrix.md M5 rows. ADR-003 (tenant+auth) and
ADR-005 (platform service) are the governing decisions; the M2
sales/inventory saga, M3 purchasing/QC, M4 manufacturing (serials,
finished stock) and interventions 1–3 are the base. The golden
scenario's delivery/payment leg is the shape M5 must make possible:
ship 320 then 180 of 500, collect the 150M deposit and 350M
remainder, a duplicate deposit webhook leaves total collected at
500M, return + refund 10 affected units → net 490M with the 10 units
quarantined, not sellable. Payment and shipping providers are
SIMULATED adapters only — no real money, no real provider accounts.

## Outcome

Orders ship in multiple shipments with proof of delivery and shipped
serials recorded; a failed delivery waits for an explicit decision
with stock untouched; returns are physically received into
quarantine and only re-enter usable stock after QC; deposits,
partial collections, debt and approved refunds reconcile exactly in
the money ledger; payment webhooks are signature-verified,
amount/currency/object-checked and replay-proof; a
simulator-timeout-after-accept reconciles before any replacement
charge; concurrent refunds never exceed the refundable balance —
end to end, per role, tenant-scoped and audited, VND whole dong.

## Requirements

- R-1 (M5): Multi-shipment orders with proof of delivery. An order
  ships in one or more shipments; each shipment records its lines,
  quantities and the exact serials shipped, and delivery is proven
  per shipment (receiver, time, evidence reference). Partial
  shipment leaves the remainder open; shipped quantity never exceeds
  ordered quantity; stock leaves usable finished stock exactly once
  per shipped unit.
- R-2 (M5): Failed delivery waits; no stock auto-restore. A failed
  delivery attempt moves the shipment to a waiting state; usable
  stock is unchanged by the failure (no automatic restore, no
  double-count). Reship or return-to-stock is an explicit, audited
  decision.
- R-3 (M5): Returns: physical receipt + QC before reuse. A returned
  unit is received into quarantine (not sellable, not allocatable);
  only a QC pass returns it to usable stock; a QC fail keeps it out
  of usable stock with an audited disposition (scrap/repair path).
  Return records name the serial, order, reason and QC outcome.
- R-4 (M5): Deposit, partial collection, debt, refund + approval —
  ledger exact. Order money state derives from an append-only
  ledger: deposit, partial collections, outstanding debt, refunds.
  A refund requires approval by an authorized role before money
  moves; collected − refunded always equals the ledger sum; amounts
  are VND whole dong. (Golden shape: 150M deposit + 350M remainder
  = 500M collected; 10-unit return refund → net 490M.)
- R-5 (M5): Webhook integrity and anti-replay. Payment webhooks are
  accepted only with a valid signature and matching amount, currency
  and object reference; a duplicate webhook (same event id) and an
  out-of-order webhook never double-count money; a forged or
  mismatched webhook is refused and audited.
- R-6 (M5): Simulator-timeout-after-accept reconciles before
  replacement. If the simulated provider accepts a charge but the
  response times out, the system reconciles the provider state
  before any retry/replacement, so the customer is never charged
  twice for the same collection.
- R-7 (M5): Concurrent refunds never exceed the refundable balance.
  Parallel refund requests against the same order serialize on the
  ledger: total refunded ≤ total collected at all times, proven by
  a concurrency test.
- R-8 (M5): No secrets committed; docs/versions.md stays accurate
  (no new images in M5 — the services use the same node image).
- R-9 (M5): No secrets committed: no tracked .env file and no real
  credential in the tree. Webhook signing secrets in tests are
  test-only values, never real credentials.

## Exclusions (M5)

No IoT/maintenance (M6), recall/warranty surface (M7 — returns here
are order returns, not recall), or load tests (M8). No real payment
or shipping provider: simulated adapters only, no real money moves.
No invoicing/tax engine beyond the money ledger. Interventions 4–9
come at their scheduled points, not here.

## Gate environment (M5, decided from the M0–M4 + intervention experience)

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
