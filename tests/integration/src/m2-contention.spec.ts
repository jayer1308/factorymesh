// M2 CHK-3 — reservation expiry and contention (AC-3).
//
// 100 concurrent reserve requests for 1 unit each against the seeded
// FM-02 contention fixture (10 units on hand in KHO-01, 0 reserved):
// at most `available` requests may succeed, stock must never go
// negative, and after the reservations expire the units must be
// available again.
//
// The suite reads the available baseline at runtime (never assumes 10):
// in check-m2-integration.sh the sales suite runs first and may reserve
// FM-02, so the baseline is whatever the seed left minus live use.
// Each request uses a fresh order/line id so no two requests share a
// reservation key. Reservation TTL is 10s (the contract minimum), and
// expiry is awaited by polling stock until the baseline is restored.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import {
  asObject,
  bearer,
  expectStatus,
  INVENTORY_URL,
  pollUntil,
  request,
  T1,
} from "./helpers.js";
import { getStock, resolveT1Catalog, type Auth } from "./m2-flow.js";

const TIMEOUT = 30_000;
const EXPIRY_TIMEOUT = 120_000;

describe("m2-contention", () => {
  let ownerAuth: Auth;
  let fm02Id: string;
  let kho01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm02Id, kho01Id } = await resolveT1Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "100 concurrent reserves on the available units yield at most that many successes, then expire",
    async () => {
      const baseline = await getStock(T1, fm02Id, kho01Id, ownerAuth);
      const available = baseline.onHand - baseline.reserved;
      expect(baseline.onHand).toBeGreaterThanOrEqual(0);
      expect(baseline.reserved).toBeGreaterThanOrEqual(0);
      expect(available).toBeGreaterThan(0);

      const results = await Promise.all(
        Array.from({ length: 100 }, () =>
          request(INVENTORY_URL)
            .post(`/api/v1/tenants/${T1}/reservations`)
            .set(ownerAuth)
            .send({
              orderId: randomUUID(),
              lineId: randomUUID(),
              itemId: fm02Id,
              warehouseId: kho01Id,
              qty: 1,
              expiresInSec: 10,
              correlationId: randomUUID(),
            }),
        ),
      );
      const successes = results.filter((r) => r.status === 201 || r.status === 200);
      const failures = results.filter((r) => r.status !== 201 && r.status !== 200);
      expect(successes.length).toBeLessThanOrEqual(available);
      expect(successes.length).toBe(available);
      // Every refusal is the contract's insufficient-stock refusal.
      for (const failure of failures) {
        expect(failure.status).toBe(409);
        expect(asObject(failure.body).code).toBe("INSUFFICIENT_STOCK");
      }
      expect(successes.length + failures.length).toBe(100);

      // Stock reconciles with the successes and never goes negative.
      const after = await getStock(T1, fm02Id, kho01Id, ownerAuth);
      expect(after.onHand).toBe(baseline.onHand);
      expect(after.reserved).toBe(baseline.reserved + successes.length);
      expect(after.onHand - after.reserved).toBeGreaterThanOrEqual(0);

      // One of the successful reservations is retrievable and active.
      const first = successes[0];
      expect(first).toBeDefined();
      const reservationId = String(
        (asObject(first.body).id ?? asObject(first.body).reservationId ?? ""),
      );
      expect(reservationId).not.toBe("");
      const fetched = await request(INVENTORY_URL)
        .get(`/api/v1/tenants/${T1}/reservations/${reservationId}`)
        .set(ownerAuth);
      expectStatus(fetched, 200);
      expect(String(asObject(fetched.body).status ?? "")).toBe("active");

      // After the 10s TTL (+ the sweeper interval) the units are free again.
      await pollUntil(
        "FM-02 stock available again after reservation expiry",
        async () => {
          const stock = await getStock(T1, fm02Id, kho01Id, ownerAuth);
          return stock.onHand - stock.reserved === available;
        },
        EXPIRY_TIMEOUT,
      );
      const expired = await request(INVENTORY_URL)
        .get(`/api/v1/tenants/${T1}/reservations/${reservationId}`)
        .set(ownerAuth);
      expectStatus(expired, 200);
      expect(String(asObject(expired.body).status ?? "")).toBe("expired");
      const finalStock = await getStock(T1, fm02Id, kho01Id, ownerAuth);
      expect(finalStock.onHand).toBe(baseline.onHand);
      expect(finalStock.reserved).toBe(baseline.reserved);
      expect(finalStock.onHand - finalStock.reserved).toBeGreaterThanOrEqual(0);
    },
    EXPIRY_TIMEOUT,
  );
});
