# WP-MAIN v1: A purchase requisition becomes a purchase order, goods are received partially, inspected, and only then become usable stock — end to end, per role, with new receipts in QC-hold until they pass inspection, rejected goods returned or scrapped by an audited decision, over-receipt refused in v1, and a cancel of unreceived quantity keeping the received history intact.

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-004",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "A purchase requisition becomes a purchase order, goods are received partially, inspected, and only then become usable stock — end to end, per role, with new receipts in QC-hold until they pass inspection, rejected goods returned or scrapped by an audited decision, over-receipt refused in v1, and a cancel of unreceived quantity keeping the received history intact.",
  "scope": [
    "services/orders",
    "services/inventory",
    "services/manufacturing",
    "services/purchasing",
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
    "No production/work orders (M4), payments/deliveries (M5), IoT/maintenance (M6), recall/warranty (M7), or load tests (M8)",
    "The over-receipt tolerance intervention comes after M3, not here"
  ],
  "dependencies": [],
  "interfaces": [
    "EXEC-4@v1"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/purchasing, manufacturing and inventory",
      "goalAcceptanceId": "AC-1",
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "PR → approve → PO → partial receive → QC → usable stock works end to end per role, with every transition tenant-scoped and audited",
      "goalAcceptanceId": "AC-2",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "New receipts sit in QC-hold and are unusable: an allocation attempt from QC-hold is refused and usable stock is unchanged until QC passes",
      "goalAcceptanceId": "AC-3",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Rejected goods are returned or scrapped by an audited decision: the audit entry records who decided, what and why, and the stock state reflects the decision",
      "goalAcceptanceId": "AC-4",
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Over-receipt is refused in v1: a receipt above the ordered quantity is rejected with 400 and creates no stock",
      "goalAcceptanceId": "AC-5",
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Cancelling the unreceived quantity keeps the received history: what was received, inspected and stocked stays in history and in stock",
      "goalAcceptanceId": "AC-6",
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Deterministic demo seed provides the purchasing slice of the section-10 demo profile: suppliers, PRs, POs and receipts for FM-01",
      "goalAcceptanceId": "AC-7",
      "checkIds": [
        "CHK-7"
      ]
    },
    {
      "id": "AC-8",
      "text": "docs/versions.md still pins Node, pnpm, PostgreSQL, Redis, Mosquitto, Keycloak and Mailpit versions with image digests, matching the running stack",
      "goalAcceptanceId": "AC-8",
      "checkIds": [
        "CHK-8"
      ]
    },
    {
      "id": "AC-9",
      "text": "No secrets are committed: no tracked .env file and no real credential in the tree",
      "goalAcceptanceId": "AC-9",
      "checkIds": [
        "CHK-9"
      ]
    }
  ],
  "integration": "Solo: the package is the whole Goal"
}
```
