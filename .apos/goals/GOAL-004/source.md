# Brief — M3 Purchasing and incoming QC (FactoryMesh)

Source: assignment §13 milestone M3, plus §3/§4 (tenants, roles, audit),
§6 (mandatory stack), §7 (architecture), §10 (demo profile), §14 (CI),
and acceptance-matrix.md M3 rows. ADR-003 (tenant+auth) and ADR-005
(platform service) are the governing decisions; the M2 delivery
(orders/inventory/finance services, BFF session, demo seed, offline PWA,
saga) is the base this milestone builds on.

## Outcome

A purchase requisition becomes a purchase order, goods are received
partially, inspected, and only then become usable stock — end to end,
per role, with new receipts sitting in QC-hold (unusable for
production/shipping) until they pass inspection, rejected goods returned
or scrapped by an audited decision, over-receipt refused in v1, and a
cancel of unreceived quantity keeping the received history intact.

## Requirements

- R-1 (M3): PR → approve → PO → partial receive → QC → usable stock
  works end to end per role. The Purchasing service owns requisitions,
  purchase orders and receipts; Manufacturing & Quality owns incoming
  QC inspection; Inventory owns stock movements and usable stock. An
  order moves through its states only by the defined transitions, and
  every transition is tenant-scoped and audited.
- R-2 (M3): New receipts sit in QC-hold and are unusable for
  production/shipping. Stock in QC-hold cannot be reserved, allocated
  or shipped; an allocation attempt from QC-hold is refused.
- R-3 (M3): Rejected goods are returned or scrapped by an audited
  decision. A QC rejection records who decided, what was decided
  (return to supplier or scrap), and why; the stock state reflects the
  decision (returned/scrapped quantity leaves usable and QC-hold stock)
  and the decision is retrievable from the audit log.
- R-4 (M3): Over-receipt is refused in v1 (no auto tolerance). A
  receipt for more than the ordered quantity is rejected with 400;
  no tolerance is applied automatically. (The tolerance intervention,
  assignment §17-2, comes after M3, not here.)
- R-5 (M3): Cancelling the unreceived quantity keeps the received
  history. A PO can be cancelled for the part not yet received; what
  was already received, inspected and stocked stays in history and in
  stock — the cancel never deletes received data.
- R-6 (M3): No secrets committed; docs/versions.md stays accurate
  (no new images in M3 — the services use the same node image).
- R-7 (M3): No secrets committed: no tracked .env file and no real
  credential in the tree.

## Exclusions (M3)

No production/work orders (M4), payments/deliveries (M5),
IoT/maintenance (M6), recall/warranty (M7), or load tests (M8). The
over-receipt tolerance intervention (assignment §17-2) comes after M3,
not here — M3 refuses over-receipt (400).

## Gate environment (M3, decided from the M0–M2 experience)

The home VM cannot start Docker containers (its sandbox blocks
setns), so APOS gates for M3 run in the GitHub Codespace gate-runner
(see the M0–M2 checkpoints in workspace/goals/factorymesh/GOAL.md):
Docker and Playwright system deps are installed there. The build
coordinator works on the home VM and does NOT submit — the parent
(Human delegate) submits and closes in the codespace. Gate check
scripts must be self-contained (install what they need, start and
stop the stack themselves) and must pass in the codespace; the M3
integration suites must also run in CI's integration job. The
purchasing/QC checks (CHK-2..CHK-6) are Docker-gated by design: they
need the live stack.

APOS version for M3 is **0.1.0-beta.2** (user decision 2026-12-07):
it fixes #124 (unpinned close with --json) and #127 (package revision
no longer silently drops mapped checks). The APOS home for M3 lives in
the Codespace (user decision 2026-12-07: do M3 in the Codespace, no
local restore) — goal create/approve/select/propose/commit, submit and
close all run there. The home VM keeps a beta.2 install for reference
only; its local home is stale (GOAL-003 executing) and must NOT be
restored from the on-disk M0-only tarball.

## Setup

No setup is pinned for M3 (no locked tests), same deliberate choice
as M0–M2. The gate check scripts are the proof and are reviewed at
the gate. Locked tests are a later APOS feature to exercise, not a
requirement of this milestone.
