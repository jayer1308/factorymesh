// M8 shared flow helpers for the golden-scenario suite (GOAL-013).
//
// The suite assumes the core compose stack is already up and the demo
// seed has run (scripts/check-m8-golden.sh brings the stack up and
// seeds it first). It never boots compose itself.
//
// WHY TWO ORDER LEGS (product semantics, verified in the tree):
// - The confirm saga reserves ALL-OR-NOTHING per order
//   (inventory reserveForOrder rolls back on any shortfall and the
//   order lands in shortage with qty_reserved = 0 and no
//   reservation_id), and a shortage order can never be re-confirmed
//   (confirm is draft-only) or shipped (shipment create requires
//   status reserved|partially_shipped plus a reservation to consume).
//   A single 500-unit order confirmed against 120 on hand would
//   therefore be stuck forever and could never ship the first 320.
// - So the golden 500 units run as two order legs for one unique
//   customer — leg 1 = 320 (120 on hand + 200 produced), leg 2 = 180
//   (final production) — matching the oracle's "100 from the first
//   order, 80 from the later one". Each leg is confirmed only once
//   its stock exists; the saga then reserves it in full and settles
//   the money remainder (deposit-first: the ledger entry is
//   min(amount, total - grossCollected), M5 coordinator fix).
// - Production demand (380 = 500 - 120) is oracle-derived and the two
//   work orders are created manually at 200 + 180: the planning
//   endpoint nets qtyReserved only, so it cannot express the
//   120-on-hand netting for draft legs. The 120 on-hand units are
//   reserved as part of leg 1's 320, not as a separate reservation.
// - The 120 on-hand finished units are legacy (serial-less) stock, so
//   leg 1 ships as two shipments: 120 without serials + 200 with the
//   exact produced serials (a shipment line's serial count must
//   equal its qty when serials are supplied, M5).
//
// ORACLE: the spec computes every expectation from the fixture
// parameters (docs/fixture-oracle.md) and records which serials
// consumed which sensor lot from the allocation sequence it drives
// (verified against each produce response's consumedLots). The
// expected recall set is that recorded batch-1 set — never read back
// from recall/traceability output.
//
// ISOLATION: unique finished/sensor items, customer, supplier,
// machines and idempotency keys per run (random suffix), runtime
// baselines for stock/quarantine, so the suite shares the CI stack
// with every other suite in any order.
import { randomUUID } from "node:crypto";
import {
  asObject,
  expectStatus,
  ORDERS_URL,
  pickField,
  pollUntil,
  request,
  T1,
  uniqueCode,
} from "./helpers.js";
import type { Auth } from "./m2-flow.js";
import {
  createQcInspection,
  decideQcInspection,
  dispositionQcInspection,
  poIdOf,
  receiptIdOf,
  receiptLines,
  receiptLineIdOf,
  receivePo,
} from "./m3-flow.js";
import {
  allocate,
  allocationForLot,
  createMachine,
  createWorkOrder,
  getStockLevel,
  listLots,
  materialEvents,
  produce,
  woId,
  workOrderActionOk,
  type Lot,
  type ProducedSerial,
} from "./m4-flow.js";

export type { Auth, Lot, ProducedSerial };
export { randomUUID, uniqueCode };

/** Create a unique customer/supplier partner; returns its id + code. */
export async function createPartner(
  auth: Auth,
  type: "customer" | "supplier",
  prefix: string,
): Promise<{ id: string; code: string }> {
  const code = uniqueCode(prefix);
  const res = await request(ORDERS_URL)
    .post(`/api/v1/tenants/${T1}/partners`)
    .set(auth)
    .send({ type, name: `M8 golden ${code}`, code });
  expectStatus(res, 201);
  return { id: String(asObject(res.body).id), code };
}

/** Numeric field of a lot's raw row (qtyOnHand / qtyQcHold / ...). */
export function lotQty(lot: Lot, field: string): number {
  const value = pickField(lot.raw, field);
  if (typeof value !== "number") {
    throw new Error(`lot ${lot.lotCode} has no numeric ${field}: ${JSON.stringify(lot.raw)}`);
  }
  return value;
}

/** Poll the lot list until a lot not in `before` appears; return it. */
export async function pollNewLot(
  auth: Auth,
  itemId: string,
  warehouseId: string,
  before: ReadonlySet<string>,
  predicate: (lot: Lot) => boolean,
  label: string,
  timeoutMs = 90_000,
): Promise<Lot> {
  let found: Lot | undefined;
  await pollUntil(
    label,
    async () => {
      found = (await listLots(auth, itemId, warehouseId)).find(
        (lot) => !before.has(lot.id) && predicate(lot),
      );
      return found !== undefined;
    },
    timeoutMs,
  );
  return found as Lot;
}

export async function lotIds(
  auth: Auth,
  itemId: string,
  warehouseId: string,
): Promise<Set<string>> {
  return new Set((await listLots(auth, itemId, warehouseId)).map((lot) => lot.id));
}

/**
 * Receive `qty` on a PO and QC-pass it; returns the new usable lot.
 * The pass lands asynchronously (QC -> Purchasing -> Inventory
 * qc-release), so the lot is polled for by diffing the lot list.
 */
export async function receiveAndPass(
  auth: Auth,
  poId: string,
  itemId: string,
  warehouseId: string,
  qty: number,
): Promise<Lot> {
  const before = await lotIds(auth, itemId, warehouseId);
  const receipt = await receivePo(T1, auth, poId, [{ itemId, qty, warehouseId }]);
  const inspection = await createQcInspection(T1, auth, receiptIdOf(receipt));
  await decideQcInspection(T1, auth, String(inspection.id ?? ""), [
    { receiptLineId: receiptLineIdOf(receiptLines(receipt)[0]), result: "pass" },
  ]);
  return pollNewLot(
    auth,
    itemId,
    warehouseId,
    before,
    (lot) => lotQty(lot, "qtyOnHand") === qty,
    `QC-passed lot of ${qty} x ${itemId} to become usable`,
  );
}

/**
 * Receive `qty` on a PO, QC-fail it and disposition it as returned to
 * the supplier; returns the failed lot (history row, qty back to 0).
 * Asserts the failed qty sits in QC-hold — never usable — before the
 * return disposition moves it out.
 */
export async function receiveFailAndReturn(
  auth: Auth,
  poId: string,
  itemId: string,
  warehouseId: string,
  qty: number,
  expectedQcHoldBefore: number,
): Promise<Lot> {
  const before = await lotIds(auth, itemId, warehouseId);
  const receipt = await receivePo(T1, auth, poId, [{ itemId, qty, warehouseId }]);
  const receiptLineId = receiptLineIdOf(receiptLines(receipt)[0]);
  const failedLot = await pollNewLot(
    auth,
    itemId,
    warehouseId,
    before,
    (lot) => lotQty(lot, "qtyQcHold") === qty,
    `QC-hold lot of ${qty} x ${itemId} to appear`,
  );
  const inspection = await createQcInspection(T1, auth, receiptIdOf(receipt));
  const inspectionId = String(inspection.id ?? "");
  await decideQcInspection(T1, auth, inspectionId, [
    { receiptLineId, result: "fail", reason: "M8 golden: cam bien loi, khong dat QC" },
  ]);
  // Failed units are quarantined in QC-hold, not usable stock.
  await pollUntil(
    `sensor QC-hold to reach ${expectedQcHoldBefore + qty}`,
    async () =>
      (await getStockLevel(T1, itemId, warehouseId, auth)).qcHold === expectedQcHoldBefore + qty,
    90_000,
  );
  await dispositionQcInspection(T1, auth, inspectionId, [
    {
      receiptLineId,
      disposition: "return",
      reason: "M8 golden: tra lai NCC lo cam bien loi",
    },
  ]);
  await pollUntil(
    `sensor QC-hold to return to ${expectedQcHoldBefore} after supplier return`,
    async () =>
      (await getStockLevel(T1, itemId, warehouseId, auth)).qcHold === expectedQcHoldBefore,
    90_000,
  );
  const returned = (await listLots(auth, itemId, warehouseId)).find(
    (lot) => lot.id === failedLot.id,
  );
  if (!returned) {
    throw new Error(`failed lot ${failedLot.lotCode} vanished instead of staying in history`);
  }
  return returned;
}

export { poIdOf };

/**
 * Oracle check at the source: the serials minted by one produce call
 * must partition exactly by the allocation sequence the spec drove —
 * `segments` lists (lot, count) in allocation order, and serial i
 * must have consumed exactly the lot of its segment.
 */
export function assertSerialLotPartition(
  serials: ProducedSerial[],
  segments: { lot: Lot; count: number }[],
  label: string,
): void {
  const expected: string[] = [];
  for (const segment of segments) {
    for (let i = 0; i < segment.count; i += 1) expected.push(segment.lot.id);
  }
  if (serials.length !== expected.length) {
    throw new Error(
      `${label}: produced ${serials.length} serials, oracle expects ${expected.length}`,
    );
  }
  serials.forEach((serial, index) => {
    const lots = serial.consumedLots.map((l) => l.lotId);
    if (lots.length !== 1 || lots[0] !== expected[index]) {
      throw new Error(
        `${label}: serial ${serial.serial} (position ${index}) consumed lots ` +
          `${JSON.stringify(lots)}, oracle segment expects ${expected[index]}`,
      );
    }
  });
}

/**
 * Create a work order, allocate + consume the given sensor lots in
 * order, and start it on a fresh machine. Returns the work order id
 * and machine; producing is left to the caller (the golden final leg
 * pauses mid-run on a machine failure).
 */
export async function startWorkOrderWithLots(
  auth: Auth,
  opts: {
    finishedId: string;
    componentId: string;
    warehouseId: string;
    qtyPlanned: number;
    lots: { lot: Lot; qty: number }[];
  },
): Promise<{ workOrderId: string; workOrderCode: string; machineId: string }> {
  const wo = await createWorkOrder(auth, {
    itemId: opts.finishedId,
    qtyPlanned: opts.qtyPlanned,
    warehouseId: opts.warehouseId,
  });
  const workOrderId = woId(wo);
  const allocated = await allocate(
    auth,
    workOrderId,
    opts.lots.map(({ lot, qty }) => ({ itemId: opts.componentId, lotId: lot.id, qty })),
  );
  await materialEvents(
    auth,
    workOrderId,
    opts.lots.map(({ lot, qty }) => ({
      allocationId: String(allocationForLot(allocated, lot.id).id),
      kind: "consume" as const,
      qty,
    })),
  );
  const machine = await createMachine(auth);
  await workOrderActionOk(auth, workOrderId, "start", { machineId: machine.id });
  return { workOrderId, workOrderCode: String(wo.code ?? ""), machineId: machine.id };
}

export { produce };
