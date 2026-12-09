import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  CreateThresholdRuleSchema,
  RegisterDeviceSchema,
  ResolveTicketSchema,
  TelemetryPayloadSchema,
  TicketStatusSchema,
  type AuditEntry,
  type Device,
  type DeviceState,
  type EventEnvelope,
  type QuarantineEntry,
  type QuarantineReason,
  type Reading,
  type TelemetryPayload,
  type TelemetryStats,
  type ThresholdRule,
  type Ticket,
} from "@factorymesh/contracts";
import type { Pool, PoolClient } from "pg";

export const TELEMETRY_PG_POOL = "TELEMETRY_PG_POOL";

/** Counter name allocating BT-###### ticket codes (seed advances it). */
export const TICKET_COUNTER_NAME = "ticket";
/** Counter name counting deduplicated deliveries (stats.duplicates). */
export const DUPLICATES_COUNTER_NAME = "duplicates";

export interface TelemetryActor {
  userId: string;
  role: string;
}

/** Actor recorded for ingestion-driven writes (ticket creation). */
const SYSTEM_ACTOR: TelemetryActor = { userId: "system", role: "system" };

export interface IngestResult {
  outcome: "stored" | "duplicate" | "quarantined";
  /** Set when outcome is "quarantined". */
  reason?: QuarantineReason;
  /** Codes of tickets created by this reading (usually empty). */
  ticketCodes: string[];
}

type Row = Record<string, unknown>;
type Querier = Pick<Pool, "query"> | Pick<PoolClient, "query">;

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}
function toIsoOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : toIso(value);
}
function nowIso(): string {
  return new Date().toISOString();
}
function badRequest(message: string): HttpException {
  return new HttpException({ code: "VALIDATION_FAILED", message }, HttpStatus.BAD_REQUEST);
}
function conflict(code: string, message: string): HttpException {
  return new HttpException({ code, message }, HttpStatus.CONFLICT);
}
function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "23505"
  );
}
function parseBody<T>(
  schema: {
    safeParse: (
      v: unknown,
    ) => { success: true; data: T } | { success: false; error: { issues: { message: string }[] } };
  },
  body: unknown,
): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "invalid request");
  return parsed.data;
}
export function parseLimit(raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.floor(parsed), 1), max);
}

function mapDevice(row: Row): Device {
  return {
    tenantId: row["tenant_id"] as string,
    deviceId: row["device_id"] as string,
    machineCode: row["machine_code"] as string,
    name: (row["name"] as string | null) ?? null,
    createdAt: toIso(row["created_at"]),
    updatedAt: toIso(row["updated_at"]),
  };
}
function mapReading(row: Row): Reading {
  return {
    tenantId: row["tenant_id"] as string,
    deviceId: row["device_id"] as string,
    machineCode: row["machine_code"] as string,
    seq: Number(row["seq"]),
    measuredAt: toIso(row["measured_at"]),
    receivedAt: toIso(row["received_at"]),
    status: row["status"] as Reading["status"],
    temperature: Number(row["temperature"]),
    counter: Number(row["counter"]),
  };
}
function mapRule(row: Row): ThresholdRule {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    code: row["code"] as string,
    name: (row["name"] as string | null) ?? null,
    metric: row["metric"] as ThresholdRule["metric"],
    operator: row["operator"] as ThresholdRule["operator"],
    threshold: Number(row["threshold"]),
    version: Number(row["version"]),
    effectiveFrom: toIso(row["effective_from"]),
    createdAt: toIso(row["created_at"]),
  };
}
function mapTicket(row: Row): Ticket {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    code: row["code"] as string,
    deviceId: row["device_id"] as string,
    machineCode: row["machine_code"] as string,
    ruleCode: row["rule_code"] as string,
    ruleVersion: Number(row["rule_version"]),
    metric: row["metric"] as Ticket["metric"],
    operator: row["operator"] as Ticket["operator"],
    threshold: Number(row["threshold"]),
    status: row["status"] as Ticket["status"],
    firstBreachAt: toIso(row["first_breach_at"]),
    lastBreachAt: toIso(row["last_breach_at"]),
    breachCount: Number(row["breach_count"]),
    maxValue: Number(row["max_value"]),
    resolvedAt: toIsoOrNull(row["resolved_at"]),
    resolvedBy: (row["resolved_by"] as string | null) ?? null,
    resolutionNote: (row["resolution_note"] as string | null) ?? null,
    closedAt: toIsoOrNull(row["closed_at"]),
    closedBy: (row["closed_by"] as string | null) ?? null,
    closeNote: (row["close_note"] as string | null) ?? null,
    createdAt: toIso(row["created_at"]),
    updatedAt: toIso(row["updated_at"]),
  };
}

/**
 * Telemetry & maintenance core (M6).
 *
 * Ingestion (`handleMessage`, fed by MqttIngestionService from
 * `factorymesh/#` QoS 1, unit-testable without a broker): validates
 * topic shape, payload schema, tenant/device/machine identity;
 * invalid messages land in quarantine with a reason and never become
 * readings. Valid readings insert ON CONFLICT (tenant, device, seq)
 * DO NOTHING — a conflict is a duplicate delivery (counted, no state
 * change, no alert evaluation). Current device state only moves to a
 * strictly greater (seq, measuredAt), so late/backfilled readings fill
 * history without regressing state. Threshold rules are evaluated at
 * the reading's measured time (version with greatest effectiveFrom
 * <= measuredAt); a breach creates or updates the single open ticket
 * per (tenant, device, rule code). Reading insert, state update,
 * ticket write, audit and outbox commit in one transaction.
 *
 * Messages are processed through an in-process serial queue: MQTT
 * delivers concurrently, and serializing keeps dedup counts, ticket
 * allocation and the one-open-ticket invariant exact under bursts
 * (test scale 20 msg/s, acceptance profile 100 msg/s — both far
 * inside a serial pipeline). The DB constraints remain the backstop.
 */
@Injectable()
export class TelemetryService {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(@Inject(TELEMETRY_PG_POOL) private readonly pool: Pool) {}

  private async withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (err: unknown) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /** Audit row + outbox event (EventEnvelope) in the caller's TX. */
  private async audit(
    client: PoolClient,
    tenantId: string,
    actor: TelemetryActor,
    action: string,
    resourceType: string,
    resourceId: string,
    reason: string | null,
    payload: Record<string, unknown> = {},
  ): Promise<void> {
    await client.query(
      `INSERT INTO telemetry_audit_log
         (tenant_id, actor_user_id, actor_role, action, resource_type,
          resource_id, reason, correlation_id, details)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        tenantId,
        actor.userId,
        actor.role,
        action,
        resourceType,
        resourceId,
        reason,
        null,
        JSON.stringify(payload),
      ],
    );
    const occurredAt = nowIso();
    const envelope: EventEnvelope = {
      eventId: randomUUID(),
      tenantId,
      aggregateId: resourceId,
      aggregateVersion: 1,
      eventVersion: 1,
      occurredAt,
      payload: {
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action,
        resourceType,
        resourceId,
        reason,
        ...payload,
        occurredAt,
      },
    };
    await client.query(
      `INSERT INTO outbox (event_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, $2, $3, $4, $5)`,
      [envelope.eventId, resourceType, resourceId, action, JSON.stringify(envelope)],
    );
  }

  // --- Ingestion ---

  /**
   * Handle one MQTT message. Never throws for invalid messages (they
   * quarantine); throws only on infrastructure failure (DB), so the
   * MQTT layer can log it. Serialized per service instance.
   */
  handleMessage(topic: string, payload: Buffer | string): Promise<IngestResult> {
    const run = this.queue.then(() => this.ingest(topic, payload));
    // Keep the chain alive after a failure; the caller still sees it.
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async quarantine(
    topic: string,
    payloadText: string,
    reason: QuarantineReason,
    claimedTenant: string | null,
    claimedDevice: string | null,
    receivedAt: string,
  ): Promise<IngestResult> {
    await this.pool.query(
      `INSERT INTO quarantine (id, tenant_id, device_id, topic, reason, payload, received_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        randomUUID(),
        claimedTenant,
        claimedDevice,
        topic,
        reason,
        payloadText.slice(0, 4000),
        receivedAt,
      ],
    );
    return { outcome: "quarantined", reason, ticketCodes: [] };
  }

  private async ingest(topic: string, payload: Buffer | string): Promise<IngestResult> {
    const receivedAt = nowIso();
    const payloadText = typeof payload === "string" ? payload : payload.toString("utf8");
    const segments = topic.split("/");
    // Claimed tenant for quarantine scoping: segment[1] when the topic
    // starts factorymesh/ and that segment is not the literal "devices".
    const claimedTenant =
      segments[0] === "factorymesh" && segments[1] && segments[1] !== "devices"
        ? segments[1]
        : null;
    const claimedDevice = segments[2] === "devices" && segments[3] ? segments[3] : null;
    const topicValid =
      segments.length === 5 &&
      segments[0] === "factorymesh" &&
      claimedTenant !== null &&
      segments[2] === "devices" &&
      claimedDevice !== null &&
      segments[4] === "telemetry" &&
      !segments.some((s) => s.includes("+") || s.includes("#"));
    if (!topicValid || claimedTenant === null || claimedDevice === null) {
      return this.quarantine(
        topic,
        payloadText,
        "invalid_topic",
        claimedTenant,
        claimedDevice,
        receivedAt,
      );
    }

    let parsed: TelemetryPayload;
    try {
      const json: unknown = JSON.parse(payloadText);
      const result = TelemetryPayloadSchema.safeParse(json);
      if (!result.success) throw new Error("schema");
      parsed = result.data;
    } catch {
      return this.quarantine(
        topic,
        payloadText,
        "malformed_payload",
        claimedTenant,
        claimedDevice,
        receivedAt,
      );
    }
    // Payload identity must agree with the topic it was published on.
    if (parsed.deviceId !== claimedDevice) {
      return this.quarantine(
        topic,
        payloadText,
        "malformed_payload",
        claimedTenant,
        claimedDevice,
        receivedAt,
      );
    }
    if (parsed.tenantId !== claimedTenant) {
      return this.quarantine(
        topic,
        payloadText,
        "tenant_mismatch",
        claimedTenant,
        claimedDevice,
        receivedAt,
      );
    }

    const devices = await this.pool.query<Row>(`SELECT * FROM devices WHERE device_id = $1`, [
      claimedDevice,
    ]);
    const device = devices.rows.find((row) => String(row["tenant_id"]) === claimedTenant);
    if (!device) {
      const reason: QuarantineReason =
        devices.rows.length > 0 ? "tenant_mismatch" : "unknown_device";
      return this.quarantine(topic, payloadText, reason, claimedTenant, claimedDevice, receivedAt);
    }
    if (String(device["machine_code"]) !== parsed.machineCode) {
      return this.quarantine(
        topic,
        payloadText,
        "machine_mismatch",
        claimedTenant,
        claimedDevice,
        receivedAt,
      );
    }

    const tenantId = claimedTenant;
    return this.withTransaction(async (client) => {
      const inserted = await client.query<Row>(
        `INSERT INTO readings
           (id, tenant_id, device_id, machine_code, seq, measured_at,
            received_at, status, temperature, counter)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (tenant_id, device_id, seq) DO NOTHING
         RETURNING id`,
        [
          randomUUID(),
          tenantId,
          parsed.deviceId,
          parsed.machineCode,
          parsed.seq,
          parsed.measuredAt,
          receivedAt,
          parsed.status,
          parsed.temperature,
          parsed.counter,
        ],
      );
      if (inserted.rows.length === 0) {
        // Duplicate delivery: count it, change nothing else.
        await client.query(
          `INSERT INTO counters (tenant_id, name, value) VALUES ($1, $2, 1)
           ON CONFLICT (tenant_id, name) DO UPDATE SET value = counters.value + 1
           RETURNING value`,
          [tenantId, DUPLICATES_COUNTER_NAME],
        );
        return { outcome: "duplicate" as const, ticketCodes: [] };
      }

      // Current state follows the highest (seq, measured_at) only.
      await client.query(
        `INSERT INTO device_state
           (tenant_id, device_id, machine_code, seq, measured_at,
            received_at, status, temperature, counter, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (tenant_id, device_id) DO UPDATE SET
           machine_code = EXCLUDED.machine_code,
           seq = EXCLUDED.seq,
           measured_at = EXCLUDED.measured_at,
           received_at = EXCLUDED.received_at,
           status = EXCLUDED.status,
           temperature = EXCLUDED.temperature,
           counter = EXCLUDED.counter,
           updated_at = EXCLUDED.updated_at
         WHERE (EXCLUDED.seq, EXCLUDED.measured_at) > (device_state.seq, device_state.measured_at)`,
        [
          tenantId,
          parsed.deviceId,
          parsed.machineCode,
          parsed.seq,
          parsed.measuredAt,
          receivedAt,
          parsed.status,
          parsed.temperature,
          parsed.counter,
          receivedAt,
        ],
      );

      const ticketCodes = await this.evaluateThresholds(client, tenantId, parsed);
      return { outcome: "stored" as const, ticketCodes };
    });
  }

  /**
   * Evaluate threshold rules for one stored reading, in its TX.
   * Per rule code, the effective version is the one with the greatest
   * effectiveFrom <= measuredAt (ties: highest version); no effective
   * version yet -> the code does not evaluate. A breach updates the
   * open incident ticket or creates it (audit + outbox on creation).
   */
  private async evaluateThresholds(
    client: PoolClient,
    tenantId: string,
    reading: TelemetryPayload,
  ): Promise<string[]> {
    const rules = await client.query<Row>(
      `SELECT * FROM threshold_rules WHERE tenant_id = $1 ORDER BY code ASC, version ASC`,
      [tenantId],
    );
    const measuredMs = Date.parse(reading.measuredAt);
    const effectiveByCode = new Map<string, ThresholdRule>();
    for (const row of rules.rows) {
      const rule = mapRule(row);
      if (Date.parse(rule.effectiveFrom) > measuredMs) continue;
      const current = effectiveByCode.get(rule.code);
      if (
        !current ||
        Date.parse(rule.effectiveFrom) > Date.parse(current.effectiveFrom) ||
        (rule.effectiveFrom === current.effectiveFrom && rule.version > current.version)
      ) {
        effectiveByCode.set(rule.code, rule);
      }
    }

    const createdCodes: string[] = [];
    for (const rule of effectiveByCode.values()) {
      if (!(reading.temperature > rule.threshold)) continue;
      const open = await client.query<Row>(
        `SELECT * FROM tickets
          WHERE tenant_id = $1 AND device_id = $2 AND rule_code = $3 AND status = 'open'
          FOR UPDATE`,
        [tenantId, reading.deviceId, rule.code],
      );
      const existing = open.rows[0];
      if (existing) {
        await this.recordBreach(client, tenantId, String(existing["id"]), reading);
        continue;
      }
      const code = await this.allocateTicketCode(client, tenantId);
      const ticketId = randomUUID();
      const ts = nowIso();
      const inserted = await client.query<Row>(
        `INSERT INTO tickets
           (id, tenant_id, code, device_id, machine_code, rule_code,
            rule_version, metric, operator, threshold, status,
            first_breach_at, last_breach_at, breach_count, max_value,
            created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         ON CONFLICT (tenant_id, device_id, rule_code) WHERE status = 'open' DO NOTHING
         RETURNING *`,
        [
          ticketId,
          tenantId,
          code,
          reading.deviceId,
          reading.machineCode,
          rule.code,
          rule.version,
          rule.metric,
          rule.operator,
          rule.threshold,
          "open",
          reading.measuredAt,
          reading.measuredAt,
          1,
          reading.temperature,
          ts,
          ts,
        ],
      );
      if (inserted.rows.length === 0) {
        // Lost a race with a concurrent incident creation (the serial
        // queue makes this a backstop): fold into that ticket instead.
        const raced = await client.query<Row>(
          `SELECT * FROM tickets
            WHERE tenant_id = $1 AND device_id = $2 AND rule_code = $3 AND status = 'open'
            FOR UPDATE`,
          [tenantId, reading.deviceId, rule.code],
        );
        if (raced.rows[0]) {
          await this.recordBreach(client, tenantId, String(raced.rows[0]["id"]), reading);
        }
        continue;
      }
      createdCodes.push(code);
      await this.audit(
        client,
        tenantId,
        SYSTEM_ACTOR,
        "telemetry.ticket_created",
        "ticket",
        ticketId,
        null,
        {
          code,
          deviceId: reading.deviceId,
          machineCode: reading.machineCode,
          ruleCode: rule.code,
          ruleVersion: rule.version,
          threshold: rule.threshold,
          value: reading.temperature,
          measuredAt: reading.measuredAt,
        },
      );
    }
    return createdCodes;
  }

  /** Fold another breach into the open incident ticket. */
  private async recordBreach(
    client: PoolClient,
    tenantId: string,
    ticketId: string,
    reading: TelemetryPayload,
  ): Promise<void> {
    await client.query(
      `UPDATE tickets SET
         first_breach_at = LEAST(first_breach_at, $3),
         last_breach_at = GREATEST(last_breach_at, $4),
         breach_count = breach_count + 1,
         max_value = GREATEST(max_value, $5),
         updated_at = $6
       WHERE tenant_id = $1 AND id = $2
       RETURNING *`,
      [tenantId, ticketId, reading.measuredAt, reading.measuredAt, reading.temperature, nowIso()],
    );
  }

  /**
   * Allocate the next free BT-###### code. The counter is the
   * allocator, but a ticket inserted out of band (the demo seed writes
   * BT-000001 directly and advances the counter) can sit ahead of it;
   * skip codes that already exist instead of dying on UNIQUE.
   */
  private async allocateTicketCode(client: PoolClient, tenantId: string): Promise<string> {
    const existing = await client.query<Row>(`SELECT code FROM tickets WHERE tenant_id = $1`, [
      tenantId,
    ]);
    const taken = new Set(existing.rows.map((row) => String(row["code"])));
    for (let attempt = 0; attempt < 1000; attempt++) {
      const counter = await client.query<Row>(
        `INSERT INTO counters (tenant_id, name, value) VALUES ($1, $2, 1)
         ON CONFLICT (tenant_id, name) DO UPDATE SET value = counters.value + 1
         RETURNING value`,
        [tenantId, TICKET_COUNTER_NAME],
      );
      const seq = Number(counter.rows[0]?.["value"] ?? 1);
      const candidate = `BT-${String(seq).padStart(6, "0")}`;
      if (!taken.has(candidate)) return candidate;
    }
    throw conflict("TICKET_CODE_EXHAUSTED", "could not allocate a ticket code");
  }

  // --- Devices ---

  async registerDevice(tenantId: string, body: unknown, actor: TelemetryActor): Promise<Device> {
    const input = parseBody(RegisterDeviceSchema, body);
    try {
      return await this.withTransaction(async (client) => {
        const existing = await client.query<Row>(
          `SELECT * FROM devices WHERE tenant_id = $1 ORDER BY device_id ASC`,
          [tenantId],
        );
        if (existing.rows.some((row) => row["device_id"] === input.deviceId)) {
          throw conflict("DEVICE_EXISTS", `device ${input.deviceId} is already registered`);
        }
        const ts = nowIso();
        const inserted = await client.query<Row>(
          `INSERT INTO devices (id, tenant_id, device_id, machine_code, name, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING *`,
          [randomUUID(), tenantId, input.deviceId, input.machineCode, input.name ?? null, ts, ts],
        );
        const device = mapDevice(inserted.rows[0] as Row);
        await this.audit(
          client,
          tenantId,
          actor,
          "telemetry.device_registered",
          "device",
          input.deviceId,
          null,
          { deviceId: input.deviceId, machineCode: input.machineCode, name: input.name ?? null },
        );
        return device;
      });
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        throw conflict("DEVICE_EXISTS", `device ${input.deviceId} is already registered`);
      }
      throw err;
    }
  }

  async listDevices(tenantId: string): Promise<Device[]> {
    const result = await this.pool.query<Row>(
      `SELECT * FROM devices WHERE tenant_id = $1 ORDER BY device_id ASC`,
      [tenantId],
    );
    return result.rows.map(mapDevice);
  }

  async getDeviceState(tenantId: string, deviceId: string): Promise<DeviceState> {
    const result = await this.pool.query<Row>(
      `SELECT * FROM device_state WHERE tenant_id = $1 AND device_id = $2`,
      [tenantId, deviceId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new HttpException(
        { code: "NO_STATE", message: `no telemetry state for device ${deviceId}` },
        HttpStatus.NOT_FOUND,
      );
    }
    return mapReading(row);
  }

  async listReadings(tenantId: string, deviceId: string, limit: number): Promise<Reading[]> {
    const result = await this.pool.query<Row>(
      `SELECT * FROM readings
        WHERE tenant_id = $1 AND device_id = $2
        ORDER BY measured_at ASC, seq ASC
        LIMIT $3`,
      [tenantId, deviceId, limit],
    );
    return result.rows.map(mapReading);
  }

  // --- Stats & quarantine ---

  async getStats(tenantId: string): Promise<TelemetryStats> {
    const result = await this.pool.query<Row>(
      `SELECT
         (SELECT COUNT(*) FROM devices WHERE tenant_id = $1) AS devices,
         (SELECT COUNT(*) FROM readings WHERE tenant_id = $1) AS readings,
         (SELECT COUNT(*) FROM quarantine WHERE tenant_id = $1::text) AS quarantined,
         (SELECT COUNT(*) FROM tickets WHERE tenant_id = $1 AND status = 'open') AS open_tickets,
         COALESCE((SELECT value FROM counters WHERE tenant_id = $1 AND name = $2), 0) AS duplicates`,
      [tenantId, DUPLICATES_COUNTER_NAME],
    );
    const row = result.rows[0] ?? {};
    return {
      tenantId,
      devices: Number(row["devices"] ?? 0),
      readings: Number(row["readings"] ?? 0),
      duplicates: Number(row["duplicates"] ?? 0),
      quarantined: Number(row["quarantined"] ?? 0),
      openTickets: Number(row["open_tickets"] ?? 0),
    };
  }

  async listQuarantine(tenantId: string, limit: number): Promise<QuarantineEntry[]> {
    const result = await this.pool.query<Row>(
      `SELECT * FROM quarantine WHERE tenant_id = $1 ORDER BY received_at DESC LIMIT $2`,
      [tenantId, limit],
    );
    return result.rows.map((row) => ({
      id: row["id"] as string,
      tenantId: (row["tenant_id"] as string | null) ?? null,
      deviceId: (row["device_id"] as string | null) ?? null,
      topic: row["topic"] as string,
      reason: row["reason"] as QuarantineReason,
      payload: row["payload"] as string,
      receivedAt: toIso(row["received_at"]),
    }));
  }

  // --- Threshold rules ---

  async createThresholdRule(
    tenantId: string,
    body: unknown,
    actor: TelemetryActor,
  ): Promise<ThresholdRule> {
    const input = parseBody(CreateThresholdRuleSchema, body);
    // Version = max + 1 for the code; retry on a concurrent create
    // winning the (tenant, code, version) unique index.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.withTransaction(async (client) => {
          const existing = await client.query<Row>(
            `SELECT * FROM threshold_rules WHERE tenant_id = $1 ORDER BY code ASC, version ASC`,
            [tenantId],
          );
          const version =
            existing.rows
              .filter((row) => row["code"] === input.code)
              .reduce((max, row) => Math.max(max, Number(row["version"])), 0) + 1;
          const ruleId = randomUUID();
          const inserted = await client.query<Row>(
            `INSERT INTO threshold_rules
               (id, tenant_id, code, name, metric, operator, threshold, version, effective_from, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING *`,
            [
              ruleId,
              tenantId,
              input.code,
              input.name ?? null,
              input.metric,
              input.operator,
              input.threshold,
              version,
              input.effectiveFrom,
              nowIso(),
            ],
          );
          const rule = mapRule(inserted.rows[0] as Row);
          await this.audit(
            client,
            tenantId,
            actor,
            "telemetry.rule_created",
            "threshold_rule",
            ruleId,
            null,
            {
              code: rule.code,
              version: rule.version,
              metric: rule.metric,
              operator: rule.operator,
              threshold: rule.threshold,
              effectiveFrom: rule.effectiveFrom,
            },
          );
          return rule;
        });
      } catch (err: unknown) {
        if (!isUniqueViolation(err) || attempt === 2) throw err;
      }
    }
    throw conflict("RULE_VERSION_CONFLICT", "could not allocate a rule version");
  }

  async listThresholdRules(tenantId: string): Promise<ThresholdRule[]> {
    const result = await this.pool.query<Row>(
      `SELECT * FROM threshold_rules WHERE tenant_id = $1 ORDER BY code ASC, version ASC`,
      [tenantId],
    );
    return result.rows.map(mapRule);
  }

  // --- Tickets ---

  async listTickets(tenantId: string, status: string | undefined): Promise<Ticket[]> {
    if (status !== undefined) {
      const parsed = TicketStatusSchema.safeParse(status);
      if (!parsed.success) throw badRequest(`unknown ticket status ${status}`);
      const result = await this.pool.query<Row>(
        `SELECT * FROM tickets WHERE tenant_id = $1 AND status = $2
          ORDER BY created_at DESC, code DESC`,
        [tenantId, parsed.data],
      );
      return result.rows.map(mapTicket);
    }
    const result = await this.pool.query<Row>(
      `SELECT * FROM tickets WHERE tenant_id = $1 ORDER BY created_at DESC, code DESC`,
      [tenantId],
    );
    return result.rows.map(mapTicket);
  }

  private async findTicket(q: Querier, tenantId: string, ticketId: string): Promise<Row> {
    const result = await q.query<Row>(
      `SELECT * FROM tickets WHERE tenant_id = $1 AND (id::text = $2 OR code = $2)`,
      [tenantId, ticketId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new HttpException(
        { code: "NOT_FOUND", message: `ticket ${ticketId} not found` },
        HttpStatus.NOT_FOUND,
      );
    }
    return row;
  }

  async resolveTicket(
    tenantId: string,
    ticketId: string,
    body: unknown,
    actor: TelemetryActor,
  ): Promise<Ticket> {
    const input = parseBody(ResolveTicketSchema, body);
    return this.withTransaction(async (client) => {
      const row = await this.findTicket(client, tenantId, ticketId);
      if (row["status"] === "closed") {
        throw conflict("TICKET_CLOSED", `ticket ${String(row["code"])} is closed`);
      }
      if (row["status"] === "resolved") return mapTicket(row);
      const ts = nowIso();
      const updated = await client.query<Row>(
        `UPDATE tickets SET status = $3, resolved_at = $4, resolved_by = $5,
           resolution_note = $6, updated_at = $7
          WHERE tenant_id = $1 AND id = $2
          RETURNING *`,
        [tenantId, row["id"], "resolved", ts, actor.userId, input.note ?? null, ts],
      );
      const ticket = mapTicket(updated.rows[0] as Row);
      await this.audit(
        client,
        tenantId,
        actor,
        "telemetry.ticket_resolved",
        "ticket",
        ticket.id,
        input.note ?? null,
        { code: ticket.code, deviceId: ticket.deviceId, ruleCode: ticket.ruleCode },
      );
      return ticket;
    });
  }

  async closeTicket(
    tenantId: string,
    ticketId: string,
    body: unknown,
    actor: TelemetryActor,
  ): Promise<Ticket> {
    const input = parseBody(ResolveTicketSchema, body);
    return this.withTransaction(async (client) => {
      const row = await this.findTicket(client, tenantId, ticketId);
      if (row["status"] === "closed") return mapTicket(row);
      const ts = nowIso();
      const updated = await client.query<Row>(
        `UPDATE tickets SET status = $3, closed_at = $4, closed_by = $5,
           close_note = $6, updated_at = $7
          WHERE tenant_id = $1 AND id = $2
          RETURNING *`,
        [tenantId, row["id"], "closed", ts, actor.userId, input.note ?? null, ts],
      );
      const ticket = mapTicket(updated.rows[0] as Row);
      await this.audit(
        client,
        tenantId,
        actor,
        "telemetry.ticket_closed",
        "ticket",
        ticket.id,
        input.note ?? null,
        { code: ticket.code, deviceId: ticket.deviceId, ruleCode: ticket.ruleCode },
      );
      return ticket;
    });
  }

  // --- Audit ---

  async listAudit(tenantId: string, limit = 100): Promise<AuditEntry[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 500);
    const result = await this.pool.query<Row>(
      `SELECT * FROM telemetry_audit_log WHERE tenant_id = $1
        ORDER BY occurred_at DESC LIMIT $2`,
      [tenantId, safeLimit],
    );
    return result.rows.map((row) => ({
      id: row["id"] as string,
      tenantId: row["tenant_id"] as string,
      actorUserId: row["actor_user_id"] as string,
      actorRole: row["actor_role"] as string,
      action: row["action"] as string,
      resourceType: row["resource_type"] as string,
      resourceId: (row["resource_id"] as string | null) ?? null,
      reason: (row["reason"] as string | null) ?? null,
      correlationId: (row["correlation_id"] as string | null) ?? null,
      occurredAt: toIso(row["occurred_at"]),
      details:
        typeof row["details"] === "string"
          ? (JSON.parse(row["details"]) as Record<string, unknown>)
          : ((row["details"] as Record<string, unknown> | null) ?? null),
    }));
  }
}
