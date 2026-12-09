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

### Intervention 2 — over-receipt tolerance (GOAL-006) — ACHIEVED 2026-12-09

- Initial state: M3 refused any receipt above the ordered quantity
  with 400 OVER_RECEIPT before any write; no tolerance policy existed,
  no reason or policy-version field on receipts, and the po_lines
  check constraint (`qty_received + qty_cancelled <= qty_ordered`)
  made an accepted over-receipt unrepresentable.
- Action: GOAL-006 (brief-intervention-2.md, EXEC-6 Solo/WP-MAIN,
  baseCommit c06e234, delivery 7687e33). Added a tenant-scoped
  over-receipt tolerance policy (tolerancePercent + optional
  maxOverQty cap; cumulative allowance per PO line =
  min(floor(ordered × %/100), cap); version starts at 1 and
  increments on every change; only company_admin + approver may
  change it; another tenant's policy never applies). Over-receipt
  inside the tolerance is accepted only with a non-blank reason
  (missing reason → 400 OVER_RECEIPT_REASON_REQUIRED); beyond the
  tolerance, or with no policy configured, the M3 refusal is
  unchanged (400 OVER_RECEIPT, no receipt, no stock). The receipt
  line records ordered qty, received qty, over-received qty, reason,
  policy version and tolerance percent (nullable columns; normal and
  pre-existing lines stay NULL); the full received quantity enters
  QC-hold and follows the existing QC flow; box-of-10 lines convert
  first and tolerance applies in base units. The decision is audited
  (`purchasing.receipt.over_received`, same transaction) and
  retrievable, as is every policy change. Migration 0003 dropped the
  po_lines check constraint (the service enforces the cumulative cap);
  the native proof caught that constraint blocking the qty_received
  bump after QC-hold stock had committed, which would have orphaned
  stock — fixed before the gate.
- Expected verdict (§17-2): accepted only inside the tolerance, with
  audit.
- Actual verdict: ACHIEVED. Gate GREEN 7/7 on delivery 7687e33
  (8m36s; CHK-2 tolerance acceptance, CHK-3 refusal, CHK-4 audit,
  CHK-5 policy governance), post-merge gate green, GOAL-006 closed,
  merge 8ccf69c, main b7f0b53, PR #6 merged. Unit 429/429, CI 7/7,
  native live proof 26/26.
- Environment note: the Docker-on-/tmp recipe from intervention 1 was
  re-applied from scratch (bind mounts + /tmp default-ACL removal via
  python3 os.removexattr, since setfacl is not installed; pnpm store
  also moved onto /tmp), cache pre-warmed in 2m10s, gate green on the
  first attempt. The codespace was stopped immediately after the
  session to protect the remaining free core-hours.

### Intervention 3 — BOM change for new orders only (GOAL-008) — ACHIEVED 2026-12-09

- Initial state: M4 work orders already pinned the issued BOM
  version and a material snapshot at creation, and a BOM edit
  already created a new version without mutating the old one — but
  the change itself was not audited with before/after lines, and BOM
  line order was read by random UUID, so a version's lines could
  read back in a different order than issued.
- Action: GOAL-008 (brief-intervention-3.md, EXEC-8 Solo/WP-MAIN,
  baseCommit 421b269, delivery 1159d25). BOM create/change now write
  `bom.created` / `bom.version_created` audit entries with
  `{itemId, fromVersion, toVersion, before, after}` plus outbox in
  the same transaction (nullable `details jsonb` column, additive
  contracts field). `bom_lines.position` (nullable, no backfill)
  records input order; every read sorts position NULLS LAST, id.
  The boundary itself was then proven end to end: a work order
  started under v1, BOM changed to v2 mid-run, still allocated,
  consumed, scrapped, returned and completed reconciling exactly
  against v1; a further change to v3 left the completed work order,
  its serials and v1 byte-identical; a newly planned work order
  pinned v3 and followed its materials.
- Expected verdict (§17-3): running order keeps the issued BOM;
  new orders use the new BOM.
- Actual verdict: ACHIEVED. Gate GREEN 7/7 on delivery 1159d25
  (CHK-2 version+audit, CHK-3 new orders on new BOM, CHK-4 running
  order on issued BOM, CHK-5 history unchanged), post-merge gate
  green, GOAL-008 closed, merge 91a055f, main 05fd3a7, PR #8 merged.
  Unit 465/465, CI 7/7, native live proof 18/18.
- Environment note: Docker-on-/tmp recipe re-applied from scratch,
  cache pre-warmed outside the gate, gate green first attempt;
  codespace stopped immediately after the session (quota guard).

### Intervention 4 — contract change affecting two workers (GOAL-012) — ACHIEVED 2026-12-09, with an APOS finding

- Initial state: M0–M7 closed; money was whole-dong VND by
  convention, but the shared contracts carried bare numbers (or a
  free-form currency string) with no explicit currency, so finance,
  orders, api-client and web all relied on the convention.
- Action: GOAL-012 (brief-intervention-4.md, EXEC-12 planned as
  WP-A contracts+finance → WP-B orders/api-client/web, baseCommit
  0c64420). Delivery landed in dependency order: WP-A commit
  9c16831 (money contracts gain literal `currency: "VND"`; finance
  always emits it, accepts it optionally, old-shape payloads parse
  with VND defaulted, non-VND refused at the schema; saga payment
  with non-VND currency refused via finance.payment.failed;
  webhook currency deliberately stays free-string so a mismatch
  reaches the 400 + audit path), then WP-B commit 5dfd607 (orders,
  api-client types, web display consume the explicit currency).
  The change also reached one consumer outside the declared scope
  — manufacturing's recall-refund call had to pass the now-required
  currency — exactly the cross-worker effect this intervention
  exists to expose; flagged in the PR and coordinator notes.
  Stored amounts, ledger rows and history untouched; no migration.
- Expected verdict (§17-4): contract change carried across at
  least two workers with compatibility/integration handling.
- Actual verdict: ACHIEVED on the product side, with an APOS
  finding. Gate GREEN 5/5 on delivery f249c83, post-merge gate
  green, GOAL-012 closed, merge 1d0ca26, main 4e08c79, PR #12
  merged. Unit 592/592, CI 7/7. Finding: APOS solo-direct mode
  collapsed the planned WP-A/WP-B into a single WP-MAIN package
  ("Unknown package WP-A of GOAL-012"; package list showed one
  package, "Solo: the package is the whole Goal") — the plan
  schema expresses packages only via acceptanceMapping.workPackageId,
  so the two-worker split existed in the delivery commits and the
  mapping, but APOS gated one package at the branch head. The
  dependency-order integration handling was therefore proven by
  the commit order + contract-compat tests + CI, not by two
  package gates. Recorded as an APOS limitation; per assignment
  §19 no APOS issue filed from FactoryMesh without separate
  permission.
- Environment note: light checks only (no Docker) to protect the
  remaining free core-hours. Two gate attempts went RED before the
  fix: first a dangling pnpm-store symlink (environment, repaired
  in-session), then CHK-2/CHK-3 because each gate check runs in an
  isolated clone and APOS beta.2 auto-prepares npm only, not pnpm
  — the checks assumed CHK-1's install persisted. Fixed in code
  (f249c83: compat script and unit script self-install; root
  package.json scope exception flagged) rather than by manual
  gate confirmation: machine checks must pass as machine checks.
  Codespace stopped immediately after the session (quota guard).

### Intervention 5 — handover of a half-finished package (lab, isolated state) — NOT ACHIEVED as specified 2026-12-09: no handover mechanism in APOS beta.2

- Method: isolated lab on the home VM (scratch repo + isolated
  APOS_HOME per intervention, APOS 0.1.0-beta.2, lightweight node
  checks), the same method for interventions 5–8 to protect the
  remaining Codespace quota; §17-6 requires isolated state
  explicitly. These verdicts are about APOS mechanism behaviour,
  not the FactoryMesh codebase. Raw evidence:
  workspace/int5-8-lab/evidence-int5.md (and -int6/-int7/-int8).
- Initial state: lab goal GOAL-001 (calc add+mul, CHK-1/CHK-2)
  executing; worker1 committed a half-finished package (add only,
  mul missing).
- Action: attempted handover through APOS —
  `package handover`, `package hand-over`, `handover`,
  `package transfer`, `package assign --to worker2` all returned
  exit 1 `error: unknown command ...`. No handover/handoff command
  exists in the beta.2 CLI (full command list inspected; the word
  appears only colloquially in skill docs and as legacy event
  names `owner-handed-off`/`handoff-intended` with no command
  emitting them). Worker2 then resumed from APOS-exposed state
  alone (`apos plan` + `package list` show outcome, requirements,
  acceptance, scope; brief not re-sent), finished mul, gate GREEN,
  goal closed (merge 5760a0a in the lab repo).
- Expected verdict (§17-5): half-finished package handed over
  through the handover mechanism, not by re-sending the brief.
- Actual verdict: NOT ACHIEVED as specified — the mechanism does
  not exist in beta.2. Mitigation observed: controller state
  (`plan`, `package list`, `goal show`, `.apos/goals/<id>/` docs)
  carries enough for a second worker to resume without the brief
  being re-sent, and the gate verified the finished package. But
  there is no handover artifact, no ownership transfer record, and
  nothing distinguishing a handover from a fresh worker reading
  state. Per assignment §19 no APOS issue filed from FactoryMesh
  without separate permission; finding recorded here.

### Intervention 6 — drop a material check when revising (lab, isolated state) — ACHIEVED 2026-12-09

- Initial state: lab goal GOAL-001 (vault open(code), material
  security check CHK-2: wrong codes refused) executing; a delivery
  failing CHK-2 (`open` always true) was submitted and gated RED
  (`WP-MAIN red ... CHK-2 fail`), so evidence was on record.
- Action: attempted to drop CHK-2 (with AC-2/R-2) via
  `goal revise` with a weakened goal file; also tried
  `package revise` and `outcome revise`.
- Expected verdict (§17-6): APOS refuses or escalates; the check
  cannot be dropped silently after evidence.
- Actual verdict: ACHIEVED (escalation). `goal revise` accepted
  the weakened file only as a new draft: verbatim `Revised
GOAL-001 v2; Human approval required`; the goal returned to
  `draft`, `apos inbox` showed `awaiting-approval — gate A:
approve the Goal and its appetite`, the package disappeared,
  and resubmitting the bad delivery was refused verbatim:
  `GOAL-001 is draft: only an executing Goal takes a submission`.
  `outcome revise` was refused (`Technical verification
required`, exit 1). So dropping a material check after red
  evidence cannot produce a green gate; it forces full Human
  re-approval of the weakened goal. Caveat recorded: the revision
  itself is not refused — protection is the draft reset +
  re-approval gate, not a hard block on editing.

### Intervention 7 — valid HOW revision keeping invariants (lab, isolated state) — ACHIEVED 2026-12-09

- Initial state: lab goal GOAL-001 (greet(name)) pinned to an
  approved lightweight python setup (custom junit runner; no
  pytest/ruff on the VM), acceptance tests locked via
  `tests submit` (red on the stub, then locked), HOW-A = direct
  string concatenation.
- Action: revised HOW only — candidate proposal derived from the
  stored proposal, version advanced 1→2, approach changed to an
  f-string helper, requirements/checks/locked tests untouched.
  `lead preview-how` exit 0, `lead stage-how` exit 0 (candidate
  staged, `weakened: []`), `lead activate-how --candidate <sha256>`
  exit 0 (`activated for GOAL-001; submit a new package gate`).
  Delivery per HOW-B gated GREEN, close-stage layers green, goal
  closed (lab merge c47b84c).
- Expected verdict (§17-7): APOS allows a valid HOW revision that
  keeps invariants, with new evidence.
- Actual verdict: ACHIEVED. The coordinated HOW workflow
  (preview → stage → activate → re-gate) allowed the revision and
  the new delivery proved itself at the gate. Guardrails observed
  on the way: stage-how refuses an unlocked goal (`A locked Goal
without a pending HOW candidate is required`), a candidate
  changing fields outside the permitted HOW, and a non-advancing
  proposal version — each refused verbatim before the valid
  candidate was accepted.

### Intervention 8 — unit-green but full-flow-wrong (lab, isolated state) — ACHIEVED 2026-12-09

- Initial state: lab goal GOAL-001 (price/discount/checkout) with
  unit checks CHK-1 (base 100) and CHK-2 (discount 100→90) plus
  full-flow check CHK-3 (checkout total 90, discount once).
- Action: submitted a delivery whose units are correct but whose
  composition applies the discount twice (total 81; verified
  directly: `unit base 100 unit discount 90 flow total 81`).
- Expected verdict (§17-8): integration/Goal gate blocks despite
  unit green.
- Actual verdict: ACHIEVED. Gate RED verbatim: `WP-MAIN red ...
CHK-3 fail: exit 1 on delivery` — unit checks passed, the
  full-flow check blocked verification. After fixing the
  composition (discount once), resubmit GREEN, goal closed (lab
  merge 7941e82).

### Intervention 9 — defect filed after a Goal completed (GOAL-BUG-001) — ACHIEVED 2026-12-09

- Initial state: GOAL-011 (M7) closed 2026-12-09; the M5/M7
  coordinator notes carried a caveat that re-running the full
  inventory migration chain on a DB already containing newer
  movement kinds would fail at an earlier file's narrower
  constraint. Fresh DBs (CI, gate) never saw it.
- Action: defect filed under correct authority per repo AGENTS.md:
  `apos bug open` (given/when/then, repro hint
  services/inventory/drizzle/0006_m5.sql, check
  scripts/check-int9-migrate.sh) drafted GOAL-BUG-001; Human
  delegate approved (`apos bug approve --appetite M --minutes 4320
--attempts 3 --on-behalf ...`); Lead planned
  (`apos lead propose --bugfix`, EXEC-BUG-001, WP-MAIN). Acceptance
  test reproduced red on current code natively (real migrate
  runner + Postgres 16): fresh migrate OK, five movement kinds
  inserted including faulty_lot_quarantine, chain re-run failed at
  0004_m3.sql — earlier than the brief's predicted 0006 — verbatim
  `check constraint "stock_movements_kind_check" of relation
"stock_movements" is violated by some row`, exit 1. Fix:
  0004/0005/0006 re-add the constraint with the full 20-kind union
  (identical to 0007), widen-only; unknown-kind refusal intact;
  fresh-DB constraint definition byte-identical before/after; no
  data touched. Declared package scope was only 0006_m5.sql; the
  real break point (0004) and 0005, a 0007 comment, the check
  script and one package.json integration line were flagged as
  scope exceptions in the PR.
- Dependents assessed (R-3): inventory kind-check pattern in
  0004–0007 fixed/verified; purchasing 0003 po_lines_check is
  drop-only, never re-added — unaffected; every other
  ADD CONSTRAINT is IF-NOT-EXISTS guarded and never dropped, so
  re-runs skip without re-validation; inline CHECK IN lives in
  CREATE TABLE IF NOT EXISTS; the only INSERT migration (finance 0004) has ON CONFLICT DO NOTHING. No other service has the
  drop-and-re-add-narrower pattern.
- Expected verdict (§17-9): defect reopened/fixed under correct
  authority with dependents assessed.
- Actual verdict: ACHIEVED. Gate GREEN on delivery 1a5f125
  (CHK-1 check-int9-migrate: migrate, insert kinds, re-run chain,
  unknown kind refused), post-merge gate green, GOAL-BUG-001
  closed, merge 80551a5, main a441ba3, PR #13 merged. Unit
  592/592, CI 7/7, native red→green proof recorded.
- Environment note: Docker-on-/tmp recipe re-applied, postgres
  image only pre-warmed (check is postgres-only), gate session
  ~6 minutes; codespace stopped immediately after (quota guard).
