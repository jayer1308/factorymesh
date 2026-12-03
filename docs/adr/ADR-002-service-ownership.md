# ADR-002 — Service ownership and data boundaries

- Status: accepted (simulated product owner, 2026-12-03)
- Author role: product-owner (simulated)

## Decision (assignment §7)

Five business services, each with its own DB and DB account on one shared
PostgreSQL 17 server (resource saving). No SQL / join / direct write into
another service's DB — enforced by DB permissions, verified by test.

- Orders & Logistics: sales orders, purchase orders, logistics, deliveries.
- Inventory: stock movements, reservations, genealogy (lot → work order →
  serial → delivery).
- Manufacturing & Quality: BOM, work orders, QC inspection, quarantine.
- Finance: money, refunds, reconciliation.
- Telemetry & Maintenance: device messages, maintenance.

Shared packages (`packages/contracts`, `packages/api-client`, `packages/ui`,
`packages/test-support`) hold contracts, technical utilities and UI only —
never shared ORM entities/repositories that would erase business boundaries.

## Read models / audit

Dashboard and recall-traceability read models are aggregated from valid
events/APIs and show their update time / lag. Ownership of each read model
and of the audit log is decided here: audit lives in its own store owned by
the platform (written by every service via its outbox), because audit must
survive any single service's failure and must record the real actor plus the
simulated role in two separate fields.

## Consequences

- Sync communication only via REST/OpenAPI; async only via versioned events
  and queues. No cross-service implementation imports, no cross-service DB
  transactions.
- Dependency direction is checked automatically (import limits between
  services).
