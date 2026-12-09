# EXEC-12 v1: solo-direct

Two work packages submitted in dependency order, one commit per package on branch apos/GOAL-012. WP-A first: packages/contracts money schemas gain explicit currency VND, services/finance emits and accepts it (old-shape payloads accepted with VND defaulted, non-VND refused), plus the contract-compat check script scripts/check-int4-compat.sh. WP-B second, only after WP-A: services/orders consumption, packages/api-client types and apps/web display adapt to the explicit currency. Compatibility is proven by contract tests. Light checks only, no Docker; keep the gate session short.

```json
{
  "id": "EXEC-12",
  "version": 1,
  "goalId": "GOAL-012",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "Two work packages submitted in dependency order, one commit per package on branch apos/GOAL-012. WP-A first: packages/contracts money schemas gain explicit currency VND, services/finance emits and accepts it (old-shape payloads accepted with VND defaulted, non-VND refused), plus the contract-compat check script scripts/check-int4-compat.sh. WP-B second, only after WP-A: services/orders consumption, packages/api-client types and apps/web display adapt to the explicit currency. Compatibility is proven by contract tests. Light checks only, no Docker; keep the gate session short.",
  "risks": [
    "Old-shape money payloads without currency must keep parsing with VND defaulted, or existing producers break",
    "A non-VND currency must be refused with a clear error, never silently accepted or converted",
    "Consumers in orders, api-client and web must display the currency from the contract without changing amounts or rewriting stored data or ledger rows",
    "Submitting WP-B before WP-A would break the contract boundary; dependency order must hold"
  ],
  "baseCommit": "0c644202b9c8a229cda90edb2505fb10fc199125",
  "sourceSha256": "9e2b73f97a62aac156195a998a5adc984d6446d3c2ec62be5abb91c852516bc6",
  "estimatedCost": {
    "wallMinutes": 720
  },
  "rationale": "A shared-contract change must land before consumers adapt, so WP-B depends on WP-A and the packages submit in that dependency order (WP-A before WP-B); splitting the change across two packages proves integration handling of a contract change affecting two workers.",
  "sharedPaths": [
    "packages/contracts",
    "package.json",
    "pnpm-workspace.yaml"
  ],
  "acceptanceMapping": [
    {
      "acceptanceId": "AC-1",
      "verification": "CHK-1: pnpm install --frozen-lockfile && pnpm build exits 0 on the final tree after WP-A and WP-B"
    },
    {
      "acceptanceId": "AC-2",
      "verification": "CHK-2: bash scripts/check-int4-compat.sh proves money contracts carry explicit currency VND and services/finance emits it"
    },
    {
      "acceptanceId": "AC-3",
      "verification": "CHK-2: bash scripts/check-int4-compat.sh proves old-shape payloads are accepted with VND defaulted and non-VND currency is refused"
    },
    {
      "acceptanceId": "AC-4",
      "verification": "CHK-3: pnpm unit is green across finance, orders, api-client and web, with WP-A submitted before WP-B in dependency order"
    },
    {
      "acceptanceId": "AC-5",
      "verification": "CHK-3: pnpm unit proves amounts and ledger rows are unchanged and no migration rewrites stored data"
    },
    {
      "acceptanceId": "AC-6",
      "verification": "CHK-4: node scripts/check-versions.mjs exits 0; docs/versions.md stays accurate with no unpinned or unlisted image"
    },
    {
      "acceptanceId": "AC-7",
      "verification": "CHK-5: the tracked-file test exits 0, proving git ls-files contains no .env file"
    }
  ],
  "verificationStrategy": "CI on the PR first, then the light APOS gate in this codespace (obscure journey) on the exact submitted commits; each AC-1..AC-7 maps to its CHK command from GOAL-012. Light checks only, no Docker; keep the gate session short."
}
```
