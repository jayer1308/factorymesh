# Brief — M2 Sales and inventory (FactoryMesh)

Source: assignment §13 milestone M2, plus §3/§4 (tenants, roles, audit),
§6 (mandatory stack), §7 (architecture), §10 (demo profile), §11
(golden scenario — the order flow M2 builds is the one the golden
scenario exercises), §14 (CI), and acceptance-matrix.md M2 rows.
ADR-003 (tenant+auth) and ADR-005 (platform service) are the governing
decisions; the M1 delivery (orders/inventory/manufacturing services,
BFF session, demo seed) is the base this milestone builds on.

## Outcome

Quotes become sales orders, orders reserve stock, ship partially and
close — end to end, per role, with per-line quantities tracked, shortage
turning into demand (never phantom stock), price/quantity changes kept
as revisions, an offline PWA that syncs without double-shipping, and a
durable saga (confirm → reserve → pay → ship) with compensation when a
step fails.

## Requirements

- R-1 (M2): Quote → confirm → reserve → partial ship → close works
  end to end per role. The Orders service owns quotes and sales
  orders; Inventory owns reservations and stock movements. An order
  moves through its states only by the defined transitions, and every
  transition is tenant-scoped and audited.
- R-2 (M2): Reservation expiry and concurrent ship/expire. A
  reservation holds stock for a bounded time, then expires and releases
  it. Under contention — 100 reserve requests against 10 available
  units — the total number of successful reservations is at most 10.
  No over-reservation, no negative stock, ever.
- R-3 (M2): Per-line quantities are tracked exactly:
  ordered / reserved / shipped / returned / cancelled, per order line,
  in the DB and via the API. The numbers always reconcile.
- R-4 (M2): A shortage creates purchase/production demand and never
  phantom stock. When an order cannot be fully reserved, a demand
  record is created (purchase demand for bought items, production
  demand for made items) and on-hand stock is unchanged.
- R-5 (M2): A price or quantity change after confirm keeps a revision
  and recomputes obligations. The order keeps its revision history;
  totals, reserved quantities and remaining obligations are recomputed
  from the current revision, and the old revision stays retrievable.
- R-6 (M2): Offline PWA. The sales UI works offline (service worker,
  cached shell, queued mutations) and syncs on reconnect. Offline
  conflict is handled, not lost: if device A ships unit S while
  offline and device B already shipped S online, A's reconnect is
  refused (or shows a conflict screen) and S is never shipped twice.
- R-7 (M2): Durable saga with compensation for confirm → reserve →
  pay → ship. The saga is driven by outbox events + inbox/dedup with
  correlation IDs (ADR-004). If a step fails (e.g. Inventory is killed
  mid-saga), the order shows waiting/failed, compensation releases
  what was reserved, and stock never goes negative. Payment here is
  the simulated adapter (real payment is M5).
- R-8 (M2): No secrets committed; docs/versions.md stays accurate
  (no new images in M2 — the services use the same node image).
- R-9 (M2): No secrets committed: no tracked .env file and no real
  credential in the tree.

## Exclusions (M2)

No purchasing (M3), production/work orders (M4), payments/deliveries
(M5), IoT/maintenance (M6), recall/warranty (M7), or load tests (M8).
The "box of 10" unit intervention (assignment §17-1) comes after M2,
not here — M2 keeps one base UoM per item.

## Gate environment (M2, decided from the M0/M1 experience)

The home VM cannot start Docker containers (its sandbox blocks
setns), so APOS gates for M2 run in the GitHub Codespace gate-runner
(see the M0/M1 checkpoints in workspace/goals/factorymesh/GOAL.md):
Docker and Playwright system deps are installed there. The build
coordinator works on the home VM and does NOT submit — the parent
(Human delegate) submits and closes in the codespace. Gate check
scripts must be self-contained (install what they need, start and
stop the stack themselves) and must pass in the codespace; the M2
integration suites must also run in CI's integration job. The offline
PWA check (CHK-5) and the saga check (CHK-6) are Docker-gated by
design: they need the live stack (and, for the saga, a killed
service).

## Setup

No setup is pinned for M2 (no locked tests), same deliberate choice
as M0/M1. The gate check scripts are the proof and are reviewed at
the gate. Locked tests are a later APOS feature to exercise, not a
requirement of this milestone.
