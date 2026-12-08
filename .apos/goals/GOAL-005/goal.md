# GOAL-005 v1: A document line can be created in the box-of-10 unit with the conversion factor and the base-unit quantity recorded on the line; stock reservation/shipping for such a line moves the correct base-unit quantity; and every document created before this change keeps its original unit and quantities unchanged.

Status: executing

```json
{
  "id": "GOAL-005",
  "version": 1,
  "outcome": "A document line can be created in the box-of-10 unit with the conversion factor and the base-unit quantity recorded on the line; stock reservation/shipping for such a line moves the correct base-unit quantity; and every document created before this change keeps its original unit and quantities unchanged.",
  "source": {
    "path": "docs/brief-intervention-1.md",
    "sha256": "8512010f9e4481c93d378c7dc777b06bf772dc361f59806c3e321b5d21cee487",
    "capturedAt": "2026-12-08T14:59:10.579Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "brief-intervention-1.md: R-1",
      "text": "The box-of-10 unit exists and can be used on document lines (at minimum sales order lines and purchase order lines). A line expressed in boxes records the conversion factor (10) and the base-unit quantity it represents. The conversion is explicit data on the line, not a display-time computation",
      "disposition": "acceptance"
    },
    {
      "id": "R-2",
      "sourceSpan": "brief-intervention-1.md: R-2",
      "text": "Old documents are unchanged. A quote, order or purchase order created before this change keeps its original unit and quantities after the change; adding the box unit does not migrate, rewrite or re-denominate existing documents. Proven by a before/after snapshot comparison",
      "disposition": "acceptance"
    },
    {
      "id": "R-3",
      "sourceSpan": "brief-intervention-1.md: R-3",
      "text": "The conversion is recorded and auditable. Whenever a box quantity is converted to base units (stock, reservation, receipt, reporting), the conversion factor and both quantities are present in the record/audit trail; there is no silent conversion path",
      "disposition": "acceptance"
    },
    {
      "id": "R-4",
      "sourceSpan": "brief-intervention-1.md: R-4",
      "text": "Stock math stays correct with the box unit. Reserving and shipping a box-unit sales line decrements base-unit stock by boxes x 10; receiving a box-unit purchase line adds the correct base-unit quantity through the existing QC-hold flow. No negative stock, no double-count",
      "disposition": "acceptance"
    },
    {
      "id": "R-5",
      "sourceSpan": "brief-intervention-1.md: R-5",
      "text": "No secrets committed; docs/versions.md stays accurate (no new images — the services use the same node image)",
      "disposition": "acceptance"
    },
    {
      "id": "R-6",
      "sourceSpan": "brief-intervention-1.md: R-6",
      "text": "No tracked .env file and no real credential in the tree",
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
    "No over-receipt tolerance (intervention 2, a separate goal)",
    "No BOM change (intervention 3, after M4)",
    "No production/work orders (M4), payments/deliveries (M5), IoT/maintenance (M6), recall/warranty (M7), or load tests (M8)",
    "No general multi-unit conversion matrix: exactly one packaging unit (box of 10) with its explicit factor"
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
      "text": "A document line in the box-of-10 unit records the explicit conversion factor and the base-unit quantity it represents",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "create a sales order line for 2 boxes of 10 of an item",
          "expected": "the line stores unit=box-of-10, factor=10 and baseQty=20 for 2 boxes"
        }
      ],
      "boundaries": [
        "the conversion factor (10) is recorded on the line",
        "the base-unit quantity is recorded, not computed at display time",
        "a line in an unknown unit is still refused"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Old documents keep their original unit and quantities: a before/after snapshot of a pre-existing document is unchanged",
      "requirementIds": [
        "R-2"
      ],
      "examples": [
        {
          "input": "snapshot a pre-existing order/PO, add the box unit, snapshot again and compare",
          "expected": "the snapshot is identical before and after the box unit is added"
        }
      ],
      "boundaries": [
        "the old document's unit and quantities are byte-identical after the change",
        "no migration rewrites existing documents"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Stock math stays correct with the box unit: reserving and shipping a box-unit line moves the correct base-unit quantity",
      "requirementIds": [
        "R-4"
      ],
      "examples": [
        {
          "input": "reserve and ship a 2-box sales line against base-unit stock",
          "expected": "base-unit stock drops by exactly 20 for a 2-box line"
        }
      ],
      "boundaries": [
        "reserve/ship decrements base-unit stock by boxes x 10",
        "no negative stock, no double-count"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "The conversion is recorded and auditable: factor, box quantity and base quantity are present in the record whenever a conversion happens",
      "requirementIds": [
        "R-3"
      ],
      "examples": [
        {
          "input": "convert a box quantity to base units and read the audit trail",
          "expected": "an audit/record entry names the factor 10 and both quantities"
        }
      ],
      "boundaries": [
        "the audit/record shows factor, box quantity and base quantity",
        "no silent conversion path exists"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2",
        "CHK-4"
      ]
    },
    {
      "id": "AC-6",
      "text": "docs/versions.md still pins the stack versions with image digests, matching the running stack",
      "requirementIds": [
        "R-5"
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
        "CHK-5"
      ]
    },
    {
      "id": "AC-7",
      "text": "No secrets are committed: no tracked .env file and no real credential in the tree",
      "requirementIds": [
        "R-6"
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
        "CHK-6"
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
      "command": "bash scripts/check-int1-box-unit.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-3",
      "kind": "command",
      "command": "bash scripts/check-int1-old-docs.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-4",
      "kind": "command",
      "command": "bash scripts/check-int1-stock.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-5",
      "kind": "command",
      "command": "node scripts/check-versions.mjs",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 300000,
      "env": {}
    },
    {
      "id": "CHK-6",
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
