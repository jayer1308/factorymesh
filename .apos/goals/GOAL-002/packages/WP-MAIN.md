# WP-MAIN v1: Tenants, organization tree, memberships and roles work end to end, and the catalog master data (partners, items, UoM, BOM versions) exists with versioning rules enforced — all tenant-isolated on every access path.

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-002",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "Tenants, organization tree, memberships and roles work end to end, and the catalog master data (partners, items, UoM, BOM versions) exists with versioning rules enforced — all tenant-isolated on every access path.",
  "scope": [
    "services/platform",
    "services/orders",
    "services/inventory",
    "services/manufacturing",
    "apps/web",
    "packages/contracts",
    "packages/api-client",
    "packages/ui",
    "tests/e2e",
    "infra/compose",
    "scripts"
  ],
  "exclusions": [
    "No sales orders, quotes, purchasing, production, work orders, payments, deliveries, IoT, or load tests",
    "The 'box of 10' unit intervention comes after M2, not here"
  ],
  "dependencies": [],
  "interfaces": [
    "EXEC-2@v1"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/platform",
      "goalAcceptanceId": "AC-1",
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "Tenant / branch / factory / warehouse / location CRUD works via API, enforced per role",
      "goalAcceptanceId": "AC-2",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Invite, role change, revoke and session revoke work; a revoked member gets 403 on the next request and the revocation is audited",
      "goalAcceptanceId": "AC-3",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Tenant isolation holds on every access path (REST API, BFF, queue consumer): cross-tenant read or write is refused",
      "goalAcceptanceId": "AC-4",
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Catalog master data is versioned: partners, items, UoM and BOM versions exist; BOM edits create a new immutable version; one base UoM per item and conversion requests are rejected",
      "goalAcceptanceId": "AC-5",
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Web UI for org-tree and catalog CRUD works per role",
      "goalAcceptanceId": "AC-6",
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Deterministic demo seed provides the org/catalog slice of the section-10 demo profile",
      "goalAcceptanceId": "AC-7",
      "checkIds": [
        "CHK-7"
      ]
    },
    {
      "id": "AC-8",
      "text": "docs/versions.md still pins Node, pnpm, PostgreSQL, Redis, Mosquitto, Keycloak and Mailpit versions with image digests, matching the running stack",
      "goalAcceptanceId": "AC-8",
      "checkIds": [
        "CHK-8"
      ]
    },
    {
      "id": "AC-9",
      "text": "No secrets are committed: no tracked .env file and no real credential in the tree",
      "goalAcceptanceId": "AC-9",
      "checkIds": [
        "CHK-9"
      ]
    }
  ],
  "integration": "Solo: the package is the whole Goal"
}
```
