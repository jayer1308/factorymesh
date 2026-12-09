# WP-MAIN v1: A receipt above the ordered quantity but within an approved, versioned tolerance policy, supplied with a reason, is accepted with the full quantity entering QC-hold and the over-quantity, reason and policy version recorded and audited; beyond the tolerance, or without a reason, it is refused with 400 and creates no stock.

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-006",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "A receipt above the ordered quantity but within an approved, versioned tolerance policy, supplied with a reason, is accepted with the full quantity entering QC-hold and the over-quantity, reason and policy version recorded and audited; beyond the tolerance, or without a reason, it is refused with 400 and creates no stock.",
  "scope": [
    "services/purchasing",
    "services/inventory",
    "services/manufacturing",
    "services/orders",
    "apps/web",
    "packages/contracts",
    "packages/api-client",
    "packages/ui",
    "packages/test-support",
    "tests/e2e",
    "tests/integration",
    "infra/compose",
    "scripts"
  ],
  "exclusions": [
    "No BOM change (intervention 3, after M4)",
    "No production/work orders (M4), payments/deliveries (M5), IoT/maintenance (M6), recall/warranty (M7), or load tests (M8)",
    "No automatic tolerance without a configured policy and a reason; no retroactive application to earlier receipts"
  ],
  "dependencies": [],
  "interfaces": [
    "EXEC-6@v1"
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
      "text": "Over-receipt within the approved tolerance, supplied with a reason, is accepted and records over-quantity, reason and policy version",
      "goalAcceptanceId": "AC-2",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Over-receipt beyond the tolerance, or within it without a reason, is refused with 400 and creates no stock",
      "goalAcceptanceId": "AC-3",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "The tolerance decision is audited and retrievable: receiver, quantities, tolerance applied, policy version and reason",
      "goalAcceptanceId": "AC-4",
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "The tolerance policy is role-gated and tenant-scoped, and its version increments on change",
      "goalAcceptanceId": "AC-5",
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "docs/versions.md still pins the stack versions with image digests, matching the running stack",
      "goalAcceptanceId": "AC-6",
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "No secrets are committed: no tracked .env file and no real credential in the tree",
      "goalAcceptanceId": "AC-7",
      "checkIds": [
        "CHK-7"
      ]
    }
  ],
  "integration": "Solo: the package is the whole Goal"
}
```
