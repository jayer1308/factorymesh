// M2 CHK-2 — quote -> confirm -> reserve -> partial ship -> close (AC-2/AC-4/AC-6).
//
// Per-role end to end: sales creates + confirms the quote; company_admin
// confirms the order (starts the saga), ships and closes. Executive is
// read-only. Per-line quantities must reconcile across the order API and
// the inventory stock API, and a price/quantity change after confirm must
// keep the old revision retrievable with totals recomputed.
//
// Stock baselines are read fresh inside each test (never assumed): the
// suites share one seeded stack in check-m2-integration.sh, so absolute
// stock numbers would be order-dependent.
//
// ASSUMPTIONS (coordinator contract; reconcile at merge if W1/W2 differ):
// - No warehouse demo user exists in the realm, so ship/close/revise use
//   ownerT1 (company_admin), which the M2 contract allows to ship.
// - Cancelling an order moves the remaining unshipped quantity of every
//   line to qtyCancelled and releases its reservation (the AC-4 example:
//   "one partially shipped and one partially cancelled").
// - A ship on a draft order is refused with 409 ORDER_STATE_INVALID
//   (400 VALIDATION_FAILED is accepted as the same refusal).
import { beforeAll, describe, expect, it } from "vitest";
import {
  asList,
  asObject,
  bearer,
  expectForbidden,
  expectStatus,
  ORDERS_URL,
  pickField,
  request,
  T1,
  T2,
} from "./helpers.js";
import {
  confirmOrder,
  createOrderFromQuote,
  createQuote,
  expectOkStatus,
  getOrder,
  getStock,
  lineIdOf,
  lineQty,
  orderIdOf,
  orderLines,
  orderStatus,
  orderTotal,
  resolveT1Catalog,
  shipLine,
  waitForOrderStatus,
  waitForStock,
  type Auth,
} from "./m2-flow.js";

const TIMEOUT = 30_000;
const SAGA_TIMEOUT = 120_000;

describe("m2-sales", () => {
  let salesAuth: Auth;
  let ownerAuth: Auth;
  let execAuth: Auth;
  let ownerT2Auth: Auth;
  let fm01Id: string;
  let fm02Id: string;
  let kho01Id: string;
  let kh01Id: string;
  let kh02Id: string;

  beforeAll(async () => {
    salesAuth = await bearer("salesT1");
    ownerAuth = await bearer("ownerT1");
    execAuth = await bearer("execT1");
    ownerT2Auth = await bearer("ownerT2");
    ({ fm01Id, fm02Id, kho01Id, kh01Id, kh02Id } = await resolveT1Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "quote -> confirm -> reserve -> partial ship -> close works per role",
    async () => {
      const stockBefore = await getStock(T1, fm01Id, kho01Id, ownerAuth);
      const { quote, order } = await createOrderFromQuote(T1, salesAuth, kh01Id, [
        { itemId: fm01Id, qty: 10, unitPrice: 1500000 },
      ]);
      expect(orderStatus(order)).toBe("draft");
      const orderId = orderIdOf(order);
      expect(orderId).not.toBe("");
      expect(orderTotal(order)).toBe(10 * 1500000);

      // Executive can read the order but cannot confirm it.
      const execRead = await request(ORDERS_URL)
        .get(`/api/v1/tenants/${T1}/orders/${orderId}`)
        .set(execAuth);
      expectStatus(execRead, 200);
      const execConfirm = await request(ORDERS_URL)
        .post(`/api/v1/tenants/${T1}/orders/${orderId}/confirm`)
        .set(execAuth)
        .send({});
      expectForbidden(execConfirm);

      // Company admin confirms: the saga reserves the stock.
      await confirmOrder(T1, ownerAuth, orderId);
      const reserved = await waitForOrderStatus(T1, ownerAuth, orderId, ["reserved"], SAGA_TIMEOUT);
      expect(orderStatus(reserved)).toBe("reserved");
      const line = orderLines(reserved)[0];
      expect(lineQty(line, "ordered")).toBe(10);
      expect(lineQty(line, "reserved")).toBe(10);
      expect(lineQty(line, "shipped")).toBe(0);
      const stockReserved = await getStock(T1, fm01Id, kho01Id, ownerAuth);
      expect(stockReserved.reserved - stockBefore.reserved).toBe(10);
      expect(stockReserved.onHand).toBe(stockBefore.onHand);

      // Sales may not ship or close; company_admin ships part of the line.
      const salesShip = await shipLine(T1, salesAuth, orderId, lineIdOf(line), 4);
      expectForbidden(salesShip);
      const shipped = await shipLine(T1, ownerAuth, orderId, lineIdOf(line), 4);
      expectOkStatus(shipped, [200, 201]);
      const afterShip = await getOrder(T1, ownerAuth, orderId);
      expect(orderStatus(afterShip)).toBe("partially_shipped");
      const shippedLine = orderLines(afterShip)[0];
      expect(lineQty(shippedLine, "shipped")).toBe(4);
      expect(lineQty(shippedLine, "reserved")).toBe(6);
      expect(lineQty(shippedLine, "ordered")).toBe(10);
      const stockShipped = await getStock(T1, fm01Id, kho01Id, ownerAuth);
      expect(stockShipped.onHand).toBe(stockBefore.onHand - 4);
      expect(stockShipped.reserved - stockBefore.reserved).toBe(6);

      // Sales may not close; company_admin closes with the shipped qty recorded.
      const salesClose = await request(ORDERS_URL)
        .post(`/api/v1/tenants/${T1}/orders/${orderId}/close`)
        .set(salesAuth)
        .send({});
      expectForbidden(salesClose);
      const closed = await request(ORDERS_URL)
        .post(`/api/v1/tenants/${T1}/orders/${orderId}/close`)
        .set(ownerAuth)
        .send({});
      expectOkStatus(closed, [200, 201]);
      const finalOrder = await getOrder(T1, ownerAuth, orderId);
      expect(orderStatus(finalOrder)).toBe("closed");
      expect(lineQty(orderLines(finalOrder)[0], "shipped")).toBe(4);
      expect(pickField(quote, "status")).toBeDefined();
    },
    SAGA_TIMEOUT,
  );

  it(
    "per-line quantities reconcile: one line partially shipped, one cancelled",
    async () => {
      const stockBefore = await getStock(T1, fm01Id, kho01Id, ownerAuth);
      const stockFm02Before = await getStock(T1, fm02Id, kho01Id, ownerAuth);
      const { order } = await createOrderFromQuote(T1, salesAuth, kh02Id, [
        { itemId: fm01Id, qty: 6, unitPrice: 1500000 },
        { itemId: fm02Id, qty: 2, unitPrice: 500000 },
      ]);
      const orderId = orderIdOf(order);
      await confirmOrder(T1, ownerAuth, orderId);
      const reserved = await waitForOrderStatus(T1, ownerAuth, orderId, ["reserved"], SAGA_TIMEOUT);
      // Select lines by item, not position: per-line reconciliation is
      // about each item's quantities, whatever order lines render in.
      const reservedLine = (itemId: string) => {
        const line = orderLines(reserved).find((l) => l["itemId"] === itemId);
        if (!line) throw new Error(`reserved order has no line for item ${itemId}`);
        return line;
      };
      expect(lineQty(reservedLine(fm01Id), "reserved")).toBe(6);
      expect(lineQty(reservedLine(fm02Id), "reserved")).toBe(2);

      const line1Id = lineIdOf(reservedLine(fm01Id));
      const shipped = await shipLine(T1, ownerAuth, orderId, line1Id, 2);
      expectOkStatus(shipped, [200, 201]);

      const cancelled = await request(ORDERS_URL)
        .post(`/api/v1/tenants/${T1}/orders/${orderId}/cancel`)
        .set(ownerAuth)
        .send({});
      expectOkStatus(cancelled, [200, 201]);
      const finalOrder = await getOrder(T1, ownerAuth, orderId);
      expect(orderStatus(finalOrder)).toBe("cancelled");
      const finalLine = (itemId: string) => {
        const line = orderLines(finalOrder).find((l) => l["itemId"] === itemId);
        if (!line) throw new Error(`final order has no line for item ${itemId}`);
        return line;
      };
      const line1 = finalLine(fm01Id);
      const line2 = finalLine(fm02Id);
      // Line 1: ordered 6, shipped 2, remaining 4 cancelled.
      expect(lineQty(line1, "ordered")).toBe(6);
      expect(lineQty(line1, "shipped")).toBe(2);
      expect(lineQty(line1, "cancelled")).toBe(4);
      expect(lineQty(line1, "reserved")).toBe(0);
      // Line 2: ordered 2, shipped 0, all 2 cancelled.
      expect(lineQty(line2, "ordered")).toBe(2);
      expect(lineQty(line2, "shipped")).toBe(0);
      expect(lineQty(line2, "cancelled")).toBe(2);
      expect(lineQty(line2, "reserved")).toBe(0);
      // Stock reconciles: shipped units left on_hand, reservations released.
      // The release is async (orders.saga.compensate -> inventory), so
      // poll until the compensation lands instead of reading a stale
      // snapshot right after the cancel.
      const stockAfter = await waitForStock(T1, fm01Id, kho01Id, ownerAuth, {
        onHand: stockBefore.onHand - 2,
        reserved: stockBefore.reserved,
      });
      expect(stockAfter.onHand).toBe(stockBefore.onHand - 2);
      expect(stockAfter.reserved).toBe(stockBefore.reserved);
      const stockFm02After = await waitForStock(T1, fm02Id, kho01Id, ownerAuth, {
        onHand: stockFm02Before.onHand,
        reserved: stockFm02Before.reserved,
      });
      expect(stockFm02After.onHand).toBe(stockFm02Before.onHand);
      expect(stockFm02After.reserved).toBe(stockFm02Before.reserved);
    },
    SAGA_TIMEOUT,
  );

  it(
    "a price/quantity change after confirm keeps the old revision and recomputes totals",
    async () => {
      const { order } = await createOrderFromQuote(T1, salesAuth, kh01Id, [
        { itemId: fm01Id, qty: 10, unitPrice: 1500000 },
      ]);
      const orderId = orderIdOf(order);
      await confirmOrder(T1, ownerAuth, orderId);
      const reserved = await waitForOrderStatus(T1, ownerAuth, orderId, ["reserved"], SAGA_TIMEOUT);
      expect(orderTotal(reserved)).toBe(10 * 1500000);

      const line = orderLines(reserved)[0];
      // Sales may not revise; only company_admin may.
      const salesRevise = await request(ORDERS_URL)
        .patch(`/api/v1/tenants/${T1}/orders/${orderId}`)
        .set(salesAuth)
        .send({ lines: [{ lineId: lineIdOf(line), itemId: fm01Id, qty: 12, unitPrice: 1600000 }] });
      expectForbidden(salesRevise);
      const revised = await request(ORDERS_URL)
        .patch(`/api/v1/tenants/${T1}/orders/${orderId}`)
        .set(ownerAuth)
        .send({ lines: [{ lineId: lineIdOf(line), itemId: fm01Id, qty: 12, unitPrice: 1600000 }] });
      expectOkStatus(revised, [200, 201]);
      const revisedOrder = asObject(revised.body);
      expect(orderTotal(revisedOrder)).toBe(12 * 1600000);
      expect(lineQty(orderLines(revisedOrder)[0], "ordered")).toBe(12);
      expect(lineQty(orderLines(revisedOrder)[0], "reserved")).toBe(12);

      const revisions = await request(ORDERS_URL)
        .get(`/api/v1/tenants/${T1}/orders/${orderId}/revisions`)
        .set(ownerAuth);
      expectStatus(revisions, 200);
      const revList = asList(revisions.body);
      expect(revList.length).toBeGreaterThanOrEqual(2);
      const revNumbers = revList.map((r) => Number(pickField(r, "revision", "version", "rev")));
      const oldRev = Math.min(...revNumbers);
      const oldRevision = await request(ORDERS_URL)
        .get(`/api/v1/tenants/${T1}/orders/${orderId}/revisions/${oldRev}`)
        .set(ownerAuth);
      expectStatus(oldRevision, 200);
      const oldBody = asObject(oldRevision.body);
      expect(orderTotal(oldBody)).toBe(10 * 1500000);
      const oldLines = orderLines(
        (pickField(oldBody, "order") as Record<string, unknown> | undefined) ?? oldBody,
      );
      expect(lineQty(oldLines[0], "ordered")).toBe(10);
    },
    SAGA_TIMEOUT,
  );

  it(
    "executive cannot create a quote and a ship on a draft order is refused",
    async () => {
      const execQuote = await createQuote(T1, execAuth, kh01Id, [
        { itemId: fm01Id, qty: 1, unitPrice: 1500000 },
      ]).catch((err: Error) => err);
      expect(execQuote).toBeInstanceOf(Error);

      const { order } = await createOrderFromQuote(T1, salesAuth, kh01Id, [
        { itemId: fm01Id, qty: 2, unitPrice: 1500000 },
      ]);
      const orderId = orderIdOf(order);
      expect(orderStatus(order)).toBe("draft");
      const lineId = lineIdOf(orderLines(order)[0]);
      const ship = await shipLine(T1, ownerAuth, orderId, lineId, 1);
      expect([400, 409]).toContain(ship.status);
      expect(["ORDER_STATE_INVALID", "VALIDATION_FAILED"]).toContain(
        String(asObject(ship.body).code ?? ""),
      );
    },
    TIMEOUT,
  );

  it(
    "orders are tenant-scoped: another tenant's admin cannot read a T1 order",
    async () => {
      const { order } = await createOrderFromQuote(T1, salesAuth, kh01Id, [
        { itemId: fm01Id, qty: 1, unitPrice: 1500000 },
      ]);
      const orderId = orderIdOf(order);
      const cross = await request(ORDERS_URL)
        .get(`/api/v1/tenants/${T1}/orders/${orderId}`)
        .set(ownerT2Auth);
      expectForbidden(cross);
      const otherTenant = await request(ORDERS_URL)
        .get(`/api/v1/tenants/${T2}/orders/${orderId}`)
        .set(ownerT2Auth);
      expect([403, 404]).toContain(otherTenant.status);
    },
    TIMEOUT,
  );
});
