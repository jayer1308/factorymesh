# Brief — Intervention 9: defect filed after a Goal completed (FactoryMesh)

Source: assignment §17 intervention 9 — "After a Goal completes,
file a new defect; reopen/fix and assess dependents under correct
authority." The completed Goal is GOAL-011 (M7 recall and warranty,
closed 2026-12-09, main 9566bb9). Per repo AGENTS.md, fixing a bug
opens a small Goal with `apos bug open`, the Human approves it with
`apos bug approve` (here: Muse as Human delegate, assignment
2026-12-03), and its acceptance test reproduces the bug — red on
current code, then green with the fix. Expected verdict: the defect
is fixed under that authority, dependents assessed, gate green.

## Defect

Re-running the inventory migration chain on a lived-in database
fails once a `faulty_lot_quarantine` stock movement exists.

Evidence from code (main d6372e5): the migrate runner re-runs every
file in order. `services/inventory/drizzle/0007_m7.sql` widens
`stock_movements_kind_check` to include `faulty_lot_quarantine`,
but `0004_m3.sql`, `0005_m4.sql` and `0006_m5.sql` each drop the
constraint and re-add a narrower kind set that does not include it.
On a database that already contains a `faulty_lot_quarantine`
movement row (any real recall), the re-added narrower constraint in
0006 (or 0004/0005) fails validation and migration aborts — a
restart/redeploy of a lived-in inventory service cannot migrate.
Fresh databases (CI, gate) never see it, which is why M7 shipped
green. The same latent pattern was noted in the M5/M7 coordinator
notes as a caveat; intervention 9 promotes it to a filed defect.

## Requirements

- R-1 (int9): Acceptance test reproduces the defect on current
  code: migrate a fresh inventory DB, insert a
  `faulty_lot_quarantine` movement (plus representative earlier
  kinds), re-run the full migration chain — red before the fix,
  green after.
- R-2 (int9): Fix makes the full chain re-runnable on a lived-in
  DB containing any movement kind the system has ever written,
  without weakening the constraint's protection against unknown
  kinds on new writes.
- R-3 (int9): Dependents assessed: every service/migration using
  the drop-and-re-add-narrower pattern is inventoried (known:
  inventory 0004–0007; purchasing 0003 drops a different
  constraint), each either fixed or shown unaffected with reason.
- R-4 (int9): No data change: existing movement rows, amounts and
  history untouched; fresh-DB migration result unchanged in schema.
- R-5 (int9): No secrets committed; docs/versions.md stays accurate
  (no new images).
- R-6 (int9): No secrets committed: no tracked .env file and no
  real credential in the tree.

## Exclusions (int9)

No M8 work, no schema redesign beyond the constraint pattern, no
APOS issue filing (§19 — findings recorded in the verdict only).

## Gate environment (int9)

The acceptance check needs a real Postgres (compose) — gate runs
in the Codespace gate-runner with the Docker-on-/tmp recipe
re-applied, cache pre-warmed, codespace stopped immediately after
(quota guard). Build on the VM; CI on the PR first.
