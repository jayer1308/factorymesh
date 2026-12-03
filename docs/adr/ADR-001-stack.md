# ADR-001 — Mandatory stack, pinned before deployment

- Status: accepted (simulated product owner, 2026-12-03)
- Author role: product-owner (simulated)

## Decision

The stack of assignment §6 is mandatory, not a menu: Node.js 24 LTS,
TypeScript strict, pnpm workspace, React 19 / Vite / React Router, TanStack
Query + React Hook Form + Zod, Tailwind + shadcn/ui + TanStack Table +
Recharts, NestJS (REST /api/v1, OpenAPI), PostgreSQL 17, Drizzle ORM +
reviewed SQL migrations, Keycloak (OIDC Authorization Code + PKCE), NestJS
BFF (HttpOnly/Secure cookie, server-side session, CSRF), BullMQ + Redis,
Eclipse Mosquitto (MQTT), filesystem adapter with a dedicated volume,
Mailpit, Vitest / Supertest / Testcontainers / Playwright / fast-check / k6,
Docker Compose + Caddy, Pino JSON logs + OpenTelemetry, GitHub Actions,
OCI images in GHCR.

## Pinning rule

Patch versions, library versions and image digests are locked at M0
implementation time and recorded in `docs/versions.md` together with
build/smoke evidence for the exact combination. The selection table in the
assignment is not evidence of compatibility. Verified on this machine at
M0 start: Node v24.22.1, pnpm 10.34.9, npm 10.9.4.

## Consequences

- No stack substitution without a new ADR and a Human decision; the
  simulated owner cannot approve dropping or swapping mandatory architecture.
- If a pinned version cannot be obtained in the sandbox (registry/proxy),
  record it as a blocked item with the exact error; do not silently swap.
