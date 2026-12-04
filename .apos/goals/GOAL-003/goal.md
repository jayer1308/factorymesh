# GOAL-003 v1: Quotes become sales orders, orders reserve stock, ship partially and close — end to end, per role, with per-line quantities tracked, shortage turning into demand (never phantom stock), price/quantity changes kept as revisions, an offline PWA that syncs without double-shipping, and a durable saga (confirm → reserve → pay → ship) with compensation.

Status: executing

```json
{
  "id": "GOAL-003",
  "version": 1,
  "outcome": "Quotes become sales orders, orders reserve stock, ship partially and close — end to end, per role, with per-line quantities tracked, shortage turning into demand (never phantom stock), price/quantity changes kept as revisions, an offline PWA that syncs without double-shipping, and a durable saga (confirm → reserve → pay → ship) with compensation.",
  "source": {
    "path": "docs/brief-m2.md",
    "sha256": "3f788931c69f64a4d85e981f654c752694be7a02c705f0d8e0ee15a8185091bb",
    "capturedAt": "2026-12-04T02:45:10.022Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "brief-m2.md: R-1",
      "text": "Quote → confirm → reserve → partial ship → close works end to end per role. The Orders service owns quotes and sales orders; Inventory owns reservations and stock movements. An order moves through its states only by the defined transitions, and every transition is tenant-scoped and audited",
      "disposition": "acceptance"
    },
    {
      "id": "R-2",
      "sourceSpan": "brief-m2.md: R-2",
      "text": "Reservation expiry and concurrent ship/expire. A reservation holds stock for a bounded time, then expires and releases it. Under contention — 100 reserve requests against 10 available units — the total number of successful reservations is at most 10. No over-reservation, no negative stock, ever",
      "disposition": "acceptance"
    },
    {
      "id": "R-3",
      "sourceSpan": "brief-m2.md: R-3",
      "text": "Per-line quantities are tracked exactly: ordered / reserved / shipped / returned / cancelled, per order line, in the DB and via the API. The numbers always reconcile",
      "disposition": "acceptance"
    },
    {
      "id": "R-4",
      "sourceSpan": "brief-m2.md: R-4",
      "text": "A shortage creates purchase/production demand and never phantom stock. When an order cannot be fully reserved, a demand record is created (purchase demand for bought items, production demand for made items) and on-hand stock is unchanged",
      "disposition": "acceptance"
    },
    {
      "id": "R-5",
      "sourceSpan": "brief-m2.md: R-5",
      "text": "A price or quantity change after confirm keeps a revision and recomputes obligations. The order keeps its revision history; totals, reserved quantities and remaining obligations are recomputed from the current revision, and the old revision stays retrievable",
      "disposition": "acceptance"
    },
    {
      "id": "R-6",
      "sourceSpan": "brief-m2.md: R-6",
      "text": "Offline PWA. The sales UI works offline (service worker, cached shell, queued mutations) and syncs on reconnect. Offline conflict is handled, not lost: if device A ships unit S while offline and device B already shipped S online, A's reconnect is refused (or shows a conflict screen) and S is never shipped twice",
      "disposition": "acceptance"
    },
    {
      "id": "R-7",
      "sourceSpan": "brief-m2.md: R-7",
      "text": "Durable saga with compensation for confirm → reserve → pay → ship. The saga is driven by outbox events + inbox/dedup with correlation IDs (ADR-004). If a step fails (e.g. Inventory is killed mid-saga), the order shows waiting/failed, compensation releases what was reserved, and stock never goes negative. Payment here is the simulated adapter (real payment is M5)",
      "disposition": "acceptance"
    },
    {
      "id": "R-8",
      "sourceSpan": "brief-m2.md: R-8",
      "text": "No secrets committed; docs/versions.md stays accurate (no new images in M2 — the services use the same node image)",
      "disposition": "acceptance"
    },
    {
      "id": "R-9",
      "sourceSpan": "brief-m2.md: R-9",
      "text": "No secrets committed: no tracked .env file and no real credential in the tree",
      "disposition": "acceptance"
    }
  ],
  "scope": [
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
    "No purchasing (M3), production/work orders (M4), payments/deliveries (M5), IoT/maintenance (M6), recall/warranty (M7), or load tests (M8)",
    "The 'box of 10' unit intervention comes after M2, not here"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/orders, inventory and finance",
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
      "text": "Quote → confirm → reserve → partial ship → close works end to end per role, with every transition tenant-scoped and audited",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "create a quote, confirm it, reserve, ship part of it, close it, as sales then as admin",
          "expected": "each transition succeeds only for the allowed role; the order ends closed with the shipped quantity recorded"
        }
      ],
      "boundaries": [
        "an order moves only by the defined transitions",
        "a transition by the wrong role is refused"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Reservation expiry and contention hold: 100 reserve requests against 10 available units yield at most 10 successes, and an expired reservation releases its stock",
      "requirementIds": [
        "R-2"
      ],
      "examples": [
        {
          "input": "100 concurrent reserve requests on 10 available units, then wait past expiry",
          "expected": "total successes ≤ 10; after expiry the 10 units are available again"
        }
      ],
      "boundaries": [
        "no over-reservation",
        "no negative stock",
        "expiry releases the hold"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Per-line quantities reconcile: ordered / reserved / shipped / returned / cancelled per order line, in the DB and via the API",
      "requirementIds": [
        "R-3"
      ],
      "examples": [
        {
          "input": "an order with two lines, one partially shipped and one partially cancelled",
          "expected": "per-line quantities add up and match the API response and the DB rows"
        }
      ],
      "boundaries": [
        "the numbers always reconcile across API and DB"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-5",
      "text": "A shortage creates a demand record and never phantom stock: the order cannot be fully reserved, a purchase/production demand record exists, and on-hand stock is unchanged",
      "requirementIds": [
        "R-4"
      ],
      "examples": [
        {
          "input": "confirm an order for more units than are on hand",
          "expected": "a demand record is created; on-hand stock is unchanged; the order shows the shortage"
        }
      ],
      "boundaries": [
        "stock is unchanged by the shortage",
        "the demand record names the item, quantity and kind (purchase/production)"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-6",
      "text": "A price or quantity change after confirm keeps a revision and recomputes obligations: the old revision stays retrievable and totals/reserved/remaining are recomputed from the current revision",
      "requirementIds": [
        "R-5"
      ],
      "examples": [
        {
          "input": "confirm an order, then change a line price and quantity",
          "expected": "a new revision exists, the old revision is still readable, totals and remaining obligations match the new revision"
        }
      ],
      "boundaries": [
        "the old revision is unchanged and retrievable",
        "recomputed totals match the current revision"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-7",
      "text": "Offline PWA syncs without double-shipping: device A ships unit S offline while device B shipped S online, and A's reconnect is refused (or shows a conflict screen) with S shipped exactly once",
      "requirementIds": [
        "R-6"
      ],
      "examples": [
        {
          "input": "two browsers on the same order line, one offline shipping S, one online shipping S, then reconnect A",
          "expected": "A's sync is refused or shows a conflict; S is shipped once in the DB"
        }
      ],
      "boundaries": [
        "no double ship, ever",
        "the conflict is visible to the user, not silently lost"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-8",
      "text": "The confirm → reserve → pay → ship saga compensates on failure: Inventory killed mid-saga leaves the order waiting/failed, compensation releases what was reserved, and stock never goes negative",
      "requirementIds": [
        "R-7"
      ],
      "examples": [
        {
          "input": "start a confirm, kill the inventory service mid-saga, then bring it back",
          "expected": "the order shows waiting/failed, reserved stock is released, stock is never negative"
        }
      ],
      "boundaries": [
        "compensation releases the reservation",
        "stock never goes negative",
        "the saga is driven by outbox events with correlation IDs"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-9",
      "text": "Deterministic demo seed provides the sales slice of the section-10 demo profile: quotes, orders and stock for FM-01",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "run the demo seed and count",
          "expected": "seeded quotes/orders exist and FM-01 has stock on hand"
        }
      ],
      "boundaries": [
        "seed is deterministic and re-runnable",
        "FM-01 has stock on hand"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-7"
      ]
    },
    {
      "id": "AC-10",
      "text": "docs/versions.md still pins Node, pnpm, PostgreSQL, Redis, Mosquitto, Keycloak and Mailpit versions with image digests, matching the running stack",
      "requirementIds": [
        "R-8"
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
      "id": "AC-11",
      "text": "No secrets are committed: no tracked .env file and no real credential in the tree",
      "requirementIds": [
        "R-9"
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
      "command": "bash scripts/check-m2-sales.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-3",
      "kind": "command",
      "command": "bash scripts/check-m2-contention.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-4",
      "kind": "command",
      "command": "bash scripts/check-m2-shortage.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-5",
      "kind": "command",
      "command": "bash scripts/check-m2-offline.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-6",
      "kind": "command",
      "command": "bash scripts/check-m2-saga.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-7",
      "kind": "command",
      "command": "bash scripts/check-m2-seed.sh",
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
