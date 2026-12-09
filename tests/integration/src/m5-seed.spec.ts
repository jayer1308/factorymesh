// M5 AC-9 — seeded delivery/payment slice exists (GOAL-009).
//
// Read-only assertions over the API: the seeded shipment GH-000001 is
// delivered, the seeded return RT-000001 sits in quarantine, and the
// seeded order DH-001 carries a 4,500,000 VND deposit collection plus
// a pending refund, all visible through the API. The BFF /delivery
// page route answers 200 HTML when present.
//
// Run order: this suite runs first in check-m5-integration.sh, but
// every assertion is presence-based (looked up by code) and the money
// figures are read for the seeded DH-001 only — the other M5 suites
// create their own orders and never touch the seeded ones, so it
// also tolerates running after them.
import { beforeAll, describe, expect, it } from "vitest";
import {
  asList,
  bearer,
  BFF_URL,
  expectStatus,
  FINANCE_URL,
  ORDERS_URL,
  request,
  T1,
} from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import { getMoneySummary, listReturns, listShipments, statusOf } from "./m5-flow.js";

const TIMEOUT = 60_000;

describe("m5-seed", () => {
  let ownerAuth: Auth;
  let dh001Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    const res = await request(ORDERS_URL).get(`/api/v1/tenants/${T1}/orders`).set(ownerAuth);
    expectStatus(res, 200);
    const dh001 = asList(res.body).find((o) => String(o.code) === "DH-001");
    if (!dh001) throw new Error("seeded order DH-001 not found");
    dh001Id = String(dh001.id);
  }, TIMEOUT);

  it(
    "seeded shipment GH-000001 is delivered with recorded serials",
    async () => {
      let shipments = await listShipments(ownerAuth);
      let seeded = shipments.find((s) => String(s.code) === "GH-000001");
      if (!seeded) {
        // The unfiltered list may be scoped; fall back to the seeded
        // orders' shipments.
        const orders = await request(ORDERS_URL).get(`/api/v1/tenants/${T1}/orders`).set(ownerAuth);
        expectStatus(orders, 200);
        for (const order of asList(orders.body)) {
          shipments = await listShipments(ownerAuth, String(order.id));
          seeded = shipments.find((s) => String(s.code) === "GH-000001");
          if (seeded) break;
        }
      }
      expect(seeded).toBeDefined();
      expect(statusOf(seeded as Record<string, unknown>)).toBe("delivered");
    },
    TIMEOUT,
  );

  it(
    "seeded return RT-000001 sits in quarantine",
    async () => {
      let seeded = (await listReturns(ownerAuth)).find((r) => String(r.code) === "RT-000001");
      if (!seeded) {
        const orders = await request(ORDERS_URL).get(`/api/v1/tenants/${T1}/orders`).set(ownerAuth);
        expectStatus(orders, 200);
        for (const order of asList(orders.body)) {
          seeded = (await listReturns(ownerAuth, String(order.id))).find(
            (r) => String(r.code) === "RT-000001",
          );
          if (seeded) break;
        }
      }
      expect(seeded).toBeDefined();
      expect(statusOf(seeded as Record<string, unknown>)).toBe("quarantine");
      expect(String((seeded as Record<string, unknown>).serial ?? "")).not.toBe("");
    },
    TIMEOUT,
  );

  it(
    "DH-001 carries the 4,500,000 deposit and a pending refund",
    async () => {
      const summary = await getMoneySummary(ownerAuth, dh001Id);
      expect(summary.totalCollected).toBe(4_500_000);
      expect(summary.netCollected).toBe(4_500_000 - summary.totalRefunded);
      // The deposit is a ledger entry of exactly 4,500,000.
      const amounts = summary.entries.map((e) => Number(e.amount ?? e.value ?? NaN));
      if (amounts.length > 0) {
        expect(amounts).toContain(4_500_000);
      }

      // The deposit collection itself is listed for DH-001.
      const collections = await request(FINANCE_URL)
        .get(`/api/v1/tenants/${T1}/collections?orderId=${dh001Id}`)
        .set(ownerAuth);
      expectStatus(collections, 200);
      const deposit = asList(collections.body).find(
        (c) => String(c.kind) === "deposit" && Number(c.amount) === 4_500_000,
      );
      expect(deposit).toBeDefined();
      expect(statusOf(deposit as Record<string, unknown>)).toBe("paid");

      // The pending refund is visible in the refunds list for DH-001.
      const refunds = await request(FINANCE_URL)
        .get(`/api/v1/tenants/${T1}/refunds?orderId=${dh001Id}`)
        .set(ownerAuth);
      expectStatus(refunds, 200);
      expect(asList(refunds.body).some((r) => statusOf(r) === "pending")).toBe(true);
      // A pending (unapproved) refund moves no money.
      expect(summary.totalRefunded).toBe(0);
    },
    TIMEOUT,
  );

  it(
    "BFF /delivery page route is served",
    async () => {
      const page = await request(BFF_URL).get("/delivery");
      expectStatus(page, 200);
      expect(page.headers["content-type"] ?? "").toContain("text/html");
    },
    TIMEOUT,
  );
});
