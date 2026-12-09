// M6 AC-6 — offline backfill and quarantine (GOAL-010).
//
// Registers a fresh device and publishes seq 20 live. The device
// then "reconnects" after 10 minutes offline and backfills seq
// 1..19 with measured times spread over the past 10 minutes
// (received now), with 2 invalid messages interleaved. Asserts:
// history holds all 20 readings in measured order, backfilled rows
// keep receivedAt >> measuredAt, current state is still seq 20
// (backfill never regresses it), and the quarantine delta is
// exactly the 2 invalid messages.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MqttClient } from "mqtt";
import { bearer, T1 } from "./helpers.js";
import {
  byMeasuredAt,
  connectMqtt,
  counterOf,
  getDeviceState,
  getStats,
  isMeasuredMonotonic,
  measuredAtOf,
  pollQuarantine,
  pollReadings,
  publishRaw,
  publishReading,
  receivedAtOf,
  registerDeviceOk,
  seqOf,
  sleep,
  statusOf,
  telemetryTopic,
  temperatureOf,
  uniqueSuffix,
  type Auth,
  type TelemetryStats,
} from "./m6-flow.js";

const TIMEOUT = 180_000;

describe("m6-backfill", () => {
  let ownerAuth: Auth;
  let client: MqttClient;
  const suffix = uniqueSuffix();
  const deviceId = `m6back-${suffix}-01`;
  const machineCode = `M6BACK-${suffix.toUpperCase()}-01`;
  const unknownDeviceId = `m6back-${suffix}-unknown`;
  const malformedMarker = `m6back-${suffix}-malformed`;
  let baseline: TelemetryStats;
  let liveMeasuredAt: number;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    await registerDeviceOk(ownerAuth, deviceId, machineCode);
    baseline = await getStats(ownerAuth);
    client = await connectMqtt();

    // Live reading first: seq 20, measured now.
    liveMeasuredAt = Date.now();
    await publishReading(client, {
      deviceId,
      machineCode,
      seq: 20,
      measuredAt: new Date(liveMeasuredAt),
      status: "running",
      temperature: 65,
      counter: 200,
    });
    await pollReadings(ownerAuth, deviceId, (rows) => rows.length >= 1, 60_000);

    // Backfill seq 1..19 measured over the past 10 minutes
    // (seq i at live-10min + i*30s, so seq 19 is 30 s before live),
    // with two invalid messages interleaved.
    const base = liveMeasuredAt - 10 * 60_000;
    for (let seq = 1; seq <= 19; seq++) {
      await publishReading(client, {
        deviceId,
        machineCode,
        seq,
        measuredAt: new Date(base + seq * 30_000),
        status: "running",
        temperature: 55 + seq / 10,
        counter: seq * 10,
      });
      if (seq === 6) {
        // Invalid 1: unknown device.
        await publishRaw(
          client,
          telemetryTopic(unknownDeviceId),
          JSON.stringify({
            deviceId: unknownDeviceId,
            tenantId: T1,
            machineCode,
            seq: 1,
            measuredAt: new Date().toISOString(),
            status: "running",
            temperature: 60,
            counter: 10,
          }),
        );
      }
      if (seq === 13) {
        // Invalid 2: malformed JSON on this device's topic.
        await publishRaw(client, telemetryTopic(deviceId), `{not json ${malformedMarker}`);
      }
    }

    await pollReadings(ownerAuth, deviceId, (rows) => rows.length >= 20, 60_000);
    await pollQuarantine(
      ownerAuth,
      (rows) => rows.filter((row) => JSON.stringify(row).includes(suffix)).length >= 2,
      60_000,
    );
    await sleep(2_000);
  }, TIMEOUT);

  afterAll(async () => {
    await client?.endAsync();
  });

  it(
    "history holds all 20 readings in measured order",
    async () => {
      const readings = await pollReadings(
        ownerAuth,
        deviceId,
        (rows) => rows.length === 20,
        30_000,
      );
      expect(isMeasuredMonotonic(readings)).toBe(true);
      const ordered = byMeasuredAt(readings);
      expect(ordered.map(seqOf)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
      expect(ordered.map(counterOf)).toEqual(Array.from({ length: 20 }, (_, i) => (i + 1) * 10));
    },
    TIMEOUT,
  );

  it(
    "backfilled rows keep receivedAt >> measuredAt",
    async () => {
      const readings = byMeasuredAt(
        await pollReadings(ownerAuth, deviceId, (rows) => rows.length === 20, 30_000),
      );
      for (const reading of readings.slice(0, 19)) {
        expect(receivedAtOf(reading) - measuredAtOf(reading)).toBeGreaterThan(10_000);
      }
      // Seq 1 was measured ~9.5 minutes before it was received.
      expect(receivedAtOf(readings[0]) - measuredAtOf(readings[0])).toBeGreaterThan(300_000);
      // The live seq 20 was received promptly after measurement.
      expect(receivedAtOf(readings[19]) - measuredAtOf(readings[19])).toBeLessThan(120_000);
    },
    TIMEOUT,
  );

  it(
    "current state is still seq 20; quarantine delta is exactly 2",
    async () => {
      const state = await getDeviceState(ownerAuth, deviceId);
      expect(seqOf(state)).toBe(20);
      expect(temperatureOf(state)).toBe(65);
      expect(counterOf(state)).toBe(200);
      expect(statusOf(state)).toBe("running");

      const stats = await getStats(ownerAuth);
      expect(stats.readings - baseline.readings).toBe(20);
      expect(stats.quarantined - baseline.quarantined).toBe(2);
    },
    TIMEOUT,
  );
});
