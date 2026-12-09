# WP-MAIN v1: Confirmed order demand becomes work orders pinned to an issued BOM version; materials are allocated from specific lots, actually consumed, and reconciled at completion (allocated = consumed + returned + scrap); every produced unit gets a serial recording the work order and the material lots it consumed; a machine runs one job at a time and overlapping schedules are flagged; a machine failure pauses the job, the job moves to another machine, and completion totals stay exact; cancelling a running work order keeps the produced history — end to end, per role, tenant-scoped and audited.

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-007",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "Confirmed order demand becomes work orders pinned to an issued BOM version; materials are allocated from specific lots, actually consumed, and reconciled at completion (allocated = consumed + returned + scrap); every produced unit gets a serial recording the work order and the material lots it consumed; a machine runs one job at a time and overlapping schedules are flagged; a machine failure pauses the job, the job moves to another machine, and completion totals stay exact; cancelling a running work order keeps the produced history — end to end, per role, tenant-scoped and audited.",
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
    "No deliveries/payments (M5), IoT/maintenance (M6), recall/warranty surface (M7 — only serial/lot traceability data lands here), or load tests (M8)",
    "The BOM-change intervention (assignment §17-3) comes after M4, not here — M4 pins the issued BOM version on each work order",
    "No automatic rescheduling optimization: move/reschedule is an explicit, audited decision"
  ],
  "dependencies": [],
  "interfaces": [
    "EXEC-7@v1"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/manufacturing, inventory and orders",
      "goalAcceptanceId": "AC-1",
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "Order demand plans into work orders: confirmed-order demand net of reserved finished stock splits into work orders, each pinning the issued BOM version; a later BOM edit does not change a running work order; planning is role-gated, tenant-scoped and audited",
      "goalAcceptanceId": "AC-2",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Work-order completion reconciles against the BOM: lot allocation (never from QC-hold), actual consumption per lot, returns, scrap with reason, finished output with serials; allocated = consumed + returned + scrap per material and output equals serials issued; serial ↔ lot lookup is exact both ways; a non-reconciling completion is refused",
      "goalAcceptanceId": "AC-3",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "One running job per machine and shift-overlap detection: starting a second job on a busy machine is refused; an overlapping schedule proposal on the same machine is flagged before acceptance",
      "goalAcceptanceId": "AC-4",
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Machine failure → pause → move → complete with totals exact: failure pauses the job preserving produced-so-far, the job moves to another machine and resumes, and completion produces exactly the work-order quantity with no double-counted finished goods",
      "goalAcceptanceId": "AC-5",
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Cancelling a running work order keeps the produced history: only the unproduced remainder is cancelled; produced serials, consumption, scrap and finished stock remain intact and queryable",
      "goalAcceptanceId": "AC-6",
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Demo seed carries manufacturing: seeded machines, BOM and work orders are visible through the API/UI after a fresh seed, with the Vietnamese manufacturing UI rendering",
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
