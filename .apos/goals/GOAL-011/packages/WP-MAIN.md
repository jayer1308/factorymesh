# WP-MAIN v1: Declaring a material lot faulty opens a recall that finds exactly the serials that consumed it, grouped by order, shipment and customer; the faulty lot and its serials are blocked from allocation and shipping immediately; recalled units return into quarantine and refund through the approved money-ledger flow; warranty is managed by serial with eligibility, repair/replace and parts history; returned goods are never resalable before physical receipt and QC — end to end, per role, tenant-scoped and audited.

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-011",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "Declaring a material lot faulty opens a recall that finds exactly the serials that consumed it, grouped by order, shipment and customer; the faulty lot and its serials are blocked from allocation and shipping immediately; recalled units return into quarantine and refund through the approved money-ledger flow; warranty is managed by serial with eligibility, repair/replace and parts history; returned goods are never resalable before physical receipt and QC — end to end, per role, tenant-scoped and audited.",
  "scope": [
    "services/manufacturing",
    "services/orders",
    "services/inventory",
    "services/finance",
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
    "No M8 load/acceptance runs",
    "No customer notification sending: simulated adapter only, nothing real is sent",
    "No regulatory reporting integration"
  ],
  "dependencies": [],
  "interfaces": [
    "EXEC-11@v1"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/manufacturing, orders, inventory and finance",
      "goalAcceptanceId": "AC-1",
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "Recall from a material lot finds exact serials and customers: declaring a lot faulty lists exactly the consuming serials grouped by work order, sales order, shipment and customer, matching an independent oracle",
      "goalAcceptanceId": "AC-2",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Faulty lot blocked from allocation and shipping immediately; its remaining stock is quarantined",
      "goalAcceptanceId": "AC-3",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Warranty by serial: eligibility from delivery time and term, repair/replace recorded with parts history, replacement serial linkage preserved, ineligible claims refused",
      "goalAcceptanceId": "AC-4",
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Returned goods are not resalable before physical receipt and QC; recalled faulty units require audited scrap/repair disposition",
      "goalAcceptanceId": "AC-5",
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Recall return and refund: returned units quarantined against the recall case, refund through the approved append-only ledger with exact net collected",
      "goalAcceptanceId": "AC-6",
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Demo seed carries recall and warranty: seeded recall case and warranty records visible through the API/UI after a fresh seed, Vietnamese UI rendering",
      "goalAcceptanceId": "AC-7",
      "checkIds": [
        "CHK-7"
      ]
    },
    {
      "id": "AC-8",
      "text": "docs/versions.md stays accurate: every image referenced by compose is listed with its pinned version",
      "goalAcceptanceId": "AC-8",
      "checkIds": [
        "CHK-8"
      ]
    },
    {
      "id": "AC-9",
      "text": "No tracked .env file in the tree",
      "goalAcceptanceId": "AC-9",
      "checkIds": [
        "CHK-9"
      ]
    }
  ],
  "integration": "Solo: the package is the whole Goal"
}
```
