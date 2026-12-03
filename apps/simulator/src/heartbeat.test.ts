import { describe, expect, it } from "vitest";
import { buildHeartbeat, HEARTBEAT_TOPIC } from "./heartbeat.js";

describe("heartbeat payload builder", () => {
  it("produces a valid envelope with incrementing seq", () => {
    const first = buildHeartbeat(1, 1, new Date("2026-12-03T12:00:00.000Z"));
    const second = buildHeartbeat(2, 2, new Date("2026-12-03T12:00:05.000Z"));
    expect(first.deviceId).toBe("sim-001");
    expect(first.tenantId).toBe("demo");
    expect(first.machineCode).toBe("MC-001");
    expect(first.status).toBe("running");
    expect(first.measuredAt).toBe("2026-12-03T12:00:00.000Z");
    expect(first.temperature).toBeGreaterThanOrEqual(20);
    expect(first.temperature).toBeLessThan(25);
    expect(second.seq).toBe(first.seq + 1);
    expect(second.counter).toBe(first.counter + 1);
    expect(second.measuredAt).not.toBe(first.measuredAt);
    expect(HEARTBEAT_TOPIC).toBe("factorymesh/devices/sim-001/status");
    // The payload must survive a JSON round-trip (it is published as JSON).
    expect(JSON.parse(JSON.stringify(first))).toEqual(first);
  });
});
