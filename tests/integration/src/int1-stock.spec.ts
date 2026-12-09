// Intervention 1 CHK-4 — stock moves in base units (AC-4 + AC-5).
//
// Confirm + ship a 2-box sales line: base stock drops exactly 20 (never
// negative, reservation released by the shipment). Receive 2 boxes on
// a PO: QC-hold grows by exactly 20 base units, usable stock is
// unchanged until QC passes, then usable grows by exactly 20. The
// conversions are audited on both services.
//
// Stock baselines are read fresh (never assumed): the int1 suites share
// one seeded stack in check-int1-integration.sh. FM-01/KHO-01 is the
// fixture (seeded 120 on hand / 22 reserved); if usable stock ever
// dropped below the 20 needed here, the suite tops it up through the
// normal PO -> receive -> QC-pass flow first.
//
// DOCKER-GATED: needs the live compose stack (scripts/check-int1-
// stock.sh). NOT run on the home VM (no Docker). DO NOT claim it green
// locally.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, pickField, T1 } from "./helpers.js";
import {
  confirmOrder,
  getOrder,
  lineIdOf,
  lineQty,
  orderIdOf,
  orderLines,
  resolveT1Catalog,
  shipLine,
  waitForOrderStatus,
  type Auth,
} from "./m2-flow.js";
import {
  approvePr,
  createApprovedPo,
  createPo,
  createQcInspection,
  decideQcInspection,
  getPo,
  getStockLevel,
  inspectionIdOf,
  OWNER_T1_USER_ID,
  poIdOf,
  poLineQty,
  poLines,
  pollStockLevel,
  prIdOf,
  receiptIdOf,
  receiptLines,
  receiptLineIdOf,
  receivePo,
  resolveT1Purchasing,
  usableOf,
} from "./m3-flow.js";
import {
  BOX_FACTOR,
  BOX_UOM,
  conversionOf,
  countConversionAudits,
  createOrderDirect,
  createPrBox,
  receivePoBox,
  waitForConversionAudit,
} from "./int1-flow.js";

const TIMEOUT = 30_000;
const POLL_TIMEOUT = 180_000;

describe("int1-stock", () => {
  let ownerAuth: Auth;
  let fm01Id: string;
  let kho01Id: string;
  let kh01Id: string;
  let ncc01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ fm01Id, kho01Id, kh01Id } = await resolveT1Catalog(ownerAuth));
    ({ ncc01Id } = await resolveT1Purchasing(ownerAuth));
  }, TIMEOUT);

  /** Top usable FM-01 stock up to at least `needed` via PO+QC, if short. */
  async function ensureUsable(needed: number): Promise<void> {
    const stock = await getStockLevel(T1, fm01Id, kho01Id, ownerAuth);
    if (usableOf(stock) >= needed) return;
    const qty = needed - usableOf(stock) + 10;
    const { po } = await createApprovedPo(T1, ownerAuth, ncc01Id, [
      { itemId: fm01Id, qty, unitPrice: 1_400_000 },
    ]);
    const receipt = await receivePo(T1, ownerAuth, poIdOf(po), [
      { itemId: fm01Id, qty, warehouseId: kho01Id },
    ]);
    const inspection = await createQcInspection(T1, ownerAuth, receiptIdOf(receipt));
    await decideQcInspection(T1, ownerAuth, inspectionIdOf(inspection), [
      { receiptLineId: receiptLineIdOf(receiptLines(receipt)[0]), result: "pass" },
    ]);
    await pollStockLevel(
      T1,
      fm01Id,
      kho01Id,
      ownerAuth,
      (s) => usableOf(s) >= needed,
      POLL_TIMEOUT,
    );
  }

  it(
    "confirm + ship 2 boxes drops base stock by exactly 20, never negative",
    async () => {
      await ensureUsable(20);
      const before = await getStockLevel(T1, fm01Id, kho01Id, ownerAuth);
      const auditsBefore = await countConversionAudits("orders", T1, ownerAuth, {
        itemId: fm01Id,
        uomQty: 2,
        baseQty: 20,
      });

      const order = await createOrderDirect(T1, ownerAuth, kh01Id, [
        { itemId: fm01Id, qty: 2, unitPrice: 15_000_000, uom: BOX_UOM },
      ]);
      const orderId = orderIdOf(order);
      await confirmOrder(T1, ownerAuth, orderId);
      const reserved = await waitForOrderStatus(T1, ownerAuth, orderId, ["reserved"], POLL_TIMEOUT);
      const line = orderLines(reserved)[0];
      expect(lineQty(line, "ordered")).toBe(20);
      expect(lineQty(line, "reserved")).toBe(20);
      expect(conversionOf(line).uomQty).toBe(2);

      // Reservation holds 20 base units; on-hand has not moved yet.
      const held = await pollStockLevel(
        T1,
        fm01Id,
        kho01Id,
        ownerAuth,
        (s) => s.reserved === before.reserved + 20 && s.onHand === before.onHand,
        POLL_TIMEOUT,
      );
      expect(usableOf(held)).toBe(usableOf(before) - 20);
      expect(usableOf(held)).toBeGreaterThanOrEqual(0);

      // Ship the full base quantity (ship qty is base units).
      const shipped = await shipLine(T1, ownerAuth, orderId, lineIdOf(line), 20);
      if (![200, 201].includes(shipped.status)) {
        throw new Error(
          `ship 20 failed: HTTP ${shipped.status}: ${JSON.stringify(shipped.body)?.slice(0, 500)}`,
        );
      }
      const afterOrder = await getOrder(T1, ownerAuth, orderId);
      expect(lineQty(orderLines(afterOrder)[0], "shipped")).toBe(20);

      const after = await pollStockLevel(
        T1,
        fm01Id,
        kho01Id,
        ownerAuth,
        (s) => s.onHand === before.onHand - 20 && s.reserved === before.reserved,
        POLL_TIMEOUT,
      );
      expect(after.onHand).toBe(before.onHand - 20);
      expect(after.onHand).toBeGreaterThanOrEqual(0);
      expect(usableOf(after)).toBeGreaterThanOrEqual(0);

      const { details } = await waitForConversionAudit(
        "orders",
        T1,
        ownerAuth,
        { itemId: fm01Id, uomQty: 2, baseQty: 20 },
        60_000,
        auditsBefore,
      );
      expect(Number(pickField(details, "conversionFactor", "conversion_factor"))).toBe(BOX_FACTOR);
    },
    POLL_TIMEOUT,
  );

  it(
    "receive 2 boxes: QC-hold +20 base, QC pass makes usable +20",
    async () => {
      const before = await getStockLevel(T1, fm01Id, kho01Id, ownerAuth);
      const auditsBefore = await countConversionAudits("purchasing", T1, ownerAuth, {
        itemId: fm01Id,
        uomQty: 2,
        baseQty: 20,
      });

      const pr = await createPrBox(T1, ownerAuth, ncc01Id, OWNER_T1_USER_ID, [
        { itemId: fm01Id, qty: 2, unitPrice: 14_000_000, uom: BOX_UOM },
      ]);
      await approvePr(T1, ownerAuth, prIdOf(pr));
      const po = await createPo(T1, ownerAuth, prIdOf(pr));
      const poId = poIdOf(po);
      expect(poLineQty(poLines(po)[0], "ordered")).toBe(20);

      const receipt = await receivePoBox(T1, ownerAuth, poId, [
        { itemId: fm01Id, qty: 2, warehouseId: kho01Id, uom: BOX_UOM },
      ]);
      const receiptLine = receiptLines(receipt)[0];
      expect(Number(pickField(receiptLine, "qtyReceived", "qty_received"))).toBe(20);
      expect(conversionOf(receiptLine)).toEqual({
        uom: BOX_UOM,
        conversionFactor: BOX_FACTOR,
        uomQty: 2,
        baseQty: 20,
      });

      const afterReceive = await getPo(T1, ownerAuth, poId);
      expect(poLineQty(poLines(afterReceive)[0], "received")).toBe(20);

      // 20 base units sit in QC-hold; usable stock is unchanged.
      const held = await pollStockLevel(
        T1,
        fm01Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === before.qcHold + 20 && usableOf(s) === usableOf(before),
        POLL_TIMEOUT,
      );
      expect(held.qcHold).toBe(before.qcHold + 20);
      expect(usableOf(held)).toBe(usableOf(before));

      const inspection = await createQcInspection(T1, ownerAuth, receiptIdOf(receipt));
      await decideQcInspection(T1, ownerAuth, inspectionIdOf(inspection), [
        { receiptLineId: receiptLineIdOf(receiptLine), result: "pass" },
      ]);

      const released = await pollStockLevel(
        T1,
        fm01Id,
        kho01Id,
        ownerAuth,
        (s) => s.qcHold === before.qcHold && usableOf(s) === usableOf(before) + 20,
        POLL_TIMEOUT,
      );
      expect(usableOf(released)).toBe(usableOf(before) + 20);
      expect(released.qcHold).toBe(before.qcHold);

      const { details } = await waitForConversionAudit(
        "purchasing",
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
});
