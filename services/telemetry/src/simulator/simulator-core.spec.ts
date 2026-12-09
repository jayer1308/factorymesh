import { describe, expect, it } from "vitest";
import {
  buildPlan,
  DEFAULT_OPTIONS,
  mulberry32,
  parseArgs,
  type SimulatorOptions,
} from "./simulator-core";

const START = Date.parse("2026-12-09T00:00:00.000Z");

function options(overrides: Partial<SimulatorOptions> = {}): SimulatorOptions {
  return { ...DEFAULT_OPTIONS, devices: 3, seconds: 10, intervalMs: 1000, ...overrides };
}

describe("mulberry32", () => {
  it("is deterministic per seed and stays in [0, 1)", () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const seqA = Array.from({ length: 100 }, () => a());
    const seqB = Array.from({ length: 100 }, () => b());
    expect(seqA).toEqual(seqB);
    for (const value of seqA) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
    const c = mulberry32(43);
    expect(Array.from({ length: 5 }, () => c())).not.toEqual(seqA.slice(0, 5));
  });
});

describe("buildPlan", () => {
  it("same seed + start produces the identical plan; different seed differs", () => {
    const first = buildPlan(options(), START);
    const second = buildPlan(options(), START);
    expect(second).toEqual(first);
    const otherSeed = buildPlan(options({ seed: 7 }), START);
    expect(otherSeed.publishes.map((p) => p.payload.temperature)).not.toEqual(
      first.publishes.map((p) => p.payload.temperature),
    );
  });

  it("publishes devices x ticks unique messages with spec topics and payloads", () => {
    const plan = buildPlan(options({ tenant: "tenant-1" }), START);
    expect(plan.ticks).toBe(10);
    expect(plan.unique).toBe(30);
    expect(plan.duplicatesInjected).toBe(0);
    expect(plan.publishes).toHaveLength(30);
    expect(plan.publishes[0].topic).toBe("factorymesh/tenant-1/devices/sim-01/telemetry");
    expect(plan.publishes[0].payload).toMatchObject({
      deviceId: "sim-01",
      tenantId: "tenant-1",
      machineCode: "MAY-SIM-01",
      seq: 1,
      measuredAt: "2026-12-09T00:00:00.000Z",
    });
    // Tick-major order: sim-01..sim-03, then next tick with seq + 1 and
    // measuredAt exactly one interval later (no wall-clock jitter).
    expect(plan.publishes.slice(0, 3).map((p) => p.payload.deviceId)).toEqual([
      "sim-01",
      "sim-02",
      "sim-03",
    ]);
    expect(plan.publishes[3].payload.seq).toBe(2);
    expect(plan.publishes[3].payload.measuredAt).toBe("2026-12-09T00:00:01.000Z");
  });

  it("honours prefix, machine-prefix and start-seq", () => {
    const plan = buildPlan(
      options({ devices: 1, seconds: 2, prefix: "dev", machinePrefix: "MAY", startSeq: 100 }),
      START,
    );
    expect(plan.publishes.map((p) => p.payload.seq)).toEqual([100, 101]);
    expect(plan.publishes[0].payload.deviceId).toBe("dev-01");
    expect(plan.publishes[0].payload.machineCode).toBe("MAY-01");
  });

  it("counts injected duplicates exactly and resends immediately", () => {
    // 20 devices x 60 ticks = 1200 unique; every 10th resent -> 120 dups.
    const plan = buildPlan(options({ devices: 20, seconds: 60, duplicateEvery: 10 }), START);
    expect(plan.unique).toBe(1200);
    expect(plan.duplicatesInjected).toBe(120);
    expect(plan.publishes).toHaveLength(1320);
    const dups = plan.publishes.filter((p) => p.isDuplicate);
    expect(dups).toHaveLength(120);
    // Each duplicate is byte-identical to the publish right before it.
    plan.publishes.forEach((publish, index) => {
      if (publish.isDuplicate) {
        expect(publish.topic).toBe(plan.publishes[index - 1].topic);
        expect(publish.payload).toEqual(plan.publishes[index - 1].payload);
      }
    });
    // duplicate-every larger than the unique count injects nothing.
    expect(buildPlan(options({ duplicateEvery: 1000 }), START).duplicatesInjected).toBe(0);
    // duplicate-every 1 doubles every message.
    const doubled = buildPlan(options({ duplicateEvery: 1 }), START);
    expect(doubled.duplicatesInjected).toBe(doubled.unique);
  });

  it("counter is monotonic per device and increments only while running", () => {
    const plan = buildPlan(options({ devices: 5, seconds: 60 }), START);
    const byDevice = new Map<string, typeof plan.publishes>();
    for (const publish of plan.publishes) {
      const list = byDevice.get(publish.payload.deviceId) ?? [];
      list.push(publish);
      byDevice.set(publish.payload.deviceId, list);
    }
    expect(byDevice.size).toBe(5);
    for (const list of byDevice.values()) {
      let previousCounter = 0;
      let runningTicks = 0;
      for (const { payload } of list) {
        expect(payload.counter).toBeGreaterThanOrEqual(previousCounter);
        if (payload.status === "running") {
          runningTicks += 1;
          expect(payload.counter).toBe(previousCounter + 1);
        } else {
          expect(payload.counter).toBe(previousCounter);
        }
        previousCounter = payload.counter;
      }
      // Both states occur and the final counter equals running ticks.
      expect(runningTicks).toBeGreaterThan(0);
      expect(runningTicks).toBeLessThan(list.length);
      expect(previousCounter).toBe(runningTicks);
    }
  });

  it("temperature stays within base +/- amplitude", () => {
    const plan = buildPlan(
      options({ devices: 4, seconds: 60, tempBase: 65, tempAmplitude: 10 }),
      START,
    );
    for (const { payload } of plan.publishes) {
      expect(payload.temperature).toBeGreaterThanOrEqual(55);
      expect(payload.temperature).toBeLessThanOrEqual(75);
    }
  });
});

describe("parseArgs", () => {
  it("defaults match the spec", () => {
    expect(parseArgs([])).toEqual({
      broker: "mqtt://localhost:1883",
      tenant: "demo",
      devices: 20,
      prefix: "sim",
      machinePrefix: "MAY-SIM",
      seconds: 60,
      intervalMs: 1000,
      duplicateEvery: 0,
      seed: 42,
      tempBase: 65,
      tempAmplitude: 10,
      startSeq: 1,
    });
  });

  it("parses --flag value and --flag=value forms", () => {
    const parsed = parseArgs([
      "--broker",
      "mqtt://broker:1883",
      "--tenant=tenant-9",
      "--devices",
      "5",
      "--duplicate-every=10",
      "--temp-base",
      "80.5",
    ]);
    expect(parsed.broker).toBe("mqtt://broker:1883");
    expect(parsed.tenant).toBe("tenant-9");
    expect(parsed.devices).toBe(5);
    expect(parsed.duplicateEvery).toBe(10);
    expect(parsed.tempBase).toBe(80.5);
  });

  it("tolerates the literal -- separator pnpm forwards", () => {
    expect(parseArgs(["--", "--devices", "5"]).devices).toBe(5);
  });

  it("rejects unknown flags, missing values and invalid numbers", () => {
    expect(() => parseArgs(["--nope", "1"])).toThrow(/unknown argument/);
    expect(() => parseArgs(["--devices"])).toThrow(/requires a value/);
    expect(() => parseArgs(["--devices", "abc"])).toThrow(/must be a number/);
    expect(() => parseArgs(["--devices", "0"])).toThrow(/positive integer/);
    expect(() => parseArgs(["--duplicate-every", "-1"])).toThrow(/non-negative/);
    expect(() => parseArgs(["--tenant", "a/b"])).toThrow(/--tenant/);
  });
});
