# WP-MAIN v1: Money contracts carry an explicit currency VND field. Finance emits it in money responses and accepts it optionally in requests (rejecting any other currency); orders, the api-client and the web UI consume and display it. Payloads in the old shape (no currency) still parse with VND defaulted, so in-flight producers/consumers do not break. Stored amounts and history are unchanged.

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-012",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "Money contracts carry an explicit currency VND field. Finance emits it in money responses and accepts it optionally in requests (rejecting any other currency); orders, the api-client and the web UI consume and display it. Payloads in the old shape (no currency) still parse with VND defaulted, so in-flight producers/consumers do not break. Stored amounts and history are unchanged.",
  "scope": [
    "packages/contracts",
    "services/finance",
    "services/orders",
    "packages/api-client",
    "apps/web",
    "tests/integration",
    "scripts"
  ],
  "exclusions": [
    "No multi-currency support: VND only, explicitly",
    "No FX and no amount format change: whole dong stays",
    "No M8 work"
  ],
  "dependencies": [],
  "interfaces": [
    "EXEC-12@v1"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace",
      "goalAcceptanceId": "AC-1",
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "Money contracts carry explicit currency VND and finance money responses always include it",
      "goalAcceptanceId": "AC-2",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Compatibility: old-shape payloads accepted with VND defaulted, non-VND currency refused, proven by contract tests",
      "goalAcceptanceId": "AC-3",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-4",
      "text": "Consumers in a second work package adapt: orders, api-client and web consume and display the explicit currency; packages submit in dependency order",
      "goalAcceptanceId": "AC-4",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-5",
      "text": "Stored data and history unchanged: amounts and ledger rows are not rewritten",
      "goalAcceptanceId": "AC-5",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-6",
      "text": "docs/versions.md stays accurate: every image referenced by compose is listed with its pinned version",
      "goalAcceptanceId": "AC-6",
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-7",
      "text": "No tracked .env file in the tree",
      "goalAcceptanceId": "AC-7",
      "checkIds": [
        "CHK-5"
      ]
    }
  ],
  "integration": "Solo: the package is the whole Goal"
}
```
