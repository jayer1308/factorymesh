# ADR-005 — Platform service owns tenants, org tree, memberships, roles, audit

- Status: accepted (simulated product owner, 2026-12-04)
- Author role: product-owner (simulated)

## Decision (assignment §3, §4, §7; ADR-002, ADR-003)

M1 adds a sixth service, `services/platform`, owning tenant and
organization master data:

- Tenants, organization tree (branch / factory / warehouse /
  location), memberships, and business roles, with its own DB and DB
  account like the other services.
- The audit log store (ADR-002: audit lives in its own store owned by
  the platform, written by every service via its outbox).

Keycloak stays authentication-only. Business roles and tenant
membership live in the platform service's DB, linked by Keycloak user
ID — never in Keycloak itself (ADR-003).

## Why a new service instead of putting this in an existing one

- The five business services own their business domains (orders,
  inventory, manufacturing, finance, telemetry). Tenancy is
  cross-cutting platform data, not a business domain; putting it in
  any one business service would make that service a hidden
  dependency of all the others.
- The organization tree is one CRUD surface (acceptance-matrix M1
  row 1); one owner keeps it consistent. Inventory references
  warehouse IDs by ID only (API/events, never joins).
- The assignment requires "≥5 independently deployable services";
  a platform service is infrastructure on top of the five business
  services, not a sixth business service.

## Consequences

- The platform service is added to the compose core profile, the CI
  matrix, and docs/versions.md (same node image, no new image).
- Every service still enforces tenant scoping in its own queries;
  the platform service is the source of truth for who belongs to
  which tenant with which role.
- Catalog master data stays with its business owner (partners in
  Orders, items/UoM in Inventory, BOM in Manufacturing) — the
  platform service owns only the org tree, memberships, roles,
  and audit.
