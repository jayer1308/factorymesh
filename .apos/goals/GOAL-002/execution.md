# EXEC-2 v1: solo-direct

Add services/platform (tenants, org tree branch/factory/warehouse/location, memberships, roles, audit store) with its own DB/user and compose entry; catalog master data in its owning service (partners in Orders, items/UoM in Inventory, BOM versions in Manufacturing, immutable versions); Keycloak stays auth-only with membership/roles in the platform DB; BFF keeps the server-side session, selected tenant and CSRF; web UI for org-tree and catalog CRUD per role; deterministic demo seed (3 tenants, 2 factories, 5 warehouses, items incl. FM-01); gate check scripts scripts/check-m1-*.sh that self-start/stop the core compose stack and assert each criterion; M1 integration suites also run in CI's integration job.

```json
{
  "id": "EXEC-2",
  "version": 1,
  "goalId": "GOAL-002",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "Add services/platform (tenants, org tree branch/factory/warehouse/location, memberships, roles, audit store) with its own DB/user and compose entry; catalog master data in its owning service (partners in Orders, items/UoM in Inventory, BOM versions in Manufacturing, immutable versions); Keycloak stays auth-only with membership/roles in the platform DB; BFF keeps the server-side session, selected tenant and CSRF; web UI for org-tree and catalog CRUD per role; deterministic demo seed (3 tenants, 2 factories, 5 warehouses, items incl. FM-01); gate check scripts scripts/check-m1-*.sh that self-start/stop the core compose stack and assert each criterion; M1 integration suites also run in CI's integration job.",
  "risks": [
    "Docker cannot run on the home VM (sandbox blocks setns); the gate runs in the GitHub Codespace gate-runner where Docker and Playwright system deps are installed. The build coordinator does NOT submit — the parent submits and closes in the codespace.",
    "The Keycloak OIDC + BFF session + revoke flow in the check scripts needs care (programmatic login, cookie handling, CSRF). If a flow cannot be driven in a script, the check records the block honestly instead of faking it.",
    "Gate check scripts must self-install what they need and self-start/stop the stack; the codespace checkout may have a partial node_modules (M0 lesson) — scripts must run a full pnpm install when needed."
  ],
  "baseCommit": "445eca08004e1fad20977bd0938ff36ab7cb6601",
  "sourceSha256": "4f97a01fdf83cd4cb55726bdd46a63693de559db6ab8decca69ad88ea5cddc57",
  "estimatedCost": {
    "wallMinutes": 720
  },
  "rationale": "Single cohesive functional milestone: one package WP-MAIN carries all 9 criteria. The platform service, the three services' master data, the BFF session and the UI are interdependent (catalog tests need the org tree and auth; the isolation check spans all services). No independent package seam — splitting by service would create cross-package dependencies and the isolation criterion cannot be cut across packages.",
  "sharedPaths": [
    "pnpm-workspace.yaml",
    "package.json",
    "infra/compose/docker-compose.yml"
  ],
  "acceptanceMapping": [
    {
      "acceptanceId": "AC-1",
      "verification": "pnpm install --frozen-lockfile && pnpm build"
    },
    {
      "acceptanceId": "AC-2",
      "verification": "bash scripts/check-m1-org.sh"
    },
    {
      "acceptanceId": "AC-3",
      "verification": "bash scripts/check-m1-access.sh"
    },
    {
      "acceptanceId": "AC-4",
      "verification": "bash scripts/check-m1-isolation.sh"
    },
    {
      "acceptanceId": "AC-5",
      "verification": "bash scripts/check-m1-catalog.sh"
    },
    {
      "acceptanceId": "AC-6",
      "verification": "bash scripts/check-m1-ui.sh"
    },
    {
      "acceptanceId": "AC-7",
      "verification": "bash scripts/check-m1-seed.sh"
    },
    {
      "acceptanceId": "AC-8",
      "verification": "node scripts/check-versions.mjs"
    },
    {
      "acceptanceId": "AC-9",
      "verification": "test $(git ls-files | grep -c -E '(^|/)\\.env$') -eq 0"
    }
  ],
  "verificationStrategy": "APOS gate runs CHK-1..CHK-9 on the delivery commit in fresh worktrees in the Codespace gate-runner (Docker + Playwright available there). The build coordinator verifies locally everything that does not need Docker (build, lint, typecheck, unit tests, native service boot where possible) and does NOT submit."
}
```
