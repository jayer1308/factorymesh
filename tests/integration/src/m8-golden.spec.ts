// M8 R-1 — full golden scenario end to end (GOAL-013).
//
// Oracle: docs/fixture-oracle.md, computed independently below from
// the fixture parameters — never hardcoded answers read back from the
// system, and the expected recall set is the batch-1 serial set
// recorded from the allocation/consumption sequence this spec drives
// (verified per produce call), never taken from recall output.
//
// 500 FM-01 @ 1,000,000 = 500M gross; 30% deposit 150M (webhook);
// 120 finished on hand; production demand 380; BOM 1 sensor/unit;
// 100 sensors on hand; purchase 280; batch 1 = 200 delivered
// (180 QC pass / 20 QC fail returned to supplier); produce 200
// (100 on-hand + 100 batch-1 sensors); ship 320; supplier delivers
// remaining 80 (batch 2) + 20 replacement lot (failed lot returned,
// stays in history, never mixed); produce final 180 (80 batch-1 +
// 80 batch-2 + 20 replacement) with a machine failure after 60 ->
// pause -> move machine -> finish 120, finished total still 380;
// ship all 500; collect the remaining 350M; duplicate deposit
// webhook leaves collected at 500M; recall of the batch-1 lot finds
// exactly 180 serials (100 first order leg / 80 later leg) plus the
// delivery documents; return + refund 10 -> net 490M, the 10 sit in
// quarantine, not sellable stock.
//
// Product-semantics shape (see m8-flow.ts header): the confirm saga
// reserves all-or-nothing and a shortage order can never ship, so
// the 500 units run as two order legs (320 + 180) for one unique
// customer, each confirmed once its stock exists; the saga settles
// each leg's remainder after the deposit (150M deposit + 170M saga
// leg 1 + 180M saga leg 2 = 500M; remaining after deposit = 350M).
// The 120 on-hand units are legacy serial-less stock, shipped as a
// 120-unit no-serial shipment beside the 200 exact-serial shipment.
//
// Isolation: unique finished/sensor items, customer, supplier and
// machines per run; stock/money assertions are exact for those
// unique fixtures (runtime baselines read first).
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, expectStatus, pollUntil, T1 } from "./helpers.js";
import {
  confirmOrder,
  createOrderFromQuote,
  getOrder,
  lineIdOf,
  lineQty,
  orderIdOf,
  orderLines,
  orderStatus,
  orderTotal,
  waitForOrderStatus,
  type Auth,
} from "./m2-flow.js";
import { createApprovedPo, getPo, poIdOf, poLineQty, poLines } from "./m3-flow.js";
import {
  createBom,
  createComponentLot,
  createItem,
  createMachine,
  getStockLevel,
  listLots,
  machineAction,
  resolveM4Catalog,
  getWorkOrder,
  waitForOnHand,
  woQty,
  woStatus,
  workOrderActionOk,
} from "./m4-flow.js";
import {
  createCollectionOk,
  createShipmentOk,
  getMoneySummary,
  idOf,
  pollMoneySummary,
  postWebhook,
  proofOfDelivery,
  shipmentSerials,
  statusOf,
  type WebhookBody,
} from "./m5-flow.js";
import {
  createRecallRefundOk,
  createRecallReturnOk,
  declareRecallOk,
  groupSerials,
  pollQuarantineQty,
  recallGroups,
  recallSerialCodes,
  recallSerialEntries,
  refundAction,
} from "./m7-flow.js";
import {
  assertSerialLotPartition,
  createPartner,
  lotQty,
  produce,
  receiveAndPass,
  receiveFailAndReturn,
  startWorkOrderWithLots,
} from "./m8-flow.js";

const TIMEOUT = 600_000;

// Fixture parameters (docs/fixture-oracle.md) and oracle derivations.
const P = {
  orderQty: 500,
  unitPrice: 1_000_000,
  depositRate: 0.3,
  finishedOnHand: 120,
  sensorsPerUnit: 1,
  sensorsOnHand: 100,
  batch1Delivered: 200,
  batch1Failed: 20,
  firstProduce: 200,
  failureAfter: 60,
  returnQty: 10,
};
const gross = P.orderQty * P.unitPrice; // 500,000,000
const deposit = gross * P.depositRate; // 150,000,000
const demand = P.orderQty - P.finishedOnHand; // 380 to produce
const sensorNeed = demand * P.sensorsPerUnit; // 380
const purchaseQty = sensorNeed - P.sensorsOnHand; // 280
const batch1Passed = P.batch1Delivered - P.batch1Failed; // 180
const batch2Qty = purchaseQty - P.batch1Delivered; // 80
const finalProduce = demand - P.firstProduce; // 180
const leg1Qty = P.finishedOnHand + P.firstProduce; // 320 shipped first
const leg2Qty = P.orderQty - leg1Qty; // 180 shipped later
const remainingAfterDeposit = gross - deposit; // 350,000,000
const refundAmount = P.returnQty * P.unitPrice; // 10,000,000
const netAfterRefund = gross - refundAmount; // 490,000,000
// Sensor allocation sequence the spec drives (oracle segments):
// WO1: 100 on-hand, then 100 batch-1. WO2: 80 batch-1, 80 batch-2,
// 20 replacement. Batch-1 serials = 100 (leg 1) + 80 (leg 2) = 180.
const wo1OnHand = P.sensorsOnHand;
const wo1Batch1 = P.firstProduce - wo1OnHand;
const wo2Batch1 = batch1Passed - wo1Batch1;
const wo2Replacement = P.batch1Failed;

describe("m8-golden", () => {
  let ownerAuth: Auth;
  let kho01Id: string;

  beforeAll(async () => {
    ownerAuth = await bearer("ownerT1");
    ({ kho01Id } = await resolveM4Catalog(ownerAuth));
  }, TIMEOUT);

  it(
    "500-unit golden scenario: deposit, production, shipments, duplicate webhook, recall, refund net 490M",
    async () => {
      // --- Fixture: unique FM-01-like item, sensor, BOM, partners ---
      const finished = await createItem(ownerAuth, "M8FM01");
      const sensor = await createItem(ownerAuth, "M8SENSOR");
      await createBom(ownerAuth, finished.id, [
        { componentItemId: sensor.id, qty: P.sensorsPerUnit },
      ]);
      const customer = await createPartner(ownerAuth, "customer", "M8KH");
      const supplier = await createPartner(ownerAuth, "supplier", "M8NCC");

      const finishedBaseline = await getStockLevel(T1, finished.id, kho01Id, ownerAuth);
      expect(finishedBaseline.onHand).toBe(0);
      // 120 good finished units on hand (legacy, serial-less lot) and
      // 100 good sensors on hand.
      await createComponentLot(ownerAuth, finished.id, kho01Id, P.finishedOnHand);
      const onHandSensorLot = await createComponentLot(
        ownerAuth,
        sensor.id,
        kho01Id,
        P.sensorsOnHand,
      );
      expect((await getStockLevel(T1, finished.id, kho01Id, ownerAuth)).onHand).toBe(
        P.finishedOnHand,
      );
      expect((await getStockLevel(T1, sensor.id, kho01Id, ownerAuth)).onHand).toBe(P.sensorsOnHand);
      // Oracle demand: 500 ordered - 120 on hand = 380 to produce,
      // needing 380 sensors, of which 280 must be purchased.
      expect(demand).toBe(380);
      expect(purchaseQty).toBe(280);

      // --- Two order legs quoting 500M gross in total --------------
      async function draftLeg(qty: number) {
        const { order } = await createOrderFromQuote(T1, ownerAuth, customer.id, [
          { itemId: finished.id, qty, unitPrice: P.unitPrice },
        ]);
        const orderId = orderIdOf(order);
        const fresh = await getOrder(T1, ownerAuth, orderId);
        return { order: fresh, orderId, lineId: lineIdOf(orderLines(fresh)[0]) };
      }
      const leg1 = await draftLeg(leg1Qty);
      const leg2 = await draftLeg(leg2Qty);
      expect(orderTotal(leg1.order)).toBe(leg1Qty * P.unitPrice);
      expect(orderTotal(leg2.order)).toBe(leg2Qty * P.unitPrice);
      expect((orderTotal(leg1.order) ?? 0) + (orderTotal(leg2.order) ?? 0)).toBe(gross);
      expect(gross).toBe(500_000_000);

      // --- 150M deposit on leg 1, settled by signed webhook --------
      const depositCollection = await createCollectionOk(ownerAuth, {
        orderId: leg1.orderId,
        amount: deposit,
        kind: "deposit",
        simulate: "webhook_pending",
      });
      expect(statusOf(depositCollection)).toBe("pending");
      expect((await getMoneySummary(ownerAuth, leg1.orderId)).totalCollected).toBe(0);
      const depositWebhook: WebhookBody = {
        eventId: `evt-${randomUUID()}`,
        type: "payment.succeeded",
        tenantId: T1,
        orderId: leg1.orderId,
        collectionId: idOf(depositCollection),
        providerReference: String(depositCollection.providerReference ?? ""),
        amount: deposit,
        currency: "VND",
        sequence: 1,
      };
      expect(depositWebhook.providerReference).not.toBe("");
      const webhookRes = await postWebhook(depositWebhook);
      expectStatus(webhookRes, 200);
      expect(String((webhookRes.body as Record<string, unknown>).status)).toBe("processed");
      const afterDeposit = await pollMoneySummary(
        ownerAuth,
        leg1.orderId,
        (s) => s.totalCollected === deposit,
      );
      expect(afterDeposit.orderTotal).toBe(leg1Qty * P.unitPrice);
      expect(afterDeposit.netCollected).toBe(deposit);
      expect(deposit).toBe(150_000_000);

      // --- Purchase 280 sensors; batch 1: 180 pass / 20 fail -------
      const { po } = await createApprovedPo(T1, ownerAuth, supplier.id, [
        { itemId: sensor.id, qty: purchaseQty, unitPrice: 200_000 },
      ]);
      const poId = poIdOf(po);
      expect(poLineQty(poLines(po)[0], "ordered")).toBe(purchaseQty);

      const batch1Lot = await receiveAndPass(ownerAuth, poId, sensor.id, kho01Id, batch1Passed);
      const failedLot = await receiveFailAndReturn(
        ownerAuth,
        poId,
        sensor.id,
        kho01Id,
        P.batch1Failed,
        0,
      );
      // Failed lot returned: history row at zero, never usable.
      expect(lotQty(failedLot, "qtyOnHand")).toBe(0);
      expect(lotQty(failedLot, "qtyQcHold")).toBe(0);
      expect(failedLot.id).not.toBe(batch1Lot.id);
      const sensorAfterBatch1 = await getStockLevel(T1, sensor.id, kho01Id, ownerAuth);
      expect(sensorAfterBatch1.onHand).toBe(P.sensorsOnHand + batch1Passed);
      expect(sensorAfterBatch1.qcHold).toBe(0);
      await pollUntil(
        "PO line to record batch-1 received/passed/failed",
        async () => {
          const line = poLines(await getPo(T1, ownerAuth, poId))[0];
          return (
            poLineQty(line, "received") === P.batch1Delivered &&
            poLineQty(line, "qcPassed") === batch1Passed &&
            poLineQty(line, "qcFailed") === P.batch1Failed
          );
        },
        90_000,
      );

      // --- Produce first 200: 100 on-hand + 100 batch-1 sensors ----
      const wo1 = await startWorkOrderWithLots(ownerAuth, {
        finishedId: finished.id,
        componentId: sensor.id,
        warehouseId: kho01Id,
        qtyPlanned: P.firstProduce,
        lots: [
          { lot: onHandSensorLot, qty: wo1OnHand },
          { lot: batch1Lot, qty: wo1Batch1 },
        ],
      });
      const produced1 = await produce(ownerAuth, wo1.workOrderId, P.firstProduce);
      assertSerialLotPartition(
        produced1.serials,
        [
          { lot: onHandSensorLot, count: wo1OnHand },
          { lot: batch1Lot, count: wo1Batch1 },
        ],
        "WO1 produce",
      );
      const wo1Serials = produced1.serials.map((s) => s.serial);
      const leg1Batch1Serials = wo1Serials.slice(wo1OnHand);
      expect(leg1Batch1Serials).toHaveLength(wo1Batch1);
      const wo1Done = await workOrderActionOk(ownerAuth, wo1.workOrderId, "complete", {});
      expect(woStatus(wo1Done)).toMatch(/complete/);
      expect(woQty(wo1Done, "qtyProduced")).toBe(P.firstProduce);
      // Finished: 120 on hand + 200 produced = 320. Sensors: 80
      // batch-1 left.
      await waitForOnHand(ownerAuth, finished.id, kho01Id, leg1Qty);
      expect((await getStockLevel(T1, sensor.id, kho01Id, ownerAuth)).onHand).toBe(wo2Batch1);

      // --- Confirm leg 1: reserve 320, saga settles the remainder --
      await confirmOrder(T1, ownerAuth, leg1.orderId);
      const leg1Reserved = await waitForOrderStatus(
        T1,
        ownerAuth,
        leg1.orderId,
        ["reserved"],
        120_000,
      );
      expect(lineQty(orderLines(leg1Reserved)[0], "reserved")).toBe(leg1Qty);
      const leg1Money = await pollMoneySummary(
        ownerAuth,
        leg1.orderId,
        (s) => s.totalCollected === leg1Qty * P.unitPrice,
        120_000,
      );
      // Deposit 150M + saga remainder 170M = leg-1 total 320M exact.
      expect(leg1Money.totalCollected - deposit).toBe(leg1Qty * P.unitPrice - deposit);
      expect(leg1Money.outstandingDebt).toBe(0);

      // --- Ship 320: 120 legacy (no serials) + 200 exact serials ---
      const legacyShipment = await createShipmentOk(ownerAuth, leg1.orderId, [
        { lineId: leg1.lineId, qty: P.finishedOnHand },
      ]);
      await proofOfDelivery(ownerAuth, idOf(legacyShipment));
      const serialShipment1 = await createShipmentOk(ownerAuth, leg1.orderId, [
        { lineId: leg1.lineId, qty: P.firstProduce, serials: wo1Serials },
      ]);
      expect([...shipmentSerials(serialShipment1)].sort()).toEqual([...wo1Serials].sort());
      const delivered1 = await proofOfDelivery(ownerAuth, idOf(serialShipment1));
      const leg1AfterShip = await getOrder(T1, ownerAuth, leg1.orderId);
      expect(orderStatus(leg1AfterShip)).toBe("shipped");
      expect(lineQty(orderLines(leg1AfterShip)[0], "shipped")).toBe(leg1Qty);
      const finishedAfterLeg1 = await getStockLevel(T1, finished.id, kho01Id, ownerAuth);
      expect(finishedAfterLeg1.onHand).toBe(0);
      expect(finishedAfterLeg1.reserved).toBe(0);

      // --- Batch 2 (remaining 80) + 20 replacement lot -------------
      const batch2Lot = await receiveAndPass(ownerAuth, poId, sensor.id, kho01Id, batch2Qty);
      await pollUntil(
        "PO line to record full 280 received, 260 passed, 20 failed",
        async () => {
          const line = poLines(await getPo(T1, ownerAuth, poId))[0];
          return (
            poLineQty(line, "received") === purchaseQty &&
            poLineQty(line, "qcPassed") === batch1Passed + batch2Qty &&
            poLineQty(line, "qcFailed") === P.batch1Failed
          );
        },
        90_000,
      );
      const { po: replacementPo } = await createApprovedPo(T1, ownerAuth, supplier.id, [
        { itemId: sensor.id, qty: wo2Replacement, unitPrice: 200_000 },
      ]);
      const replacementLot = await receiveAndPass(
        ownerAuth,
        poIdOf(replacementPo),
        sensor.id,
        kho01Id,
        wo2Replacement,
      );
      // Replacement is a new lot; the failed lot stays in history at
      // zero and is never mixed into it.
      expect(replacementLot.id).not.toBe(failedLot.id);
      expect(replacementLot.lotCode).not.toBe(failedLot.lotCode);
      const failedStillThere = (await listLots(ownerAuth, sensor.id, kho01Id)).find(
        (lot) => lot.id === failedLot.id,
      );
      expect(failedStillThere).toBeDefined();
      expect(lotQty(failedStillThere as NonNullable<typeof failedStillThere>, "qtyOnHand")).toBe(0);
      expect((await getStockLevel(T1, sensor.id, kho01Id, ownerAuth)).onHand).toBe(finalProduce);

      // --- Produce final 180; machine fails after 60 ---------------
      const wo2 = await startWorkOrderWithLots(ownerAuth, {
        finishedId: finished.id,
        componentId: sensor.id,
        warehouseId: kho01Id,
        qtyPlanned: finalProduce,
        lots: [
          { lot: batch1Lot, qty: wo2Batch1 },
          { lot: batch2Lot, qty: batch2Qty },
          { lot: replacementLot, qty: wo2Replacement },
        ],
      });
      const produced2a = await produce(ownerAuth, wo2.workOrderId, P.failureAfter);
      assertSerialLotPartition(
        produced2a.serials,
        [{ lot: batch1Lot, count: P.failureAfter }],
        "WO2 produce before failure",
      );
      const failure = await machineAction(ownerAuth, wo2.machineId, "failure", {
        reason: "M8 golden: may hong giua chung sau 60 san pham",
      });
      expect([200, 201]).toContain(failure.status);
      const paused = await getWorkOrder(ownerAuth, wo2.workOrderId);
      expect(woStatus(paused)).toBe("paused");
      expect(woQty(paused, "qtyProduced")).toBe(P.failureAfter);
      await waitForOnHand(ownerAuth, finished.id, kho01Id, P.failureAfter);

      const machine2 = await createMachine(ownerAuth);
      const moved = await workOrderActionOk(ownerAuth, wo2.workOrderId, "move", {
        machineId: machine2.id,
      });
      expect(String(moved.machineId)).toBe(machine2.id);
      await workOrderActionOk(ownerAuth, wo2.workOrderId, "start", {
        machineId: machine2.id,
      });
      const remainingProduce = finalProduce - P.failureAfter; // 120
      const produced2b = await produce(ownerAuth, wo2.workOrderId, remainingProduce);
      assertSerialLotPartition(
        produced2b.serials,
        [
          { lot: batch1Lot, count: wo2Batch1 - P.failureAfter },
          { lot: batch2Lot, count: batch2Qty },
          { lot: replacementLot, count: wo2Replacement },
        ],
        "WO2 produce after move",
      );
      const wo2Done = await workOrderActionOk(ownerAuth, wo2.workOrderId, "complete", {});
      expect(woStatus(wo2Done)).toMatch(/complete/);
      expect(woQty(wo2Done, "qtyProduced")).toBe(finalProduce);
      const wo2Serials = [...produced2a.serials, ...produced2b.serials].map((s) => s.serial);
      const leg2Batch1Serials = wo2Serials.slice(0, wo2Batch1);
      expect(leg2Batch1Serials).toHaveLength(wo2Batch1);
      // Finished total still 380 produced, no double-count of the 60:
      // 380 unique serials, 180 on hand, sensors exhausted.
      const allProduced = [...wo1Serials, ...wo2Serials];
      expect(allProduced).toHaveLength(demand);
      expect(new Set(allProduced).size).toBe(demand);
      await waitForOnHand(ownerAuth, finished.id, kho01Id, finalProduce);
      expect((await getStockLevel(T1, sensor.id, kho01Id, ownerAuth)).onHand).toBe(0);

      // --- Confirm + ship leg 2; collect the remaining 350M --------
      await confirmOrder(T1, ownerAuth, leg2.orderId);
      const leg2Reserved = await waitForOrderStatus(
        T1,
        ownerAuth,
        leg2.orderId,
        ["reserved"],
        120_000,
      );
      expect(lineQty(orderLines(leg2Reserved)[0], "reserved")).toBe(leg2Qty);
      const leg2Money = await pollMoneySummary(
        ownerAuth,
        leg2.orderId,
        (s) => s.totalCollected === leg2Qty * P.unitPrice,
        120_000,
      );
      expect(leg2Money.outstandingDebt).toBe(0);
      // Remaining after the 150M deposit: 170M (leg-1 saga) + 180M
      // (leg-2 saga) = 350M; combined collected = 500M exact.
      expect(remainingAfterDeposit).toBe(350_000_000);
      expect(leg1Money.totalCollected + leg2Money.totalCollected).toBe(gross);

      const serialShipment2 = await createShipmentOk(ownerAuth, leg2.orderId, [
        { lineId: leg2.lineId, qty: leg2Qty, serials: wo2Serials },
      ]);
      expect([...shipmentSerials(serialShipment2)].sort()).toEqual([...wo2Serials].sort());
      const delivered2 = await proofOfDelivery(ownerAuth, idOf(serialShipment2));
      const leg2AfterShip = await getOrder(T1, ownerAuth, leg2.orderId);
      expect(orderStatus(leg2AfterShip)).toBe("shipped");
      expect(
        lineQty(orderLines(leg1AfterShip)[0], "shipped") +
          lineQty(orderLines(leg2AfterShip)[0], "shipped"),
      ).toBe(P.orderQty);
      expect((await getStockLevel(T1, finished.id, kho01Id, ownerAuth)).onHand).toBe(0);

      // --- Duplicate deposit webhook: collected stays 500M ---------
      const duplicate = await postWebhook(depositWebhook);
      expectStatus(duplicate, 200);
      expect(String((duplicate.body as Record<string, unknown>).status)).toBe("duplicate");
      const leg1AfterDup = await getMoneySummary(ownerAuth, leg1.orderId);
      const leg2AfterDup = await getMoneySummary(ownerAuth, leg2.orderId);
      expect(leg1AfterDup.totalCollected + leg2AfterDup.totalCollected).toBe(gross);
      expect(leg1AfterDup.netCollected + leg2AfterDup.netCollected).toBe(gross);

      // --- Recall batch-1 lot: exactly the oracle 180 serials ------
      const oracleBatch1 = [...leg1Batch1Serials, ...leg2Batch1Serials];
      expect(oracleBatch1).toHaveLength(batch1Passed);
      const recall = await declareRecallOk(
        ownerAuth,
        batch1Lot.id,
        "M8 golden: 180 cam bien lo 1 co the loi, thu hoi toan bo",
      );
      expect(String(recall.code)).toMatch(/^TH-\d{6}$/);
      expect(String(recall.lotId)).toBe(batch1Lot.id);
      expect(Number(recall.affectedCount)).toBe(batch1Passed);
      const listed = recallSerialCodes(recall);
      expect([...listed].sort()).toEqual([...oracleBatch1].sort());
      expect(new Set(listed).size).toBe(batch1Passed);
      // No on-hand / batch-2 / replacement serial is affected.
      for (const serial of allProduced) {
        if (!oracleBatch1.includes(serial)) expect(listed).not.toContain(serial);
      }
      // Per-serial delivery documents: leg 1 = 100 on shipment 1,
      // leg 2 = 80 on shipment 2, same customer, delivered.
      const bySerial = new Map(recallSerialEntries(recall).map((e) => [String(e.serial), e]));
      for (const [serials, leg, shipment] of [
        [leg1Batch1Serials, leg1, delivered1],
        [leg2Batch1Serials, leg2, delivered2],
      ] as const) {
        expect(serials).toHaveLength(leg === leg1 ? wo1Batch1 : wo2Batch1);
        for (const serial of serials) {
          const entry = bySerial.get(serial) as Record<string, unknown>;
          expect(entry, `recall entry for ${serial}`).toBeDefined();
          expect(String(entry.orderId)).toBe(leg.orderId);
          expect(String(entry.customerId)).toBe(customer.id);
          expect(String(entry.shipmentId)).toBe(idOf(shipment));
          expect(String(entry.shipmentCode ?? "")).toBe(String(shipment.code ?? ""));
          expect(String(entry.deliveredAt ?? "")).not.toBe("");
        }
      }
      const groups = recallGroups(recall);
      expect(groups).toHaveLength(2);
      for (const [leg, serials, shipment] of [
        [leg1, leg1Batch1Serials, delivered1],
        [leg2, leg2Batch1Serials, delivered2],
      ] as const) {
        const group = groups.find((g) => String(g.orderId ?? "") === leg.orderId);
        expect(group, `recall group for order leg ${leg.orderId}`).toBeDefined();
        expect([...groupSerials(group as Record<string, unknown>)].sort()).toEqual(
          [...serials].sort(),
        );
        expect(String((group as Record<string, unknown>).customerId)).toBe(customer.id);
        expect(String((group as Record<string, unknown>).shipmentId)).toBe(idOf(shipment));
      }

      // --- Return + refund 10 affected units: net 490M -------------
      const quarantineBefore = 0;
      const returnedSerials = leg1Batch1Serials.slice(0, P.returnQty);
      for (const serial of returnedSerials) {
        await createRecallReturnOk(ownerAuth, idOf(recall), serial, kho01Id);
      }
      await pollQuarantineQty(
        ownerAuth,
        finished.id,
        kho01Id,
        quarantineBefore + P.returnQty,
        90_000,
      );
      // Quarantined, not sellable: usable finished stock stays zero.
      const finishedAfterReturn = await getStockLevel(T1, finished.id, kho01Id, ownerAuth);
      expect(finishedAfterReturn.onHand).toBe(0);
      expect(finishedAfterReturn.available).toBe(0);
      expect(finishedAfterReturn.reserved).toBe(0);

      const refund = await createRecallRefundOk(
        ownerAuth,
        idOf(recall),
        leg1.orderId,
        refundAmount,
      );
      expect(statusOf(refund)).toBe("pending");
      const whilePending = await getMoneySummary(ownerAuth, leg1.orderId);
      expect(whilePending.netCollected).toBe(leg1Qty * P.unitPrice);
      expect(whilePending.totalRefunded).toBe(0);

      const approved = await refundAction(ownerAuth, String(refund.refundId ?? ""), "approve");
      expectStatus(approved, 200);
      const leg1Final = await pollMoneySummary(
        ownerAuth,
        leg1.orderId,
        (s) => s.totalRefunded === refundAmount,
        90_000,
      );
      const leg2Final = await getMoneySummary(ownerAuth, leg2.orderId);
      expect(leg1Final.totalCollected + leg2Final.totalCollected).toBe(gross);
      expect(leg1Final.totalRefunded + leg2Final.totalRefunded).toBe(refundAmount);
      expect(leg1Final.netCollected + leg2Final.netCollected).toBe(netAfterRefund);
      expect(netAfterRefund).toBe(490_000_000);
    },
    TIMEOUT,
  );
});
