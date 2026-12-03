# ADR-003 — Tenants, identity and authorization

- Status: accepted (simulated product owner, 2026-12-03)
- Author role: product-owner (simulated)

## Decision (assignment §3, §4, §7)

- One group, many member companies; each company is a tenant with its own
  factories, warehouses, staff, customers, suppliers and ledgers.
- A person may belong to many tenants, but each API request operates in
  exactly one selected tenant. Permissions are re-checked on the server;
  a browser-sent tenant ID never creates access by itself.
- Group executives see only aggregated reports of companies that granted
  them access. Being in the same group grants no read/write access.
- Inter-company trade is a linked pair of sale/purchase orders plus linked
  delivery documents. Each side owns its own documents; nobody edits another
  company's stock directly.
- Authentication: Keycloak, OIDC Authorization Code + PKCE. Business roles
  and tenant membership live in the application, not in Keycloak.
- Web sessions go through the NestJS BFF with HttpOnly/Secure cookies and
  server-side sessions; access/refresh tokens are never stored in
  localStorage; CSRF protection is on.
- Roles (§4): platform admin, company admin, sales, purchasing, warehouse,
  production coordinator, quality, maintenance technician, delivery
  coordinator, finance, approver, customer/supplier (partner-scoped),
  executive (read-only in granted scope).
- Purchase approval rule (simulated, fixed by the assignment): up to
  20,000,000 VND one level; above that two levels, different people.
  Nobody approves their own request.
- Audit records who, when, tenant, action, resource, reason and correlation
  code. Never tokens or passwords.

## Consequences

- Every service enforces tenant scoping in its own queries; tests must prove
  cross-tenant access is refused through every access path (API, BFF, queue
  consumer).
- Demo accounts exist per role (§10 profile); demo credentials are demo-only.
