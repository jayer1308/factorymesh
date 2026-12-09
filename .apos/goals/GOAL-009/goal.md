# GOAL-009 v1: Orders ship in multiple shipments with proof of delivery and shipped serials recorded; a failed delivery waits for an explicit decision with stock untouched; returns are physically received into quarantine and only re-enter usable stock after QC; deposits, partial collections, debt and approved refunds reconcile exactly in the money ledger; payment webhooks are signature-verified, amount/currency/object-checked and replay-proof; a simulator-timeout-after-accept reconciles before any replacement charge; concurrent refunds never exceed the refundable balance — end to end, per role, tenant-scoped and audited, VND whole dong.

Status: executing

```json
{
  "id": "GOAL-009",
  "version": 1,
  "outcome": "Orders ship in multiple shipments with proof of delivery and shipped serials recorded; a failed delivery waits for an explicit decision with stock untouched; returns are physically received into quarantine and only re-enter usable stock after QC; deposits, partial collections, debt and approved refunds reconcile exactly in the money ledger; payment webhooks are signature-verified, amount/currency/object-checked and replay-proof; a simulator-timeout-after-accept reconciles before any replacement charge; concurrent refunds never exceed the refundable balance — end to end, per role, tenant-scoped and audited, VND whole dong.",
  "source": {
    "path": "docs/brief-m5.md",
    "sha256": "0779323ea70ba08230ffc1b64c13318c7b5fe3383cc17420718b4f5f43d02223",
    "capturedAt": "2026-12-09T08:14:23.187Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "brief-m5.md: R-1",
      "text": "Multi-shipment orders with proof of delivery. An order ships in one or more shipments; each shipment records its lines, quantities and the exact serials shipped, and delivery is proven per shipment (receiver, time, evidence reference). Partial shipment leaves the remainder open; shipped quantity never exceeds ordered quantity; stock leaves usable finished stock exactly once per shipped unit.",
      "disposition": "acceptance"
    },
    {
      "id": "R-2",
      "sourceSpan": "brief-m5.md: R-2",
      "text": "Failed delivery waits; no stock auto-restore. A failed delivery attempt moves the shipment to a waiting state; usable stock is unchanged by the failure (no automatic restore, no double-count). Reship or return-to-stock is an explicit, audited decision.",
      "disposition": "acceptance"
    },
    {
      "id": "R-3",
      "sourceSpan": "brief-m5.md: R-3",
      "text": "Returns: physical receipt + QC before reuse. A returned unit is received into quarantine (not sellable, not allocatable); only a QC pass returns it to usable stock; a QC fail keeps it out of usable stock with an audited disposition (scrap/repair path). Return records name the serial, order, reason and QC outcome.",
      "disposition": "acceptance"
    },
    {
      "id": "R-4",
      "sourceSpan": "brief-m5.md: R-4",
      "text": "Deposit, partial collection, debt, refund + approval — ledger exact. Order money state derives from an append-only ledger: deposit, partial collections, outstanding debt, refunds. A refund requires approval by an authorized role before money moves; collected minus refunded always equals the ledger sum; amounts are VND whole dong.",
      "disposition": "acceptance"
    },
    {
      "id": "R-5",
      "sourceSpan": "brief-m5.md: R-5",
      "text": "Webhook integrity and anti-replay. Payment webhooks are accepted only with a valid signature and matching amount, currency and object reference; a duplicate webhook (same event id) and an out-of-order webhook never double-count money; a forged or mismatched webhook is refused and audited.",
      "disposition": "acceptance"
    },
    {
      "id": "R-6",
      "sourceSpan": "brief-m5.md: R-6",
      "text": "Simulator-timeout-after-accept reconciles before replacement. If the simulated provider accepts a charge but the response times out, the system reconciles the provider state before any retry/replacement, so the customer is never charged twice for the same collection.",
      "disposition": "acceptance"
    },
    {
      "id": "R-7",
      "sourceSpan": "brief-m5.md: R-7",
      "text": "Concurrent refunds never exceed the refundable balance. Parallel refund requests against the same order serialize on the ledger: total refunded never exceeds total collected, proven by a concurrency test.",
      "disposition": "acceptance"
    },
    {
      "id": "R-8",
      "sourceSpan": "brief-m5.md: R-8",
      "text": "No secrets committed; docs/versions.md stays accurate (no new images in M5 — the services use the same node image).",
      "disposition": "acceptance"
    },
    {
      "id": "R-9",
      "sourceSpan": "brief-m5.md: R-9",
      "text": "No secrets committed: no tracked .env file and no real credential in the tree. Webhook signing secrets in tests are test-only values, never real credentials.",
      "disposition": "acceptance"
    }
  ],
  "scope": [
    "services/orders",
    "services/inventory",
    "services/finance",
    "services/manufacturing",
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
    "No IoT/maintenance (M6), recall/warranty surface (M7), or load tests (M8)",
    "No real payment or shipping provider: simulated adapters only, no real money moves",
    "No invoicing/tax engine beyond the money ledger"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/orders, inventory, finance and manufacturing",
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
      "text": "Multi-shipment orders with proof of delivery: partial shipments record lines, quantities and exact serials; POD per shipment; stock leaves usable finished stock exactly once per shipped unit",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "ship an order in two partial shipments and record proof of delivery for both",
          "expected": "two shipments deliver the order; serials per shipment are exact and disjoint; POD recorded for each"
        }
      ],
      "boundaries": [
        "shipped quantity never exceeds ordered quantity",
        "each shipment names its exact serials",
        "proof of delivery is recorded per shipment before the order counts delivered"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Failed delivery waits with no stock auto-restore: the shipment enters a waiting state, usable stock is unchanged, and reship/return is an explicit audited decision",
      "requirementIds": [
        "R-2"
      ],
      "examples": [
        {
          "input": "fail a delivery attempt, then decide reship",
          "expected": "shipment waits, stock unchanged, explicit reship/return decision recorded"
        }
      ],
      "boundaries": [
        "usable stock is identical before and after the failure",
        "no automatic restore or reship happens without a decision",
        "the decision is audited"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Returns are quarantined until QC: physical receipt into quarantine (not sellable/allocatable), QC pass returns to usable stock, QC fail keeps it out with audited disposition; return names serial, order, reason, QC outcome",
      "requirementIds": [
        "R-3"
      ],
      "examples": [
        {
          "input": "return two shipped units, QC-pass one and QC-fail the other",
          "expected": "returned unit sits in quarantine unusable; after QC pass it is usable; a QC-failed unit never becomes usable"
        }
      ],
      "boundaries": [
        "a quarantined unit cannot be allocated or shipped",
        "only QC pass returns a unit to usable stock",
        "QC fail disposition is audited"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Deposit, partial collection, debt and approved refund reconcile exactly in an append-only money ledger; refunds require authorized approval before money moves",
      "requirementIds": [
        "R-4"
      ],
      "examples": [
        {
          "input": "take a deposit, collect part of the remainder, approve and pay a refund",
          "expected": "ledger shows deposit, partial collection, debt, approved refund; net collected exact"
        }
      ],
      "boundaries": [
        "an unapproved refund moves no money",
        "collected minus refunded equals the ledger sum at every step",
        "amounts are VND whole dong"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Webhook integrity and anti-replay: signature, amount, currency and object verified; duplicate and out-of-order webhooks never double-count money",
      "requirementIds": [
        "R-5"
      ],
      "examples": [
        {
          "input": "deliver the same deposit webhook twice, then a forged one, then an out-of-order one",
          "expected": "total collected unchanged by the duplicate; forged webhook refused"
        }
      ],
      "boundaries": [
        "a duplicate event id is acknowledged without double-counting",
        "wrong amount/currency/object or bad signature is refused and audited",
        "out-of-order delivery does not corrupt the ledger"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Simulator-timeout-after-accept reconciles before replacement: a retry after an accepted-but-timed-out charge does not charge twice",
      "requirementIds": [
        "R-6"
      ],
      "examples": [
        {
          "input": "simulator accepts a charge then times out; retry the collection",
          "expected": "reconciliation finds the accepted charge; no second charge is created"
        }
      ],
      "boundaries": [
        "exactly one charge exists at the provider after reconciliation",
        "the ledger records one collection"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-7"
      ]
    },
    {
      "id": "AC-8",
      "text": "Concurrent refunds never exceed the refundable balance: parallel refund requests serialize on the ledger, total refunded ≤ total collected",
      "requirementIds": [
        "R-7"
      ],
      "examples": [
        {
          "input": "fire parallel refund requests whose total exceeds the refundable balance",
          "expected": "sum of successful refunds ≤ collected; excess requests refused"
        }
      ],
      "boundaries": [
        "total refunded never exceeds total collected",
        "losing requests are refused, not partially overpaid"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-8"
      ]
    },
    {
      "id": "AC-9",
      "text": "Demo seed carries delivery and payment: seeded shipments, returns and collections visible through the API/UI after a fresh seed, Vietnamese UI rendering",
      "requirementIds": [
        "R-1",
        "R-4"
      ],
      "examples": [
        {
          "input": "fresh compose up + seed, open the delivery/payment pages",
          "expected": "seeded shipments, returns and collections are listed"
        }
      ],
      "boundaries": [
        "a fresh seed produces shipments, a return and money-ledger entries",
        "the delivery/payment UI renders seeded data in Vietnamese"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-9"
      ]
    },
    {
      "id": "AC-10",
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
        "CHK-10"
      ]
    },
    {
      "id": "AC-11",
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
        "CHK-11"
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
      "command": "bash scripts/check-m5-shipment.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-3",
      "kind": "command",
      "command": "bash scripts/check-m5-failed-delivery.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-4",
      "kind": "command",
      "command": "bash scripts/check-m5-returns.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-5",
      "kind": "command",
      "command": "bash scripts/check-m5-money.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-6",
      "kind": "command",
      "command": "bash scripts/check-m5-webhook.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-7",
      "kind": "command",
      "command": "bash scripts/check-m5-reconcile.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-8",
      "kind": "command",
      "command": "bash scripts/check-m5-concurrent-refund.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-9",
      "kind": "command",
      "command": "bash scripts/check-m5-seed.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-10",
      "kind": "command",
      "command": "node scripts/check-versions.mjs",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 300000,
      "env": {}
    },
    {
      "id": "CHK-11",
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
