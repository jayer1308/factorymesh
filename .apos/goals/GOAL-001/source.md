# Brief — M0 Startup (FactoryMesh)

Source: assignment §13 milestone M0, plus §6 (mandatory stack), §7
(architecture), §8 (repo structure), §14 (CI), §16 (runtime/release).

## Outcome

Workspace, Compose, CI and skeleton / migration / healthcheck of the 5
business services exist, and a clean clone can bring them all up.

## Requirements

- R-1 (M0): pnpm workspace monorepo with the §8 layout: apps/web;
  services/orders, inventory, manufacturing, finance, telemetry;
  apps/simulator; packages/contracts, api-client, ui, test-support;
  tests/e2e, load, resilience; infra/compose; docs.
- R-2 (M0): Docker Compose core profile with web/BFF, Keycloak, the 5
  business services and required workers, PostgreSQL with a separate DB and
  user per service, Redis, a file volume and Mailpit. IoT profile adds
  Mosquitto and the device simulator; observability profile adds collector
  and dashboards.
- R-3 (M0): Each of the 5 services has a skeleton, a migration, a
  health/readiness endpoint, and deploys / restarts independently.
- R-4 (M0): Each service owns its DB and DB account. DB permissions block
  cross-service access; the block is verified by a test, not by convention.
- R-5 (M0): CI (GitHub Actions) runs format, lint, typecheck, unit,
  contract, related integration and E2E smoke on every PR.
- R-6 (M0): Clean clone → all 5 services run; the UI calls the API.
- R-7 (M0): Compatible stable versions and image digests are pinned before
  deployment and recorded with build/smoke evidence (docs/versions.md).
- R-8 (M0): No secrets committed; demo credentials only in the demo profile.

## Exclusions (M0)

No business endpoints, no auth flows, no seed data, no load tests.
Those belong to M1–M8.
