import { z } from "zod";

/** Health status of a single service. */
export const ServiceHealthStatusSchema = z.enum(["ok", "unreachable", "not-ready"]);
export type ServiceHealthStatus = z.infer<typeof ServiceHealthStatusSchema>;

/** One entry of the aggregated services-health response. */
export const ServiceHealthSchema = z.object({
  name: z.string().min(1),
  status: ServiceHealthStatusSchema,
  url: z.string().url().optional(),
  httpStatus: z.number().int().optional(),
  checkedAt: z.string().datetime().optional(),
});
export type ServiceHealth = z.infer<typeof ServiceHealthSchema>;

/** Aggregated health of all backend services, as returned by the BFF. */
export const ServicesHealthResponseSchema = z.object({
  checkedAt: z.string().datetime(),
  services: z.array(ServiceHealthSchema),
});
export type ServicesHealthResponse = z.infer<typeof ServicesHealthResponseSchema>;

/** Standard API error body. */
export const ApiErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

/**
 * Cross-service event envelope (acceptance-matrix §7).
 * The payload is intentionally `unknown`: each event type validates its own
 * payload; the envelope only carries routing and ordering metadata.
 */
export interface EventEnvelope {
  eventId: string;
  tenantId: string;
  aggregateId: string;
  aggregateVersion: number;
  eventVersion: number;
  occurredAt: string;
  payload: unknown;
}

export const EventEnvelopeSchema = z.object({
  eventId: z.string().min(1),
  tenantId: z.string().min(1),
  aggregateId: z.string().min(1),
  aggregateVersion: z.number().int().nonnegative(),
  eventVersion: z.number().int().positive(),
  occurredAt: z.string().datetime(),
  payload: z.unknown(),
});

export * from "./platform.js";
export * from "./jwt.js";
export * from "./bff.js";
export * from "./catalog.js";
export * from "./orders.js";
export * from "./saga.js";
export * from "./finance.js";
export * from "./inventory.js";
export * from "./purchasing.js";
export * from "./manufacturing.js";
export * from "./delivery.js";
export * from "./recall.js";
export * from "./telemetry.js";
