import { HttpException } from "@nestjs/common";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import type { QcDecideLine, QcDispositionLine } from "@factorymesh/contracts";
import { PurchasingClientError, type PurchasingClient } from "./purchasing-client";
import { QcService, type QcActor } from "./qc.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const T2 = "10000000-0000-4000-8000-000000000002";
const RECEIPT = "00000000-0000-4000-8000-000000000601";
const LINE1 = "00000000-0000-4000-8000-000000000701";
const LINE2 = "00000000-0000-4000-8000-000000000702";
const CREATED = new Date("2026-12-07T06:00:00.000Z");
const ACTOR: QcActor = { userId: "user-qc-1", role: "quality" };

interface StoredInspection {
  id: string;
  tenant_id: string;
  receipt_id: string;
  inspector_id: string;
  status: string;
  decided_by: string | null;
  decided_at: Date | null;
  created_at: Date;
  updated_at: Date;
}
interface StoredLine {
  id: string;
  inspection_id: string;
  receipt_line_id: string;
  result: string | null;
  reason: string | null;
  disposition: string | null;
  disposition_reason: string | null;
  disposition_decided_by: string | null;
  disposition_decided_at: Date | null;
  decided_at: Date | null;
  created_at: Date;
}
interface StoredAudit {
  id: string;
  tenant_id: string;
  actor_user_id: string;
  actor_role: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  reason: string | null;
  correlation_id: string | null;
  occurred_at: Date;
}
interface StoredOutbox {
  event_id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload: string;
}

/** In-memory store answering the exact SQL the service issues, via both
 * pool.query (reads) and pool.connect() transactions (writes). */
function fakePool() {
  const inspections: StoredInspection[] = [];
  const lines: StoredLine[] = [];
  const audit: StoredAudit[] = [];
  const outbox: StoredOutbox[] = [];
  const sqlLog: string[] = [];
  let seq = 0;

  const detailRows = (tenantId: string, inspectionId: string) => {
    const rows: Record<string, unknown>[] = [];
    const inspection = inspections.find((i) => i.tenant_id === tenantId && i.id === inspectionId);
    if (!inspection) return rows;
    const inspectionLines = lines.filter((l) => l.inspection_id === inspection.id);
    if (inspectionLines.length === 0) {
      rows.push({
        inspection_id: inspection.id,
        tenant_id: inspection.tenant_id,
        receipt_id: inspection.receipt_id,
        inspector_id: inspection.inspector_id,
        status: inspection.status,
        decided_by: inspection.decided_by,
        decided_at: inspection.decided_at,
        inspection_created_at: inspection.created_at,
        updated_at: inspection.updated_at,
        line_id: null,
        receipt_line_id: null,
        result: null,
        reason: null,
        disposition: null,
        disposition_reason: null,
        disposition_decided_by: null,
        disposition_decided_at: null,
        line_decided_at: null,
        line_created_at: null,
      });
      return rows;
    }
    for (const line of inspectionLines) {
      rows.push({
        inspection_id: inspection.id,
        tenant_id: inspection.tenant_id,
        receipt_id: inspection.receipt_id,
        inspector_id: inspection.inspector_id,
        status: inspection.status,
        decided_by: inspection.decided_by,
        decided_at: inspection.decided_at,
        inspection_created_at: inspection.created_at,
        updated_at: inspection.updated_at,
        line_id: line.id,
        receipt_line_id: line.receipt_line_id,
        result: line.result,
        reason: line.reason,
        disposition: line.disposition,
        disposition_reason: line.disposition_reason,
        disposition_decided_by: line.disposition_decided_by,
        disposition_decided_at: line.disposition_decided_at,
        line_decided_at: line.decided_at,
        line_created_at: line.created_at,
      });
    }
    return rows;
  };

  const query = async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, " ");
    sqlLog.push(normalized);
    if (normalized === "BEGIN" || normalized === "COMMIT" || normalized === "ROLLBACK") {
      return { rows: [], rowCount: 0 };
    }
    if (normalized.startsWith("INSERT INTO inspections")) {
      if (inspections.some((i) => i.tenant_id === params[0] && i.receipt_id === params[1])) {
        const err = new Error(
          'duplicate key value violates unique constraint "inspections_tenant_id_receipt_id_key"',
        ) as Error & { code: string };
        err.code = "23505";
        throw err;
      }
      const inspection: StoredInspection = {
        id: `insp-${++seq}`,
        tenant_id: params[0] as string,
        receipt_id: params[1] as string,
        inspector_id: params[2] as string,
        status: "draft",
        decided_by: null,
        decided_at: null,
        created_at: CREATED,
        updated_at: CREATED,
      };
      inspections.push(inspection);
      return { rows: [{ id: inspection.id }], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO inspection_lines")) {
      const line: StoredLine = {
        id: `line-${++seq}`,
        inspection_id: params[0] as string,
        receipt_line_id: params[1] as string,
        result: params[2] as string,
        reason: params[3] as string | null,
        disposition: null,
        disposition_reason: null,
        disposition_decided_by: null,
        disposition_decided_at: null,
        decided_at: CREATED,
        created_at: CREATED,
      };
      lines.push(line);
      return { rows: [line], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO qc_audit_log")) {
      const entry: StoredAudit = {
        id: `audit-${++seq}`,
        tenant_id: params[0] as string,
        actor_user_id: params[1] as string,
        actor_role: params[2] as string,
        action: params[3] as string,
        resource_type: "qc_inspection",
        resource_id: params[4] as string,
        reason: params[5] as string | null,
        correlation_id: null,
        occurred_at: CREATED,
      };
      audit.push(entry);
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO outbox")) {
      outbox.push({
        event_id: params[0] as string,
        aggregate_type: params[1] as string,
        aggregate_id: params[2] as string,
        event_type: params[3] as string,
        payload: params[4] as string,
      });
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE inspections")) {
      const inspection = inspections.find((i) => i.id === params[0]);
      if (inspection) {
        inspection.status = "decided";
        inspection.decided_by = params[1] as string;
        inspection.decided_at = CREATED;
        inspection.updated_at = CREATED;
      }
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith("UPDATE inspection_lines")) {
      const line = lines.find((l) => l.id === params[0]);
      if (line) {
        line.disposition = params[1] as string;
        line.disposition_reason = params[2] as string;
        line.disposition_decided_by = params[3] as string;
        line.disposition_decided_at = CREATED;
      }
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT i.id AS inspection_id")) {
      const rows = detailRows(params[0] as string, params[1] as string);
      return { rows, rowCount: rows.length };
    }
    if (
      normalized.startsWith(
        "SELECT id, tenant_id, receipt_id, inspector_id, status, decided_by, decided_at,",
      )
    ) {
      const rows = inspections.filter((i) => i.tenant_id === params[0] && i.id === params[1]);
      return { rows, rowCount: rows.length };
    }
    if (
      normalized.startsWith(
        "SELECT id, inspection_id, receipt_line_id, result, reason, disposition,",
      )
    ) {
      const rows = lines.filter((l) => l.inspection_id === params[0]);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT * FROM qc_audit_log")) {
      const rows = audit
        .filter((a) => a.tenant_id === params[0])
        .slice()
        .sort((a, b) => b.occurred_at.getTime() - a.occurred_at.getTime())
        .slice(0, params[1] as number);
      return { rows, rowCount: rows.length };
    }
    throw new Error(`fake pool: unhandled SQL: ${sql}`);
  };

  const pool = {
    query,
    connect: async () => ({ query, release: () => undefined }),
  } as unknown as Pool;
  return { pool, sqlLog, inspections, lines, audit, outbox };
}

/** Purchasing stub: records calls, optionally fails the next call. */
function stubPurchasing() {
  const qcCalls: {
    tenantId: string;
    receiptId: string;
    decidedBy: string;
    lines: QcDecideLine[];
  }[] = [];
  const dispositionCalls: {
    tenantId: string;
    receiptId: string;
    decidedBy: string;
    lines: QcDispositionLine[];
  }[] = [];
  let failNext: PurchasingClientError | null = null;
  const client: PurchasingClient = {
    async notifyQc(tenantId, receiptId, decidedBy, lines): Promise<void> {
      if (failNext) {
        const err = failNext;
        failNext = null;
        throw err;
      }
      qcCalls.push({ tenantId, receiptId, decidedBy, lines });
    },
    async notifyDisposition(tenantId, receiptId, decidedBy, lines): Promise<void> {
      if (failNext) {
        const err = failNext;
        failNext = null;
        throw err;
      }
      dispositionCalls.push({ tenantId, receiptId, decidedBy, lines });
    },
  };
  return {
    client,
    qcCalls,
    dispositionCalls,
    failNextWith(err: PurchasingClientError): void {
      failNext = err;
    },
  };
}

function errorBody(err: unknown): { code: string; message: string } {
  expect(err).toBeInstanceOf(HttpException);
  return (err as HttpException).getResponse() as { code: string; message: string };
}

describe("QcService", () => {
  it("creates a draft inspection, one per receipt (second create -> 409)", async () => {
    const { pool } = fakePool();
    const purchasing = stubPurchasing();
    const service = new QcService(pool, purchasing.client);
    const created = await service.create(
      T1,
      { receiptId: RECEIPT, inspectorId: "user-qc-1" },
      ACTOR,
    );
    expect(created.status).toBe("draft");
    expect(created.receiptId).toBe(RECEIPT);
    expect(created.tenantId).toBe(T1);
    expect(created.lines).toEqual([]);
    // Same receipt in another tenant is a different inspection.
    const other = await service.create(T2, { receiptId: RECEIPT, inspectorId: "user-qc-1" }, ACTOR);
    expect(other.tenantId).toBe(T2);
    try {
      await service.create(T1, { receiptId: RECEIPT, inspectorId: "user-qc-1" }, ACTOR);
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("RECEIPT_ALREADY_INSPECTED");
      expect((err as HttpException).getStatus()).toBe(409);
    }
    try {
      await service.create(T1, { receiptId: "not-a-uuid", inspectorId: "u" }, ACTOR);
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
  });

  it("decides pass/fail per line, notifies Purchasing, audits and emits the outbox event", async () => {
    const { pool, audit, outbox } = fakePool();
    const purchasing = stubPurchasing();
    const service = new QcService(pool, purchasing.client);
    const created = await service.create(
      T1,
      { receiptId: RECEIPT, inspectorId: "user-qc-1" },
      ACTOR,
    );
    const decided = await service.decide(
      T1,
      created.id,
      {
        lines: [
          { receiptLineId: LINE1, result: "pass" },
          { receiptLineId: LINE2, result: "fail", reason: "sensor out of tolerance" },
        ],
        decidedBy: "user-qc-1",
      },
      ACTOR,
      "test-bearer-token",
    );
    expect(decided.status).toBe("decided");
    expect(decided.decidedBy).toBe("user-qc-1");
    expect(decided.lines).toHaveLength(2);
    expect(decided.lines.find((l) => l.receiptLineId === LINE1)?.result).toBe("pass");
    expect(decided.lines.find((l) => l.receiptLineId === LINE2)?.result).toBe("fail");
    expect(decided.lines.find((l) => l.receiptLineId === LINE2)?.reason).toBe(
      "sensor out of tolerance",
    );
    // Purchasing got exactly the decide lines (fixed shape).
    expect(purchasing.qcCalls).toHaveLength(1);
    expect(purchasing.qcCalls[0]).toEqual({
      tenantId: T1,
      receiptId: RECEIPT,
      decidedBy: "user-qc-1",
      lines: [
        { receiptLineId: LINE1, result: "pass" },
        { receiptLineId: LINE2, result: "fail", reason: "sensor out of tolerance" },
      ],
    });
    // Audit: one qc.created row for opening the inspection, then one
    // qc.decided row per line, with the real actor + reason.
    const decidedAudit = audit.filter((a) => a.action === "qc.decided");
    expect(decidedAudit).toHaveLength(2);
    expect(audit.filter((a) => a.action === "qc.created")).toHaveLength(1);
    expect(decidedAudit.every((a) => a.actor_user_id === "user-qc-1")).toBe(true);
    expect(decidedAudit.every((a) => a.actor_role === "quality")).toBe(true);
    expect(decidedAudit.find((a) => a.reason === "sensor out of tolerance")).toBeDefined();
    // Outbox: one manufacturing.qc.decided event carrying who/what/why.
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.event_type).toBe("manufacturing.qc.decided");
    const envelope = JSON.parse(outbox[0]?.payload ?? "{}") as {
      tenantId: string;
      payload: {
        decidedBy: string;
        actorUserId: string;
        actorRole: string;
        lines: { receiptLineId: string; result: string; reason: string | null }[];
      };
    };
    expect(envelope.tenantId).toBe(T1);
    expect(envelope.payload.decidedBy).toBe("user-qc-1");
    expect(envelope.payload.lines).toHaveLength(2);
    // Deciding twice -> 409, and no second Purchasing call.
    try {
      await service.decide(
        T1,
        created.id,
        { lines: [{ receiptLineId: LINE1, result: "pass" }], decidedBy: "user-qc-1" },
        ACTOR,
        "test-bearer-token",
      );
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("INSPECTION_ALREADY_DECIDED");
      expect((err as HttpException).getStatus()).toBe(409);
    }
    expect(purchasing.qcCalls).toHaveLength(1);
    expect(outbox).toHaveLength(1);
  });

  it("does not record a decision locally when Purchasing is unreachable (fail-closed)", async () => {
    const { pool, audit, outbox, lines } = fakePool();
    const purchasing = stubPurchasing();
    purchasing.failNextWith(
      new PurchasingClientError(502, "PURCHASING_UNAVAILABLE", "purchasing service unreachable"),
    );
    const service = new QcService(pool, purchasing.client);
    const created = await service.create(
      T1,
      { receiptId: RECEIPT, inspectorId: "user-qc-1" },
      ACTOR,
    );
    try {
      await service.decide(
        T1,
        created.id,
        { lines: [{ receiptLineId: LINE1, result: "pass" }], decidedBy: "user-qc-1" },
        ACTOR,
        "test-bearer-token",
      );
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("PURCHASING_UNAVAILABLE");
      expect((err as HttpException).getStatus()).toBe(502);
    }
    const stillDraft = await service.get(T1, created.id);
    expect(stillDraft.status).toBe("draft");
    expect(stillDraft.lines).toEqual([]);
    expect(lines).toEqual([]);
    // Only the qc.created row from opening the inspection exists; no
    // decision was recorded and no outbox event was emitted.
    expect(audit.filter((a) => a.action === "qc.decided")).toEqual([]);
    expect(outbox).toEqual([]);
  });

  it("scopes reads to the tenant and 404s across tenants", async () => {
    const { pool } = fakePool();
    const purchasing = stubPurchasing();
    const service = new QcService(pool, purchasing.client);
    const created = await service.create(
      T1,
      { receiptId: RECEIPT, inspectorId: "user-qc-1" },
      ACTOR,
    );
    await expect(service.get(T2, created.id)).rejects.toMatchObject({ status: 404 });
    await expect(
      service.decide(
        T2,
        created.id,
        { lines: [{ receiptLineId: LINE1, result: "pass" }], decidedBy: "u" },
        ACTOR,
        "test-bearer-token",
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("dispositions only failed lines, notifies Purchasing, audits with the reason", async () => {
    const { pool, audit, outbox } = fakePool();
    const purchasing = stubPurchasing();
    const service = new QcService(pool, purchasing.client);
    const created = await service.create(
      T1,
      { receiptId: RECEIPT, inspectorId: "user-qc-1" },
      ACTOR,
    );
    // Disposition before decide -> 409.
    try {
      await service.disposition(
        T1,
        created.id,
        {
          lines: [{ receiptLineId: LINE2, disposition: "return", reason: "supplier fault" }],
          decidedBy: "user-qc-1",
        },
        ACTOR,
        "test-bearer-token",
      );
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("INSPECTION_NOT_DECIDED");
    }
    await service.decide(
      T1,
      created.id,
      {
        lines: [
          { receiptLineId: LINE1, result: "pass" },
          { receiptLineId: LINE2, result: "fail", reason: "sensor out of tolerance" },
        ],
        decidedBy: "user-qc-1",
      },
      ACTOR,
      "test-bearer-token",
    );
    // Passed line cannot be dispositioned.
    try {
      await service.disposition(
        T1,
        created.id,
        {
          lines: [{ receiptLineId: LINE1, disposition: "scrap", reason: "bad" }],
          decidedBy: "user-qc-1",
        },
        ACTOR,
        "test-bearer-token",
      );
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("LINE_NOT_FAILED");
    }
    // Disposition without a reason -> 400.
    try {
      await service.disposition(
        T1,
        created.id,
        { lines: [{ receiptLineId: LINE2, disposition: "return" }], decidedBy: "user-qc-1" },
        ACTOR,
        "test-bearer-token",
      );
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
    const done = await service.disposition(
      T1,
      created.id,
      {
        lines: [{ receiptLineId: LINE2, disposition: "return", reason: "supplier fault" }],
        decidedBy: "user-qc-1",
      },
      ACTOR,
      "test-bearer-token",
    );
    const line2 = done.lines.find((l) => l.receiptLineId === LINE2);
    expect(line2?.disposition).toBe("return");
    expect(line2?.dispositionReason).toBe("supplier fault");
    expect(line2?.dispositionDecidedBy).toBe("user-qc-1");
    expect(purchasing.dispositionCalls).toHaveLength(1);
    expect(purchasing.dispositionCalls[0]).toEqual({
      tenantId: T1,
      receiptId: RECEIPT,
      decidedBy: "user-qc-1",
      lines: [{ receiptLineId: LINE2, disposition: "return", reason: "supplier fault" }],
    });
    const dispAudit = audit.filter((a) => a.action === "qc.dispositioned");
    expect(dispAudit).toHaveLength(1);
    expect(dispAudit[0]?.reason).toBe("supplier fault");
    expect(dispAudit[0]?.actor_user_id).toBe("user-qc-1");
    const dispEvents = outbox.filter((o) => o.event_type === "manufacturing.qc.dispositioned");
    expect(dispEvents).toHaveLength(1);
    const envelope = JSON.parse(dispEvents[0]?.payload ?? "{}") as {
      payload: {
        lines: { receiptLineId: string; disposition: string; reason: string }[];
      };
    };
    expect(envelope.payload.lines[0]).toEqual({
      receiptLineId: LINE2,
      disposition: "return",
      reason: "supplier fault",
    });
    // Second disposition of the same line -> 409.
    try {
      await service.disposition(
        T1,
        created.id,
        {
          lines: [{ receiptLineId: LINE2, disposition: "scrap", reason: "changed mind" }],
          decidedBy: "user-qc-1",
        },
        ACTOR,
        "test-bearer-token",
      );
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("LINE_ALREADY_DISPOSITIONED");
    }
    expect(purchasing.dispositionCalls).toHaveLength(1);
  });

  it("lists QC audit entries for the tenant only", async () => {
    const { pool } = fakePool();
    const purchasing = stubPurchasing();
    const service = new QcService(pool, purchasing.client);
    const created = await service.create(
      T1,
      { receiptId: RECEIPT, inspectorId: "user-qc-1" },
      ACTOR,
    );
    await service.decide(
      T1,
      created.id,
      {
        lines: [{ receiptLineId: LINE1, result: "fail", reason: "cracked housing" }],
        decidedBy: "user-qc-1",
      },
      ACTOR,
      "test-bearer-token",
    );
    const entries = await service.listAudit(T1);
    expect(entries).toHaveLength(2);
    const decidedEntry = entries.find((e) => e.action === "qc.decided");
    expect(decidedEntry?.resourceType).toBe("qc_inspection");
    expect(decidedEntry?.resourceId).toBe(created.id);
    expect(decidedEntry?.reason).toBe("cracked housing");
    expect(decidedEntry?.actorRole).toBe("quality");
    expect(entries.find((e) => e.action === "qc.created")).toBeDefined();
    expect(await service.listAudit(T2)).toEqual([]);
  });
});
