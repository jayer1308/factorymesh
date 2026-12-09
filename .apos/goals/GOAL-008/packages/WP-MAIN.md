# WP-MAIN v1: A BOM change creates a new BOM version that applies to work orders planned after the change, while a work order already running keeps its issued BOM version through allocation, consumption, scrap, returns and completion reconciliation — and completed history is untouched. The change itself is versioned, role-gated, tenant-scoped and audited; the old version stays retrievable.

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-008",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "A BOM change creates a new BOM version that applies to work orders planned after the change, while a work order already running keeps its issued BOM version through allocation, consumption, scrap, returns and completion reconciliation — and completed history is untouched. The change itself is versioned, role-gated, tenant-scoped and audited; the old version stays retrievable.",
  "scope": [
    "services/manufacturing",
    "services/inventory",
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
    "No M5/M6/M7/M8 scope",
    "No BOM approval workflow beyond the existing role gate",
    "No automatic re-planning of already-planned work orders onto the new BOM version"
  ],
  "dependencies": [],
  "interfaces": [
    "EXEC-8@v1"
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
      "text": "A BOM change creates a new version: version N+1 carries the new material lines, version N stays retrievable as issued, the change is role-gated, tenant-scoped and audited with before/after",
      "goalAcceptanceId": "AC-2",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "New work orders use the new BOM: work orders planned after the change pin version N+1 and allocate/consume/reconcile against its materials",
      "goalAcceptanceId": "AC-3",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "A running work order keeps the issued BOM end to end: changed mid-run, it still allocates, consumes, scraps, returns and completes reconciling exactly against version N",
      "goalAcceptanceId": "AC-4",
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "No retroactive effect: completed work orders, consumption records and serials are unchanged by a later BOM change",
      "goalAcceptanceId": "AC-5",
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "docs/versions.md stays accurate: every image referenced by compose is listed with its pinned version",
      "goalAcceptanceId": "AC-6",
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "No tracked .env file in the tree",
      "goalAcceptanceId": "AC-7",
      "checkIds": [
        "CHK-7"
      ]
    }
  ],
  "integration": "Solo: the package is the whole Goal"
}
```
