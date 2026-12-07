import { randomUUID } from "node:crypto";
import type { EventEnvelope } from "@factorymesh/contracts";
import type { PoolClient } from "pg";

/**
 * Outbox helpers (purchasing service). Events are written to the `outbox`
 * table IN THE SAME TRANSACTION as the state change they describe; the
 * relay (outbox-relay.service.ts) publishes them to BullMQ every 2s.
 * The event type lives in the event_type COLUMN — the envelope payload
 * has no eventType field (M1 relay bug: never read it from the payload).
 */

/** Build a v1 event envelope for `eventType` on `aggregateId`. */
export function buildEnvelope(
  eventType: string,
  tenantId: string,
  aggregateId: string,
  payload: Record<string, unknown>,
  aggregateVersion = 1,
): { eventType: string; aggregateId: string; envelope: EventEnvelope } {
  return {
    eventType,
    aggregateId,
    envelope: {
      eventId: randomUUID(),
      tenantId,
      aggregateId,
      aggregateVersion,
      eventVersion: 1,
      occurredAt: new Date().toISOString(),
      payload,
    },
  };
}

/** Insert one outbox row (same transaction as the caller's changes). */
export async function insertOutbox(
  client: PoolClient,
  event: { eventType: string; aggregateId: string; envelope: EventEnvelope },
  aggregateType = "order",
): Promise<void> {
  await client.query(
    `INSERT INTO outbox (event_id, aggregate_type, aggregate_id, event_type, payload)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      event.envelope.eventId,
      aggregateType,
      event.aggregateId,
      event.eventType,
      JSON.stringify(event.envelope),
    ],
  );
}
