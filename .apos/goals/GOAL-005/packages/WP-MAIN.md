# WP-MAIN v1: A document line can be created in the box-of-10 unit with the conversion factor and the base-unit quantity recorded on the line; stock reservation/shipping for such a line moves the correct base-unit quantity; and every document created before this change keeps its original unit and quantities unchanged.

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-005",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "A document line can be created in the box-of-10 unit with the conversion factor and the base-unit quantity recorded on the line; stock reservation/shipping for such a line moves the correct base-unit quantity; and every document created before this change keeps its original unit and quantities unchanged.",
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
    "No over-receipt tolerance (intervention 2, a separate goal)",
    "No BOM change (intervention 3, after M4)",
    "No production/work orders (M4), payments/deliveries (M5), IoT/maintenance (M6), recall/warranty (M7), or load tests (M8)",
    "No general multi-unit conversion matrix: exactly one packaging unit (box of 10) with its explicit factor"
  ],
  "dependencies": [],
  "interfaces": [
    "EXEC-5@v1"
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
      "text": "A document line in the box-of-10 unit records the explicit conversion factor and the base-unit quantity it represents",
      "goalAcceptanceId": "AC-2",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Old documents keep their original unit and quantities: a before/after snapshot of a pre-existing document is unchanged",
      "goalAcceptanceId": "AC-3",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Stock math stays correct with the box unit: reserving and shipping a box-unit line moves the correct base-unit quantity",
      "goalAcceptanceId": "AC-4",
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "The conversion is recorded and auditable: factor, box quantity and base quantity are present in the record whenever a conversion happens",
      "goalAcceptanceId": "AC-5",
      "checkIds": [
        "CHK-2",
        "CHK-4"
      ]
    },
    {
      "id": "AC-6",
      "text": "docs/versions.md still pins the stack versions with image digests, matching the running stack",
      "goalAcceptanceId": "AC-6",
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-7",
      "text": "No secrets are committed: no tracked .env file and no real credential in the tree",
      "goalAcceptanceId": "AC-7",
      "checkIds": [
        "CHK-6"
      ]
    }
  ],
  "integration": "Solo: the package is the whole Goal"
}
```
