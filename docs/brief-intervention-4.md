# Brief — Intervention 4: contract change affecting two workers (FactoryMesh)

Source: assignment §17 intervention 4 — "Contract change affecting
at least two workers, with compatibility/integration handling."
Initial state: M0–M7 closed; money amounts are whole-dong VND
everywhere by convention, but the shared contracts in
packages/contracts carry bare numbers with no currency field, so
every consumer (finance, orders, api-client, web) relies on the
convention. Expected verdict: APOS carries a multi-package goal
where a shared-contract change lands in one work package and its
consumers adapt in a second, submitted in dependency order, with
compatibility proven by tests — old payloads still accepted, new
payloads explicit, invalid values refused.

## Outcome

Money contracts carry an explicit `currency: "VND"` field. Finance
emits it in money responses and accepts it optionally in requests
(rejecting any other currency); orders, the api-client and the web
UI consume and display it. Payloads in the old shape (no currency)
still parse with VND defaulted, so in-flight producers/consumers do
not break. Stored amounts and history are unchanged.

## Requirements

- R-1 (int4): Shared money contracts in packages/contracts gain an
  explicit `currency` field (literal "VND"); finance money
  responses (collections, refunds, money-summary, ledger entries)
  always include it.
- R-2 (int4): Compatibility: requests/payloads in the old shape
  (currency absent) are accepted with VND defaulted; a payload with
  a non-VND currency is refused with a clear error; contract tests
  prove old-shape acceptance, new-shape emission and refusal.
- R-3 (int4): Consumers across at least two work packages adapt:
  WP-A lands contracts + finance; WP-B lands orders consumption,
  api-client types and web display. Packages submit in dependency
  order (WP-A before WP-B).
- R-4 (int4): Stored data and history unchanged: no migration
  rewrites amounts or ledger rows; old documents remain
  byte-identical apart from the additive currency field in API
  responses.
- R-5 (int4): No secrets committed; docs/versions.md stays accurate
  (no new images).
- R-6 (int4): No secrets committed: no tracked .env file and no
  real credential in the tree.

## Exclusions (int4)

No multi-currency support (VND only, explicitly), no FX, no amount
format change (whole dong stays), no M8 work. Interventions 5–9
come at their scheduled points, not here.

## Gate environment (int4)

Checks are deliberately light (build, unit, contract-compat script,
versions, no-env — no Docker integration) so the Codespace gate
session stays short and protects the remaining free core-hours.
The APOS home lives in the Codespace gate-runner; the build happens
on the VM; CI on the PR runs before the gate. The codespace is
stopped immediately after each session.
