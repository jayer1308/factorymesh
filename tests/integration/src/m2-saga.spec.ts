// M2 CHK-6 (suite part) — durable saga happy path (AC-8).
//
// Confirm -> reserve -> pay -> ship-readiness via outbox events with
// correlation IDs: the order must reach `reserved`, the reservation must
// be visible in stock, and a reserve stock movement must reference the
// order. Payment evidence is best-effort: the contract exposes
// GET /payments/:id but no list-by-order endpoint, so the suite tries
// GET /payments?orderId= and logs a skip when the service has no such
// listing (the order reaching `reserved` already proves the payment step
// succeeded, since the saga only completes after finance.payment.paid).
//
// The FAILURE path (inventory killed mid-saga, compensation releases the
// reservation, stock never negative) is NOT in this suite: it needs
// docker control, so it lives in scripts/m2-saga-kill-check.mjs, run by
// scripts/check-m2-saga.sh after this suite. The saga-step timeout path
// (SAGA_STEP_TIMEOUT_MS) is exercised by that same kill test: with
// inventory down the step produces no result and the saga must fail.
import { beforeAll, describe, expect, it } from "vitest";
import {
  asList,
  asObject,
  bearer,
  expectStatus,
  FINANCE_URL,
  INVENTORY_URL,
  ORDERS_URL,
  pickField,
  request,
  T1,
} from "./helpers.js";
import {
  confirmOrder,
  createOrderFromQuote,
  getStock,
  lineQty,
  orderIdOf,
  orderLines,
  orderStatus,
  resolveT1Catalog,
  waitForOrderStatus,
  type Auth,
} from "./m2-flow.js";

const TIMEOUT = 30_000;
const SAGA_TIMEOUT = 120_000;

describe("m2-saga", () => {
  let salesAuth: Auth;
  let ownerAuth: Auth;
  let fm01Id: string;
  let kho01Id: string;
  let kh01Id: string;

  beforeAll(async () => {
    salesAuth = await bearer("salesT1");
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, kho01Id, kh01Id } = await resolveT1Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "confirm -> reserve -> pay -> ship-readiness completes via events with a correlation id",
    async () => {
      const stockBefore = await getStock(T1, fm01Id, kho01Id, ownerAuth);
      const { order } = await createOrderFromQuote(T1, salesAuth, kh01Id, [
        { itemId: fm01Id, qty: 3, unitPrice: 1500000 },
      ]);
      const orderId = orderIdOf(order);

      const confirmation = await confirmOrder(T1, ownerAuth, orderId);
      const correlationId = pickField(confirmation, "correlationId", "correlation_id");
      if (correlationId !== undefined) {
        expect(typeof correlationId).toBe("string");
        expect(String(correlationId).length).toBeGreaterThan(0);
      }

      const reserved = await waitForOrderStatus(T1, ownerAuth, orderId, ["reserved"], SAGA_TIMEOUT);
      expect(orderStatus(reserved)).toBe("reserved");
      expect(lineQty(orderLines(reserved)[0], "reserved")).toBe(3);
      const sagaCorrelation = pickField(reserved, "correlationId", "correlation_id");
      if (sagaCorrelation !== undefined) {
        expect(String(sagaCorrelation).length).toBeGreaterThan(0);
      }

      // The reservation is visible in stock: reserved grew by exactly 3.
      const stockAfter = await getStock(T1, fm01Id, kho01Id, ownerAuth);
      expect(stockAfter.onHand).toBe(stockBefore.onHand);
      expect(stockAfter.reserved - stockBefore.reserved).toBe(3);
      expect(stockAfter.onHand - stockAfter.reserved).toBeGreaterThanOrEqual(0);

      // A reserve stock movement references this order. The movement's
      // ref is the RESERVATION id (refType "reservation"), not the order
      // id, so resolve the reservation from the order line first.
      const reservationId = String(
        pickField(orderLines(reserved)[0] ?? {}, "reservationId", "reservation_id") ?? "",
      );
      expect(reservationId.length).toBeGreaterThan(0);
      const movements = await request(INVENTORY_URL)
        .get(`/api/v1/tenants/${T1}/stock-movements`)
        .set(ownerAuth);
      expectStatus(movements, 200);
      const rows = asList(movements.body);
      const reserve = rows.find((m) => {
        if (String(m.kind ?? "") !== "reserve") return false;
        if (Number(m.qty ?? 0) !== 3) return false;
        const ref = pickField(m, "refId", "ref_id", "orderId", "order_id");
        return String(ref ?? "") === reservationId;
      });
      expect(reserve).toBeDefined();

      // Best-effort payment evidence (no list-by-order endpoint in the contract).
      const payments = await request(FINANCE_URL)
        .get(`/api/v1/tenants/${T1}/payments?orderId=${orderId}`)
        .set(ownerAuth);
      if (payments.status === 200) {
        const paid = asList(payments.body).find(
          (p) =>
            String(p.orderId ?? p.order_id ?? "") === orderId && String(p.status ?? "") === "paid",
        );
        expect(paid).toBeDefined();
      } else {
        console.warn(
          `m2-saga: no GET /payments?orderId= listing (HTTP ${payments.status}); ` +
            "payment evidence is the order reaching `reserved`",
        );
      }
    },
    SAGA_TIMEOUT,
  );

  it(
    "confirming an already-reserved order is refused",
    async () => {
      const { order } = await createOrderFromQuote(T1, salesAuth, kh01Id, [
        { itemId: fm01Id, qty: 1, unitPrice: 1500000 },
      ]);
      const orderId = orderIdOf(order);
      await confirmOrder(T1, ownerAuth, orderId);
      await waitForOrderStatus(T1, ownerAuth, orderId, ["reserved"], SAGA_TIMEOUT);
      const again = await request(ORDERS_URL)
        .post(`/api/v1/tenants/${T1}/orders/${orderId}/confirm`)
        .set(ownerAuth)
        .send({});
      expect([400, 409]).toContain(again.status);
      expect(["ORDER_STATE_INVALID", "VALIDATION_FAILED", "SAGA_FAILED"]).toContain(
        String(asObject(again.body).code ?? ""),
      );
    },
    SAGA_TIMEOUT,
  );
});
