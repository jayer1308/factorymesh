# WP-MAIN v1: Quotes become sales orders, orders reserve stock, ship partially and close — end to end, per role, with per-line quantities tracked, shortage turning into demand (never phantom stock), price/quantity changes kept as revisions, an offline PWA that syncs without double-shipping, and a durable saga (confirm → reserve → pay → ship) with compensation.

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-003",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "Quotes become sales orders, orders reserve stock, ship partially and close — end to end, per role, with per-line quantities tracked, shortage turning into demand (never phantom stock), price/quantity changes kept as revisions, an offline PWA that syncs without double-shipping, and a durable saga (confirm → reserve → pay → ship) with compensation.",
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
  "dependencies": [],
  "interfaces": [
    "EXEC-3@v1"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/orders, inventory and finance",
      "goalAcceptanceId": "AC-1",
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "Quote → confirm → reserve → partial ship → close works end to end per role, with every transition tenant-scoped and audited",
      "goalAcceptanceId": "AC-2",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Reservation expiry and contention hold: 100 reserve requests against 10 available units yield at most 10 successes, and an expired reservation releases its stock",
      "goalAcceptanceId": "AC-3",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Per-line quantities reconcile: ordered / reserved / shipped / returned / cancelled per order line, in the DB and via the API",
      "goalAcceptanceId": "AC-4",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-5",
      "text": "A shortage creates a demand record and never phantom stock: the order cannot be fully reserved, a purchase/production demand record exists, and on-hand stock is unchanged",
      "goalAcceptanceId": "AC-5",
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-6",
      "text": "A price or quantity change after confirm keeps a revision and recomputes obligations: the old revision stays retrievable and totals/reserved/remaining are recomputed from the current revision",
      "goalAcceptanceId": "AC-6",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-7",
      "text": "Offline PWA syncs without double-shipping: device A ships unit S offline while device B shipped S online, and A's reconnect is refused (or shows a conflict screen) with S shipped exactly once",
      "goalAcceptanceId": "AC-7",
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-8",
      "text": "The confirm → reserve → pay → ship saga compensates on failure: Inventory killed mid-saga leaves the order waiting/failed, compensation releases what was reserved, and stock never goes negative",
      "goalAcceptanceId": "AC-8",
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-9",
      "text": "Deterministic demo seed provides the sales slice of the section-10 demo profile: quotes, orders and stock for FM-01",
      "goalAcceptanceId": "AC-9",
      "checkIds": [
        "CHK-7"
      ]
    },
    {
      "id": "AC-10",
      "text": "docs/versions.md still pins Node, pnpm, PostgreSQL, Redis, Mosquitto, Keycloak and Mailpit versions with image digests, matching the running stack",
      "goalAcceptanceId": "AC-10",
      "checkIds": [
        "CHK-8"
      ]
    },
    {
      "id": "AC-11",
      "text": "No secrets are committed: no tracked .env file and no real credential in the tree",
      "goalAcceptanceId": "AC-11",
      "checkIds": [
        "CHK-9"
      ]
    }
  ],
  "integration": "Solo: the package is the whole Goal"
}
```
