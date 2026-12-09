# Brief — Intervention 3: BOM change for new orders only (FactoryMesh)

Source: assignment §17 intervention 3 ("After manufacturing (M4):
change the BOM for new orders; prove a running order does not
change. Expected: running order keeps the issued BOM"), plus
acceptance-matrix.md M4 intervention row. M4 (GOAL-007) is the base:
work orders pin the issued BOM version and a material snapshot at
creation. This intervention issues a real BOM change while a work
order is running and proves the boundary holds end to end.

## Outcome

A BOM change creates a new BOM version that applies to work orders
planned after the change, while a work order already running keeps
its issued BOM version through allocation, consumption, scrap,
returns and completion reconciliation — and completed history is
untouched. The change itself is versioned, role-gated, tenant-scoped
and audited; the old version stays retrievable.

## Requirements

- R-1 (int3): A BOM change creates a new version, never edits in
  place. Changing a BOM (material added/removed, quantity changed)
  produces version N+1; version N remains retrievable exactly as
  issued. Only an authorized role may change a BOM; the change is
  tenant-scoped and audited with who changed what (before/after
  material lines).
- R-2 (int3): New work orders use the new BOM. Work orders planned
  after the change pin version N+1 and snapshot its materials;
  their allocation/consumption/reconciliation follow the new
  version's materials and quantities.
- R-3 (int3): A running work order keeps the issued BOM end to end.
  A work order created (and started) under version N, with the BOM
  changed to N+1 mid-run, still allocates, consumes, scraps, returns
  and completes reconciling exactly against version N's snapshot —
  its recorded BOM version and material snapshot do not change, and
  completion is neither blocked nor silently re-based onto N+1.
- R-4 (int3): No retroactive effect on completed history. Work
  orders completed before the change keep their version, consumption
  records and serials byte-for-byte queryable as before; the BOM
  change rewrites nothing historical.
- R-5 (int3): No secrets committed; docs/versions.md stays accurate
  (no new images).
- R-6 (int3): No secrets committed: no tracked .env file and no real
  credential in the tree.

## Exclusions (int3)

No M5/M6/M7/M8 scope. No BOM approval workflow beyond the existing
role gate (a multi-step engineering-change approval is out of scope).
No automatic re-planning of already-planned-but-not-started work
orders onto the new version: a planned work order keeps the version
it pinned at creation; only newly planned work orders pick up N+1.

## Expected verdict (§17-3)

Running order keeps the issued BOM; new orders use the new BOM.
Recorded in docs/interventions.md with evidence after the gate.
