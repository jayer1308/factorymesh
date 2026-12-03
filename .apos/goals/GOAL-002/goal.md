# GOAL-002 v1: Tenants, organization tree, memberships and roles work end to end, and the catalog master data (partners, items, UoM, BOM versions) exists with versioning rules enforced — all tenant-isolated on every access path.

Status: executing

```json
{
  "id": "GOAL-002",
  "version": 1,
  "outcome": "Tenants, organization tree, memberships and roles work end to end, and the catalog master data (partners, items, UoM, BOM versions) exists with versioning rules enforced — all tenant-isolated on every access path.",
  "source": {
    "path": "docs/brief-m1.md",
    "sha256": "4f97a01fdf83cd4cb55726bdd46a63693de559db6ab8decca69ad88ea5cddc57",
    "capturedAt": "2026-12-03T19:15:32.840Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "brief-m1.md: R-1",
      "text": "A services/platform service owns tenants, the organization tree (branch / factory / warehouse / location), memberships and roles, with its own DB and DB account (ADR-005). Keycloak handles authentication only; business roles and tenant membership live in the application (ADR-003). The BFF keeps the server-side session, the selected tenant, and CSRF protection; tokens never reach localStorage",
      "disposition": "acceptance"
    },
    {
      "id": "R-2",
      "sourceSpan": "brief-m1.md: R-2",
      "text": "Tenant / branch / factory / warehouse / location CRUD via API, enforced per role (company admin manages the tree; other roles only what their role allows). Every record carries its tenant",
      "disposition": "acceptance"
    },
    {
      "id": "R-3",
      "sourceSpan": "brief-m1.md: R-3",
      "text": "Invite, role change, revoke and session revoke. A revoked member gets 403 on the next request, and the revocation is written to the audit log with actor, tenant, action, resource and reason",
      "disposition": "acceptance"
    },
    {
      "id": "R-4",
      "sourceSpan": "brief-m1.md: R-4",
      "text": "Tenant isolation is enforced in every service on every access path (REST API, BFF, queue consumer). Cross-tenant read or write is refused; a browser-sent tenant ID never creates access",
      "disposition": "acceptance"
    },
    {
      "id": "R-5",
      "sourceSpan": "brief-m1.md: R-5",
      "text": "Catalog master data, each owned by its service: partners (customers / suppliers) in Orders; items and UoM in Inventory; BOM versions in Manufacturing. BOM versions are immutable: editing a BOM creates a new version and the old version stays retrievable. One base UoM per item in v1: a UoM conversion request is rejected with a clear error",
      "disposition": "acceptance"
    },
    {
      "id": "R-6",
      "sourceSpan": "brief-m1.md: R-6",
      "text": "Web UI for org-tree and catalog CRUD, per role: an admin can create and edit; a viewer is read-only; another tenant's data is never visible",
      "disposition": "acceptance"
    },
    {
      "id": "R-7",
      "sourceSpan": "brief-m1.md: R-7",
      "text": "Deterministic demo seed for the org/catalog slice of the section-10 demo profile: 3 tenants, 2 factories, 5 warehouses, and items including FM-01 (the smart irrigation controller). Seeded data is demo-only and clearly marked",
      "disposition": "acceptance"
    },
    {
      "id": "R-8",
      "sourceSpan": "brief-m1.md: R-8",
      "text": "No secrets committed; docs/versions.md stays accurate (no new images in M1 — the platform service uses the same node image)",
      "disposition": "acceptance"
    },
    {
      "id": "R-9",
      "sourceSpan": "brief-m1.md: R-8",
      "text": "No secrets committed: no tracked .env file and no real credential in the tree",
      "disposition": "acceptance"
    }
  ],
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
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace including services/platform",
      "requirementIds": [
        "R-1"
      ],
      "examples": [
        {
          "input": "pnpm install --frozen-lockfile && pnpm build",
          "expected": "exit 0"
        }
      ],
      "boundaries": [
        "pnpm-lock.yaml is committed and frozen install succeeds",
        "every workspace package builds, including the new platform service"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "Tenant / branch / factory / warehouse / location CRUD works via API, enforced per role",
      "requirementIds": [
        "R-2"
      ],
      "examples": [
        {
          "input": "POST /api/v1/tenants/{id}/warehouses as company admin",
          "expected": "201 created, tenant-scoped"
        }
      ],
      "boundaries": [
        "every record carries its tenant",
        "company admin manages the tree; other roles only what their role allows"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Invite, role change, revoke and session revoke work; a revoked member gets 403 on the next request and the revocation is audited",
      "requirementIds": [
        "R-3"
      ],
      "examples": [
        {
          "input": "revoke a member, then that member calls a protected endpoint",
          "expected": "403 on next request + audit entry"
        }
      ],
      "boundaries": [
        "revocation takes effect on the very next request",
        "audit entry carries actor, tenant, action, resource and reason"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "Tenant isolation holds on every access path (REST API, BFF, queue consumer): cross-tenant read or write is refused",
      "requirementIds": [
        "R-4"
      ],
      "examples": [
        {
          "input": "tenant A member reads tenant B order data via API, BFF and consumer",
          "expected": "403 refused"
        }
      ],
      "boundaries": [
        "the attempt must use the real access paths, not a direct DB read",
        "a browser-sent tenant ID never creates access by itself"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "Catalog master data is versioned: partners, items, UoM and BOM versions exist; BOM edits create a new immutable version; one base UoM per item and conversion requests are rejected",
      "requirementIds": [
        "R-5"
      ],
      "examples": [
        {
          "input": "edit a BOM, then read the previous version",
          "expected": "old version unchanged, new version created"
        }
      ],
      "boundaries": [
        "old BOM versions stay retrievable and unchanged",
        "a UoM conversion request is rejected with a clear error, not silently converted"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "Web UI for org-tree and catalog CRUD works per role",
      "requirementIds": [
        "R-6"
      ],
      "examples": [
        {
          "input": "Playwright flow on the org/catalog pages per role",
          "expected": "admin creates a warehouse in the UI; viewer sees no edit controls"
        }
      ],
      "boundaries": [
        "admin can create and edit; viewer is read-only",
        "another tenant's data is never visible in the UI"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "Deterministic demo seed provides the org/catalog slice of the section-10 demo profile",
      "requirementIds": [
        "R-7"
      ],
      "examples": [
        {
          "input": "run the demo seed and count",
          "expected": "3 tenants, 2 factories, 5 warehouses, FM-01 present"
        }
      ],
      "boundaries": [
        "seed is deterministic and re-runnable",
        "FM-01 (smart irrigation controller) is among the seeded items"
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
      "id": "AC-9",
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
      "command": "bash scripts/check-m1-org.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-3",
      "kind": "command",
      "command": "bash scripts/check-m1-access.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-4",
      "kind": "command",
      "command": "bash scripts/check-m1-isolation.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-5",
      "kind": "command",
      "command": "bash scripts/check-m1-catalog.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-6",
      "kind": "command",
      "command": "bash scripts/check-m1-ui.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-7",
      "kind": "command",
      "command": "bash scripts/check-m1-seed.sh",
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
