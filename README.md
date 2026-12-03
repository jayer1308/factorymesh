# FactoryMesh

Multi-tenant manufacturing operations for a smart irrigation controller group:
quote → order → purchase → inventory → production → QC → delivery → payment →
maintenance → warranty → recall.

Vietnamese web UI; code, API and technical docs in English. Currency: VND (whole
dong). Devices, email, payment and shipping use simulators / test environments
only — no real hardware, no real money.

This repo is the subject of a long-term APOS test (see `docs/apos-test.md`).
APOS manages the work: every milestone is one or more Goals with machine-run
checks on exact commits. An LLM saying "done" is a claim, never evidence.

## Stack (pinned versions: `docs/versions.md`)

Node.js 24 LTS, TypeScript strict, pnpm workspace, React 19 + Vite,
NestJS, PostgreSQL 17, Drizzle ORM, Keycloak (OIDC Authorization Code + PKCE),
NestJS BFF (HttpOnly/Secure cookie, server-side session, CSRF), BullMQ +
Redis, Eclipse Mosquitto (MQTT), Docker Compose + Caddy, Vitest / Supertest /
Testcontainers / Playwright / fast-check / k6, GitHub Actions, GHCR.

## Layout (see spec §8)

- `apps/web` — React 19 PWA (offline warehouse flows, IndexedDB)
- `apps/simulator` — device / payment / shipping simulators
- `services/orders` — sales orders, purchasing, logistics
- `services/inventory` — stock, reservations, movements, genealogy
- `services/manufacturing` — BOM, work orders, QC
- `services/finance` — money, refunds, reconciliation
- `services/telemetry` — device messages, maintenance
- `packages/contracts` — OpenAPI / event schemas (versioned), generated client
- `packages/api-client`, `packages/ui`, `packages/test-support`
- `tests/e2e`, `tests/load`, `tests/resilience`
- `infra/compose` — Docker Compose profiles (core / iot / observability)
- `docs` — glossary, ownership, state machines, event catalog, API, tenant
  policy, consistency/saga, failure recovery, ADRs, requirement → check →
  evidence matrix

## Services

At least 5 independently deployable/restartable business services, each with
its own database and DB account on a shared PostgreSQL server. No cross-service
SQL/join/direct write — enforced by DB permissions, not convention. Sync via
REST/OpenAPI; async via versioned events + queue. Business write + outbox in
one transaction; consumers have inbox/dedup.

## Run (M0 target)

```sh
pnpm install
cp infra/compose/.env.example infra/compose/.env   # demo credentials only
docker compose -f infra/compose/docker-compose.yml --profile core up -d
```

See `docs/runbook.md` for start / migrate / seed / test / fault-injection /
backup-restore / teardown.

## Acceptance

Final acceptance is defined in `docs/acceptance-matrix.md` (M0–M8), the golden
scenario in `docs/golden-scenario.md`, fixtures/oracle in
`docs/fixture-oracle.md`, and the APOS intervention schedule in
`docs/interventions.md`. Two separate verdicts are kept: product pass/fail
and APOS pass/fail.
