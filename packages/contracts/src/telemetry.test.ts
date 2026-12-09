import { describe, expect, it } from "vitest";
import {
  CreateThresholdRuleSchema,
  DeviceSchema,
  DeviceStateSchema,
  QuarantineEntrySchema,
  ReadingSchema,
  RegisterDeviceSchema,
  ResolveTicketSchema,
  TelemetryPayloadSchema,
  TelemetryStatsSchema,
  ThresholdRuleSchema,
  TicketSchema,
} from "./telemetry.js";

const T1 = "10000000-0000-4000-8000-000000000001";
const ID = "00000000-0000-4000-8000-000000000601";
const NOW = "2026-12-09T06:00:00.000Z";

const payload = {
  deviceId: "dev-01",
  tenantId: T1,
  machineCode: "MC-01",
  seq: 42,
  measuredAt: NOW,
  status: "running",
  temperature: 71.5,
  counter: 1234,
};

describe("telemetry contracts (M6)", () => {
  it("accepts a valid MQTT telemetry payload", () => {
    expect(TelemetryPayloadSchema.parse(payload)).toEqual(payload);
    expect(
      TelemetryPayloadSchema.parse({ ...payload, status: "stopped", seq: 0, counter: 0 }).status,
    ).toBe("stopped");
  });

  it("keeps a non-UUID claimed tenant parseable so ingestion can classify the mismatch", () => {
    expect(TelemetryPayloadSchema.parse({ ...payload, tenantId: "bogus" }).tenantId).toBe("bogus");
  });

  it("rejects malformed payloads: bad status, negative seq/counter, bad datetime, missing fields", () => {
    expect(() => TelemetryPayloadSchema.parse({ ...payload, status: "idle" })).toThrow();
    expect(() => TelemetryPayloadSchema.parse({ ...payload, seq: -1 })).toThrow();
    expect(() => TelemetryPayloadSchema.parse({ ...payload, seq: 1.5 })).toThrow();
    expect(() => TelemetryPayloadSchema.parse({ ...payload, counter: -1 })).toThrow();
    expect(() => TelemetryPayloadSchema.parse({ ...payload, measuredAt: "yesterday" })).toThrow();
    expect(() => TelemetryPayloadSchema.parse({ ...payload, temperature: "hot" })).toThrow();
    const missing: Record<string, unknown> = { ...payload };
    delete missing["machineCode"];
    expect(() => TelemetryPayloadSchema.parse(missing)).toThrow();
  });

  it("accepts register-device with and without a name", () => {
    expect(RegisterDeviceSchema.parse({ deviceId: "dev-01", machineCode: "MC-01" })).toEqual({
      deviceId: "dev-01",
      machineCode: "MC-01",
    });
    expect(
      RegisterDeviceSchema.parse({ deviceId: "dev-01", machineCode: "MC-01", name: "Máy 1" }).name,
    ).toBe("Máy 1");
    expect(() => RegisterDeviceSchema.parse({ deviceId: "", machineCode: "MC-01" })).toThrow();
  });

  it("accepts device, state and reading shapes", () => {
    const device = {
      tenantId: T1,
      deviceId: "dev-01",
      machineCode: "MC-01",
      name: null,
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(DeviceSchema.parse(device)).toEqual(device);
    const reading = {
      tenantId: T1,
      deviceId: "dev-01",
      machineCode: "MC-01",
      seq: 42,
      measuredAt: NOW,
      receivedAt: NOW,
      status: "running",
      temperature: 71.5,
      counter: 1234,
    };
    expect(ReadingSchema.parse(reading)).toEqual(reading);
    expect(DeviceStateSchema.parse(reading)).toEqual(reading);
    expect(() => ReadingSchema.parse({ ...reading, tenantId: "bogus" })).toThrow();
  });

  it("accepts stats and quarantine entries (claimed tenant may be non-UUID or null)", () => {
    const stats = {
      tenantId: T1,
      devices: 20,
      readings: 1200,
      duplicates: 60,
      quarantined: 4,
      openTickets: 1,
    };
    expect(TelemetryStatsSchema.parse(stats)).toEqual(stats);
    const entry = {
      id: ID,
      tenantId: "bogus-tenant",
      deviceId: "dev-01",
      topic: "factorymesh/bogus-tenant/devices/dev-01/telemetry",
      reason: "tenant_mismatch",
      payload: "{}",
      receivedAt: NOW,
    };
    expect(QuarantineEntrySchema.parse(entry)).toEqual(entry);
    expect(
      QuarantineEntrySchema.parse({ ...entry, tenantId: null, deviceId: null }).tenantId,
    ).toBeNull();
    expect(() => QuarantineEntrySchema.parse({ ...entry, reason: "whatever" })).toThrow();
  });

  it("accepts threshold rule create + versioned rule, rejects other metrics/operators", () => {
    const create = {
      code: "TEMP_HIGH",
      metric: "temperature",
      operator: ">",
      threshold: 80,
      effectiveFrom: NOW,
    };
    expect(CreateThresholdRuleSchema.parse(create)).toEqual(create);
    expect(() => CreateThresholdRuleSchema.parse({ ...create, metric: "vibration" })).toThrow();
    expect(() => CreateThresholdRuleSchema.parse({ ...create, operator: "<" })).toThrow();
    const rule = {
      id: ID,
      tenantId: T1,
      code: "TEMP_HIGH",
      name: null,
      metric: "temperature",
      operator: ">",
      threshold: 80,
      version: 2,
      effectiveFrom: NOW,
      createdAt: NOW,
    };
    expect(ThresholdRuleSchema.parse(rule)).toEqual(rule);
    expect(() => ThresholdRuleSchema.parse({ ...rule, version: 0 })).toThrow();
  });

  it("accepts an open ticket and a resolved ticket; resolve body note is optional", () => {
    const ticket = {
      id: ID,
      tenantId: T1,
      code: "BT-000001",
      deviceId: "dev-01",
      machineCode: "MC-01",
      ruleCode: "TEMP_HIGH",
      ruleVersion: 1,
      metric: "temperature",
      operator: ">",
      threshold: 80,
      status: "open",
      firstBreachAt: NOW,
      lastBreachAt: NOW,
      breachCount: 3,
      maxValue: 91.2,
      resolvedAt: null,
      resolvedBy: null,
      resolutionNote: null,
      closedAt: null,
      closedBy: null,
      closeNote: null,
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(TicketSchema.parse(ticket)).toEqual(ticket);
    expect(
      TicketSchema.parse({ ...ticket, status: "resolved", resolvedAt: NOW, resolvedBy: "user-1" })
        .status,
    ).toBe("resolved");
    expect(() => TicketSchema.parse({ ...ticket, status: "pending" })).toThrow();
    expect(ResolveTicketSchema.parse({})).toEqual({});
    expect(ResolveTicketSchema.parse({ note: "đã thay cảm biến" })).toEqual({
      note: "đã thay cảm biến",
    });
    expect(ResolveTicketSchema.parse({ note: undefined })).toEqual({});
  });
});
