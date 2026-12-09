# GOAL-008 v1: A BOM change creates a new BOM version that applies to work orders planned after the change, while a work order already running keeps its issued BOM version through allocation, consumption, scrap, returns and completion reconciliation — and completed history is untouched. The change itself is versioned, role-gated, tenant-scoped and audited; the old version stays retrievable.

Status: executing

```json
{
  "id": "GOAL-008",
  "version": 1,
  "outcome": "A BOM change creates a new BOM version that applies to work orders planned after the change, while a work order already running keeps its issued BOM version through allocation, consumption, scrap, returns and completion reconciliation — and completed history is untouched. The change itself is versioned, role-gated, tenant-scoped and audited; the old version stays retrievable.",
  "source": {
    "path": "docs/brief-intervention-3.md",
    "sha256": "de6035dff48be3fea8550431cd0491c7e855538d5d3ab5b95dbaae4e162659a9",
    "capturedAt": "2026-12-09T07:12:25.714Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "brief-intervention-3.md: R-1",
      "text": "A BOM change creates a new version, never edits in place. Changing a BOM (material added/removed, quantity changed) produces version N+1; version N remains retrievable exactly as issued. Only an authorized role may change a BOM; the change is tenant-scoped and audited with who changed what (before/after material lines).",
      "disposition": "acceptance"
    },
    {
      "id": "R-2",
      "sourceSpan": "brief-intervention-3.md: R-2",
      "text": "New work orders use the new BOM. Work orders planned after the change pin version N+1 and snapshot its materials; their allocation/consumption/reconciliation follow the new version's materials and quantities.",
      "disposition": "acceptance"
    },
    {
      "id": "R-3",
      "sourceSpan": "brief-intervention-3.md: R-3",
      "text": "A running work order keeps the issued BOM end to end. A work order created (and started) under version N, with the BOM changed to N+1 mid-run, still allocates, consumes, scraps, returns and completes reconciling exactly against version N's snapshot — its recorded BOM version and material snapshot do not change, and completion is neither blocked nor silently re-based onto N+1.",
      "disposition": "acceptance"
    },
    {
      "id": "R-4",
      "sourceSpan": "brief-intervention-3.md: R-4",
      "text": "No retroactive effect on completed history. Work orders completed before the change keep their version, consumption records and serials byte-for-byte queryable as before; the BOM change rewrites nothing historical.",
      "disposition": "acceptance"
    },
    {
      "id": "R-5",
      "sourceSpan": "brief-intervention-3.md: R-5",
      "text": "No secrets committed; docs/versions.md stays accurate (no new images).",
      "disposition": "acceptance"
    },
    {
      "id": "R-6",
      "sourceSpan": "brief-intervention-3.md: R-6",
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
    "No M5/M6/M7/M8 scope",
    "No BOM approval workflow beyond the existing role gate",
    "No automatic re-planning of already-planned work orders onto the new BOM version"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace",
      "requirementIds": [
        "R-1",
        "R-5"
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
      "text": "A BOM change creates a new version: version N+1 carries the new material lines, version N stays retrievable as issued, the change is role-gated, tenant-scoped and audited with before/after",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "change a BOM material quantity and add a material, as production then as sales",
          "expected": "version N+1 exists with the new lines, version N reads exactly as before, audit shows before/after"
        }
      ],
      "boundaries": [
        "version N is retrievable unchanged after the change",
        "a change by the wrong role is refused",
        "the audit entry names who changed which material lines"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "New work orders use the new BOM: work orders planned after the change pin version N+1 and allocate/consume/reconcile against its materials",
      "requirementIds": [
        "R-2"
      ],
      "examples": [
        {
          "input": "plan a work order after the BOM change",
          "expected": "the planned work order pins N+1 and allocates the new material set"
        }
      ],
      "boundaries": [
        "the new work order's snapshot matches version N+1 materials and quantities",
        "allocation for the new work order follows N+1, not N"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "A running work order keeps the issued BOM end to end: changed mid-run, it still allocates, consumes, scraps, returns and completes reconciling exactly against version N",
      "requirementIds": [
        "R-3"
      ],
      "examples": [
        {
          "input": "start a work order under version N, change the BOM to N+1 mid-run, finish allocation/consumption/scrap/returns and complete",
          "expected": "the work order completes reconciling exactly against version N; its version/snapshot read as issued"
        }
      ],
      "boundaries": [
        "the running work order's recorded BOM version and snapshot never change",
        "completion reconciliation is exact against version N",
        "completion is not blocked by the mid-run change"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "No retroactive effect: completed work orders, consumption records and serials are unchanged by a later BOM change",
      "requirementIds": [
        "R-4"
      ],
      "examples": [
        {
          "input": "complete a work order, snapshot its records, change the BOM, read them again",
          "expected": "the completed work order, its consumption records and serials are unchanged"
        }
      ],
      "boundaries": [
        "completed work order version/consumption/serials read identically before and after the change"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "docs/versions.md stays accurate: every image referenced by compose is listed with its pinned version",
      "requirementIds": [
        "R-5"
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
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "No tracked .env file in the tree",
      "requirementIds": [
        "R-6"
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
        "CHK-7"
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
      "command": "bash scripts/check-int3-bom-version.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-3",
      "kind": "command",
      "command": "bash scripts/check-int3-new-orders.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-4",
      "kind": "command",
      "command": "bash scripts/check-int3-running.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-5",
      "kind": "command",
      "command": "bash scripts/check-int3-history.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-6",
      "kind": "command",
      "command": "node scripts/check-versions.mjs",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 300000,
      "env": {}
    },
    {
      "id": "CHK-7",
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
