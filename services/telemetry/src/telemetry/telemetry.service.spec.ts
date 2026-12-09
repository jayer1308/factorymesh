import { HttpException } from "@nestjs/common";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { TelemetryService, type TelemetryActor } from "./telemetry.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const T2 = "20000000-0000-4000-8000-000000000002";
const ACTOR: TelemetryActor = { userId: "user-prod-1", role: "production" };

type Row = Record<string, unknown>;

/** In-memory store answering the exact SQL shapes the service issues. */
function fakePool() {
  const tables: Record<string, Row[]> = {
    devices: [],
    readings: [],
    device_state: [],
    quarantine: [],
    threshold_rules: [],
    tickets: [],
    counters: [],
    telemetry_audit_log: [],
    outbox: [],
  };
  let seq = 0;
  const syntheticTs = (): string =>
    new Date(Date.parse("2026-12-09T06:00:00.000Z") + ++seq * 1000).toISOString();
  const uniqueKeys: Record<string, string[][]> = {
    devices: [["tenant_id", "device_id"]],
    readings: [["tenant_id", "device_id", "seq"]],
    threshold_rules: [["tenant_id", "code", "version"]],
    tickets: [["tenant_id", "code"]],
  };

  const query = async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, " ").trim();
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(normalized)) return { rows: [], rowCount: 0 };

    if (normalized.startsWith("INSERT INTO counters")) {
      const existing = tables["counters"]?.find(
        (r) => r["tenant_id"] === params[0] && r["name"] === params[1],
      );
      if (existing) {
        existing["value"] = Number(existing["value"]) + 1;
        return { rows: [{ value: existing["value"] }], rowCount: 1 };
      }
      tables["counters"]?.push({ tenant_id: params[0], name: params[1], value: 1 });
      return { rows: [{ value: 1 }], rowCount: 1 };
    }

    if (normalized.startsWith("INSERT INTO device_state")) {
      const row: Row = {
        tenant_id: params[0],
        device_id: params[1],
        machine_code: params[2],
        seq: params[3],
        measured_at: params[4],
        received_at: params[5],
        status: params[6],
        temperature: params[7],
        counter: params[8],
        updated_at: params[9],
      };
      const existing = tables["device_state"]?.find(
        (r) => r["tenant_id"] === row["tenant_id"] && r["device_id"] === row["device_id"],
      );
      if (!existing) {
        tables["device_state"]?.push(row);
      } else if (
        Number(row["seq"]) > Number(existing["seq"]) ||
        (Number(row["seq"]) === Number(existing["seq"]) &&
          String(row["measured_at"]) > String(existing["measured_at"]))
      ) {
        Object.assign(existing, row);
      }
      return { rows: [], rowCount: 1 };
    }

    const insert = normalized.match(/^INSERT INTO (\w+) \(([^)]+)\) VALUES/);
    if (insert) {
      const table = insert[1] as string;
      const columns = (insert[2] as string).split(",").map((c) => c.trim());
      const row: Row = { __idx: ++seq };
      columns.forEach((col, i) => {
        row[col] =
          (col === "details" || col === "payload") &&
          typeof params[i] === "string" &&
          table !== "quarantine"
            ? (JSON.parse(params[i] as string) as unknown)
            : (params[i] ?? null);
      });
      if (row["id"] === undefined) row["id"] = `row-${seq}`;
      if (table === "telemetry_audit_log" && row["occurred_at"] === undefined) {
        row["occurred_at"] = syntheticTs();
      }
      const doNothing = normalized.includes("ON CONFLICT") && normalized.includes("DO NOTHING");
      // Partial unique index: one open ticket per (tenant, device, rule).
      if (table === "tickets" && doNothing) {
        const clash = tables["tickets"]?.some(
          (r) =>
            r["tenant_id"] === row["tenant_id"] &&
            r["device_id"] === row["device_id"] &&
            r["rule_code"] === row["rule_code"] &&
            r["status"] === "open",
        );
        if (clash) return { rows: [], rowCount: 0 };
      }
      for (const key of uniqueKeys[table] ?? []) {
        const clash = tables[table]?.some((r) => key.every((col) => r[col] === row[col]));
        if (clash) {
          if (doNothing) return { rows: [], rowCount: 0 };
          const err = new Error("duplicate key") as Error & { code: string };
          err.code = "23505";
          throw err;
        }
      }
      tables[table]?.push(row);
      return { rows: [row], rowCount: 1 };
    }

    if (
      normalized.startsWith("UPDATE tickets") &&
      normalized.includes("breach_count = breach_count + 1")
    ) {
      const row = tables["tickets"]?.find(
        (r) => r["tenant_id"] === params[0] && r["id"] === params[1],
      );
      if (row) {
        row["first_breach_at"] =
          String(params[2]) < String(row["first_breach_at"]) ? params[2] : row["first_breach_at"];
        row["last_breach_at"] =
          String(params[3]) > String(row["last_breach_at"]) ? params[3] : row["last_breach_at"];
        row["breach_count"] = Number(row["breach_count"]) + 1;
        row["max_value"] = Math.max(Number(row["max_value"]), Number(params[4]));
        row["updated_at"] = params[5];
      }
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    const update = normalized.match(/^UPDATE (\w+) SET (.+) WHERE tenant_id = \$1 AND id = \$2/);
    if (update) {
      const table = update[1] as string;
      const row = tables[table]?.find((r) => r["tenant_id"] === params[0] && r["id"] === params[1]);
      if (row) {
        for (const assignment of (update[2] as string).split(", ")) {
          const m = assignment.match(/^(\w+) = \$(\d+)$/);
          if (m) row[m[1] as string] = params[Number(m[2]) - 1] ?? null;
        }
      }
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }

    if (normalized.startsWith("SELECT (SELECT COUNT")) {
      const tenantId = params[0];
      const count = (table: string, pred: (r: Row) => boolean) =>
        (tables[table] ?? []).filter(pred).length;
      const duplicates =
        tables["counters"]?.find((r) => r["tenant_id"] === tenantId && r["name"] === params[1])?.[
          "value"
        ] ?? 0;
      return {
        rows: [
          {
            devices: count("devices", (r) => r["tenant_id"] === tenantId),
            readings: count("readings", (r) => r["tenant_id"] === tenantId),
            quarantined: count("quarantine", (r) => r["tenant_id"] === tenantId),
            open_tickets: count(
              "tickets",
              (r) => r["tenant_id"] === tenantId && r["status"] === "open",
            ),
            duplicates,
          },
        ],
        rowCount: 1,
      };
    }
    if (normalized.startsWith("SELECT * FROM devices WHERE device_id = $1")) {
      const rows = (tables["devices"] ?? []).filter((r) => r["device_id"] === params[0]);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM devices WHERE tenant_id = $1")) {
      const rows = (tables["devices"] ?? [])
        .filter((r) => r["tenant_id"] === params[0])
        .sort((a, b) => String(a["device_id"]).localeCompare(String(b["device_id"])));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM device_state")) {
      const rows = (tables["device_state"] ?? []).filter(
        (r) => r["tenant_id"] === params[0] && r["device_id"] === params[1],
      );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM readings")) {
      const rows = (tables["readings"] ?? [])
        .filter((r) => r["tenant_id"] === params[0] && r["device_id"] === params[1])
        .sort(
          (a, b) =>
            String(a["measured_at"]).localeCompare(String(b["measured_at"])) ||
            Number(a["seq"]) - Number(b["seq"]),
        )
        .slice(0, Number(params[2] ?? 500));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM quarantine")) {
      const rows = (tables["quarantine"] ?? [])
        .filter((r) => r["tenant_id"] === params[0])
        .sort(
          (a, b) =>
            String(b["received_at"]).localeCompare(String(a["received_at"])) ||
            Number(b["__idx"]) - Number(a["__idx"]),
        )
        .slice(0, Number(params[1] ?? 500));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM threshold_rules")) {
      const rows = (tables["threshold_rules"] ?? [])
        .filter((r) => r["tenant_id"] === params[0])
        .sort(
          (a, b) =>
            String(a["code"]).localeCompare(String(b["code"])) ||
            Number(a["version"]) - Number(b["version"]),
        );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT code FROM tickets")) {
      const rows = (tables["tickets"] ?? [])
        .filter((r) => r["tenant_id"] === params[0])
        .map((r) => ({ code: r["code"] }));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM tickets") && normalized.includes("rule_code = $3")) {
      const rows = (tables["tickets"] ?? []).filter(
        (r) =>
          r["tenant_id"] === params[0] &&
          r["device_id"] === params[1] &&
          r["rule_code"] === params[2] &&
          r["status"] === "open",
      );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM tickets") && normalized.includes("id::text")) {
      const rows = (tables["tickets"] ?? []).filter(
        (r) => r["tenant_id"] === params[0] && (r["id"] === params[1] || r["code"] === params[1]),
      );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM tickets")) {
      let rows = (tables["tickets"] ?? []).filter((r) => r["tenant_id"] === params[0]);
      if (normalized.includes("status = $2")) rows = rows.filter((r) => r["status"] === params[1]);
      rows = [...rows].sort(
        (a, b) =>
          String(b["created_at"]).localeCompare(String(a["created_at"])) ||
          String(b["code"]).localeCompare(String(a["code"])),
      );
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM telemetry_audit_log")) {
      const rows = (tables["telemetry_audit_log"] ?? [])
        .filter((r) => r["tenant_id"] === params[0])
        .sort((a, b) => Number(b["__idx"]) - Number(a["__idx"]))
        .slice(0, Number(params[1] ?? 100));
      return { rows, rowCount: rows.length };
    }
    throw new Error(`fakePool: unhandled SQL: ${normalized}`);
  };

  const pool = {
    query,
    connect: async () => ({ query, release: () => undefined }),
  } as unknown as Pool;
  return { pool, tables };
}

function topic(tenantId: string, deviceId: string): string {
  return `factorymesh/${tenantId}/devices/${deviceId}/telemetry`;
}
function message(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    deviceId: "dev-01",
    tenantId: T1,
    machineCode: "MC-01",
    seq: 1,
    measuredAt: "2026-12-09T06:00:00.000Z",
    status: "running",
    temperature: 60,
    counter: 100,
    ...overrides,
  });
}

async function setup() {
  const { pool, tables } = fakePool();
  const service = new TelemetryService(pool);
  await service.registerDevice(T1, { deviceId: "dev-01", machineCode: "MC-01" }, ACTOR);
  return { service, tables };
}
async function addRule(
  service: TelemetryService,
  threshold = 80,
  effectiveFrom = "2026-12-01T00:00:00.000Z",
  code = "TEMP_HIGH",
) {
  return service.createThresholdRule(
    T1,
    { code, metric: "temperature", operator: ">", threshold, effectiveFrom },
    ACTOR,
  );
}
async function expectHttpCode(promise: Promise<unknown>, status: number, code: string) {
  try {
    await promise;
    expect.unreachable("expected the call to throw");
  } catch (err) {
    expect(err).toBeInstanceOf(HttpException);
    const httpErr = err as HttpException;
    expect(httpErr.getStatus()).toBe(status);
    expect((httpErr.getResponse() as { code: string }).code).toBe(code);
  }
}

describe("TelemetryService ingestion (M6)", () => {
  it("stores a valid reading, updates state, and reports stats", async () => {
    const { service } = await setup();
    const result = await service.handleMessage(topic(T1, "dev-01"), message());
    expect(result).toEqual({ outcome: "stored", ticketCodes: [] });
    const state = await service.getDeviceState(T1, "dev-01");
    expect(state).toMatchObject({ seq: 1, status: "running", temperature: 60, counter: 100 });
    expect(state.measuredAt).toBe("2026-12-09T06:00:00.000Z");
    expect(state.receivedAt).not.toBe(state.measuredAt);
    expect(await service.listReadings(T1, "dev-01", 500)).toHaveLength(1);
    expect(await service.getStats(T1)).toEqual({
      tenantId: T1,
      devices: 1,
      readings: 1,
      duplicates: 0,
      quarantined: 0,
      openTickets: 0,
    });
  });

  it("deduplicates on (tenant, device, seq): counted, no state change, no alert eval", async () => {
    const { service } = await setup();
    await addRule(service);
    await service.handleMessage(topic(T1, "dev-01"), message({ seq: 5, temperature: 60 }));
    // Same seq redelivered with a breaching temperature: still a duplicate.
    const dup = await service.handleMessage(
      topic(T1, "dev-01"),
      message({ seq: 5, temperature: 99, counter: 999 }),
    );
    expect(dup.outcome).toBe("duplicate");
    expect(await service.listReadings(T1, "dev-01", 500)).toHaveLength(1);
    const state = await service.getDeviceState(T1, "dev-01");
    expect(state.temperature).toBe(60);
    expect(state.counter).toBe(100);
    expect(await service.listTickets(T1, undefined)).toHaveLength(0);
    expect((await service.getStats(T1)).duplicates).toBe(1);
  });

  it("late/backfilled readings fill history in measured order but never regress state", async () => {
    const { service } = await setup();
    await service.handleMessage(
      topic(T1, "dev-01"),
      message({ seq: 10, measuredAt: "2026-12-09T06:10:00.000Z", counter: 200, status: "running" }),
    );
    const late = await service.handleMessage(
      topic(T1, "dev-01"),
      message({
        seq: 7,
        measuredAt: "2026-12-09T06:00:00.000Z",
        counter: 150,
        status: "stopped",
        temperature: 40,
      }),
    );
    expect(late.outcome).toBe("stored");
    const state = await service.getDeviceState(T1, "dev-01");
    expect(state).toMatchObject({ seq: 10, counter: 200, status: "running" });
    const readings = await service.listReadings(T1, "dev-01", 500);
    expect(readings.map((r) => r.seq)).toEqual([7, 10]);
    // Backfill keeps both clocks: measured in the past, received now.
    expect(readings[0]?.measuredAt).toBe("2026-12-09T06:00:00.000Z");
    expect(Date.parse(readings[0]?.receivedAt ?? "")).toBeGreaterThan(
      Date.parse("2026-12-09T06:00:00.000Z"),
    );
    // Seq wins over measuredAt: a higher seq with an older clock is newer state.
    await service.handleMessage(
      topic(T1, "dev-01"),
      message({ seq: 11, measuredAt: "2026-12-09T06:05:00.000Z", counter: 210 }),
    );
    expect((await service.getDeviceState(T1, "dev-01")).seq).toBe(11);
  });

  it("quarantines every invalid class with its reason and stores no readings", async () => {
    const { service, tables } = await setup();
    await service.registerDevice(T2, { deviceId: "dev-02", machineCode: "MC-02" }, ACTOR);
    const cases: [string, string, string][] = [
      // [topic, payload, expected reason]
      ["factorymesh/devices/dev-01/telemetry", message(), "invalid_topic"],
      [`factorymesh/${T1}/devices/dev-01/status`, message(), "invalid_topic"],
      ["other/topic", message(), "invalid_topic"],
      [topic(T1, "dev-01"), "not json{", "malformed_payload"],
      [topic(T1, "dev-01"), message({ seq: -1 }), "malformed_payload"],
      [topic(T1, "dev-01"), message({ deviceId: "dev-99" }), "malformed_payload"],
      [topic(T1, "dev-01"), message({ tenantId: T2 }), "tenant_mismatch"],
      // dev-02 is registered under T2 only, published under T1:
      [
        topic(T1, "dev-02"),
        message({ deviceId: "dev-02", machineCode: "MC-02" }),
        "tenant_mismatch",
      ],
      [topic(T1, "dev-unknown"), message({ deviceId: "dev-unknown" }), "unknown_device"],
      [topic(T1, "dev-01"), message({ machineCode: "MC-WRONG" }), "machine_mismatch"],
    ];
    for (const [t, payload, reason] of cases) {
      const result = await service.handleMessage(t, payload);
      expect(result).toEqual({ outcome: "quarantined", reason, ticketCodes: [] });
    }
    expect(tables["readings"]).toHaveLength(0);
    const stats = await service.getStats(T1);
    expect(stats.readings).toBe(0);
    // Claimed-tenant scoping: the two unparseable-tenant rows are not T1's.
    expect(stats.quarantined).toBe(8);
    const entries = await service.listQuarantine(T1, 500);
    expect(entries.map((e) => e.reason).sort()).toEqual(
      [
        "invalid_topic",
        "machine_mismatch",
        "malformed_payload",
        "malformed_payload",
        "malformed_payload",
        "tenant_mismatch",
        "tenant_mismatch",
        "unknown_device",
      ].sort(),
    );
    expect(entries[0]?.tenantId).toBe(T1);
  });

  it("truncates quarantined payload text to 4000 characters", async () => {
    const { service, tables } = await setup();
    await service.handleMessage(topic(T1, "dev-01"), "x".repeat(5000));
    expect(String(tables["quarantine"]?.[0]?.["payload"])).toHaveLength(4000);
  });
});

describe("TelemetryService thresholds & tickets (M6)", () => {
  it("a burst over threshold creates exactly one ticket with the breach window", async () => {
    const { service, tables } = await setup();
    await addRule(service);
    const temps: [number, string, number][] = [
      [1, "2026-12-09T06:00:00.000Z", 85],
      [2, "2026-12-09T06:01:00.000Z", 92],
      [3, "2026-12-09T06:02:00.000Z", 88],
    ];
    const results = [];
    for (const [seq, measuredAt, temperature] of temps) {
      results.push(
        await service.handleMessage(topic(T1, "dev-01"), message({ seq, measuredAt, temperature })),
      );
    }
    expect(results[0]?.ticketCodes).toEqual(["BT-000001"]);
    expect(results[1]?.ticketCodes).toEqual([]);
    expect(results[2]?.ticketCodes).toEqual([]);
    const tickets = await service.listTickets(T1, "open");
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({
      code: "BT-000001",
      deviceId: "dev-01",
      machineCode: "MC-01",
      ruleCode: "TEMP_HIGH",
      ruleVersion: 1,
      threshold: 80,
      status: "open",
      firstBreachAt: "2026-12-09T06:00:00.000Z",
      lastBreachAt: "2026-12-09T06:02:00.000Z",
      breachCount: 3,
      maxValue: 92,
    });
    expect((await service.getStats(T1)).openTickets).toBe(1);
    // Creation is audited + outboxed; breach updates are not.
    const audit = await service.listAudit(T1);
    expect(audit.map((a) => a.action)).toContain("telemetry.ticket_created");
    expect(audit.filter((a) => a.action === "telemetry.ticket_created")).toHaveLength(1);
    expect(tables["outbox"]?.map((o) => o["event_type"])).toContain("telemetry.ticket_created");
  });

  it("concurrent burst deliveries still create one ticket (serial ingestion)", async () => {
    const { service } = await setup();
    await addRule(service);
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        service.handleMessage(
          topic(T1, "dev-01"),
          message({
            seq: i + 1,
            measuredAt: `2026-12-09T06:${String(i).padStart(2, "0")}:00.000Z`,
            temperature: 90,
          }),
        ),
      ),
    );
    const tickets = await service.listTickets(T1, undefined);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]?.breachCount).toBe(10);
  });

  it("evaluates the rule version effective at the reading's measured time", async () => {
    const { service } = await setup();
    await addRule(service, 80, "2026-12-09T00:00:00.000Z");
    const v2 = await addRule(service, 100, "2026-12-09T12:00:00.000Z");
    expect(v2.version).toBe(2);
    // Measured before v2 takes effect: 90 > 80 (v1) breaches.
    const early = await service.handleMessage(
      topic(T1, "dev-01"),
      message({ seq: 1, measuredAt: "2026-12-09T06:00:00.000Z", temperature: 90 }),
    );
    expect(early.ticketCodes).toEqual(["BT-000001"]);
    // Measured after v2: 90 is not > 100, no breach recorded.
    await service.handleMessage(
      topic(T1, "dev-01"),
      message({ seq: 2, measuredAt: "2026-12-09T13:00:00.000Z", temperature: 90 }),
    );
    let tickets = await service.listTickets(T1, undefined);
    expect(tickets[0]?.breachCount).toBe(1);
    // 110 > 100 breaches v2 but folds into the open ticket, which keeps
    // the first breach's rule version/threshold.
    await service.handleMessage(
      topic(T1, "dev-01"),
      message({ seq: 3, measuredAt: "2026-12-09T14:00:00.000Z", temperature: 110 }),
    );
    tickets = await service.listTickets(T1, undefined);
    expect(tickets).toHaveLength(1);
    expect(tickets[0]).toMatchObject({
      breachCount: 2,
      ruleVersion: 1,
      threshold: 80,
      maxValue: 110,
    });
    // A reading measured before any version was effective never breaches.
    const { service: fresh } = await setup();
    await addRule(fresh, 80, "2026-12-09T00:00:00.000Z");
    const before = await fresh.handleMessage(
      topic(T1, "dev-01"),
      message({ seq: 1, measuredAt: "2026-12-08T23:00:00.000Z", temperature: 200 }),
    );
    expect(before.ticketCodes).toEqual([]);
    expect(await fresh.listTickets(T1, undefined)).toHaveLength(0);
  });

  it("resolve ends the incident; a new breach opens a new ticket; close is terminal", async () => {
    const { service } = await setup();
    await addRule(service);
    await service.handleMessage(topic(T1, "dev-01"), message({ seq: 1, temperature: 90 }));
    const resolved = await service.resolveTicket(T1, "BT-000001", { note: "thay cảm biến" }, ACTOR);
    expect(resolved).toMatchObject({
      status: "resolved",
      resolvedBy: ACTOR.userId,
      resolutionNote: "thay cảm biến",
    });
    // Idempotent: resolving again returns the same ticket, no new audit.
    const again = await service.resolveTicket(T1, resolved.id, { note: "khác" }, ACTOR);
    expect(again.resolutionNote).toBe("thay cảm biến");
    const auditAfterResolve = (await service.listAudit(T1)).filter(
      (a) => a.action === "telemetry.ticket_resolved",
    );
    expect(auditAfterResolve).toHaveLength(1);

    const reBreach = await service.handleMessage(
      topic(T1, "dev-01"),
      message({ seq: 2, measuredAt: "2026-12-09T07:00:00.000Z", temperature: 95 }),
    );
    expect(reBreach.ticketCodes).toEqual(["BT-000002"]);
    expect((await service.listTickets(T1, "open")).map((t) => t.code)).toEqual(["BT-000002"]);

    const closed = await service.closeTicket(T1, "BT-000002", {}, ACTOR);
    expect(closed.status).toBe("closed");
    expect((await service.closeTicket(T1, "BT-000002", {}, ACTOR)).status).toBe("closed");
    await expectHttpCode(service.resolveTicket(T1, "BT-000002", {}, ACTOR), 409, "TICKET_CLOSED");
    await expectHttpCode(service.resolveTicket(T1, "BT-999999", {}, ACTOR), 404, "NOT_FOUND");
  });

  it("ticket code allocation skips codes inserted out of band (seed)", async () => {
    const { service, tables } = await setup();
    await addRule(service);
    tables["tickets"]?.push({
      id: "00000000-0000-4000-8000-000000000900",
      tenant_id: T1,
      code: "BT-000001",
      device_id: "dev-seed",
      machine_code: "MC-01",
      rule_code: "TEMP_HIGH",
      rule_version: 1,
      metric: "temperature",
      operator: ">",
      threshold: 80,
      status: "resolved",
      first_breach_at: "2026-12-01T00:00:00.000Z",
      last_breach_at: "2026-12-01T00:00:00.000Z",
      breach_count: 1,
      max_value: 90,
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:00.000Z",
    });
    const result = await service.handleMessage(topic(T1, "dev-01"), message({ temperature: 90 }));
    expect(result.ticketCodes).toEqual(["BT-000002"]);
  });
});

describe("TelemetryService HTTP-facing methods (M6)", () => {
  it("registers devices once per tenant, lists ordered, 404 NO_STATE before readings", async () => {
    const { service } = await setup();
    await service.registerDevice(
      T1,
      { deviceId: "dev-00", machineCode: "MC-00", name: "Máy 0" },
      ACTOR,
    );
    expect((await service.listDevices(T1)).map((d) => d.deviceId)).toEqual(["dev-00", "dev-01"]);
    await expectHttpCode(
      service.registerDevice(T1, { deviceId: "dev-01", machineCode: "MC-01" }, ACTOR),
      409,
      "DEVICE_EXISTS",
    );
    // The same deviceId under another tenant is a separate registration.
    await service.registerDevice(T2, { deviceId: "dev-01", machineCode: "MC-01" }, ACTOR);
    await expectHttpCode(service.getDeviceState(T1, "dev-00"), 404, "NO_STATE");
    await expectHttpCode(
      service.registerDevice(T1, { deviceId: "", machineCode: "MC-01" }, ACTOR),
      400,
      "VALIDATION_FAILED",
    );
  });

  it("versions threshold rules per code and lists code/version ordered", async () => {
    const { service } = await setup();
    await addRule(service, 80);
    await addRule(service, 85);
    await addRule(service, 50, "2026-12-01T00:00:00.000Z", "TEMP_WARN");
    const rules = await service.listThresholdRules(T1);
    expect(rules.map((r) => `${r.code}@${r.version}:${r.threshold}`)).toEqual([
      "TEMP_HIGH@1:80",
      "TEMP_HIGH@2:85",
      "TEMP_WARN@1:50",
    ]);
    const audit = await service.listAudit(T1);
    expect(audit.filter((a) => a.action === "telemetry.rule_created")).toHaveLength(3);
    expect(audit.filter((a) => a.action === "telemetry.device_registered")).toHaveLength(1);
  });

  it("rejects an unknown ticket status filter", async () => {
    const { service } = await setup();
    await expectHttpCode(service.listTickets(T1, "pending"), 400, "VALIDATION_FAILED");
  });
});
