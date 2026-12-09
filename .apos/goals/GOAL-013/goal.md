# GOAL-013 v1: The full golden scenario runs end to end against the real stack with oracle-exact money, serials and stock; the acceptance fixture seeds at full scale by batch with progress and memory measured; fault injections 1-6 recover within 5 minutes of the dependency healing; backup/restore into a fresh environment reproduces money, stock, genealogy and pending events; a fresh agent follows the runbook from docs alone; and the final acceptance report records separate product and APOS verdicts with evidence, including what remains not evaluable and why.

Status: executing

```json
{
  "id": "GOAL-013",
  "version": 1,
  "outcome": "The full golden scenario runs end to end against the real stack with oracle-exact money, serials and stock; the acceptance fixture seeds at full scale by batch with progress and memory measured; fault injections 1-6 recover within 5 minutes of the dependency healing; backup/restore into a fresh environment reproduces money, stock, genealogy and pending events; a fresh agent follows the runbook from docs alone; and the final acceptance report records separate product and APOS verdicts with evidence, including what remains not evaluable and why.",
  "source": {
    "path": "docs/brief-m8.md",
    "sha256": "d581d36da7676f37a0df478e83181e6da0d3fcd8d2f2d29ead5a61e88b004130",
    "capturedAt": "2026-12-09T15:10:52.277Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "brief-m8.md: R-1",
      "text": "Full golden scenario end-to-end (500 FM-01 units) with oracle-exact money (500M gross / 490M net), exactly 180 recalled serials (100 first order / 80 later) plus delivery docs, stock exact, 10 returned units quarantined not sellable. Expectations from the independent oracle, never hardcoded answers in product code.",
      "disposition": "acceptance"
    },
    {
      "id": "R-2",
      "sourceSpan": "brief-m8.md: R-2",
      "text": "Acceptance fixture seeded by batch with progress and memory measured: 20 tenants, 10 factories, 50 warehouses, 100,000 items, 1,000,000 orders, 5,000,000 stock movements; counts exact; seed log records batch progress, wall time and peak memory.",
      "disposition": "acceptance"
    },
    {
      "id": "R-3",
      "sourceSpan": "brief-m8.md: R-3",
      "text": "Fault injection 1-6 (worker kill, Redis down 60 s, payment timeout-after-accept, inventory service death, poison events, device offline) each recovers within 5 minutes after the dependency is healthy, no lost/duplicated money, stock or events; resilience report recorded.",
      "disposition": "acceptance"
    },
    {
      "id": "R-4",
      "sourceSpan": "brief-m8.md: R-4",
      "text": "Backup/restore into a fresh environment: money, stock, genealogy (serial-lot) and pending events match the source exactly after restore; comparison recorded.",
      "disposition": "acceptance"
    },
    {
      "id": "R-5",
      "sourceSpan": "brief-m8.md: R-5",
      "text": "Fresh install / upgrade / restore runbook (docs/runbook.md) followed by a fresh agent from docs alone; handover record captures what worked, what was missing, and fixes applied.",
      "disposition": "acceptance"
    },
    {
      "id": "R-6",
      "sourceSpan": "brief-m8.md: R-6",
      "text": "Load harness plus scaled smoke: k6 scripts for the 100 VU 60/25/15 profile and the IoT profile run at scaled size with measured p95/errors; the acceptance bar is recorded NOT EVALUABLE in this environment with the budget gap stated.",
      "disposition": "acceptance"
    },
    {
      "id": "R-7",
      "sourceSpan": "brief-m8.md: R-7",
      "text": "Final acceptance report (docs/acceptance-report.md): separate product verdict and APOS verdict with evidence, open follow-ups inventoried, not-evaluable items explicit.",
      "disposition": "acceptance"
    },
    {
      "id": "R-8",
      "sourceSpan": "brief-m8.md: R-8",
      "text": "No secrets committed; docs/versions.md stays accurate (k6 or any new image listed pinned if added).",
      "disposition": "acceptance"
    },
    {
      "id": "R-9",
      "sourceSpan": "brief-m8.md: R-9",
      "text": "No secrets committed: no tracked .env file and no real credential in the tree.",
      "disposition": "acceptance"
    }
  ],
  "scope": [
    "services/platform",
    "services/orders",
    "services/inventory",
    "services/manufacturing",
    "services/finance",
    "services/purchasing",
    "services/telemetry",
    "apps/web",
    "packages/contracts",
    "packages/api-client",
    "packages/test-support",
    "tests/e2e",
    "tests/integration",
    "infra/compose",
    "scripts",
    "docs"
  ],
  "exclusions": [
    "No claiming the load acceptance bar: not evaluable below the 8 vCPU/16 GiB budget",
    "No real payment/shipping/email/device integrations: simulators only",
    "No production deployment"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace",
      "requirementIds": [
        "R-1",
        "R-8"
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
      "text": "Full golden scenario end-to-end: 500 units, deposit/production/QC/ship/collect/recall/refund with oracle-exact money, serials and stock",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "run the full 500-unit golden scenario end to end",
          "expected": "oracle comparison exact on money, serials, stock"
        }
      ],
      "boundaries": [
        "money 500M gross / 490M net exact",
        "exactly 180 recalled serials, 100 first order / 80 later",
        "stock exact, 10 returned units quarantined not sellable",
        "expectations from the independent oracle, no hardcoded answers in product code"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Acceptance fixture seeded by batch at full scale with progress and memory measured, counts exact",
      "requirementIds": [
        "R-2"
      ],
      "examples": [
        {
          "input": "seed the acceptance fixture by batch",
          "expected": "fixture counts exact, seed log with progress + memory"
        }
      ],
      "boundaries": [
        "counts exact: 20 tenants, 10 factories, 50 warehouses, 100k items, 1M orders, 5M movements",
        "seed log records batch progress, wall time and peak memory"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Fault injection 1-6 recovers within 5 minutes after the dependency heals, invariants exact, resilience report recorded",
      "requirementIds": [
        "R-3"
      ],
      "examples": [
        {
          "input": "inject worker kill, Redis 60s, payment timeout, inventory death, poison events, device offline",
          "expected": "all six faults recover in bound, invariants exact"
        }
      ],
      "boundaries": [
        "each fault recovers within 5 minutes of dependency healing",
        "no lost or duplicated money, stock or events"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Backup/restore into a fresh environment reproduces money, stock, genealogy and pending events exactly",
      "requirementIds": [
        "R-4"
      ],
      "examples": [
        {
          "input": "backup, restore into a fresh environment, compare",
          "expected": "restore comparison exact"
        }
      ],
      "boundaries": [
        "money, stock, genealogy and pending events match source exactly"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Runbook exists and a fresh agent followed it from docs alone, handover record captured",
      "requirementIds": [
        "R-5"
      ],
      "examples": [
        {
          "input": "fresh agent follows docs/runbook.md",
          "expected": "runbook + handover record present and consistent"
        }
      ],
      "boundaries": [
        "runbook covers fresh install, upgrade and restore",
        "handover record from a fresh agent following docs alone"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Load harness exists and runs scaled with measured numbers; the 100 VU acceptance bar is recorded not evaluable in this environment",
      "requirementIds": [
        "R-6"
      ],
      "examples": [
        {
          "input": "run the load harness at scaled size",
          "expected": "scaled smoke numbers measured; bar explicitly not evaluable here"
        }
      ],
      "boundaries": [
        "k6 harness runs at scaled size with measured p95/errors",
        "acceptance bar recorded NOT EVALUABLE with budget gap, never claimed"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-7"
      ]
    },
    {
      "id": "AC-8",
      "text": "Final acceptance report records separate product and APOS verdicts with evidence",
      "requirementIds": [
        "R-7"
      ],
      "examples": [
        {
          "input": "read docs/acceptance-report.md",
          "expected": "acceptance report present with both verdicts"
        }
      ],
      "boundaries": [
        "separate product and APOS verdicts with evidence",
        "open follow-ups and not-evaluable items explicit"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-9",
      "text": "docs/versions.md stays accurate: every image referenced by compose is listed with its pinned version",
      "requirementIds": [
        "R-8"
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
      "id": "AC-10",
      "text": "No tracked .env file in the tree",
      "requirementIds": [
        "R-9"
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
      "command": "bash scripts/check-m8-golden.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-3",
      "kind": "command",
      "command": "bash scripts/check-m8-fixture.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-4",
      "kind": "command",
      "command": "bash scripts/check-m8-faults.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-5",
      "kind": "command",
      "command": "bash scripts/check-m8-backup.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-6",
      "kind": "command",
      "command": "bash scripts/check-m8-docs.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 300000,
      "env": {}
    },
    {
      "id": "CHK-7",
      "kind": "command",
      "command": "bash scripts/check-m8-load-smoke.sh",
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
