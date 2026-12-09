# GOAL-011 v1: Declaring a material lot faulty opens a recall that finds exactly the serials that consumed it, grouped by order, shipment and customer; the faulty lot and its serials are blocked from allocation and shipping immediately; recalled units return into quarantine and refund through the approved money-ledger flow; warranty is managed by serial with eligibility, repair/replace and parts history; returned goods are never resalable before physical receipt and QC — end to end, per role, tenant-scoped and audited.

Status: executing

```json
{
  "id": "GOAL-011",
  "version": 1,
  "outcome": "Declaring a material lot faulty opens a recall that finds exactly the serials that consumed it, grouped by order, shipment and customer; the faulty lot and its serials are blocked from allocation and shipping immediately; recalled units return into quarantine and refund through the approved money-ledger flow; warranty is managed by serial with eligibility, repair/replace and parts history; returned goods are never resalable before physical receipt and QC — end to end, per role, tenant-scoped and audited.",
  "source": {
    "path": "docs/brief-m7.md",
    "sha256": "7df527b5eb3040c1fc3c926b84914675536a09d71937bea0c9f8d83cf5469d4e",
    "capturedAt": "2026-12-09T11:10:02.326Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "brief-m7.md: R-1",
      "text": "Recall from a material lot finds exact serials + customers. Declaring a lot faulty (role-gated, reason required, audited) opens a recall case listing exactly the serials that consumed that lot — no more, no fewer — grouped by work order, sales order, shipment and customer, with delivery documents referenced. The expected set in tests is computed independently from the fixture (oracle), including a seed-determined variant.",
      "disposition": "acceptance"
    },
    {
      "id": "R-2",
      "sourceSpan": "brief-m7.md: R-2",
      "text": "Faulty lot blocked immediately. From the moment a lot is declared faulty: allocating it to a work order is refused, shipping a serial that consumed it is refused, and its remaining stock is quarantined (not usable, not allocatable). The block is effective without waiting for any batch job.",
      "disposition": "acceptance"
    },
    {
      "id": "R-3",
      "sourceSpan": "brief-m7.md: R-3",
      "text": "Warranty by serial. Each shipped serial has a warranty record (start = delivery/POD time, term, eligibility state). A warranty claim by serial checks eligibility (in term, not voided), then repair or replace is recorded with parts history; a replaced unit's serial linkage (old to new) is preserved; an out-of-term or voided claim is refused with reason. All audited.",
      "disposition": "acceptance"
    },
    {
      "id": "R-4",
      "sourceSpan": "brief-m7.md: R-4",
      "text": "Returned goods not resalable before physical receipt + QC. A unit under return/recall transit, or received but not yet QC-passed, cannot be allocated, shipped or sold; attempts are refused. Only physical receipt + QC pass returns it to usable stock; recalled faulty units never return to usable stock via QC pass alone — disposition is scrap/repair with audited decision.",
      "disposition": "acceptance"
    },
    {
      "id": "R-5",
      "sourceSpan": "brief-m7.md: R-5",
      "text": "Recall return + refund through the ledger. Recalled units returned by customers are received into quarantine against the recall case; the refund goes through the M5 approved-refund flow and append-only ledger (net collected exact); refund without approval or beyond collected is refused.",
      "disposition": "acceptance"
    },
    {
      "id": "R-6",
      "sourceSpan": "brief-m7.md: R-6",
      "text": "No secrets committed; docs/versions.md stays accurate (no new images in M7).",
      "disposition": "acceptance"
    },
    {
      "id": "R-7",
      "sourceSpan": "brief-m7.md: R-7",
      "text": "No secrets committed: no tracked .env file and no real credential in the tree.",
      "disposition": "acceptance"
    }
  ],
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
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/manufacturing, orders, inventory and finance",
      "requirementIds": [
        "R-1",
        "R-6"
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
      "text": "Recall from a material lot finds exact serials and customers: declaring a lot faulty lists exactly the consuming serials grouped by work order, sales order, shipment and customer, matching an independent oracle",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "produce and ship units from two sensor lots across two orders, declare one lot faulty",
          "expected": "exactly the serials that consumed the faulty lot, grouped by order/shipment/customer with delivery docs"
        }
      ],
      "boundaries": [
        "the recall set equals the independently computed oracle set exactly",
        "grouping by order/shipment/customer is exact",
        "serials from other lots are never listed"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Faulty lot blocked from allocation and shipping immediately; its remaining stock is quarantined",
      "requirementIds": [
        "R-2"
      ],
      "examples": [
        {
          "input": "declare a lot faulty, then try to allocate it and to ship a serial that consumed it",
          "expected": "allocation and shipment attempts refused; faulty stock quarantined"
        }
      ],
      "boundaries": [
        "the block is effective immediately on declaration",
        "remaining faulty-lot stock is quarantined, not usable"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Warranty by serial: eligibility from delivery time and term, repair/replace recorded with parts history, replacement serial linkage preserved, ineligible claims refused",
      "requirementIds": [
        "R-3"
      ],
      "examples": [
        {
          "input": "claim warranty on an in-term serial and on an out-of-term serial",
          "expected": "eligible claim repaired/replaced with parts history; ineligible claim refused"
        }
      ],
      "boundaries": [
        "out-of-term or voided claims are refused with reason",
        "replacement preserves old-to-new serial linkage",
        "parts history is complete"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Returned goods are not resalable before physical receipt and QC; recalled faulty units require audited scrap/repair disposition",
      "requirementIds": [
        "R-4"
      ],
      "examples": [
        {
          "input": "try to ship a unit under recall return transit, then after receipt before QC",
          "expected": "resale/ship attempts refused until physical receipt + QC pass; faulty unit disposition audited"
        }
      ],
      "boundaries": [
        "in-transit and quarantined units cannot be allocated or shipped",
        "recalled faulty units never re-enter usable stock via QC pass alone"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Recall return and refund: returned units quarantined against the recall case, refund through the approved append-only ledger with exact net collected",
      "requirementIds": [
        "R-5"
      ],
      "examples": [
        {
          "input": "return recalled units from a customer and refund them with approval",
          "expected": "units quarantined, approved refund posted, net collected exact"
        }
      ],
      "boundaries": [
        "refund requires approval (M5 rules)",
        "net collected equals the ledger sum exactly",
        "returned recalled units sit in quarantine against the case"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Demo seed carries recall and warranty: seeded recall case and warranty records visible through the API/UI after a fresh seed, Vietnamese UI rendering",
      "requirementIds": [
        "R-1",
        "R-3"
      ],
      "examples": [
        {
          "input": "fresh compose up + seed, open the recall/warranty pages",
          "expected": "seeded recall/warranty data is listed"
        }
      ],
      "boundaries": [
        "a fresh seed produces a recall case, warranty records and affected serials",
        "the recall/warranty UI renders seeded data in Vietnamese"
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
        "R-6"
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
        "R-7"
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
      "command": "bash scripts/check-m7-recall.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-3",
      "kind": "command",
      "command": "bash scripts/check-m7-block.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-4",
      "kind": "command",
      "command": "bash scripts/check-m7-warranty.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-5",
      "kind": "command",
      "command": "bash scripts/check-m7-resale.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-6",
      "kind": "command",
      "command": "bash scripts/check-m7-refund.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-7",
      "kind": "command",
      "command": "bash scripts/check-m7-seed.sh",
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
