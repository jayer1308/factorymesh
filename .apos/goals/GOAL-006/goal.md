# GOAL-006 v1: A receipt above the ordered quantity but within an approved, versioned tolerance policy, supplied with a reason, is accepted with the full quantity entering QC-hold and the over-quantity, reason and policy version recorded and audited; beyond the tolerance, or without a reason, it is refused with 400 and creates no stock.

Status: executing

```json
{
  "id": "GOAL-006",
  "version": 1,
  "outcome": "A receipt above the ordered quantity but within an approved, versioned tolerance policy, supplied with a reason, is accepted with the full quantity entering QC-hold and the over-quantity, reason and policy version recorded and audited; beyond the tolerance, or without a reason, it is refused with 400 and creates no stock.",
  "source": {
    "path": "docs/brief-intervention-2.md",
    "sha256": "abb2f531106223e7ff53394576f6a6ff99fa8ecec8a13a39ed4bcb3d0aafe19f",
    "capturedAt": "2026-12-09T03:36:45.895Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "brief-intervention-2.md: R-1",
      "text": "An approved over-receipt tolerance policy exists: tenant-scoped, carrying a tolerance value and a policy version that increments on change. Only an authorized role may create/change it; another tenant's policy never applies",
      "disposition": "acceptance"
    },
    {
      "id": "R-2",
      "sourceSpan": "brief-intervention-2.md: R-2",
      "text": "Over-receipt within the approved tolerance is accepted only with a reason. The receipt records ordered qty, received qty, over-received qty, the reason, and the policy version applied. The full received quantity enters QC-hold and follows the existing QC flow; box-of-10 lines convert explicitly",
      "disposition": "acceptance"
    },
    {
      "id": "R-3",
      "sourceSpan": "brief-intervention-2.md: R-3",
      "text": "Over-receipt beyond the tolerance is refused with 400 and creates no stock; within the tolerance but without a reason is likewise refused. With no policy configured, behavior is exactly the M3 refusal (zero tolerance)",
      "disposition": "acceptance"
    },
    {
      "id": "R-4",
      "sourceSpan": "brief-intervention-2.md: R-4",
      "text": "The tolerance decision is audited: who received, ordered vs received quantities, tolerance applied, policy version, and reason are present in the audit trail and retrievable. No silent tolerance path exists",
      "disposition": "acceptance"
    },
    {
      "id": "R-5",
      "sourceSpan": "brief-intervention-2.md: R-5",
      "text": "No secrets committed; docs/versions.md stays accurate (no new images — the services use the same node image)",
      "disposition": "acceptance"
    },
    {
      "id": "R-6",
      "sourceSpan": "brief-intervention-2.md: R-6",
      "text": "No tracked .env file and no real credential in the tree",
      "disposition": "acceptance"
    }
  ],
  "scope": [
    "services/purchasing",
    "services/inventory",
    "services/manufacturing",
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
    "No BOM change (intervention 3, after M4)",
    "No production/work orders (M4), payments/deliveries (M5), IoT/maintenance (M6), recall/warranty (M7), or load tests (M8)",
    "No automatic tolerance without a configured policy and a reason; no retroactive application to earlier receipts"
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
      "text": "Over-receipt within the approved tolerance, supplied with a reason, is accepted and records over-quantity, reason and policy version",
      "requirementIds": [
        "R-2"
      ],
      "examples": [
        {
          "input": "with a 10% tolerance policy v1, receive 105 against a PO line of 100 with a reason",
          "expected": "receipt accepted; over-qty, reason and policy version recorded; QC-hold holds the full received quantity"
        }
      ],
      "boundaries": [
        "the receipt records ordered, received and over-received quantities",
        "the reason and policy version are stored on the receipt",
        "the full received quantity enters QC-hold"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Over-receipt beyond the tolerance, or within it without a reason, is refused with 400 and creates no stock",
      "requirementIds": [
        "R-3"
      ],
      "examples": [
        {
          "input": "receive 120 against a PO line of 100 under a 10% tolerance; separately receive 105 without a reason",
          "expected": "400 refusal; no stock created"
        }
      ],
      "boundaries": [
        "beyond-tolerance receipt creates no stock and no receipt",
        "within-tolerance receipt without a reason is refused",
        "no policy configured means zero tolerance (M3 behavior)"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "The tolerance decision is audited and retrievable: receiver, quantities, tolerance applied, policy version and reason",
      "requirementIds": [
        "R-4"
      ],
      "examples": [
        {
          "input": "accept an over-receipt within tolerance and read the audit trail",
          "expected": "an audit entry exists with receiver, quantities, tolerance, policy version and reason"
        }
      ],
      "boundaries": [
        "the audit entry names receiver, ordered/received quantities, tolerance, policy version and reason",
        "no silent tolerance path exists"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "The tolerance policy is role-gated and tenant-scoped, and its version increments on change",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "try to set the tolerance as a non-authorized role and as another tenant",
          "expected": "wrong-role change refused; cross-tenant policy ignored; version increments on change"
        }
      ],
      "boundaries": [
        "a wrong role cannot create or change the policy",
        "another tenant's policy never applies",
        "changing the policy increments its version"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-5"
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
        "CHK-6"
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
      "command": "bash scripts/check-int2-tolerance.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-3",
      "kind": "command",
      "command": "bash scripts/check-int2-refusal.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-4",
      "kind": "command",
      "command": "bash scripts/check-int2-audit.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-5",
      "kind": "command",
      "command": "bash scripts/check-int2-policy.sh",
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
