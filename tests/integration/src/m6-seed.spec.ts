// M6 AC-7 — seeded IoT/maintenance slice exists (GOAL-010).
//
// Read-only, presence-based assertions over the telemetry API: the
// seeded device sim-may-01, the seeded threshold rule TEMP-HIGH and
// the seeded maintenance ticket BT-000001 are visible after a fresh
// seed. No exact global counts are asserted, so the suite also
// tolerates running after the other M6 suites (which register their
// own devices/rules and never touch the seeded ones), though
// check-m6-integration.sh runs it first on the fresh stack.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer } from "./helpers.js";
import {
  deviceIdOf,
  getStats,
  listDevices,
  listThresholdRules,
  listTickets,
  type Auth,
} from "./m6-flow.js";

const TIMEOUT = 60_000;

describe("m6-seed", () => {
  let ownerAuth: Auth;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
  }, TIMEOUT);

  it(
    "seeded device sim-may-01 is registered",
    async () => {
      const devices = await listDevices(ownerAuth);
      const seeded = devices.find((d) => deviceIdOf(d) === "sim-may-01");
      expect(seeded, "seeded device sim-may-01 not found").toBeDefined();
    },
    TIMEOUT,
  );

  it(
    "seeded threshold rule TEMP-HIGH exists",
    async () => {
      const rules = await listThresholdRules(ownerAuth);
      const seeded = rules.find((r) => String(r.code) === "TEMP-HIGH");
      expect(seeded, "seeded threshold rule TEMP-HIGH not found").toBeDefined();
    },
    TIMEOUT,
  );

  it(
    "seeded maintenance ticket BT-000001 is visible",
    async () => {
      const tickets = await listTickets(ownerAuth);
      const seeded = tickets.find((t) => String(t.code) === "BT-000001");
      expect(seeded, "seeded ticket BT-000001 not found").toBeDefined();
      expect(deviceIdOf(seeded as Record<string, unknown>)).not.toBe("");
    },
    TIMEOUT,
  );

  it(
    "stats report the seeded slice (presence, not exact counts)",
    async () => {
      const stats = await getStats(ownerAuth);
      expect(stats.devices).toBeGreaterThanOrEqual(1);
      expect(stats.readings).toBeGreaterThanOrEqual(0);
      expect(stats.openTickets).toBeGreaterThanOrEqual(0);
    },
    TIMEOUT,
  );
});
