import { describe, expect, it } from "vitest";
import {
  ApiErrorSchema,
  EventEnvelopeSchema,
  ServiceHealthSchema,
  ServicesHealthResponseSchema,
} from "./index.js";

describe("contracts schemas", () => {
  it("accepts a valid services-health response", () => {
    const parsed = ServicesHealthResponseSchema.parse({
      checkedAt: "2026-12-03T12:00:00.000Z",
      services: [
        { name: "orders", status: "ok", url: "http://localhost:3001", httpStatus: 200 },
        { name: "inventory", status: "unreachable", url: "http://localhost:3002" },
        { name: "telemetry", status: "not-ready" },
      ],
    });
    expect(parsed.services).toHaveLength(3);
    expect(parsed.services[0].status).toBe("ok");
  });

  it("rejects a services-health response with a bad status", () => {
    const result = ServicesHealthResponseSchema.safeParse({
      checkedAt: "2026-12-03T12:00:00.000Z",
      services: [{ name: "orders", status: "down" }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects a services-health response with a bad timestamp", () => {
    const result = ServicesHealthResponseSchema.safeParse({
      checkedAt: "not-a-date",
      services: [],
    });
    expect(result.success).toBe(false);
  });

  it("accepts a valid event envelope and rejects a bad one", () => {
    const good = {
      eventId: "evt-1",
      tenantId: "demo",
      aggregateId: "ord-1",
      aggregateVersion: 2,
      eventVersion: 1,
      occurredAt: "2026-12-03T12:00:00.000Z",
      payload: { total: 100 },
    };
    expect(EventEnvelopeSchema.parse(good).aggregateVersion).toBe(2);
    expect(
      EventEnvelopeSchema.safeParse({ ...good, aggregateVersion: -1 }).success,
    ).toBe(false);
    expect(
      EventEnvelopeSchema.safeParse({ ...good, eventVersion: 0 }).success,
    ).toBe(false);
  });

  it("accepts a valid API error and rejects an empty one", () => {
    expect(ApiErrorSchema.parse({ code: "NOT_FOUND", message: "missing" }).code).toBe(
      "NOT_FOUND",
    );
    expect(ApiErrorSchema.safeParse({ code: "", message: "" }).success).toBe(false);
    expect(ServiceHealthSchema.safeParse({ name: "", status: "ok" }).success).toBe(false);
  });
});
