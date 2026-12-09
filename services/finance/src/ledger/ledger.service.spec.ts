import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { PaymentsService } from "../payments/payments.service";
import { createFakeFinanceDb, fakeFinancePool, type FakeFinanceDb } from "../test/fake-db";
import { LedgerService } from "./ledger.service";
import { OrdersClientError, type OrdersClient } from "./orders-client";

const T1 = "10000000-0000-4000-8000-000000000001";
const ORDER_ID = "00000000-0000-4000-8000-000000000001";
const ORDER2_ID = "00000000-0000-4000-8000-000000000002";
const SECRET = "factorymesh-test-webhook-secret";

const sign = (body: unknown): string =>
  createHmac("sha256", SECRET).update(JSON.stringify(body)).digest("hex");

describe("LedgerService (M5 money ledger)", () => {
  let db: FakeFinanceDb;
  let service: LedgerService;
  let orderTotals: Map<string, { total: number; currency: string }>;

  beforeEach(() => {
    db = createFakeFinanceDb();
    orderTotals = new Map([[ORDER_ID, { total: 500, currency: "VND" }]]);
    const orders: OrdersClient = {
      async getOrder(_tenantId, orderId, bearerToken) {
        expect(bearerToken).toBe("user-token");
        const order = orderTotals.get(orderId);
        if (!order) throw new OrdersClientError(404, "NOT_FOUND", "order not found");
        return { orderId, orderTotal: order.total, currency: order.currency };
      },
    };
    service = new LedgerService(fakeFinancePool(db), orders);
  });

  const collect = (over: Record<string, unknown> = {}) =>
    service.createCollection(
      T1,
      {
        orderId: ORDER_ID,
        amount: 150,
        kind: "deposit",
        idempotencyKey: "dep-1",
        ...over,
      },
      "user-token",
      "u-fin",
    );

  it("deposit + partial collection + debt summary is exact (golden shape)", async () => {
    const deposit = await collect();
    expect(deposit.status).toBe("paid");
    expect(deposit.providerReference).toMatch(/^SIM-/);
    expect(deposit.ledgerEntryId).toBeTruthy();
    await collect({ amount: 200, kind: "collection", idempotencyKey: "col-1" });

    let summary = await service.moneySummary(T1, ORDER_ID);
    expect(summary).toMatchObject({
      orderId: ORDER_ID,
      currency: "VND",
      orderTotal: 500,
      totalCollected: 350,
      totalRefunded: 0,
      netCollected: 350,
      outstandingDebt: 150,
      refundableBalance: 350,
    });
    expect(summary.entries.map((e) => [e.kind, e.amount])).toEqual([
      ["deposit", 150],
      ["collection", 200],
    ]);

    await collect({ amount: 150, kind: "collection", idempotencyKey: "col-2" });
    summary = await service.moneySummary(T1, ORDER_ID);
    expect(summary.totalCollected).toBe(500);
    expect(summary.outstandingDebt).toBe(0);
    expect(db.auditLog.filter((r) => r["action"] === "collection.created")).toHaveLength(3);
  });

  it("summary before any collection: orderTotal and debt are null", async () => {
    const summary = await service.moneySummary(T1, ORDER_ID);
    expect(summary.orderTotal).toBeNull();
    expect(summary.outstandingDebt).toBeNull();
    expect(summary.netCollected).toBe(0);
    expect(summary.entries).toEqual([]);
  });

  it("refuses over-collection, currency mismatch, non-integer amounts and unknown orders", async () => {
    await collect({ amount: 400 });
    await expect(
      collect({ amount: 101, kind: "collection", idempotencyKey: "over" }),
    ).rejects.toMatchObject({ response: { code: "OVER_COLLECTION" }, status: 409 });
    await expect(collect({ amount: 1.5, idempotencyKey: "frac" })).rejects.toMatchObject({
      response: { code: "VALIDATION_FAILED" },
      status: 400,
    });
    await expect(
      service.createCollection(
        T1,
        { orderId: ORDER2_ID, amount: 10, kind: "deposit", idempotencyKey: "no-order" },
        "user-token",
        "u-fin",
      ),
    ).rejects.toMatchObject({ response: { code: "NOT_FOUND" }, status: 404 });
    orderTotals.set(ORDER2_ID, { total: 100, currency: "USD" });
    await expect(
      service.createCollection(
        T1,
        { orderId: ORDER2_ID, amount: 10, currency: "VND", kind: "deposit", idempotencyKey: "fx" },
        "user-token",
        "u-fin",
      ),
    ).rejects.toMatchObject({ response: { code: "CURRENCY_MISMATCH" }, status: 400 });
    expect(db.ledgerEntries).toHaveLength(1);
  });

  it("a pending collection already commits against the order total", async () => {
    const pending = await collect({
      amount: 500,
      simulate: "webhook_pending",
      idempotencyKey: "pend-1",
    });
    expect(pending.status).toBe("pending");
    expect(db.ledgerEntries).toHaveLength(0);
    await expect(
      collect({ amount: 1, kind: "collection", idempotencyKey: "over-pending" }),
    ).rejects.toMatchObject({ response: { code: "OVER_COLLECTION" } });
  });

  it("idempotent replay of a paid collection returns the original, no double ledger", async () => {
    const first = await collect();
    const replay = await collect();
    expect(replay.id).toBe(first.id);
    expect(db.collections).toHaveLength(1);
    expect(db.providerCharges).toHaveLength(1);
    expect(db.ledgerEntries).toHaveLength(1);
    await expect(collect({ amount: 151 })).rejects.toMatchObject({
      response: { code: "IDEMPOTENCY_CONFLICT" },
      status: 409,
    });
    const listed = await service.listCollections(T1, ORDER_ID);
    expect(listed.map((c) => c.id)).toEqual([first.id]);
    expect((await service.getCollection(T1, first.id)).status).toBe("paid");
  });

  it("unapproved refund moves no money; approval writes the ledger exactly once", async () => {
    await collect({ amount: 500 });
    const refund = await service.createRefund(
      T1,
      { orderId: ORDER_ID, amount: 10, reason: "returned 10 units", idempotencyKey: "ref-1" },
      "u-sales",
    );
    expect(refund.status).toBe("pending");
    expect(refund.currency).toBe("VND");
    let summary = await service.moneySummary(T1, ORDER_ID);
    expect(summary.netCollected).toBe(500);
    expect(summary.totalRefunded).toBe(0);

    const replay = await service.createRefund(
      T1,
      { orderId: ORDER_ID, amount: 10, reason: "returned 10 units", idempotencyKey: "ref-1" },
      "u-sales",
    );
    expect(replay.id).toBe(refund.id);
    await expect(
      service.createRefund(
        T1,
        { orderId: ORDER_ID, amount: 11, reason: "returned 10 units", idempotencyKey: "ref-1" },
        "u-sales",
      ),
    ).rejects.toMatchObject({ response: { code: "IDEMPOTENCY_CONFLICT" } });

    const approved = await service.approveRefund(T1, refund.id, "u-fin");
    expect(approved.status).toBe("approved");
    expect(approved.approvedBy).toBe("u-fin");
    expect(approved.ledgerEntryId).toBeTruthy();
    summary = await service.moneySummary(T1, ORDER_ID);
    expect(summary.totalCollected).toBe(500);
    expect(summary.totalRefunded).toBe(10);
    expect(summary.netCollected).toBe(490);
    expect(summary.outstandingDebt).toBe(10);
    expect(summary.entries.at(-1)).toMatchObject({ kind: "refund", amount: -10 });

    const again = await service.approveRefund(T1, refund.id, "u-fin");
    expect(again.status).toBe("approved");
    expect(db.ledgerEntries.filter((r) => r["kind"] === "refund")).toHaveLength(1);
    expect(db.auditLog.filter((r) => r["action"] === "refund.approved")).toHaveLength(1);
    expect((await service.listRefunds(T1, ORDER_ID)).map((r) => r.id)).toEqual([refund.id]);
  });

  it("recall-linked refund stores + returns recallId, replays by key, audits it (M7)", async () => {
    const RECALL_ID = "00000000-0000-4000-8000-000000000901";
    await collect({ amount: 500 });
    const refund = await service.createRefund(
      T1,
      {
        orderId: ORDER_ID,
        amount: 10,
        reason: "recall return 10 units",
        idempotencyKey: "ref-recall-1",
        recallId: RECALL_ID,
      },
      "u-sales",
    );
    expect(refund.recallId).toBe(RECALL_ID);
    expect(db.refunds[0]?.["recall_id"]).toBe(RECALL_ID);

    // Replay with same key + same recallId returns the original.
    const replay = await service.createRefund(
      T1,
      {
        orderId: ORDER_ID,
        amount: 10,
        reason: "recall return 10 units",
        idempotencyKey: "ref-recall-1",
        recallId: RECALL_ID,
      },
      "u-sales",
    );
    expect(replay.id).toBe(refund.id);
    expect(replay.recallId).toBe(RECALL_ID);
    expect(db.refunds).toHaveLength(1);
    // Same key with a different (or dropped) recallId conflicts.
    await expect(
      service.createRefund(
        T1,
        {
          orderId: ORDER_ID,
          amount: 10,
          reason: "recall return 10 units",
          idempotencyKey: "ref-recall-1",
          recallId: "00000000-0000-4000-8000-000000000902",
        },
        "u-sales",
      ),
    ).rejects.toMatchObject({ response: { code: "IDEMPOTENCY_CONFLICT" } });
    await expect(
      service.createRefund(
        T1,
        {
          orderId: ORDER_ID,
          amount: 10,
          reason: "recall return 10 units",
          idempotencyKey: "ref-recall-1",
        },
        "u-sales",
      ),
    ).rejects.toMatchObject({ response: { code: "IDEMPOTENCY_CONFLICT" } });
    // Malformed recallId is a validation error, never silently dropped.
    await expect(
      service.createRefund(
        T1,
        {
          orderId: ORDER_ID,
          amount: 10,
          reason: "recall",
          idempotencyKey: "ref-recall-bad",
          recallId: "not-a-uuid",
        },
        "u-sales",
      ),
    ).rejects.toMatchObject({ response: { code: "VALIDATION_FAILED" }, status: 400 });

    // Audit carries the linkage on create and on approval; the
    // approved refund still moves money through the ledger once.
    const created = db.auditLog.filter((r) => r["action"] === "refund.created");
    expect(created).toHaveLength(1);
    expect(created[0]?.["detail"]).toMatchObject({ recallId: RECALL_ID });
    const approved = await service.approveRefund(T1, refund.id, "u-fin");
    expect(approved.recallId).toBe(RECALL_ID);
    const approvedAudit = db.auditLog.filter((r) => r["action"] === "refund.approved");
    expect(approvedAudit[0]?.["detail"]).toMatchObject({ recallId: RECALL_ID });
    expect((await service.moneySummary(T1, ORDER_ID)).netCollected).toBe(490);
    expect((await service.getRefund(T1, refund.id)).recallId).toBe(RECALL_ID);

    // A plain refund has no recallId anywhere.
    const plain = await service.createRefund(
      T1,
      { orderId: ORDER_ID, amount: 5, reason: "goodwill", idempotencyKey: "ref-plain" },
      "u-sales",
    );
    expect(plain.recallId).toBeUndefined();
  });

  it("approval beyond the refundable balance is refused and stays pending; reject is final", async () => {
    await collect({ amount: 100 });
    const big = await service.createRefund(
      T1,
      { orderId: ORDER_ID, amount: 101, reason: "too much", idempotencyKey: "ref-big" },
      "u-sales",
    );
    await expect(service.approveRefund(T1, big.id, "u-fin")).rejects.toMatchObject({
      response: { code: "REFUND_EXCEEDS_BALANCE" },
      status: 409,
    });
    expect((await service.getRefund(T1, big.id)).status).toBe("pending");
    expect(db.ledgerEntries.filter((r) => r["kind"] === "refund")).toHaveLength(0);

    const rejected = await service.rejectRefund(T1, big.id, { reason: "not owed" }, "u-fin");
    expect(rejected.status).toBe("rejected");
    expect(rejected.rejectionReason).toBe("not owed");
    const again = await service.rejectRefund(T1, big.id, {}, "u-fin");
    expect(again.status).toBe("rejected");
    await expect(service.approveRefund(T1, big.id, "u-fin")).rejects.toMatchObject({
      response: { code: "REFUND_NOT_PENDING" },
    });
    expect(db.auditLog.filter((r) => r["action"] === "refund.rejected")).toHaveLength(1);
  });

  it("concurrent approvals never exceed the refundable balance (advisory-lock serialized)", async () => {
    await collect({ amount: 100 });
    const refunds = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        service.createRefund(
          T1,
          { orderId: ORDER_ID, amount: 30, reason: `r${i}`, idempotencyKey: `ref-c${i}` },
          "u-sales",
        ),
      ),
    );
    const results = await Promise.allSettled(
      refunds.map((r) => service.approveRefund(T1, r.id, "u-fin")),
    );
    const approved = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected");
    expect(approved).toHaveLength(3); // 3 x 30 = 90 <= 100; a 4th would exceed
    expect(refused).toHaveLength(7);
    for (const r of refused) {
      expect((r as PromiseRejectedResult).reason).toMatchObject({
        response: { code: "REFUND_EXCEEDS_BALANCE" },
      });
    }
    const summary = await service.moneySummary(T1, ORDER_ID);
    expect(summary.totalRefunded).toBe(90);
    expect(summary.netCollected).toBe(10);
    expect(summary.refundableBalance).toBe(10);
  });

  it("webhook_pending then payment.succeeded posts exactly once; duplicate/forged/mismatch/out-of-order never move money", async () => {
    const pending = await collect({
      amount: 150,
      simulate: "webhook_pending",
      idempotencyKey: "wh-1",
    });
    expect((await service.moneySummary(T1, ORDER_ID)).netCollected).toBe(0);

    const body = {
      eventId: "evt-1",
      type: "payment.succeeded",
      tenantId: T1,
      orderId: ORDER_ID,
      collectionId: pending.id,
      providerReference: pending.providerReference,
      amount: 150,
      currency: "VND",
      sequence: 2,
    };
    await expect(service.handleSimulatedWebhook(body, "deadbeef")).rejects.toMatchObject({
      response: { code: "WEBHOOK_SIGNATURE_INVALID" },
      status: 401,
    });
    const mismatched = { ...body, eventId: "evt-bad-amount", amount: 151 };
    await expect(
      service.handleSimulatedWebhook(mismatched, sign(mismatched)),
    ).rejects.toMatchObject({ response: { code: "WEBHOOK_MISMATCH" }, status: 400 });
    expect(db.ledgerEntries).toHaveLength(0);

    await expect(service.handleSimulatedWebhook(body, sign(body))).resolves.toEqual({
      status: "processed",
    });
    expect((await service.getCollection(T1, pending.id)).status).toBe("paid");
    expect((await service.moneySummary(T1, ORDER_ID)).netCollected).toBe(150);

    // Duplicate eventId: acknowledged, no double-count (golden shape).
    await expect(service.handleSimulatedWebhook(body, sign(body))).resolves.toEqual({
      status: "duplicate",
    });
    // Out-of-order: a later payment.failed (and a stale sequence) is ignored.
    const failedLate = { ...body, eventId: "evt-2", type: "payment.failed", sequence: 3 };
    await expect(service.handleSimulatedWebhook(failedLate, sign(failedLate))).resolves.toEqual({
      status: "ignored",
    });
    const stale = { ...body, eventId: "evt-3", sequence: 1 };
    await expect(service.handleSimulatedWebhook(stale, sign(stale))).resolves.toEqual({
      status: "ignored",
    });

    expect(db.ledgerEntries).toHaveLength(1);
    expect((await service.moneySummary(T1, ORDER_ID)).netCollected).toBe(150);
    const actions = db.auditLog.map((r) => r["action"]);
    expect(actions).toContain("webhook.refused");
    expect(actions).toContain("webhook.processed");
    expect(actions).toContain("webhook.duplicate");
    expect(actions).toContain("webhook.ignored");
  });

  it("payment.failed on a pending charge fails the collection with no ledger entry", async () => {
    const pending = await collect({
      amount: 150,
      simulate: "webhook_pending",
      idempotencyKey: "wh-fail",
    });
    const failed = {
      eventId: "evt-f1",
      type: "payment.failed",
      tenantId: T1,
      orderId: ORDER_ID,
      collectionId: pending.id,
      providerReference: pending.providerReference,
      amount: 150,
      currency: "VND",
      sequence: 1,
    };
    await expect(service.handleSimulatedWebhook(failed, sign(failed))).resolves.toEqual({
      status: "processed",
    });
    expect((await service.getCollection(T1, pending.id)).status).toBe("failed");
    expect(db.ledgerEntries).toHaveLength(0);
    const succeededLate = { ...failed, eventId: "evt-f2", type: "payment.succeeded", sequence: 2 };
    await expect(
      service.handleSimulatedWebhook(succeededLate, sign(succeededLate)),
    ).resolves.toEqual({ status: "ignored" });
    expect(db.ledgerEntries).toHaveLength(0);
  });

  it("timeout-after-accept: 504, then the same-key retry reconciles one charge and one ledger entry", async () => {
    const attempt = collect({
      amount: 150,
      simulate: "timeout_after_accept",
      idempotencyKey: "to-1",
    });
    await expect(attempt).rejects.toMatchObject({
      response: { code: "PROVIDER_TIMEOUT" },
      status: 504,
    });
    const err = await collect({
      amount: 150,
      simulate: "timeout_after_accept",
      idempotencyKey: "to-1",
    }).catch((e: unknown) => e);
    // The retry above already reconciled; assert on the settled state.
    void err;
    const collections = await service.listCollections(T1, ORDER_ID);
    expect(collections).toHaveLength(1);
    expect(collections[0]?.status).toBe("paid");
    expect(collections[0]?.reconciled).toBe(true);
    expect(db.providerCharges).toHaveLength(1);
    expect(db.providerCharges[0]?.["status"]).toBe("paid");
    expect(db.ledgerEntries).toHaveLength(1);
    expect((await service.moneySummary(T1, ORDER_ID)).netCollected).toBe(150);
    expect(db.auditLog.filter((r) => r["action"] === "collection.reconciled")).toHaveLength(1);

    // A further replay (simulate omitted) is a no-op.
    const replay = await collect({ amount: 150, idempotencyKey: "to-1" });
    expect(replay.id).toBe(collections[0]?.id);
    expect(db.ledgerEntries).toHaveLength(1);
    expect(db.providerCharges).toHaveLength(1);
  });

  it("timeout 504 body carries collectionId + providerReference for reconciliation", async () => {
    const err = (await collect({
      amount: 150,
      simulate: "timeout_after_accept",
      idempotencyKey: "to-2",
    }).catch((e: unknown) => e)) as {
      status: number;
      response: { code: string; collectionId: string; providerReference: string };
    };
    expect(err.status).toBe(504);
    expect(err.response.code).toBe("PROVIDER_TIMEOUT");
    const stuck = await service.getCollection(T1, err.response.collectionId);
    expect(stuck.status).toBe("reconciliation_required");
    expect(stuck.providerReference).toBe(err.response.providerReference);
    expect(db.ledgerEntries).toHaveLength(0);
  });

  it("saga payment posts to the ledger once and money-summary reflects it", async () => {
    const payments = new PaymentsService(fakeFinancePool(db));
    const first = await payments.processPaymentRequested(T1, {
      tenantId: T1,
      orderId: ORDER_ID,
      amount: 500,
      currency: "VND",
      correlationId: "corr-m5",
    });
    expect(first?.status).toBe("paid");
    const second = await payments.processPaymentRequested(T1, {
      tenantId: T1,
      orderId: ORDER_ID,
      amount: 500,
      currency: "VND",
      correlationId: "corr-m5",
    });
    expect(second?.id).toBe(first?.id);
    expect(db.ledgerEntries).toHaveLength(1);
    const summary = await service.moneySummary(T1, ORDER_ID);
    expect(summary.totalCollected).toBe(500);
    expect(summary.netCollected).toBe(500);
    expect(summary.orderTotal).toBe(500);
    expect(summary.outstandingDebt).toBe(0);
    expect(summary.entries[0]).toMatchObject({ kind: "collection", amount: 500 });
  });

  it("saga payment after a deposit settles only the remaining balance", async () => {
    await collect({ amount: 300 });
    const payments = new PaymentsService(fakeFinancePool(db));
    await payments.processPaymentRequested(T1, {
      tenantId: T1,
      orderId: ORDER_ID,
      amount: 500,
      currency: "VND",
      correlationId: "corr-m5-deposit-first",
    });
    const summary = await service.moneySummary(T1, ORDER_ID);
    expect(summary.totalCollected).toBe(500);
    expect(summary.outstandingDebt).toBe(0);
    expect(summary.entries.map((e) => e.amount).sort((a, b) => a - b)).toEqual([200, 300]);
  });
});
