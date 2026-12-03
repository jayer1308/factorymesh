# GOAL-001 v1: Workspace, Compose, CI and skeleton/migration/healthcheck of the 5 business services exist; a clean clone brings them all up.

Status: executing

```json
{
  "id": "GOAL-001",
  "version": 1,
  "outcome": "Workspace, Compose, CI and skeleton/migration/healthcheck of the 5 business services exist; a clean clone brings them all up.",
  "source": {
    "path": "docs/brief-m0.md",
    "sha256": "ac64f0776c5166c4da193ff56f90282f903b8a0319ca02139d2f87c91fa7aeca",
    "capturedAt": "2026-12-03T12:30:59.632Z",
    "origin": "human"
  },
  "requirements": [
    {
      "id": "R-1",
      "sourceSpan": "brief-m0.md: R-1",
      "text": "pnpm workspace monorepo with the section-8 layout: apps/web; services/orders, inventory, manufacturing, finance, telemetry; apps/simulator; packages/contracts, api-client, ui, test-support; tests/e2e, load, resilience; infra/compose; docs",
      "disposition": "acceptance"
    },
    {
      "id": "R-2",
      "sourceSpan": "brief-m0.md: R-2",
      "text": "Docker Compose core profile with web/BFF, Keycloak, the 5 business services and required workers, PostgreSQL with a separate DB and user per service, Redis, a file volume and Mailpit; iot profile adds Mosquitto and the device simulator; observability profile adds collector and dashboards",
      "disposition": "acceptance"
    },
    {
      "id": "R-3",
      "sourceSpan": "brief-m0.md: R-3",
      "text": "Each of the 5 services has a skeleton, a migration, a health/readiness endpoint, and deploys / restarts independently",
      "disposition": "acceptance"
    },
    {
      "id": "R-4",
      "sourceSpan": "brief-m0.md: R-4",
      "text": "Each service owns its DB and DB account. DB permissions block cross-service access; the block is verified by a test, not by convention",
      "disposition": "acceptance"
    },
    {
      "id": "R-5",
      "sourceSpan": "brief-m0.md: R-5",
      "text": "CI (GitHub Actions) runs format, lint, typecheck, unit, contract, related integration and E2E smoke on every PR",
      "disposition": "acceptance"
    },
    {
      "id": "R-6",
      "sourceSpan": "brief-m0.md: R-6",
      "text": "Clean clone brings all 5 services up; the UI calls the API",
      "disposition": "acceptance"
    },
    {
      "id": "R-7",
      "sourceSpan": "brief-m0.md: R-7",
      "text": "Compatible stable versions and image digests are pinned before deployment and recorded with build/smoke evidence (docs/versions.md)",
      "disposition": "acceptance"
    },
    {
      "id": "R-8",
      "sourceSpan": "brief-m0.md: R-8",
      "text": "No secrets committed; demo credentials only in the demo profile",
      "disposition": "acceptance"
    }
  ],
  "scope": [
    "apps/web",
    "apps/simulator",
    "services/orders",
    "services/inventory",
    "services/manufacturing",
    "services/finance",
    "services/telemetry",
    "packages/contracts",
    "packages/api-client",
    "packages/ui",
    "packages/test-support",
    "tests/e2e",
    "tests/load",
    "tests/resilience",
    "infra/compose",
    ".github/workflows",
    "docs/versions.md",
    "scripts"
  ],
  "exclusions": [
    "No business endpoints",
    "No auth flows",
    "No seed data",
    "No load tests"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace",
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
        "every workspace package builds"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "Docker Compose core profile brings up web/BFF, Keycloak, the 5 business services, PostgreSQL, Redis and Mailpit; every service answers /health and /ready with 200",
      "requirementIds": [
        "R-2",
        "R-3"
      ],
      "examples": [
        {
          "input": "docker compose --profile core up -d --wait",
          "expected": "5/5 services healthy"
        }
      ],
      "boundaries": [
        "all 5 services report healthy, not just started",
        "Keycloak, Redis, Mailpit also healthy"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Each service's DB user cannot read or write another service's database (DB permissions enforce it, verified by a failing attempt)",
      "requirementIds": [
        "R-4"
      ],
      "examples": [
        {
          "input": "orders DB user selects from inventory DB",
          "expected": "permission denied"
        }
      ],
      "boundaries": [
        "the attempt must use the service's own DB credentials",
        "no shared superuser in the test"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "GitHub Actions CI workflow exists and declares format, lint, typecheck, unit, contract, integration and E2E-smoke jobs for every PR",
      "requirementIds": [
        "R-5"
      ],
      "examples": [
        {
          "input": "node scripts/check-ci.mjs",
          "expected": "7 jobs found"
        }
      ],
      "boundaries": [
        "workflow file must parse as YAML",
        "all seven jobs present by name"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "The web skeleton calls the API and renders the services' health",
      "requirementIds": [
        "R-6"
      ],
      "examples": [
        {
          "input": "Playwright smoke on the web app",
          "expected": "health list rendered from API"
        }
      ],
      "boundaries": [
        "the UI must call the real API, not render static text"
      ],
      "prohibited": [],
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "docs/versions.md pins Node, pnpm, PostgreSQL, Redis, Mosquitto, Keycloak and Mailpit versions with image digests, matching the running stack",
      "requirementIds": [
        "R-7"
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
        "R-8"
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
      "command": "bash scripts/check-compose.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-3",
      "kind": "command",
      "command": "bash scripts/check-db-isolation.sh",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 1200000,
      "env": {}
    },
    {
      "id": "CHK-4",
      "kind": "command",
      "command": "node scripts/check-ci.mjs",
      "expect": "pass",
      "runs": 1,
      "timeoutMs": 600000,
      "env": {}
    },
    {
      "id": "CHK-5",
      "kind": "command",
      "command": "bash scripts/check-ui-smoke.sh",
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
