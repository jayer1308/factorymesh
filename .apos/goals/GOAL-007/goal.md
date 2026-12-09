# GOAL-007 v1: Confirmed order demand becomes work orders pinned to an issued BOM version; materials are allocated from specific lots, actually consumed, and reconciled at completion (allocated = consumed + returned + scrap); every produced unit gets a serial recording the work order and the material lots it consumed; a machine runs one job at a time and overlapping schedules are flagged; a machine failure pauses the job, the job moves to another machine, and completion totals stay exact; cancelling a running work order keeps the produced history — end to end, per role, tenant-scoped and audited.

Status: executing

```json
{
  "id": "GOAL-007",
  "version": 1,
  "outcome": "Confirmed order demand becomes work orders pinned to an issued BOM version; materials are allocated from specific lots, actually consumed, and reconciled at completion (allocated = consumed + returned + scrap); every produced unit gets a serial recording the work order and the material lots it consumed; a machine runs one job at a time and overlapping schedules are flagged; a machine failure pauses the job, the job moves to another machine, and completion totals stay exact; cancelling a running work order keeps the produced history — end to end, per role, tenant-scoped and audited.",
  "source": {
    "path": "docs/brief-m4.md",
    "sha256": "4d29067f97581a0c4d0f8bbd18472cd797f919e224c1a429b32632d861ef3208",
    "capturedAt": "2026-12-09T04:52:17.180Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "brief-m4.md: R-1",
      "text": "Plan from order demand; split into work orders. Production demand derives from confirmed orders (net of usable finished-goods stock already reserved for them) and is split into work orders. Each work order pins the issued BOM version at creation; later BOM edits never change a running work order. Planning and every work-order transition are tenant-scoped, role-gated and audited.",
      "disposition": "acceptance"
    },
    {
      "id": "R-2",
      "sourceSpan": "brief-m4.md: R-2",
      "text": "Lot allocation, actual consumption, output, scrap, returns — reconciled against the BOM at completion. Materials are allocated from specific lots (QC-hold stock is never allocated); actual consumption is recorded per lot; unused allocated material returns to usable stock; scrap is recorded with a reason; finished output enters usable finished-goods stock. At completion the reconciliation holds per material: allocated = consumed + returned + scrap, and output quantity equals the serials issued. A completion that does not reconcile is refused, not silently adjusted.",
      "disposition": "acceptance"
    },
    {
      "id": "R-3",
      "sourceSpan": "brief-m4.md: R-3",
      "text": "One running job per machine; shift-overlap detection. A machine has at most one running job; starting a second job on a busy machine is refused. A schedule proposal that overlaps an existing scheduled/running job on the same machine (including across a shift boundary) is flagged before it is accepted.",
      "disposition": "acceptance"
    },
    {
      "id": "R-4",
      "sourceSpan": "brief-m4.md: R-4",
      "text": "Machine failure stops the job; move machine / reschedule; totals exact. Recording a machine failure pauses the running job with the produced-so-far quantity preserved; the job can move to another machine (or be rescheduled) and resume; completion after the move produces exactly the work-order quantity — finished goods are never double-counted across the pause/move.",
      "disposition": "acceptance"
    },
    {
      "id": "R-5",
      "sourceSpan": "brief-m4.md: R-5",
      "text": "Cancelling a running work order keeps the produced history. Cancel applies to the unproduced remainder only; produced serials, consumption records, scrap records and finished stock stay intact and queryable — the cancel never deletes produced data.",
      "disposition": "acceptance"
    },
    {
      "id": "R-6",
      "sourceSpan": "brief-m4.md: R-6",
      "text": "Serial traceability. Every produced unit has a unique serial (per tenant) recording its work order and the material lots consumed into it. Lookup works both ways: serial → work order + lots, and material lot → the exact serials that consumed it. (M7 recall builds on this; no recall/warranty surface in M4.)",
      "disposition": "acceptance"
    },
    {
      "id": "R-7",
      "sourceSpan": "brief-m4.md: R-7",
      "text": "No secrets committed; docs/versions.md stays accurate (no new images in M4 — the services use the same node image).",
      "disposition": "acceptance"
    },
    {
      "id": "R-8",
      "sourceSpan": "brief-m4.md: R-8",
      "text": "No secrets committed: no tracked .env file and no real credential in the tree.",
      "disposition": "acceptance"
    }
  ],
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
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/manufacturing, inventory and orders",
      "requirementIds": [
        "R-1",
        "R-7"
      ],
      "examples": [
        {
          "input": "pnpm install --frozen-lockfile && pnpm build",
          "expected": "exit 0"
        }
      ],
      "boundaries": [
        "pnpm-lock.yaml is committed and frozen install succeeds",
        "every workspace package builds"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "Order demand plans into work orders: confirmed-order demand net of reserved finished stock splits into work orders, each pinning the issued BOM version; a later BOM edit does not change a running work order; planning is role-gated, tenant-scoped and audited",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "confirm an order for more units than usable finished stock, plan production, then edit the BOM",
          "expected": "work orders cover exactly the uncovered demand and keep the BOM version issued at creation after the edit"
        }
      ],
      "boundaries": [
        "demand already covered by reserved finished stock creates no work order",
        "each work order records the BOM version issued at its creation",
        "a transition by the wrong role is refused"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Work-order completion reconciles against the BOM: lot allocation (never from QC-hold), actual consumption per lot, returns, scrap with reason, finished output with serials; allocated = consumed + returned + scrap per material and output equals serials issued; serial ↔ lot lookup is exact both ways; a non-reconciling completion is refused",
      "requirementIds": [
        "R-2",
        "R-6"
      ],
      "examples": [
        {
          "input": "run a work order allocating sensors from two lots, consume part, scrap some with a reason, return the rest, complete",
          "expected": "reconciliation holds per material, finished stock rises by the produced quantity, each serial names its lots, and the lot lookup returns exactly those serials"
        }
      ],
      "boundaries": [
        "QC-hold stock is never allocated to a work order",
        "allocated = consumed + returned + scrap per material at completion",
        "every produced unit has a serial naming its work order and consumed lots",
        "lot → serials returns exactly the units that consumed that lot"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "One running job per machine and shift-overlap detection: starting a second job on a busy machine is refused; an overlapping schedule proposal on the same machine is flagged before acceptance",
      "requirementIds": [
        "R-3"
      ],
      "examples": [
        {
          "input": "start job A on machine 1, try to start job B on machine 1, then propose a schedule overlapping A's window",
          "expected": "the second start is refused and the overlapping proposal is flagged; a later non-overlapping window is accepted"
        }
      ],
      "boundaries": [
        "a machine never has two running jobs",
        "an overlapping proposal is flagged, including across a shift boundary",
        "a non-overlapping proposal on the same machine is accepted"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Machine failure → pause → move → complete with totals exact: failure pauses the job preserving produced-so-far, the job moves to another machine and resumes, and completion produces exactly the work-order quantity with no double-counted finished goods",
      "requirementIds": [
        "R-4"
      ],
      "examples": [
        {
          "input": "produce part of a work order, record a machine failure, move the job to another machine, finish it",
          "expected": "total produced equals the work-order quantity, finished stock reflects it exactly once, serials are unique and complete"
        }
      ],
      "boundaries": [
        "produced-so-far quantity and its serials survive the pause",
        "finished-goods stock after completion equals the work-order quantity exactly once",
        "the failure, pause and move are audited"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Cancelling a running work order keeps the produced history: only the unproduced remainder is cancelled; produced serials, consumption, scrap and finished stock remain intact and queryable",
      "requirementIds": [
        "R-5"
      ],
      "examples": [
        {
          "input": "produce part of a work order, then cancel it",
          "expected": "the work order is cancelled for the remainder; produced serials, consumption records and finished stock are still present"
        }
      ],
      "boundaries": [
        "produced serials stay queryable after the cancel",
        "finished stock from the produced part is unchanged by the cancel",
        "the cancelled quantity is only the unproduced remainder"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Demo seed carries manufacturing: seeded machines, BOM and work orders are visible through the API/UI after a fresh seed, with the Vietnamese manufacturing UI rendering",
      "requirementIds": [
        "R-1",
        "R-2"
      ],
      "examples": [
        {
          "input": "fresh compose up + seed, open the manufacturing pages",
          "expected": "machines, BOM and work orders from the seed are listed"
        }
      ],
      "boundaries": [
        "a fresh seed produces machines, a BOM and at least one work order",
        "the manufacturing UI renders seeded data in Vietnamese"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-7"
      ]
    },
    {
      "id": "AC-8",
      "text": "docs/versions.md stays accurate: every image referenced by compose is listed with its pinned version",
      "requirementIds": [
        "R-7"
      ],
      "examples": [
        {
          "input": "node scripts/check-versions.mjs",
          "expected": "exit 0"
        }
      ],
      "boundaries": [
        "no unpinned or unlisted image is introduced"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-8"
      ]
    },
    {
      "id": "AC-9",
      "text": "No tracked .env file in the tree",
      "requirementIds": [
        "R-8"
      ],
      "examples": [
        {
          "input": "git ls-files | grep -E '(^|/)\\.env$'",
          "expected": "no matches"
        }
      ],
      "boundaries": [
        "git ls-files contains no .env"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-9"
      ]
    }
  ],
  "checks": [
    {
      "id": "CHK-1",
      "kind": "command",
      "command": "pnpm install --frozen-lockfile && pnpm build",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-2",
      "kind": "command",
      "command": "bash scripts/check-m4-planning.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-3",
      "kind": "command",
      "command": "bash scripts/check-m4-reconcile.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-4",
      "kind": "command",
      "command": "bash scripts/check-m4-machine.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-5",
      "kind": "command",
      "command": "bash scripts/check-m4-failure.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-6",
      "kind": "command",
      "command": "bash scripts/check-m4-cancel.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-7",
      "kind": "command",
      "command": "bash scripts/check-m4-seed.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-8",
      "kind": "command",
      "command": "node scripts/check-versions.mjs",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 300000,
      "env": {}
    },
    {
      "id": "CHK-9",
      "kind": "command",
      "command": "test $(git ls-files | grep -c -E '(^|/)\\.env$') -eq 0",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 60000,
      "env": {}
    }
  ],
  "dependencies": [],
  "priority": 1
}
```
