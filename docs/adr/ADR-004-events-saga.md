# ADR-004 — Events, outbox, saga, idempotency

- Status: accepted (simulated product owner, 2026-12-03)
- Author role: product-owner (simulated)

## Decision (assignment §7, §9)

- Every request and event carries a correlation ID. Every event carries
  eventId, tenantId, aggregateId, aggregateVersion, eventVersion, occurredAt
  and payload. Ordering is defined per aggregate; receive time is not
  business order.
- Business write + outbox in the same transaction; consumers have
  inbox/dedup. No exactly-once claims based on the queue alone.
- External transactions use idempotency keys and reconciliation.
- The confirm-order → reserve-stock → collect-payment → ship flow is a
  durable saga / state machine with explicit timeouts and compensation.
  Never hold a DB transaction open across a network call.
- Webhooks verify signatures and check amount, currency, object and
  anti-replay keys. A timeout after the payment simulator accepted payment
  must be reconciled before a replacement transaction is created.
- Offline warehouse commands (PWA + IndexedDB) carry a command ID and the
  expected resource version. Sync handles duplicates, expired permission,
  state changes and two devices racing the same serial. Conflicts go to a
  screen for an authorized person; no silent last-write-wins. Nothing is
  claimed shipped / completed until the server accepts it.

## Consequences

- Duplicate / out-of-order / poison events: no state regression, dead-letter
  + privileged replay with audit.
- Device messages record measured time and received time separately; late
  messages never overwrite newer state.
