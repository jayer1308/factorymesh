// M6 AC-5 — versioned alert thresholds; one incident, one ticket
// (GOAL-010).
//
// Registers a fresh device and a fresh threshold rule (unique code):
// v1 threshold 80 effective in the past. A burst of 5 readings at
// temperature 85..89 creates exactly one open ticket for this
// device+rule with breachCount 5 and ruleVersion 1. Rule v2
// (threshold 95, effective now) then takes over: a reading at 90 is
// below v2, so no new ticket and breachCount is unchanged —
// evaluation uses the version effective at measured time. A sales
// user cannot resolve the ticket (403); the owner resolves it, and
// a fresh breach at 99 opens a second ticket with ruleVersion 2.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MqttClient } from "mqtt";
import { bearer } from "./helpers.js";
import {
  breachCountOf,
  connectMqtt,
  createThresholdRuleOk,
  deviceIdOf,
  listTickets,
  pollReadings,
  pollTickets,
  publishReading,
  registerDeviceOk,
  ruleCodeOf,
  ruleVersionOf,
  sleep,
  statusOf,
  ticketAction,
  ticketActionOk,
  uniqueSuffix,
  type Auth,
} from "./m6-flow.js";

const TIMEOUT = 180_000;

describe("m6-alerts", () => {
  let ownerAuth: Auth;
  let salesAuth: Auth;
  let client: MqttClient;
  const suffix = uniqueSuffix();
  const deviceId = `m6alert-${suffix}-01`;
  const machineCode = `M6ALERT-${suffix.toUpperCase()}-01`;
  const ruleCode = `M6-TEMP-${suffix.toUpperCase()}`;
  let seq = 0;

  /** Tickets for this suite's device + rule only (shared stack). */
  function mine(tickets: Record<string, unknown>[]): Record<string, unknown>[] {
    return tickets.filter((t) => deviceIdOf(t) === deviceId && ruleCodeOf(t) === ruleCode);
  }

  async function publishTemp(temperature: number): Promise<void> {
    seq += 1;
    await publishReading(client, {
      deviceId,
      machineCode,
      seq,
      measuredAt: new Date(),
      status: "running",
      temperature,
      counter: seq * 10,
    });
  }

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    salesAuth = await bearer("salesT1");
    await registerDeviceOk(ownerAuth, deviceId, machineCode);
    client = await connectMqtt();
  }, TIMEOUT);

  afterAll(async () => {
    await client?.endAsync();
  });

  it(
    "burst over v1 threshold creates exactly one open ticket, breachCount 5",
    async () => {
      const rule = await createThresholdRuleOk(ownerAuth, {
        code: ruleCode,
        name: "Nhiet do cao (M6 test)",
        threshold: 80,
        effectiveFrom: new Date(Date.now() - 60 * 60_000),
      });
      expect(ruleVersionOf(rule)).toBe(1);

      for (const temperature of [85, 86, 87, 88, 89]) {
        await publishTemp(temperature);
      }
      const tickets = await pollTickets(
        ownerAuth,
        (rows) => {
          const own = mine(rows);
          return own.length >= 1 && breachCountOf(own[0]) >= 5;
        },
        "open",
        60_000,
      );
      await sleep(2_000);
      const own = mine(await listTickets(ownerAuth, "open"));
      expect(own.length).toBe(1);
      expect(statusOf(own[0])).toBe("open");
      expect(breachCountOf(own[0])).toBe(5);
      expect(ruleVersionOf(own[0])).toBe(1);
      expect(String(own[0].machineCode ?? "")).toBe(machineCode);
      expect(tickets.length).toBeGreaterThanOrEqual(1);
    },
    TIMEOUT,
  );

  it(
    "v2 threshold 95 effective now: reading at 90 opens nothing, count unchanged",
    async () => {
      const rule = await createThresholdRuleOk(ownerAuth, {
        code: ruleCode,
        name: "Nhiet do cao (M6 test)",
        threshold: 95,
        effectiveFrom: new Date(),
      });
      expect(ruleVersionOf(rule)).toBe(2);
      // Measured time must fall after v2's effectiveFrom.
      await sleep(1_100);
      await publishTemp(90);
      await pollReadings(ownerAuth, deviceId, (rows) => rows.length >= seq, 60_000);
      await sleep(2_000);

      const own = mine(await listTickets(ownerAuth));
      expect(own.length).toBe(1);
      expect(breachCountOf(own[0])).toBe(5);
      expect(statusOf(own[0])).toBe("open");
    },
    TIMEOUT,
  );

  it(
    "sales cannot resolve (403); owner resolves; new breach opens ticket #2 at v2",
    async () => {
      const [ticket] = mine(await listTickets(ownerAuth, "open"));
      const ticketId = String(ticket.id);

      const refused = await ticketAction(salesAuth, ticketId, "resolve", "sales thu dong");
      expect(refused.status).toBe(403);

      const resolved = await ticketActionOk(ownerAuth, ticketId, "resolve", "Da xu ly");
      expect(statusOf(resolved)).toBe("resolved");

      await publishTemp(99);
      await pollTickets(
        ownerAuth,
        (rows) => mine(rows).some((t) => statusOf(t) === "open" && ruleVersionOf(t) === 2),
        undefined,
        60_000,
      );
      await sleep(1_000);

      const own = mine(await listTickets(ownerAuth));
      expect(own.length).toBe(2);
      const open = own.filter((t) => statusOf(t) === "open");
      expect(open.length).toBe(1);
      expect(ruleVersionOf(open[0])).toBe(2);
      expect(breachCountOf(open[0])).toBe(1);
      expect(String(open[0].id)).not.toBe(ticketId);
    },
    TIMEOUT,
  );
});
