// Intervention 1 CHK-2 — box-of-10 line conversion (AC-2 + AC-5).
//
// A sales order line stated as 2 boxes records the explicit conversion
// (uom=box-of-10, conversionFactor=10, uomQty=2, baseQty=20) with
// qtyOrdered in BASE units (20) and the total priced per box; an
// unknown unit is refused 400 on both order and PR create; a PR box
// line carries its conversion onto the PO line; both services audit
// unit_conversion.recorded with the factor and both quantities.
//
// DOCKER-GATED: needs the live compose stack (scripts/check-int1-
// box-unit.sh). NOT run on the home VM (no Docker) — written against
// the fixed contracts (packages/contracts catalog/orders/purchasing).
// DO NOT claim it green locally.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, pickField, T1 } from "./helpers.js";
import {
  getOrder,
  lineQty,
  orderIdOf,
  orderLines,
  orderTotal,
  resolveT1Catalog,
  type Auth,
} from "./m2-flow.js";
import {
  approvePr,
  createPo,
  getPo,
  OWNER_T1_USER_ID,
  poIdOf,
  poLineQty,
  poLines,
  prIdOf,
  resolveT1Purchasing,
} from "./m3-flow.js";
import {
  BOX_FACTOR,
  BOX_UOM,
  conversionOf,
  countConversionAudits,
  createOrderDirect,
  createOrderRaw,
  createPrBox,
  createPrRaw,
  getPr,
  hasNoConversion,
  waitForConversionAudit,
} from "./int1-flow.js";

const TIMEOUT = 30_000;
const POLL_TIMEOUT = 120_000;

describe("int1-box-unit", () => {
  let ownerAuth: Auth;
  let fm01Id: string;
  let kh01Id: string;
  let ncc01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, kh01Id } = await resolveT1Catalog(ownerAuth));
    ({ ncc01Id } = await resolveT1Purchasing(ownerAuth));
  }, TIMEOUT);

  it(
    "sales order line of 2 boxes records the conversion; qtyOrdered is base 20",
    async () => {
      const auditsBefore = await countConversionAudits("orders", T1, ownerAuth, {
        itemId: fm01Id,
        uomQty: 2,
        baseQty: 20,
      });
      const order = await createOrderDirect(T1, ownerAuth, kh01Id, [
        { itemId: fm01Id, qty: 2, unitPrice: 15_000_000, uom: BOX_UOM },
      ]);
      const orderId = orderIdOf(order);
      expect(orderId).not.toBe("");
      // Total is priced per box: 2 boxes x 15,000,000, not 20 base units.
      expect(orderTotal(order)).toBe(2 * 15_000_000);

      const line = orderLines(order)[0];
      expect(lineQty(line, "ordered")).toBe(20);
      expect(conversionOf(line)).toEqual({
        uom: BOX_UOM,
        conversionFactor: BOX_FACTOR,
        uomQty: 2,
        baseQty: 20,
      });

      // The conversion survives a re-read (recorded, not recomputed).
      const fetched = await getOrder(T1, ownerAuth, orderId);
      const fetchedLine = orderLines(fetched)[0];
      expect(lineQty(fetchedLine, "ordered")).toBe(20);
      expect(conversionOf(fetchedLine)).toEqual({
        uom: BOX_UOM,
        conversionFactor: BOX_FACTOR,
        uomQty: 2,
        baseQty: 20,
      });

      // AC-5: the orders audit records factor + both quantities.
      const { details } = await waitForConversionAudit(
        "orders",
        T1,
        ownerAuth,
        { itemId: fm01Id, uomQty: 2, baseQty: 20 },
        60_000,
        auditsBefore,
      );
      expect(pickField(details, "uom")).toBe(BOX_UOM);
      expect(Number(pickField(details, "conversionFactor", "conversion_factor"))).toBe(BOX_FACTOR);
    },
    POLL_TIMEOUT,
  );

  it(
    "an unknown unit is refused 400 on order and PR create",
    async () => {
      const badOrder = await createOrderRaw(T1, ownerAuth, kh01Id, [
        { itemId: fm01Id, qty: 1, unitPrice: 1000, uom: "pallet" },
      ]);
      expect(badOrder.status).toBe(400);

      const badPr = await createPrRaw(T1, ownerAuth, ncc01Id, OWNER_T1_USER_ID, [
        { itemId: fm01Id, qty: 1, unitPrice: 1000, uom: "pallet" },
      ]);
      expect(badPr.status).toBe(400);
    },
    TIMEOUT,
  );

  it(
    "PR box line carries the conversion onto the PO line; purchasing audits it",
    async () => {
      const auditsBefore = await countConversionAudits("purchasing", T1, ownerAuth, {
        itemId: fm01Id,
        uomQty: 3,
        baseQty: 30,
      });
      const pr = await createPrBox(T1, ownerAuth, ncc01Id, OWNER_T1_USER_ID, [
        { itemId: fm01Id, qty: 3, unitPrice: 14_000_000, uom: BOX_UOM },
      ]);
      const prId = prIdOf(pr);
      expect(prId).not.toBe("");
      expect(Number(pr.totalAmount)).toBe(3 * 14_000_000);
      const prLine = (pickField(pr, "lines") as Record<string, unknown>[])[0];
      expect(Number(pickField(prLine, "qty"))).toBe(30);
      expect(conversionOf(prLine)).toEqual({
        uom: BOX_UOM,
        conversionFactor: BOX_FACTOR,
        uomQty: 3,
        baseQty: 30,
      });

      await approvePr(T1, ownerAuth, prId);
      const po = await createPo(T1, ownerAuth, prId);
      const poId = poIdOf(po);
      expect(poId).not.toBe("");
      expect(Number(po.totalAmount)).toBe(3 * 14_000_000);
      const poLine = poLines(po)[0];
      expect(poLineQty(poLine, "ordered")).toBe(30);
      expect(poLineQty(poLine, "received")).toBe(0);
      expect(conversionOf(poLine)).toEqual({
        uom: BOX_UOM,
        conversionFactor: BOX_FACTOR,
        uomQty: 3,
        baseQty: 30,
      });

      // Re-reads keep the recorded conversion on both documents.
      const fetchedPr = await getPr(T1, ownerAuth, prId);
      const fetchedPrLine = (pickField(fetchedPr, "lines") as Record<string, unknown>[])[0];
      expect(conversionOf(fetchedPrLine).uomQty).toBe(3);
      const fetchedPo = await getPo(T1, ownerAuth, poId);
      expect(conversionOf(poLines(fetchedPo)[0]).baseQty).toBe(30);

      const { details } = await waitForConversionAudit(
        "purchasing",
        T1,
        ownerAuth,
        { itemId: fm01Id, uomQty: 3, baseQty: 30 },
        60_000,
        auditsBefore,
      );
      expect(pickField(details, "uom")).toBe(BOX_UOM);
      expect(Number(pickField(details, "conversionFactor", "conversion_factor"))).toBe(BOX_FACTOR);
    },
    POLL_TIMEOUT,
  );

  it(
    "a base-unit line carries no conversion fields",
    async () => {
      const order = await createOrderDirect(T1, ownerAuth, kh01Id, [
        { itemId: fm01Id, qty: 4, unitPrice: 1_500_000 },
      ]);
      const line = orderLines(order)[0];
      expect(lineQty(line, "ordered")).toBe(4);
      expect(hasNoConversion(line)).toBe(true);
    },
    TIMEOUT,
  );
});
