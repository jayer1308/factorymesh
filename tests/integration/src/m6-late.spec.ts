// M6 AC-4 — late messages never overwrite newer state (GOAL-010).
//
// Registers a fresh device, publishes seq 10 (temperature 70,
// counter 100, running), then replays seq 7 with an older measured
// time (temperature 60, counter 90, stopped). Current state must
// still reflect seq 10 exactly — state, counter and run/stop never
// regress — while history keeps both readings in measured order.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MqttClient } from "mqtt";
import { bearer } from "./helpers.js";
import {
  byMeasuredAt,
  connectMqtt,
  counterOf,
  getDeviceState,
  isMeasuredMonotonic,
  pollReadings,
  publishReading,
  registerDeviceOk,
  seqOf,
  sleep,
  statusOf,
  temperatureOf,
  uniqueSuffix,
  type Auth,
} from "./m6-flow.js";

const TIMEOUT = 120_000;

describe("m6-late", () => {
  let ownerAuth: Auth;
  let client: MqttClient;
  const suffix = uniqueSuffix();
  const deviceId = `m6late-${suffix}-01`;
  const machineCode = `M6LATE-${suffix.toUpperCase()}-01`;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    await registerDeviceOk(ownerAuth, deviceId, machineCode);
    client = await connectMqtt();
    const now = Date.now();

    await publishReading(client, {
      deviceId,
      machineCode,
      seq: 10,
      measuredAt: new Date(now),
      status: "running",
      temperature: 70,
      counter: 100,
    });
    await pollReadings(ownerAuth, deviceId, (readings) => readings.length >= 1, 60_000);

    // Late replay: older seq, older measured time, lower counter.
    await publishReading(client, {
      deviceId,
      machineCode,
      seq: 7,
      measuredAt: new Date(now - 3 * 60_000),
      status: "stopped",
      temperature: 60,
      counter: 90,
    });
    await pollReadings(ownerAuth, deviceId, (readings) => readings.length >= 2, 60_000);
    await sleep(1_000);
  }, TIMEOUT);

  afterAll(async () => {
    await client?.endAsync();
  });

  it(
    "current state still reflects seq 10 (no regression)",
    async () => {
      const state = await getDeviceState(ownerAuth, deviceId);
      expect(seqOf(state)).toBe(10);
      expect(temperatureOf(state)).toBe(70);
      expect(counterOf(state)).toBe(100);
      expect(statusOf(state)).toBe("running");
    },
    TIMEOUT,
  );

  it(
    "history keeps both readings in measured order",
    async () => {
      const readings = await pollReadings(ownerAuth, deviceId, (rows) => rows.length === 2, 30_000);
      expect(isMeasuredMonotonic(readings)).toBe(true);
      const ordered = byMeasuredAt(readings);
      expect(ordered.map(seqOf)).toEqual([7, 10]);
      expect(ordered.map(counterOf)).toEqual([90, 100]);
      expect(ordered.map(statusOf)).toEqual(["stopped", "running"]);
    },
    TIMEOUT,
  );
});
