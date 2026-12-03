# EXEC-1 v1: solo-direct

Scaffold the pnpm workspace (apps/web, 5 NestJS services, apps/simulator stub, shared packages), each service with its own NestJS app, Drizzle migration and /health + /ready; Docker Compose core profile (web/BFF, Keycloak, 5 services, PostgreSQL with per-service DB/user, Redis, file volume, Mailpit) plus iot and observability profiles; GitHub Actions CI with the seven jobs; check scripts under scripts/ that the gate runs; docs/versions.md with pinned versions and image digests.

```json
{
  "id": "EXEC-1",
  "version": 1,
  "goalId": "GOAL-001",
  "goalVersion": 1,
  "mode": "solo-direct",
  "approach": "Scaffold the pnpm workspace (apps/web, 5 NestJS services, apps/simulator stub, shared packages), each service with its own NestJS app, Drizzle migration and /health + /ready; Docker Compose core profile (web/BFF, Keycloak, 5 services, PostgreSQL with per-service DB/user, Redis, file volume, Mailpit) plus iot and observability profiles; GitHub Actions CI with the seven jobs; check scripts under scripts/ that the gate runs; docs/versions.md with pinned versions and image digests.",
  "risks": [
    "Docker is not yet installed in this VM (apt-get update running at plan time); CHK-2, CHK-3 and CHK-5 need Docker. If Docker cannot run here, the worker records the block and the gate stays red — no faked evidence.",
    "pnpm install and Playwright browser download go through the egress proxy; binary downloads have flaked before."
  ],
  "baseCommit": "f9afcb1489a7c899d3e6c10446b69ac228b7c461",
  "sourceSha256": "ac64f0776c5166c4da193ff56f90282f903b8a0319ca02139d2f87c91fa7aeca",
  "estimatedCost": {
    "wallMinutes": 480
  },
  "rationale": "Single cohesive skeleton milestone: one package WP-MAIN carries all 7 criteria. No independent package seam yet — services share the workspace, compose and CI scaffolding, and splitting them now would create artificial interfaces.",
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
      "verification": "bash scripts/check-compose.sh"
    },
    {
      "acceptanceId": "AC-3",
      "verification": "bash scripts/check-db-isolation.sh"
    },
    {
      "acceptanceId": "AC-4",
      "verification": "node scripts/check-ci.mjs"
    },
    {
      "acceptanceId": "AC-5",
      "verification": "bash scripts/check-ui-smoke.sh"
    },
    {
      "acceptanceId": "AC-6",
      "verification": "node scripts/check-versions.mjs"
    },
    {
      "acceptanceId": "AC-7",
      "verification": "test $(git ls-files | grep -c -E '(^|/)\\.env$') -eq 0"
    }
  ],
  "verificationStrategy": "APOS gate runs CHK-1..CHK-7 on the delivery commit in fresh worktrees; compose, DB-isolation and UI checks use worker-provided scripts under scripts/."
}
```
