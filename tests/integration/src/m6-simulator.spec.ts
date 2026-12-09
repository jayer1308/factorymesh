// M6 AC-2 — MQTT simulator telemetry ingests exactly (GOAL-010).
//
// Registers 20 fresh devices under a unique prefix, runs the
// simulator CLI for 20 devices x 1 msg/s x 60 s with a duplicate
// injected every 10 messages (deterministic seed 42), then asserts
// against runtime stats baselines: stored readings delta == unique
// messages sent, duplicates delta == duplicatesInjected (counted,
// never stored twice), every device's current state is at seq 60,
// and each device's counter is monotonic over its 60 readings. The
// lag between the simulator finishing and ingestion catching up is
// logged as the test-scale processing latency (the 100-device x
// 30-minute acceptance profile stays M8).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bearer } from "./helpers.js";
import {
  byMeasuredAt,
  counterOf,
  getDeviceState,
  getReadings,
  getStats,
  pollStats,
  registerDeviceOk,
  runSimulator,
  seqOf,
  statusOf,
  temperatureOf,
  uniqueSuffix,
  type Auth,
  type SimulatorSummary,
  type TelemetryStats,
} from "./m6-flow.js";

const TIMEOUT = 240_000;
const DEVICES = 20;
const SECONDS = 60;

const pad2 = (i: number): string => String(i).padStart(2, "0");

describe("m6-simulator", () => {
  let ownerAuth: Auth;
  const suffix = uniqueSuffix();
  const prefix = `m6sim-${suffix}`;
  const machinePrefix = `M6SIM-${suffix.toUpperCase()}`;
  // The CLI numbers devices `${prefix}-${pad2(i)}`; register both the
  // 0-based (00..19) and 1-based (01..20) ranges so the suite does not
  // depend on which convention the simulator uses. Exactly DEVICES of
  // the registered devices must end up with readings.
  const candidateIds = Array.from({ length: DEVICES + 1 }, (_, i) => `${prefix}-${pad2(i)}`);
  const deviceIds: string[] = [];
  let baseline: TelemetryStats;
  let summary: SimulatorSummary;
  let ingestionLagMs = -1;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    for (let i = 0; i <= DEVICES; i++) {
      await registerDeviceOk(ownerAuth, candidateIds[i], `${machinePrefix}-${pad2(i)}`);
    }
    baseline = await getStats(ownerAuth);
    summary = await runSimulator({
      prefix,
      machinePrefix,
      devices: DEVICES,
      seconds: SECONDS,
      intervalMs: 1000,
      duplicateEvery: 10,
      seed: 42,
    });
    const finishedAt = Date.now();
    await pollStats(
      ownerAuth,
      baseline,
      (delta) => delta.readings >= summary.unique && delta.duplicates >= summary.duplicatesInjected,
      120_000,
    );
    ingestionLagMs = Date.now() - finishedAt;
    for (const deviceId of candidateIds) {
      if ((await getReadings(ownerAuth, deviceId, 100)).length > 0) {
        deviceIds.push(deviceId);
      }
    }
    console.log(
      `m6-simulator: sent=${summary.sent} unique=${summary.unique} ` +
        `duplicatesInjected=${summary.duplicatesInjected} ` +
        `ingestion lag after simulator exit=${ingestionLagMs}ms`,
    );
  }, TIMEOUT);

  afterAll(() => {
    // Devices/readings stay on the shared stack by design (unique
    // prefix); the gate script tears the whole stack down.
  });

  it(
    "simulator summary is internally consistent",
    () => {
      expect(summary.devices).toBe(DEVICES);
      expect(summary.seconds).toBe(SECONDS);
      expect(summary.unique).toBe(DEVICES * SECONDS);
      expect(summary.sent).toBe(summary.unique + summary.duplicatesInjected);
      expect(summary.duplicatesInjected).toBeGreaterThan(0);
    },
    TIMEOUT,
  );

  it(
    "stored readings and dedup count match the simulator exactly",
    async () => {
      const stats = await getStats(ownerAuth);
      expect(stats.readings - baseline.readings).toBe(summary.unique);
      expect(stats.duplicates - baseline.duplicates).toBe(summary.duplicatesInjected);
      expect(stats.quarantined - baseline.quarantined).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "exactly 20 registered devices received readings",
    () => {
      expect(deviceIds.length).toBe(DEVICES);
    },
    TIMEOUT,
  );

  it(
    "every device state is at the last seq with run/stop, temperature, counter",
    async () => {
      for (const deviceId of deviceIds) {
        const state = await getDeviceState(ownerAuth, deviceId);
        expect(seqOf(state), `state seq of ${deviceId}`).toBe(SECONDS);
        expect(["running", "stopped"]).toContain(statusOf(state));
        expect(Number.isFinite(temperatureOf(state))).toBe(true);
        expect(counterOf(state)).toBeGreaterThanOrEqual(0);
      }
    },
    TIMEOUT,
  );

  it(
    "each device stored exactly 60 readings with a monotonic counter",
    async () => {
      for (const deviceId of deviceIds) {
        const readings = byMeasuredAt(await getReadings(ownerAuth, deviceId, 100));
        expect(readings.length, `readings of ${deviceId}`).toBe(SECONDS);
        expect(readings.map(seqOf)).toEqual(Array.from({ length: SECONDS }, (_, i) => i + 1));
        const counters = readings.map(counterOf);
        for (let i = 1; i < counters.length; i++) {
          expect(counters[i], `counter of ${deviceId} at seq ${i + 1}`).toBeGreaterThanOrEqual(
            counters[i - 1],
          );
        }
        // Current state counter equals the last reading's counter.
        const state = await getDeviceState(ownerAuth, deviceId);
        expect(counterOf(state)).toBe(counters[counters.length - 1]);
      }
    },
    TIMEOUT,
  );
});
