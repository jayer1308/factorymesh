# WP-MAIN v1: Orders ship in multiple shipments with proof of delivery and shipped serials recorded; a failed delivery waits for an explicit decision with stock untouched; returns are physically received into quarantine and only re-enter usable stock after QC; deposits, partial collections, debt and approved refunds reconcile exactly in the money ledger; payment webhooks are signature-verified, amount/currency/object-checked and replay-proof; a simulator-timeout-after-accept reconciles before any replacement charge; concurrent refunds never exceed the refundable balance — end to end, per role, tenant-scoped and audited, VND whole dong.

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-009",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "Orders ship in multiple shipments with proof of delivery and shipped serials recorded; a failed delivery waits for an explicit decision with stock untouched; returns are physically received into quarantine and only re-enter usable stock after QC; deposits, partial collections, debt and approved refunds reconcile exactly in the money ledger; payment webhooks are signature-verified, amount/currency/object-checked and replay-proof; a simulator-timeout-after-accept reconciles before any replacement charge; concurrent refunds never exceed the refundable balance — end to end, per role, tenant-scoped and audited, VND whole dong.",
  "scope": [
    "services/orders",
    "services/inventory",
    "services/finance",
    "services/manufacturing",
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
    "No IoT/maintenance (M6), recall/warranty surface (M7), or load tests (M8)",
    "No real payment or shipping provider: simulated adapters only, no real money moves",
    "No invoicing/tax engine beyond the money ledger"
  ],
  "dependencies": [],
  "interfaces": [
    "EXEC-9@v1"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/orders, inventory, finance and manufacturing",
      "goalAcceptanceId": "AC-1",
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "Multi-shipment orders with proof of delivery: partial shipments record lines, quantities and exact serials; POD per shipment; stock leaves usable finished stock exactly once per shipped unit",
      "goalAcceptanceId": "AC-2",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Failed delivery waits with no stock auto-restore: the shipment enters a waiting state, usable stock is unchanged, and reship/return is an explicit audited decision",
      "goalAcceptanceId": "AC-3",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Returns are quarantined until QC: physical receipt into quarantine (not sellable/allocatable), QC pass returns to usable stock, QC fail keeps it out with audited disposition; return names serial, order, reason, QC outcome",
      "goalAcceptanceId": "AC-4",
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Deposit, partial collection, debt and approved refund reconcile exactly in an append-only money ledger; refunds require authorized approval before money moves",
      "goalAcceptanceId": "AC-5",
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Webhook integrity and anti-replay: signature, amount, currency and object verified; duplicate and out-of-order webhooks never double-count money",
      "goalAcceptanceId": "AC-6",
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Simulator-timeout-after-accept reconciles before replacement: a retry after an accepted-but-timed-out charge does not charge twice",
      "goalAcceptanceId": "AC-7",
      "checkIds": [
        "CHK-7"
      ]
    },
    {
      "id": "AC-8",
      "text": "Concurrent refunds never exceed the refundable balance: parallel refund requests serialize on the ledger, total refunded ≤ total collected",
      "goalAcceptanceId": "AC-8",
      "checkIds": [
        "CHK-8"
      ]
    },
    {
      "id": "AC-9",
      "text": "Demo seed carries delivery and payment: seeded shipments, returns and collections visible through the API/UI after a fresh seed, Vietnamese UI rendering",
      "goalAcceptanceId": "AC-9",
      "checkIds": [
        "CHK-9"
      ]
    },
    {
      "id": "AC-10",
      "text": "docs/versions.md stays accurate: every image referenced by compose is listed with its pinned version",
      "goalAcceptanceId": "AC-10",
      "checkIds": [
        "CHK-10"
      ]
    },
    {
      "id": "AC-11",
      "text": "No tracked .env file in the tree",
      "goalAcceptanceId": "AC-11",
      "checkIds": [
        "CHK-11"
      ]
    }
  ],
  "integration": "Solo: the package is the whole Goal"
}
```
