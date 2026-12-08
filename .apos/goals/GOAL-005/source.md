# Brief — Intervention 1: "box of 10" unit (FactoryMesh)

Source: assignment §17 intervention 1 (after sales/inventory, M2; deferred
until M3 closed, run now before M4). The simulated product owner issues
the intervention; the Lead/Testers record initial state, action,
expected verdict, actual verdict and evidence in docs/interventions.md.
ADR-002 (service ownership), ADR-003 (tenant+auth) and ADR-005 (platform
service) are the governing decisions; the M3 delivery (orders, inventory,
manufacturing, purchasing, finance, telemetry services, BFF session, demo
seed, offline PWA, saga, per-service event queues) is the base.

## Initial state (before the intervention)

Every catalog item has exactly one base unit of measure (baseUom, one of
ALLOWED_UOMS in packages/contracts/src/catalog.ts). Document lines
(quote/order lines in Orders, PO/receipt lines in Purchasing, BOM lines in
Manufacturing) carry a quantity in a unit, but there is no conversion
mechanism: a line quantity is always in the item's base unit, and a
request to transact in a different unit is rejected (the M1 decision).
There is no "box of 10" unit.

## Action (the intervention)

Add a "box of 10" unit: a packaging unit that contains exactly 10 base
units of an item. A document line may be expressed in boxes of 10, and
whenever it is, the conversion (1 box = 10 base units) is explicit and
recorded — never silent, never inferred from context.

## Outcome

A document line can be created in the "box of 10" unit with the
conversion factor and the resulting base-unit quantity recorded on the
line; stock reservation/shipping for such a line moves the correct
base-unit quantity; and every document created before this change keeps
its original unit and quantities byte-for-byte — adding the new unit
does not rewrite, re-denominate or otherwise alter old documents.

## Requirements

- R-1 (INT-1): The "box of 10" unit exists and can be used on document
  lines (at minimum sales order lines and purchase order lines). A line
  expressed in boxes records the conversion factor (10) and the
  base-unit quantity it represents. The conversion is explicit data on
  the line, not a display-time computation.
- R-2 (INT-1): Old documents are unchanged. A quote, order or purchase
  order created before this change keeps its original unit and
  quantities after the change; adding the box unit does not migrate,
  rewrite or re-denominate existing documents. This is proven by a
  before/after snapshot comparison in the check.
- R-3 (INT-1): The conversion is recorded and auditable. Whenever a
  box quantity is converted to base units (for stock, reservation,
  receipt or reporting), the conversion factor and both quantities are
  present in the record/audit trail; there is no silent conversion path.
- R-4 (INT-1): Stock math stays correct with the box unit. Reserving
  and shipping a box-unit sales line decrements base-unit stock by
  boxes × 10; receiving a box-unit purchase line adds the correct
  base-unit quantity (through the existing QC-hold flow). No negative
  stock, no double-count.
- R-5 (INT-1): No secrets committed; docs/versions.md stays accurate
  (no new images — the services use the same node image).
- R-6 (INT-1): No tracked .env file and no real credential in the tree.

## Exclusions (INT-1)

No over-receipt tolerance (that is intervention 2, after M3 — a separate
goal), no BOM change (intervention 3, after M4), no production/work
orders (M4), payments/deliveries (M5), IoT/maintenance (M6),
recall/warranty (M7), or load tests (M8). No general multi-unit
conversion matrix: this intervention adds exactly one packaging unit
(box of 10) with its explicit factor, not an arbitrary unit system.

## Expected verdict (assignment §17-1)

Conversion recorded; old documents unchanged. If either half fails, the
intervention is recorded as not-achieved with the evidence, never as a
pass.

## Gate environment

APOS 0.1.0-beta.2 (user decision 2026-12-07). The APOS home lives in
the Codespace "obscure journey" (no local restore); the build happens on
the VM, the gate and close in the Codespace (Docker works there). No
setup is pinned for this goal (consistent with M0–M3).
