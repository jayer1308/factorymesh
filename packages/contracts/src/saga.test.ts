import { describe, expect, it } from "vitest";
import {
  BFF_EVENTS_QUEUE,
  EVENT_QUEUE_ROUTES,
  FINANCE_EVENTS_QUEUE,
  INVENTORY_EVENTS_QUEUE,
  KNOWN_EVENT_TYPES,
  ORDERS_EVENTS_QUEUE,
  SHARED_EVENTS_QUEUE,
  TELEMETRY_EVENTS_QUEUE,
  queueForEventType,
} from "./saga.js";

/**
 * Per-service event routing (queueForEventType): every KNOWN event type
 * must have a handler queue, or the relay falls back to the shared
 * queue — which no consumer listens on anymore, so the event would
 * sit unconsumed and the saga would stall (observed 07/12: a saga
 * event bounced 50 times on the shared queue and was lost).
 */
describe("queueForEventType", () => {
  it("routes every known event type to a handler queue", () => {
    const queues = new Set([
      ORDERS_EVENTS_QUEUE,
      INVENTORY_EVENTS_QUEUE,
      FINANCE_EVENTS_QUEUE,
      BFF_EVENTS_QUEUE,
      TELEMETRY_EVENTS_QUEUE,
    ]);
    for (const type of KNOWN_EVENT_TYPES) {
      const queue = queueForEventType(type);
      expect(queues.has(queue), `${type} must route to a handler queue, got ${queue}`).toBe(true);
    }
  });

  it("routes the saga events to their handling services", () => {
    expect(queueForEventType("orders.order.confirmed")).toBe(INVENTORY_EVENTS_QUEUE);
    expect(queueForEventType("orders.saga.compensate")).toBe(INVENTORY_EVENTS_QUEUE);
    expect(queueForEventType("inventory.reservation.created")).toBe(ORDERS_EVENTS_QUEUE);
    expect(queueForEventType("inventory.reservation.failed")).toBe(ORDERS_EVENTS_QUEUE);
    expect(queueForEventType("inventory.reservation.released")).toBe(ORDERS_EVENTS_QUEUE);
    expect(queueForEventType("inventory.stock.shipped")).toBe(ORDERS_EVENTS_QUEUE);
    expect(queueForEventType("finance.payment.requested")).toBe(FINANCE_EVENTS_QUEUE);
    expect(queueForEventType("finance.payment.paid")).toBe(ORDERS_EVENTS_QUEUE);
    expect(queueForEventType("finance.payment.failed")).toBe(ORDERS_EVENTS_QUEUE);
    expect(queueForEventType("platform.member.revoked")).toBe(BFF_EVENTS_QUEUE);
    expect(queueForEventType("platform.member.role_changed")).toBe(BFF_EVENTS_QUEUE);
    // Telemetry audit events (M6) route to the telemetry queue; no
    // consumer/relay yet, but they must not fall back to shared.
    expect(queueForEventType("telemetry.ticket_created")).toBe(TELEMETRY_EVENTS_QUEUE);
    expect(queueForEventType("telemetry.device_registered")).toBe(TELEMETRY_EVENTS_QUEUE);
  });

  it("falls back to the shared queue for types with no handler", () => {
    expect(queueForEventType("purchasing.receipt.qc_passed")).toBe(SHARED_EVENTS_QUEUE);
    expect(queueForEventType("manufacturing.qc.decided")).toBe(SHARED_EVENTS_QUEUE);
    expect(queueForEventType("something.totally.unknown")).toBe(SHARED_EVENTS_QUEUE);
  });

  it("keeps EVENT_QUEUE_ROUTES in sync with KNOWN_EVENT_TYPES", () => {
    // A type added to KNOWN_EVENT_TYPES without a route would fall
    // back to the shared queue and never be consumed — catch that
    // here, not in CI.
    expect(Object.keys(EVENT_QUEUE_ROUTES).sort()).toEqual([...KNOWN_EVENT_TYPES].sort());
  });
});
