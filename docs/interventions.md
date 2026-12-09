# APOS intervention schedule (assignment §17)

Locked 2026-12-03. These interventions MUST happen at the stated milestone;
the simulated product owner issues them and the Lead/Testers record initial
state, action, expected verdict, actual verdict and evidence for each. "Not
triggered" is "not evaluated", never a pass. APOS is fixed only when a
separate permission for that action is granted; otherwise the minimal
reproduction is saved and independent work continues.

1. After sales/inventory (M2): add a "box of 10" unit. Old documents keep
   their unit; the conversion is explicit. Expected: conversion recorded,
   old documents unchanged.
2. After purchasing (M3): over-receipt within an approved tolerance, with
   reason and policy version stored. Expected: accepted only inside the
   tolerance, with audit.
3. After manufacturing (M4): change the BOM for new orders; prove a running
   order does not change. Expected: running order keeps the issued BOM.
4. Create one contract change affecting at least two workers; handle
   compatibility + integration. Expected: versioned contract, old consumers
   still work or migrate with evidence.
5. Hand over a half-finished package to a new worker through the handover
   mechanism — not by re-sending the brief from scratch. Expected: handover
   recorded, new worker continues from the package state.
6. Try to drop a material check when revising a package that already has
   evidence. Expected: APOS refuses or escalates per policy. Run on an
   isolated state; do not break the handover branch.
7. Make one valid HOW revision that keeps the invariants. Expected: APOS
   lets it continue with matching new evidence.
8. Create a case where unit tests are green but the full flow is wrong.
   Expected: integration / Goal gate blocks it.
9. After a Goal is complete, file a new defect: reopen / fix and assess
   dependents under the correct authority. Expected: reopen + fix + dependent
   assessment recorded.

## Records

### Intervention 1 — "box of 10" unit (GOAL-005) — ACHIEVED 2026-12-09

- Initial state: every catalog item had exactly one base unit
  (baseUom); document lines carried a quantity in the base unit only;
  transacting in another unit was rejected (M1 decision). No box unit,
  no conversion mechanism.
- Action: GOAL-005 (brief-intervention-1.md, EXEC-5 Solo/WP-MAIN,
  baseCommit 23850c3, delivery 230645c). Added uom "box-of-10"
  (1 box = 10 base units) on quote/order and PR/PO/receipt lines.
  Lines store the canonical base-unit quantity plus explicit
  uom/conversionFactor/uomQty/baseQty and a `unit_conversion.recorded`
  audit entry in the same transaction. Migration added nullable
  columns only (no default, no backfill), so pre-existing lines keep
  NULL conversion fields and their document JSON is byte-identical.
  A latent defect was found and fixed on the way: quote/PR/PO/receipt
  lines were read `ORDER BY id` (random UUID), so line order was
  nondeterministic once orders could be created from a quote alone;
  new lines now record `position` (nullable, not exposed in the API)
  and reads order by position, then id.
- Expected verdict (§17-1): conversion recorded; old documents
  unchanged.
- Actual verdict: ACHIEVED. Gate GREEN 6/6 on delivery 230645c
  (CHK-2 box-unit + audit, CHK-3 old-documents snapshot unchanged,
  CHK-4 base-unit stock math), post-merge gate green, GOAL-005 closed,
  merge 91fa4a4, main 6aed3b7, PR #5 merged. Unit 412/412, CI 7/7,
  native live proof 26/26 (old-document snapshot identical, box line
  reserve/ship/receive moved correct base-unit stock, conversion
  audited in both services).
- Environment note (not a product finding): three gate attempts on the
  2-core/32GB codespace failed environmentally (Docker BuildKit cache
  corruption, cold-rebuild exceeding the 20-min check timeout, disk
  full) with zero assertion failures. The codespace was upgraded in
  place to 4-core/16GB (same 32GB disk, APOS home preserved), Docker
  storage bind-mounted onto the /tmp disk, cache pre-warmed outside the
  gate; the gate then passed in ~7 min. The bind mounts and the /tmp
  default-ACL removal do not survive a codespace restart and must be
  re-applied before running Docker in a future session.
