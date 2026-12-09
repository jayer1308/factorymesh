// Intervention 1 CHK-3 — old documents are unchanged (AC-3).
//
// Create old-style documents (no uom anywhere: a sales order and a
// PR -> PO) BEFORE any box document, snapshot their GET JSON
// (canonical stringify), then create box documents on both services,
// re-GET the old documents and assert byte-identical snapshots and no
// conversion fields on the old lines. The box feature must not rewrite,
// backfill or re-shape pre-existing documents.
//
// DOCKER-GATED: needs the live compose stack (scripts/check-int1-
// old-docs.sh). NOT run on the home VM (no Docker). DO NOT claim it
// green locally.
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, pickField, T1 } from "./helpers.js";
import {
  getOrder,
  lineQty,
  orderIdOf,
  orderLines,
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
  BOX_UOM,
  canonicalJson,
  createOrderDirect,
  createPrBox,
  getPr,
  hasNoConversion,
} from "./int1-flow.js";

const TIMEOUT = 30_000;

describe("int1-old-docs", () => {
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
    "old-style order + PO are byte-identical after box documents are created",
    async () => {
      // 1. Old-style documents first: no uom on any line.
      const oldOrder = await createOrderDirect(T1, ownerAuth, kh01Id, [
        { itemId: fm01Id, qty: 7, unitPrice: 1_500_000 },
      ]);
      const oldOrderId = orderIdOf(oldOrder);
      expect(oldOrderId).not.toBe("");
      expect(lineQty(orderLines(oldOrder)[0], "ordered")).toBe(7);
      expect(hasNoConversion(orderLines(oldOrder)[0])).toBe(true);

      const oldPr = await createPrBox(T1, ownerAuth, ncc01Id, OWNER_T1_USER_ID, [
        { itemId: fm01Id, qty: 9, unitPrice: 1_400_000 },
      ]);
      const oldPrId = prIdOf(oldPr);
      expect(oldPrId).not.toBe("");
      await approvePr(T1, ownerAuth, oldPrId);
      const oldPo = await createPo(T1, ownerAuth, oldPrId);
      const oldPoId = poIdOf(oldPo);
      expect(oldPoId).not.toBe("");
      expect(poLineQty(poLines(oldPo)[0], "ordered")).toBe(9);
      expect(hasNoConversion(poLines(oldPo)[0])).toBe(true);

      // 2. Snapshot the GET representations.
      const orderSnapshot = canonicalJson(await getOrder(T1, ownerAuth, oldOrderId));
      const prSnapshot = canonicalJson(await getPr(T1, ownerAuth, oldPrId));
      const poSnapshot = canonicalJson(await getPo(T1, ownerAuth, oldPoId));

      // 3. Box documents on both services.
      const boxOrder = await createOrderDirect(T1, ownerAuth, kh01Id, [
        { itemId: fm01Id, qty: 2, unitPrice: 15_000_000, uom: BOX_UOM },
      ]);
      expect(orderIdOf(boxOrder)).not.toBe("");
      expect(orderIdOf(boxOrder)).not.toBe(oldOrderId);
      const boxPr = await createPrBox(T1, ownerAuth, ncc01Id, OWNER_T1_USER_ID, [
        { itemId: fm01Id, qty: 2, unitPrice: 14_000_000, uom: BOX_UOM },
      ]);
      await approvePr(T1, ownerAuth, prIdOf(boxPr));
      const boxPo = await createPo(T1, ownerAuth, prIdOf(boxPr));
      expect(poIdOf(boxPo)).not.toBe(oldPoId);

      // 4. The old documents are untouched: identical GET JSON, and
      //    still no conversion fields on their lines.
      const orderAfter = await getOrder(T1, ownerAuth, oldOrderId);
      expect(canonicalJson(orderAfter)).toBe(orderSnapshot);
      expect(hasNoConversion(orderLines(orderAfter)[0])).toBe(true);
      expect(lineQty(orderLines(orderAfter)[0], "ordered")).toBe(7);

      const prAfter = await getPr(T1, ownerAuth, oldPrId);
      expect(canonicalJson(prAfter)).toBe(prSnapshot);
      const prLineAfter = (pickField(prAfter, "lines") as Record<string, unknown>[])[0];
      expect(hasNoConversion(prLineAfter)).toBe(true);
      expect(Number(pickField(prLineAfter, "qty"))).toBe(9);

      const poAfter = await getPo(T1, ownerAuth, oldPoId);
      expect(canonicalJson(poAfter)).toBe(poSnapshot);
      expect(hasNoConversion(poLines(poAfter)[0])).toBe(true);
      expect(poLineQty(poLines(poAfter)[0], "ordered")).toBe(9);
    },
    TIMEOUT,
  );
});
