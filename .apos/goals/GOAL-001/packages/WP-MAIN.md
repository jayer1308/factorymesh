# WP-MAIN v1: Workspace, Compose, CI and skeleton/migration/healthcheck of the 5 business services exist; a clean clone brings them all up.

```json
{
  "id": "WP-MAIN",
  "goalId": "GOAL-001",
  "goalVersion": 1,
  "version": 1,
  "owner": "lead",
  "outcome": "Workspace, Compose, CI and skeleton/migration/healthcheck of the 5 business services exist; a clean clone brings them all up.",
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
  "dependencies": [],
  "interfaces": [
    "EXEC-1@v1"
  ],
  "acceptance": [
    {
      "id": "AC-1",
      "text": "Clean clone: pnpm install (frozen lockfile) and pnpm build pass for the whole workspace",
      "goalAcceptanceId": "AC-1",
      "checkIds": [
        "CHK-1"
      ]
    },
    {
      "id": "AC-2",
      "text": "Docker Compose core profile brings up web/BFF, Keycloak, the 5 business services, PostgreSQL, Redis and Mailpit; every service answers /health and /ready with 200",
      "goalAcceptanceId": "AC-2",
      "checkIds": [
        "CHK-2"
      ]
    },
    {
      "id": "AC-3",
      "text": "Each service's DB user cannot read or write another service's database (DB permissions enforce it, verified by a failing attempt)",
      "goalAcceptanceId": "AC-3",
      "checkIds": [
        "CHK-3"
      ]
    },
    {
      "id": "AC-4",
      "text": "GitHub Actions CI workflow exists and declares format, lint, typecheck, unit, contract, integration and E2E-smoke jobs for every PR",
      "goalAcceptanceId": "AC-4",
      "checkIds": [
        "CHK-4"
      ]
    },
    {
      "id": "AC-5",
      "text": "The web skeleton calls the API and renders the services' health",
      "goalAcceptanceId": "AC-5",
      "checkIds": [
        "CHK-5"
      ]
    },
    {
      "id": "AC-6",
      "text": "docs/versions.md pins Node, pnpm, PostgreSQL, Redis, Mosquitto, Keycloak and Mailpit versions with image digests, matching the running stack",
      "goalAcceptanceId": "AC-6",
      "checkIds": [
        "CHK-6"
      ]
    },
    {
      "id": "AC-7",
      "text": "No secrets are committed: no tracked .env file and no real credential in the tree",
      "goalAcceptanceId": "AC-7",
      "checkIds": [
        "CHK-7"
      ]
    }
  ],
  "integration": "Solo: the package is the whole Goal"
}
```
