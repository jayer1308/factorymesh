# GOAL-012 v1: Money contracts carry an explicit currency VND field. Finance emits it in money responses and accepts it optionally in requests (rejecting any other currency); orders, the api-client and the web UI consume and display it. Payloads in the old shape (no currency) still parse with VND defaulted, so in-flight producers/consumers do not break. Stored amounts and history are unchanged.

Status: executing

```json
{
  "id": "GOAL-012",
  "version": 1,
  "outcome": "Money contracts carry an explicit currency VND field. Finance emits it in money responses and accepts it optionally in requests (rejecting any other currency); orders, the api-client and the web UI consume and display it. Payloads in the old shape (no currency) still parse with VND defaulted, so in-flight producers/consumers do not break. Stored amounts and history are unchanged.",
  "source": {
    "path": "docs/brief-intervention-4.md",
    "sha256": "9e2b73f97a62aac156195a998a5adc984d6446d3c2ec62be5abb91c852516bc6",
    "capturedAt": "2026-12-09T13:26:13.402Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "brief-intervention-4.md: R-1",
      "text": "Shared money contracts in packages/contracts gain an explicit currency field (literal VND); finance money responses (collections, refunds, money-summary, ledger entries) always include it.",
      "disposition": "acceptance"
    },
    {
      "id": "R-2",
      "sourceSpan": "brief-intervention-4.md: R-2",
      "text": "Compatibility: requests/payloads in the old shape (currency absent) are accepted with VND defaulted; a payload with a non-VND currency is refused with a clear error; contract tests prove old-shape acceptance, new-shape emission and refusal.",
      "disposition": "acceptance"
    },
    {
      "id": "R-3",
      "sourceSpan": "brief-intervention-4.md: R-3",
      "text": "Consumers across at least two work packages adapt: WP-A lands contracts + finance; WP-B lands orders consumption, api-client types and web display. Packages submit in dependency order (WP-A before WP-B).",
      "disposition": "acceptance"
    },
    {
      "id": "R-4",
      "sourceSpan": "brief-intervention-4.md: R-4",
      "text": "Stored data and history unchanged: no migration rewrites amounts or ledger rows; old documents remain byte-identical apart from the additive currency field in API responses.",
      "disposition": "acceptance"
    },
    {
      "id": "R-5",
      "sourceSpan": "brief-intervention-4.md: R-5",
      "text": "No secrets committed; docs/versions.md stays accurate (no new images).",
      "disposition": "acceptance"
    },
    {
      "id": "R-6",
      "sourceSpan": "brief-intervention-4.md: R-6",
      "text": "No secrets committed: no tracked .env file and no real credential in the tree.",
      "disposition": "acceptance"
    }
  ],
  "scope": [
    "packages/contracts",
    "services/finance",
    "services/orders",
    "packages/api-client",
    "apps/web",
    "tests/integration",
    "scripts"
  ],
  "exclusions": [
    "No multi-currency support: VND only, explicitly",
    "No FX and no amount format change: whole dong stays",
    "No M8 work"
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
      "text": "Money contracts carry explicit currency VND and finance money responses always include it",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "read a money-summary / collection / refund response",
          "expected": "currency: \"VND\" present on money responses"
        }
      ],
      "boundaries": [
        "finance money responses always carry currency VND",
        "the shared contract types expose the field"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Compatibility: old-shape payloads accepted with VND defaulted, non-VND currency refused, proven by contract tests",
      "requirementIds": [
        "R-2"
      ],
      "examples": [
        {
          "input": "submit a collection request without currency, then one with currency USD",
          "expected": "old shape accepted; USD refused"
        }
      ],
      "boundaries": [
        "old-shape payloads without currency parse with VND defaulted",
        "non-VND currency is refused with a clear error"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-4",
      "text": "Consumers in a second work package adapt: orders, api-client and web consume and display the explicit currency; packages submit in dependency order",
      "requirementIds": [
        "R-3"
      ],
      "examples": [
        {
          "input": "pnpm unit",
          "expected": "unit suite green across finance, orders, api-client and web"
        }
      ],
      "boundaries": [
        "WP-A (contracts+finance) submits before WP-B (orders+api-client+web)",
        "web displays amounts with the currency from the contract"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-5",
      "text": "Stored data and history unchanged: amounts and ledger rows are not rewritten",
      "requirementIds": [
        "R-4"
      ],
      "examples": [
        {
          "input": "pnpm unit",
          "expected": "existing money unit tests pass unchanged in amounts"
        }
      ],
      "boundaries": [
        "no migration rewrites amounts or ledger rows",
        "old documents byte-identical apart from the additive field"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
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
        "CHK-4"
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
        "CHK-5"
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
      "command": "bash scripts/check-int4-compat.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 600000,
      "env": {}
    },
    {
      "id": "CHK-3",
      "kind": "command",
      "command": "pnpm unit",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-4",
      "kind": "command",
      "command": "node scripts/check-versions.mjs",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 300000,
      "env": {}
    },
    {
      "id": "CHK-5",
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
