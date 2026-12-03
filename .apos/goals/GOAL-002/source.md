# Brief — M1 Organization and catalog (FactoryMesh)

Source: assignment §13 milestone M1, plus §3/§4 (tenants, roles, audit),
§6 (mandatory stack), §7 (architecture), §10 (demo profile), §14 (CI),
and acceptance-matrix.md M1 rows. ADR-003 (tenant+auth) and ADR-005
(platform service) are the governing decisions.

## Outcome

Tenants, organization tree, memberships and roles work end to end, and
the catalog master data (partners, items, UoM, BOM versions) exists with
versioning rules enforced — all tenant-isolated on every access path.

## Requirements

- R-1 (M1): A `services/platform` service owns tenants, the organization
  tree (branch / factory / warehouse / location), memberships and roles,
  with its own DB and DB account (see ADR-005). Keycloak handles
  authentication only; business roles and tenant membership live in the
  application (ADR-003). The BFF keeps the server-side session, the
  selected tenant, and CSRF protection; tokens never reach localStorage.
- R-2 (M1): Tenant / branch / factory / warehouse / location CRUD via
  API, enforced per role (company admin manages the tree; other roles
  only what their role allows). Every record carries its tenant.
- R-3 (M1): Invite, role change, revoke and session revoke. A revoked
  member gets 403 on the next request, and the revocation is written to
  the audit log with actor, tenant, action, resource and reason.
- R-4 (M1): Tenant isolation is enforced in every service on every
  access path (REST API, BFF, queue consumer). Cross-tenant read or
  write is refused; a browser-sent tenant ID never creates access.
- R-5 (M1): Catalog master data, each owned by its service:
  partners (customers / suppliers) in Orders; items and UoM in
  Inventory; BOM versions in Manufacturing. BOM versions are immutable:
  editing a BOM creates a new version and the old version stays
  retrievable. One base UoM per item in v1: a UoM conversion request is
  rejected with a clear error. (The "BOM edit keeps old work-order
  version" proof lands in M4 when work orders exist; M1 proves the
  versioning mechanism it relies on.)
- R-6 (M1): Web UI for org-tree and catalog CRUD, per role: an admin
  can create and edit; a viewer is read-only; another tenant's data is
  never visible.
- R-7 (M1): Deterministic demo seed for the org/catalog slice of the
  §10 demo profile: 3 tenants, 2 factories, 5 warehouses, and items
  including FM-01 (the smart irrigation controller). Seeded data is
  demo-only and clearly marked.
- R-8 (M1): No secrets committed; docs/versions.md stays accurate
  (no new images in M1 — the platform service uses the same node image).

## Exclusions (M1)

No sales orders, quotes, purchasing, production, work orders,
payments, deliveries, IoT, or load tests. Those belong to M2–M8.
The "box of 10" unit intervention comes after M2, not here.

## Gate environment (M1, decided from the M0 experience)

The home VM cannot start Docker containers (its sandbox blocks
setns), so APOS gates for M1 run in the GitHub Codespace gate-runner
(see the M0 checkpoint in workspace/goals/factorymesh/GOAL.md):
Docker and Playwright system deps are installed there. The build
coordinator works on the home VM and does NOT submit — the parent
(Human delegate) submits and closes in the codespace. Gate check
scripts must be self-contained (install what they need, start and
stop the stack themselves) and must pass in the codespace; the M1
integration suites must also run in CI's integration job.

## Setup

No setup is pinned for M1 (no locked tests), same deliberate choice
as M0. The gate check scripts are the proof and are reviewed at the
gate. Locked tests are a later APOS feature to exercise, not a
requirement of this milestone.
