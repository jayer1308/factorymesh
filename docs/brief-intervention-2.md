# Brief — Intervention 2: over-receipt tolerance (FactoryMesh)

Source: assignment §17 intervention 2 (after purchasing, M3; run now
that M3 and intervention 1 are closed, before M4). The simulated
product owner issues the intervention; the Lead/Testers record initial
state, action, expected verdict, actual verdict and evidence in
docs/interventions.md. ADR-002 (service ownership), ADR-003
(tenant+auth) and ADR-005 (platform service) are the governing
decisions; the M3 + intervention-1 delivery (purchasing with PR/PO/
receipts/QC-hold, box-of-10 unit with explicit conversion, per-service
event queues) is the base.

## Initial state (before the intervention)

Over-receipt is refused unconditionally (the M3 decision): a receipt
for more than the ordered quantity on a PO line is rejected with 400
`OVER_RECEIPT` before any write, no tolerance is applied, and no stock
is created. There is no tolerance policy, no policy version, and no
way to record an approved over-receipt.

## Action (the intervention)

Introduce an approved over-receipt tolerance: a tenant-scoped policy
(tolerance value + policy version, managed by an authorized role)
under which a receipt may exceed the ordered quantity by up to the
tolerance — but only with a recorded reason, and only inside the
tolerance. The policy version applied is stored with the receipt and
in the audit trail.

## Outcome

A receipt above the ordered quantity but within the approved
tolerance, supplied with a reason, is accepted: the full received
quantity enters QC-hold through the existing incoming-QC flow, and the
receipt records the ordered quantity, received quantity,
over-received quantity, reason, and policy version. A receipt beyond
the tolerance, or within the tolerance without a reason, is refused
with 400 and creates no stock — the M3 refusal behavior is preserved
outside the approved tolerance. Every tolerance decision is audited
and retrievable.

## Requirements

- R-1 (INT-2): An approved over-receipt tolerance policy exists:
  tenant-scoped, carrying a tolerance value (percentage and/or
  absolute cap — Lead's design, recorded) and a policy version that
  increments on change. Only an authorized role may create/change it;
  another tenant's policy never applies.
- R-2 (INT-2): Over-receipt within the approved tolerance is accepted
  only with a reason. The receipt records ordered qty, received qty,
  over-received qty, the reason, and the policy version applied. The
  full received quantity (including the over-received part) enters
  QC-hold and follows the existing QC pass/fail flow; box-of-10 lines
  convert explicitly as in intervention 1.
- R-3 (INT-2): Over-receipt beyond the tolerance is refused with 400
  and creates no stock; over-receipt within the tolerance but without
  a reason is likewise refused. With no policy configured, behavior is
  exactly the M3 refusal (zero tolerance).
- R-4 (INT-2): The tolerance decision is audited: who received,
  ordered vs received quantities, tolerance applied, policy version,
  and reason are present in the audit trail and retrievable. No silent
  tolerance path exists.
- R-5 (INT-2): No secrets committed; docs/versions.md stays accurate
  (no new images — the services use the same node image).
- R-6 (INT-2): No tracked .env file and no real credential in the tree.

## Exclusions (INT-2)

No BOM change (intervention 3, after M4), no production/work orders
(M4), payments/deliveries (M5), IoT/maintenance (M6), recall/warranty
(M7), or load tests (M8). No automatic tolerance without a configured
policy and a reason; no retroactive application to receipts recorded
before the policy existed.

## Expected verdict (assignment §17-2)

Accepted only inside the tolerance, with audit. If over-receipt is
accepted outside the tolerance, without a reason, or without the
policy version recorded, the intervention is recorded as
not-achieved with the evidence, never as a pass.

## Gate environment

APOS 0.1.0-beta.2. The APOS home lives in the Codespace "obscure
journey" (upgraded in place to 4-core/16GB on 2026-12-09; same 32GB
disk). Docker storage is bind-mounted onto the /tmp disk and /tmp's
default ACL must be removed before image builds — neither survives a
codespace restart, so each gate session re-applies them before running
Docker (see docs/interventions.md intervention-1 record). The build
happens on the VM; setup, gate and close in the Codespace. Stop the
codespace right after each session (240-min idle timeout at 4 cores
would burn up to 16 of the ~35 remaining free core-hours). No setup is
pinned for this goal (consistent with M0–M3 and intervention 1).
