// M7 AC-2 — recall from a faulty lot finds exact serials + customers
// (GOAL-011).
//
// The fixture produces serials consuming sensor lot A, then serials
// consuming lot B (seed-determined counts/split, mulberry32(42)),
// ships A+B serials across two orders/customers with POD and leaves
// one A serial unshipped. The oracle is the set of serials recorded
// consuming lot A at produce time. Declaring lot A faulty must list
// exactly that set — grouped by order/customer/shipment, the
// unshipped serial in its own group — and no lot-B serial. A missing
// reason is 400 and the sales role cannot declare (403).
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus } from "./helpers.js";
import { resolveM4Catalog } from "./m4-flow.js";
import {
  buildRecallFixture,
  declareRecall,
  declareRecallOk,
  getPartnerId,
  getRecall,
  groupSerials,
  idOf,
  listRecalls,
  recallGroups,
  recallSerialCodes,
  recallSerialEntries,
  type Auth,
} from "./m7-flow.js";
import { T1 } from "./helpers.js";

const TIMEOUT = 240_000;

describe("m7-recall", () => {
  let ownerAuth: Auth;
  let salesAuth: Auth;
  let kho01Id: string;
  let kh01Id: string;
  let kh02Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    salesAuth = await bearer("salesT1");
    ({ kho01Id, kh01Id } = await resolveM4Catalog(ownerAuth));
    kh02Id = await getPartnerId(T1, "KH-02", ownerAuth);
  }, TIMEOUT);

  it(
    "declaring lot A faulty lists exactly the oracle serials grouped by order/customer/shipment",
    async () => {
      const fixture = await buildRecallFixture(ownerAuth, {
        warehouseId: kho01Id,
        customer1Id: kh01Id,
        customer2Id: kh02Id,
        seed: 42,
      });
      const oracle = [...fixture.serialsA].sort();

      // Reason is required.
      const noReason = await declareRecall(ownerAuth, { lotId: fixture.lotA.id });
      expectStatus(noReason, 400);

      // Sales cannot declare a recall (company_admin|production|quality).
      const salesDeclare = await declareRecall(salesAuth, {
        lotId: fixture.lotA.id,
        reason: "Thu hoi thu nghiem",
      });
      expectStatus(salesDeclare, 403);

      const recall = await declareRecallOk(ownerAuth, fixture.lotA.id);
      expect(String(recall.code)).toMatch(/^TH-\d{6}$/);
      expect(String(recall.lotId)).toBe(fixture.lotA.id);
      expect(String(recall.lotCode)).toBe(fixture.lotA.lotCode);
      expect(Number(recall.affectedCount)).toBe(oracle.length);

      // Exact oracle set, no lot-B serial, no duplicates.
      const listed = recallSerialCodes(recall);
      expect([...listed].sort()).toEqual(oracle);
      expect(new Set(listed).size).toBe(oracle.length);
      for (const serial of fixture.serialsB) {
        expect(listed).not.toContain(serial);
      }

      // Per-serial delivery snapshot.
      const bySerial = new Map(recallSerialEntries(recall).map((e) => [String(e.serial), e]));
      for (const [order, shipped] of [
        [fixture.order1, fixture.order1.shippedA],
        [fixture.order2, fixture.order2.shippedA],
      ] as const) {
        for (const serial of shipped) {
          const entry = bySerial.get(serial) as Record<string, unknown>;
          expect(String(entry.status)).toBe("affected");
          expect(String(entry.workOrderCode)).toBe(fixture.workOrderACode);
          expect(String(entry.orderId)).toBe(order.orderId);
          expect(String(entry.customerId)).toBe(order.customerId);
          expect(String(entry.shipmentId)).toBe(order.shipmentId);
          expect(String(entry.deliveredAt ?? "")).not.toBe("");
        }
      }
      for (const serial of fixture.unshippedA) {
        const entry = bySerial.get(serial) as Record<string, unknown>;
        expect(String(entry.status)).toBe("affected");
        expect(entry.orderId ?? null).toBeNull();
        expect(entry.shipmentId ?? null).toBeNull();
      }

      // Groups are exact: one per order (its shipped A serials, with
      // customer + shipment), one unshipped group, nothing else.
      const groups = recallGroups(recall);
      const flattened = groups.flatMap((group) => groupSerials(group));
      expect([...flattened].sort()).toEqual(oracle);
      for (const order of [fixture.order1, fixture.order2]) {
        const group = groups.find((g) => String(g.orderId ?? "") === order.orderId);
        expect(group, `group for order ${order.orderCode}`).toBeDefined();
        expect([...groupSerials(group as Record<string, unknown>)].sort()).toEqual(
          [...order.shippedA].sort(),
        );
        expect(String((group as Record<string, unknown>).customerId)).toBe(order.customerId);
        expect(String((group as Record<string, unknown>).shipmentId)).toBe(order.shipmentId);
      }
      const unshippedGroups = groups.filter((g) => !g.orderId);
      expect(unshippedGroups.flatMap((g) => groupSerials(g)).sort()).toEqual(
        [...fixture.unshippedA].sort(),
      );

      // The case is listed and re-readable with the same oracle set.
      const listedCases = await listRecalls(ownerAuth);
      expect(listedCases.map((r) => idOf(r))).toContain(idOf(recall));
      const fetched = await getRecall(ownerAuth, idOf(recall));
      expect([...recallSerialCodes(fetched)].sort()).toEqual(oracle);
    },
    TIMEOUT,
  );
});
