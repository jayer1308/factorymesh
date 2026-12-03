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
