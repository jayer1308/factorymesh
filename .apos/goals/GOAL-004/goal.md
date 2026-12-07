# GOAL-004 v1: A purchase requisition becomes a purchase order, goods are received partially, inspected, and only then become usable stock — end to end, per role, with new receipts in QC-hold until they pass inspection, rejected goods returned or scrapped by an audited decision, over-receipt refused in v1, and a cancel of unreceived quantity keeping the received history intact.

Status: executing

```json
{
  "id": "GOAL-004",
  "version": 1,
  "outcome": "A purchase requisition becomes a purchase order, goods are received partially, inspected, and only then become usable stock — end to end, per role, with new receipts in QC-hold until they pass inspection, rejected goods returned or scrapped by an audited decision, over-receipt refused in v1, and a cancel of unreceived quantity keeping the received history intact.",
  "source": {
    "path": "docs/brief-m3.md",
    "sha256": "6a94f3d5eb9ed140d6cb6eabd12d24752536c655eb1de2a64850f88508aa58be",
    "capturedAt": "2026-12-07T06:34:21.431Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "brief-m3.md: R-1",
      "text": "PR → approve → PO → partial receive → QC → usable stock works end to end per role. The Purchasing service owns requisitions, purchase orders and receipts; Manufacturing & Quality owns incoming QC inspection; Inventory owns stock movements and usable stock. An order moves through its states only by the defined transitions, and every transition is tenant-scoped and audited",
      "disposition": "acceptance"
    },
    {
      "id": "R-2",
      "sourceSpan": "brief-m3.md: R-2",
      "text": "New receipts sit in QC-hold and are unusable for production/shipping. Stock in QC-hold cannot be reserved, allocated or shipped; an allocation attempt from QC-hold is refused",
      "disposition": "acceptance"
    },
    {
      "id": "R-3",
      "sourceSpan": "brief-m3.md: R-3",
      "text": "Rejected goods are returned or scrapped by an audited decision. A QC rejection records who decided, what was decided (return to supplier or scrap), and why; the stock state reflects the decision (returned/scrapped quantity leaves usable and QC-hold stock) and the decision is retrievable from the audit log",
      "disposition": "acceptance"
    },
    {
      "id": "R-4",
      "sourceSpan": "brief-m3.md: R-4",
      "text": "Over-receipt is refused in v1 (no auto tolerance). A receipt for more than the ordered quantity is rejected with 400; no tolerance is applied automatically. (The tolerance intervention, assignment §17-2, comes after M3, not here.)",
      "disposition": "acceptance"
    },
    {
      "id": "R-5",
      "sourceSpan": "brief-m3.md: R-5",
      "text": "Cancelling the unreceived quantity keeps the received history. A PO can be cancelled for the part not yet received; what was already received, inspected and stocked stays in history and in stock — the cancel never deletes received data",
      "disposition": "acceptance"
    },
    {
      "id": "R-6",
      "sourceSpan": "brief-m3.md: R-6",
      "text": "No secrets committed; docs/versions.md stays accurate (no new images in M3 — the services use the same node image)",
      "disposition": "acceptance"
    },
    {
      "id": "R-7",
      "sourceSpan": "brief-m3.md: R-7",
      "text": "No secrets committed: no tracked .env file and no real credential in the tree",
      "disposition": "acceptance"
    }
  ],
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
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/purchasing, manufacturing and inventory",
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
      "text": "PR → approve → PO → partial receive → QC → usable stock works end to end per role, with every transition tenant-scoped and audited",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "create a PR, approve it, create a PO, receive part of it, inspect it, move the passed quantity to usable stock, as purchasing then as admin",
          "expected": "each transition succeeds only for the allowed role; the PO ends partially received with the QC-passed quantity in usable stock"
        }
      ],
      "boundaries": [
        "a transition by the wrong role is refused",
        "every transition is tenant-scoped and audited"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "New receipts sit in QC-hold and are unusable: an allocation attempt from QC-hold is refused and usable stock is unchanged until QC passes",
      "requirementIds": [
        "R-2"
      ],
      "examples": [
        {
          "input": "receive goods (QC-hold), then try to reserve/allocate them for an order before QC",
          "expected": "allocation from QC-hold is refused; usable stock is unchanged until QC passes"
        }
      ],
      "boundaries": [
        "QC-hold stock is never reserved, allocated or shipped",
        "an allocation attempt from QC-hold is refused"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Rejected goods are returned or scrapped by an audited decision: the audit entry records who decided, what and why, and the stock state reflects the decision",
      "requirementIds": [
        "R-3"
      ],
      "examples": [
        {
          "input": "receive goods, fail QC, decide return-to-supplier for part and scrap for the rest",
          "expected": "an audit entry exists with decider, decision and reason; the returned/scrapped quantity leaves QC-hold and usable stock"
        }
      ],
      "boundaries": [
        "the decision names who, what (return/scrap) and why",
        "the stock state reflects the decision",
        "the decision is retrievable from the audit log"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Over-receipt is refused in v1: a receipt above the ordered quantity is rejected with 400 and creates no stock",
      "requirementIds": [
        "R-4"
      ],
      "examples": [
        {
          "input": "receive more than the ordered quantity on a PO line",
          "expected": "the receipt is rejected with 400; no stock is created"
        }
      ],
      "boundaries": [
        "no tolerance is applied automatically",
        "the ordered quantity is unchanged"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Cancelling the unreceived quantity keeps the received history: what was received, inspected and stocked stays in history and in stock",
      "requirementIds": [
        "R-5"
      ],
      "examples": [
        {
          "input": "receive and inspect part of a PO, then cancel the unreceived remainder",
          "expected": "the received quantity, QC result and stock movements are still present after the cancel"
        }
      ],
      "boundaries": [
        "received, inspected and stocked history stays intact",
        "the cancelled quantity is only the unreceived part"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Deterministic demo seed provides the purchasing slice of the section-10 demo profile: suppliers, PRs, POs and receipts for FM-01",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "run the demo seed and count",
          "expected": "seeded PRs/POs/receipts exist and FM-01 has a supplier"
        }
      ],
      "boundaries": [
        "seed is deterministic and re-runnable",
        "FM-01 has a supplier and a PO on record"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-7"
      ]
    },
    {
      "id": "AC-8",
      "text": "docs/versions.md still pins Node, pnpm, PostgreSQL, Redis, Mosquitto, Keycloak and Mailpit versions with image digests, matching the running stack",
      "requirementIds": [
        "R-6"
      ],
      "examples": [
        {
          "input": "node scripts/check-versions.mjs",
          "expected": "all versions present with digests"
        }
      ],
      "boundaries": [
        "digests are image digests, not tags",
        "every pinned version matches what is installed/used"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-8"
      ]
    },
    {
      "id": "AC-9",
      "text": "No secrets are committed: no tracked .env file and no real credential in the tree",
      "requirementIds": [
        "R-7"
      ],
      "examples": [
        {
          "input": "git ls-files | grep .env",
          "expected": "0 tracked .env files"
        }
      ],
      "boundaries": [
        ".env.example files are allowed",
        "no tracked file may contain a real secret"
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
      "command": "bash scripts/check-m3-purchasing.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-3",
      "kind": "command",
      "command": "bash scripts/check-m3-qc-hold.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-4",
      "kind": "command",
      "command": "bash scripts/check-m3-reject.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-5",
      "kind": "command",
      "command": "bash scripts/check-m3-over-receipt.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-6",
      "kind": "command",
      "command": "bash scripts/check-m3-cancel.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-7",
      "kind": "command",
      "command": "bash scripts/check-m3-seed.sh",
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
