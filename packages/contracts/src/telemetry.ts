import { z } from "zod";

/**
 * Telemetry & maintenance contracts (M6, FactoryMesh brief R-1..R-5).
 *
 * Devices (simulated only) publish JSON telemetry to Mosquitto topics
 * `factorymesh/{tenantId}/devices/{deviceId}/telemetry`; the telemetry
 * service subscribes `factorymesh/#` (QoS 1), validates device identity,
 * tenant, machine code, sequence and measured time, deduplicates on
 * (tenant, device, seq), and never lets a late message regress current
 * device state (state follows the highest (seq, measuredAt)). Invalid
 * messages are quarantined with a reason and never become readings.
 * Versioned temperature threshold rules (effective at the reading's
 * measured time) turn a burst over threshold into exactly one open
 * maintenance ticket per (tenant, device, rule code) incident.
 *
 * HTTP API (telemetry service, tenant-scoped, TenantAuthGuard):
 *   POST /api/v1/tenants/:tenantId/telemetry/devices            (write roles)
 *   GET  /api/v1/tenants/:tenantId/telemetry/devices
 *   GET  /api/v1/tenants/:tenantId/telemetry/devices/:deviceId/state
 *   GET  /api/v1/tenants/:tenantId/telemetry/devices/:deviceId/readings?limit=
 *   GET  /api/v1/tenants/:tenantId/telemetry/stats
 *   GET  /api/v1/tenants/:tenantId/telemetry/quarantine?limit=
 *   POST /api/v1/tenants/:tenantId/telemetry/threshold-rules    (write roles)
 *   GET  /api/v1/tenants/:tenantId/telemetry/threshold-rules
 *   GET  /api/v1/tenants/:tenantId/telemetry/tickets?status=
 *   POST /api/v1/tenants/:tenantId/telemetry/tickets/:ticketId/resolve (write roles)
 *   POST /api/v1/tenants/:tenantId/telemetry/tickets/:ticketId/close   (write roles)
 *   GET  /api/v1/tenants/:tenantId/telemetry/audit
 * Write roles are `company_admin` and `production`; reads are open to any
 * tenant member. `:ticketId` accepts the ticket UUID or its BT-###### code.
 */

/** Run/stop state a device reports in every telemetry message. */
export const TelemetryStatusSchema = z.enum(["running", "stopped"]);
export type TelemetryStatus = z.infer<typeof TelemetryStatusSchema>;

/**
 * MQTT payload published to
 * `factorymesh/{tenantId}/devices/{deviceId}/telemetry`.
 * `tenantId`/`deviceId` are plain strings here (not UUIDs): ingestion
 * compares them against the topic and the device registration, and a
 * mismatch must classify as tenant_mismatch / malformed_payload rather
 * than failing schema validation on a non-UUID claimed tenant.
 */
export const TelemetryPayloadSchema = z.object({
  deviceId: z.string().min(1).max(200),
  tenantId: z.string().min(1).max(200),
  machineCode: z.string().min(1).max(100),
  /** Per-device sequence number; (tenant, device, seq) deduplicates. */
  seq: z.number().int().nonnegative(),
  /** When the device measured the values (device clock, ISO datetime). */
  measuredAt: z.string().datetime(),
  status: TelemetryStatusSchema,
  temperature: z.number(),
  /** Monotonic production counter reported by the device. */
  counter: z.number().int().nonnegative(),
});
export type TelemetryPayload = z.infer<typeof TelemetryPayloadSchema>;

/** POST /telemetry/devices — register a device for a machine. */
export const RegisterDeviceSchema = z.object({
  deviceId: z.string().min(1).max(200),
  machineCode: z.string().min(1).max(100),
  name: z.string().min(1).max(200).optional(),
});
export type RegisterDevice = z.infer<typeof RegisterDeviceSchema>;

/** A registered device. (tenantId, deviceId) is unique. */
export const DeviceSchema = z.object({
  tenantId: z.string().uuid(),
  deviceId: z.string().min(1),
  machineCode: z.string().min(1),
  name: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Device = z.infer<typeof DeviceSchema>;

/**
 * Current device state: the newest reading by (seq, measuredAt).
 * A late/backfilled reading fills history but never regresses this.
 */
export const DeviceStateSchema = z.object({
  tenantId: z.string().uuid(),
  deviceId: z.string().min(1),
  machineCode: z.string().min(1),
  seq: z.number().int().nonnegative(),
  measuredAt: z.string().datetime(),
  receivedAt: z.string().datetime(),
  status: TelemetryStatusSchema,
  temperature: z.number(),
  counter: z.number().int().nonnegative(),
});
export type DeviceState = z.infer<typeof DeviceStateSchema>;

/** One stored telemetry reading (history, measured/received preserved). */
export const ReadingSchema = z.object({
  tenantId: z.string().uuid(),
  deviceId: z.string().min(1),
  machineCode: z.string().min(1),
  seq: z.number().int().nonnegative(),
  measuredAt: z.string().datetime(),
  receivedAt: z.string().datetime(),
  status: TelemetryStatusSchema,
  temperature: z.number(),
  counter: z.number().int().nonnegative(),
});
export type Reading = z.infer<typeof ReadingSchema>;

/** GET /telemetry/stats — per-tenant ingestion counters. */
export const TelemetryStatsSchema = z.object({
  tenantId: z.string().uuid(),
  devices: z.number().int().nonnegative(),
  readings: z.number().int().nonnegative(),
  /** Duplicate deliveries dropped by (tenant, device, seq) dedup. */
  duplicates: z.number().int().nonnegative(),
  quarantined: z.number().int().nonnegative(),
  openTickets: z.number().int().nonnegative(),
});
export type TelemetryStats = z.infer<typeof TelemetryStatsSchema>;

/** Why an invalid message was quarantined (never stored as a reading). */
export const QuarantineReasonSchema = z.enum([
  "invalid_topic",
  "malformed_payload",
  "tenant_mismatch",
  "unknown_device",
  "machine_mismatch",
]);
export type QuarantineReason = z.infer<typeof QuarantineReasonSchema>;

/**
 * One quarantined message. `tenantId`/`deviceId` are the claimed values
 * from the topic when parseable (the claimed tenant may not be a UUID),
 * otherwise null. `payload` is the raw payload text, truncated to 4000
 * characters at ingestion.
 */
export const QuarantineEntrySchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().nullable(),
  deviceId: z.string().nullable(),
  topic: z.string(),
  reason: QuarantineReasonSchema,
  payload: z.string(),
  receivedAt: z.string().datetime(),
});
export type QuarantineEntry = z.infer<typeof QuarantineEntrySchema>;

/** The only threshold metric/operator M6 evaluates. */
export const ThresholdMetricSchema = z.enum(["temperature"]);
export type ThresholdMetric = z.infer<typeof ThresholdMetricSchema>;
export const ThresholdOperatorSchema = z.enum([">"]);
export type ThresholdOperator = z.infer<typeof ThresholdOperatorSchema>;

/**
 * POST /telemetry/threshold-rules — append a new version of a rule.
 * The service assigns version = max(existing versions for the code) + 1;
 * evaluation uses the version with the greatest effectiveFrom that is
 * still <= the reading's measuredAt.
 */
export const CreateThresholdRuleSchema = z.object({
  code: z.string().min(1).max(100),
  name: z.string().min(1).max(200).optional(),
  metric: ThresholdMetricSchema,
  operator: ThresholdOperatorSchema,
  threshold: z.number(),
  effectiveFrom: z.string().datetime(),
});
export type CreateThresholdRule = z.infer<typeof CreateThresholdRuleSchema>;

/** One version of a threshold rule. (tenantId, code, version) is unique. */
export const ThresholdRuleSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  code: z.string().min(1),
  name: z.string().nullable(),
  metric: ThresholdMetricSchema,
  operator: ThresholdOperatorSchema,
  threshold: z.number(),
  version: z.number().int().positive(),
  effectiveFrom: z.string().datetime(),
  createdAt: z.string().datetime(),
});
export type ThresholdRule = z.infer<typeof ThresholdRuleSchema>;

/** Maintenance ticket lifecycle: open until resolved or closed. */
export const TicketStatusSchema = z.enum(["open", "resolved", "closed"]);
export type TicketStatus = z.infer<typeof TicketStatusSchema>;

/**
 * A maintenance ticket for one threshold incident: at most one OPEN
 * ticket per (tenant, device, rule code). A burst over threshold
 * updates breachCount / breach window / maxValue on the same ticket;
 * `ruleVersion`/`threshold` stay those of the first breach. Resolving
 * (or closing) ends the incident — a later breach opens a new ticket.
 */
export const TicketSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  /** Human code, BT-######, allocated from the per-tenant counter. */
  code: z.string().min(1),
  deviceId: z.string().min(1),
  machineCode: z.string().min(1),
  ruleCode: z.string().min(1),
  ruleVersion: z.number().int().positive(),
  metric: ThresholdMetricSchema,
  operator: ThresholdOperatorSchema,
  threshold: z.number(),
  status: TicketStatusSchema,
  firstBreachAt: z.string().datetime(),
  lastBreachAt: z.string().datetime(),
  breachCount: z.number().int().positive(),
  maxValue: z.number(),
  resolvedAt: z.string().datetime().nullable(),
  resolvedBy: z.string().nullable(),
  resolutionNote: z.string().nullable(),
  closedAt: z.string().datetime().nullable(),
  closedBy: z.string().nullable(),
  closeNote: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Ticket = z.infer<typeof TicketSchema>;

/** POST /telemetry/tickets/:ticketId/resolve (and /close) body. */
export const ResolveTicketSchema = z.object({
  note: z.string().min(1).max(1000).optional(),
});
export type ResolveTicket = z.infer<typeof ResolveTicketSchema>;

/** POST /telemetry/tickets/:ticketId/close body (same shape as resolve). */
export const CloseTicketSchema = ResolveTicketSchema;
export type CloseTicket = ResolveTicket;
