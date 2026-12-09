// M6 AC-3 — device identity enforced (GOAL-010).
//
// Publishes five invalid messages, each carrying a unique marker so
// its quarantine row can be picked out of the shared stack:
// wrong-tenant payload (tenant_mismatch), unknown device
// (unknown_device), invalid topic (invalid_topic), malformed JSON
// (malformed_payload) and machine mismatch (machine_mismatch).
// Asserts every one lands in quarantine with the expected reason,
// none becomes a reading (stats readings delta 0), and the stats
// quarantined delta is exactly 5.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MqttClient } from "mqtt";
import { bearer, T1, T2 } from "./helpers.js";
import {
  connectMqtt,
  deviceIdOf,
  getQuarantine,
  getStats,
  pollQuarantine,
  publishRaw,
  readingPayload,
  registerDeviceOk,
  sleep,
  telemetryTopic,
  uniqueSuffix,
  type Auth,
  type TelemetryStats,
} from "./m6-flow.js";

const TIMEOUT = 120_000;

describe("m6-identity", () => {
  let ownerAuth: Auth;
  let client: MqttClient;
  const suffix = uniqueSuffix();
  const deviceId = `m6id-${suffix}-01`;
  const machineCode = `M6ID-${suffix.toUpperCase()}-01`;
  const unknownDeviceId = `m6id-${suffix}-unknown`;
  const bogusMarker = `m6id-${suffix}-bogus`;
  const malformedMarker = `m6id-${suffix}-malformed`;
  const wrongMachineCode = `M6ID-${suffix.toUpperCase()}-WRONG`;
  let baseline: TelemetryStats;

  /** Quarantine rows belonging to this run (unique markers). */
  function mine(rows: Record<string, unknown>[]): Record<string, unknown>[] {
    return rows.filter((row) => JSON.stringify(row).includes(suffix));
  }

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    await registerDeviceOk(ownerAuth, deviceId, machineCode);
    baseline = await getStats(ownerAuth);
    client = await connectMqtt();
    const now = new Date();
    const base = { machineCode, measuredAt: now, temperature: 60, counter: 10 };

    // 1. Wrong tenant in the payload (topic names tenant T1).
    await publishRaw(
      client,
      telemetryTopic(deviceId),
      JSON.stringify(readingPayload({ ...base, deviceId, seq: 1, tenantId: T2 })),
    );
    // 2. Unknown device (never registered).
    await publishRaw(
      client,
      telemetryTopic(unknownDeviceId),
      JSON.stringify(readingPayload({ ...base, deviceId: unknownDeviceId, seq: 1 })),
    );
    // 3. Invalid topic shape.
    await publishRaw(
      client,
      `factorymesh/${T1}/bogus/${bogusMarker}/telemetry`,
      JSON.stringify(readingPayload({ ...base, deviceId: bogusMarker, seq: 1 })),
    );
    // 4. Malformed JSON on the registered device's topic.
    await publishRaw(client, telemetryTopic(deviceId), `{not json ${malformedMarker}`);
    // 5. Machine code does not match the registration.
    await publishRaw(
      client,
      telemetryTopic(deviceId),
      JSON.stringify(readingPayload({ ...base, deviceId, seq: 2, machineCode: wrongMachineCode })),
    );

    await pollQuarantine(ownerAuth, (rows) => mine(rows).length >= 5, 60_000);
    // Settle, so an erroneous extra quarantine/reading would surface
    // before the exact-delta assertions.
    await sleep(2_000);
  }, TIMEOUT);

  afterAll(async () => {
    await client?.endAsync();
  });

  it(
    "all five invalid messages are quarantined with the expected reasons",
    async () => {
      const rows = mine(await getQuarantine(ownerAuth));
      expect(rows.length).toBe(5);
      const byReason = new Map(rows.map((row) => [String(row.reason), row]));
      expect([...byReason.keys()].sort()).toEqual(
        [
          "invalid_topic",
          "machine_mismatch",
          "malformed_payload",
          "tenant_mismatch",
          "unknown_device",
        ].sort(),
      );
      expect(deviceIdOf(byReason.get("tenant_mismatch") as Record<string, unknown>)).toBe(deviceId);
      expect(deviceIdOf(byReason.get("unknown_device") as Record<string, unknown>)).toBe(
        unknownDeviceId,
      );
      expect(String(byReason.get("invalid_topic")?.topic)).toContain("/bogus/");
      expect(JSON.stringify(byReason.get("malformed_payload"))).toContain(malformedMarker);
      expect(JSON.stringify(byReason.get("machine_mismatch"))).toContain(wrongMachineCode);
    },
    TIMEOUT,
  );

  it(
    "no invalid message became a reading; quarantined delta is exact",
    async () => {
      const stats = await getStats(ownerAuth);
      expect(stats.readings - baseline.readings).toBe(0);
      expect(stats.quarantined - baseline.quarantined).toBe(5);
      expect(stats.duplicates - baseline.duplicates).toBe(0);
    },
    TIMEOUT,
  );
});
