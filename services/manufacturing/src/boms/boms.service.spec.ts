import { HttpException } from "@nestjs/common";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { BomsService, type BomActor } from "./boms.service";

const ACTOR: BomActor = { userId: "user-admin-1", role: "company_admin" };

const T1 = "10000000-0000-4000-8000-000000000001";
const T2 = "10000000-0000-4000-8000-000000000002";
const ITEM_FM01 = "00000000-0000-4000-8000-000000000002";
const ITEM_FM02 = "00000000-0000-4000-8000-000000000003";
const ITEM_FM03 = "00000000-0000-4000-8000-000000000004";
const CREATED = new Date("2026-12-04T00:00:00.000Z");

interface StoredBom {
  id: string;
  tenant_id: string;
  item_id: string;
  created_at: Date;
}
interface StoredVersion {
  id: string;
  bom_id: string;
  version: number;
  created_at: Date;
}
interface StoredLine {
  id: string;
  bom_version_id: string;
  component_item_id: string;
  qty: number;
  uom: string;
  position: number | null;
}
interface StoredAudit {
  tenant_id: string;
  actor_user_id: string;
  actor_role: string;
  action: string;
  resource_type: string;
  resource_id: string;
  details: Record<string, unknown>;
}
interface StoredOutbox {
  event_id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload: {
    eventId: string;
    tenantId: string;
    aggregateId: string;
    aggregateVersion: number;
    eventVersion: number;
    occurredAt: string;
    payload: Record<string, unknown>;
  };
}

/** In-memory store answering the exact SQL the service issues, via both
 * pool.query (reads) and pool.connect() transactions (writes). */
function fakePool() {
  const boms: StoredBom[] = [];
  const versions: StoredVersion[] = [];
  const lines: StoredLine[] = [];
  const auditLog: StoredAudit[] = [];
  const outbox: StoredOutbox[] = [];
  const sqlLog: string[] = [];
  let seq = 0;

  const detailRows = (tenantId: string, bomId: string | undefined, version: number | undefined) => {
    const rows: Record<string, unknown>[] = [];
    for (const bom of boms) {
      if (bom.tenant_id !== tenantId) continue;
      if (bomId !== undefined && bom.id !== bomId) continue;
      const bomVersions = versions.filter((v) => v.bom_id === bom.id);
      if (bomVersions.length === 0) continue;
      const wanted =
        version === undefined
          ? bomVersions.reduce((a, b) => (a.version > b.version ? a : b))
          : bomVersions.find((v) => v.version === version);
      if (!wanted) continue;
      // Mirror ORDER BY l.position ASC NULLS LAST, l.id ASC.
      const ordered = lines
        .filter((l) => l.bom_version_id === wanted.id)
        .sort((a, b) => {
          if (a.position === null && b.position !== null) return 1;
          if (a.position !== null && b.position === null) return -1;
          if (a.position !== null && b.position !== null && a.position !== b.position) {
            return a.position - b.position;
          }
          return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        });
      for (const line of ordered) {
        rows.push({
          bom_id: bom.id,
          tenant_id: bom.tenant_id,
          item_id: bom.item_id,
          bom_created_at: bom.created_at,
          version_id: wanted.id,
          version: wanted.version,
          version_created_at: wanted.created_at,
          line_id: line.id,
          component_item_id: line.component_item_id,
          qty: line.qty,
          uom: line.uom,
        });
      }
    }
    return rows;
  };

  const query = async (sql: string, params: unknown[] = []) => {
    const normalized = sql.replace(/\s+/g, " ");
    sqlLog.push(normalized);
    if (normalized === "BEGIN" || normalized === "COMMIT" || normalized === "ROLLBACK") {
      return { rows: [], rowCount: 0 };
    }
    if (normalized.startsWith("INSERT INTO boms")) {
      const bom: StoredBom = {
        id: `bom-${String(++seq).padStart(4, "0")}`,
        tenant_id: params[0] as string,
        item_id: params[1] as string,
        created_at: CREATED,
      };
      boms.push(bom);
      return { rows: [bom], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO bom_versions")) {
      const version: StoredVersion = {
        id: `ver-${String(++seq).padStart(4, "0")}`,
        bom_id: params[0] as string,
        // Create passes version as the literal 1 in SQL (no $2 param);
        // update passes it as $2.
        version: (params[1] as number | undefined) ?? 1,
        created_at: CREATED,
      };
      versions.push(version);
      return { rows: [version], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO bom_lines")) {
      const line: StoredLine = {
        id: `line-${String(++seq).padStart(4, "0")}`,
        bom_version_id: params[0] as string,
        component_item_id: params[1] as string,
        qty: params[2] as number,
        uom: params[3] as string,
        position: (params[4] as number | undefined) ?? null,
      };
      lines.push(line);
      return { rows: [line], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO production_audit_log")) {
      auditLog.push({
        tenant_id: params[0] as string,
        actor_user_id: params[1] as string,
        actor_role: params[2] as string,
        action: params[3] as string,
        resource_type: params[4] as string,
        resource_id: params[5] as string,
        details: JSON.parse(params[8] as string) as Record<string, unknown>,
      });
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO outbox")) {
      outbox.push({
        event_id: params[0] as string,
        aggregate_type: params[1] as string,
        aggregate_id: params[2] as string,
        event_type: params[3] as string,
        payload: JSON.parse(params[4] as string) as StoredOutbox["payload"],
      });
      return { rows: [], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT l.component_item_id, l.qty, l.uom FROM bom_lines")) {
      const version = versions.find((v) => v.bom_id === params[0] && v.version === params[1]);
      const rows = lines
        .filter((l) => l.bom_version_id === version?.id)
        .sort((a, b) => {
          if (a.position === null && b.position !== null) return 1;
          if (a.position !== null && b.position === null) return -1;
          if (a.position !== null && b.position !== null && a.position !== b.position) {
            return a.position - b.position;
          }
          return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        })
        .map((l) => ({ component_item_id: l.component_item_id, qty: l.qty, uom: l.uom }));
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT id, tenant_id, item_id, created_at FROM boms")) {
      const rows = boms.filter((b) => b.tenant_id === params[0] && b.id === params[1]);
      return { rows, rowCount: rows.length };
    }
    if (normalized.startsWith("SELECT COALESCE(MAX(version)")) {
      const max = versions
        .filter((v) => v.bom_id === params[0])
        .reduce((acc, v) => Math.max(acc, v.version), 0);
      return { rows: [{ max_version: max }], rowCount: 1 };
    }
    if (normalized.startsWith("SELECT b.id AS bom_id")) {
      const version = normalized.includes("v.version = $3") ? (params[2] as number) : undefined;
      const rows = detailRows(params[0] as string, params[1] as string | undefined, version);
      return { rows, rowCount: rows.length };
    }
    throw new Error(`fake pool: unhandled SQL: ${sql}`);
  };

  const pool = {
    query,
    connect: async () => ({ query, release: () => undefined }),
  } as unknown as Pool;
  return { pool, sqlLog, lines, auditLog, outbox };
}

function errorBody(err: unknown): { code: string; message: string } {
  expect(err).toBeInstanceOf(HttpException);
  return (err as HttpException).getResponse() as { code: string; message: string };
}

describe("BomsService", () => {
  it("creates version 1 and keeps v1 retrievable after an edit creates v2", async () => {
    const { pool, sqlLog } = fakePool();
    const service = new BomsService(pool);
    const v1 = await service.create(
      T1,
      {
        itemId: ITEM_FM01,
        lines: [
          { componentItemId: ITEM_FM02, qty: 1, uom: "cai" },
          { componentItemId: ITEM_FM03, qty: 1, uom: "cai" },
        ],
      },
      ACTOR,
    );
    expect(v1.version).toBe(1);
    expect(v1.lines).toHaveLength(2);
    expect(v1.tenantId).toBe(T1);

    const v2 = await service.update(
      T1,
      v1.id,
      {
        lines: [
          { componentItemId: ITEM_FM02, qty: 2, uom: "cai" },
          { componentItemId: ITEM_FM03, qty: 1, uom: "cai" },
        ],
      },
      ACTOR,
    );
    expect(v2.version).toBe(2);
    expect(v2.id).toBe(v1.id);
    expect(v2.lines.find((l) => l.componentItemId === ITEM_FM02)?.qty).toBe(2);

    // v1 is unchanged and still retrievable.
    const old = await service.getVersion(T1, v1.id, 1);
    expect(old.version).toBe(1);
    expect(old.lines).toHaveLength(2);
    expect(old.lines.find((l) => l.componentItemId === ITEM_FM02)?.qty).toBe(1);
    expect(old.versionId).toBe(v1.versionId);

    // Latest read returns v2.
    const latest = await service.get(T1, v1.id);
    expect(latest.version).toBe(2);
    const listed = await service.list(T1);
    expect(listed).toHaveLength(1);
    expect(listed[0].version).toBe(2);

    // Immutability: no UPDATE/DELETE ever touched bom_versions or bom_lines.
    const forbidden = sqlLog.filter((sql) =>
      /\b(UPDATE|DELETE)\b[^;]*\bbom_(versions|lines)\b/i.test(sql),
    );
    expect(forbidden).toEqual([]);
    expect(sqlLog.some((sql) => sql.startsWith("INSERT INTO bom_versions"))).toBe(true);
  });

  it("rejects a BOM with no lines or a repeated component", async () => {
    const { pool } = fakePool();
    const service = new BomsService(pool);
    try {
      await service.create(T1, { itemId: ITEM_FM01, lines: [] }, ACTOR);
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
    const line = { componentItemId: ITEM_FM02, qty: 1, uom: "cai" };
    try {
      await service.create(T1, { itemId: ITEM_FM01, lines: [line, line] }, ACTOR);
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
  });

  it("scopes reads to the tenant and 404s across tenants", async () => {
    const { pool, sqlLog } = fakePool();
    const service = new BomsService(pool);
    const created = await service.create(
      T1,
      {
        itemId: ITEM_FM01,
        lines: [{ componentItemId: ITEM_FM02, qty: 1, uom: "cai" }],
      },
      ACTOR,
    );
    await expect(service.get(T2, created.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.getVersion(T2, created.id, 1)).rejects.toMatchObject({ status: 404 });
    await expect(
      service.update(
        T2,
        created.id,
        {
          lines: [{ componentItemId: ITEM_FM02, qty: 1, uom: "cai" }],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ status: 404 });
    const read = sqlLog.find((sql) => sql.startsWith("SELECT b.id AS bom_id"));
    expect(read).toContain("b.tenant_id = $1");
  });

  it("writes bom.created audit + outbox with before/after on create (int3)", async () => {
    const { pool, auditLog, outbox } = fakePool();
    const service = new BomsService(pool);
    const v1 = await service.create(
      T1,
      {
        itemId: ITEM_FM01,
        lines: [
          { componentItemId: ITEM_FM03, qty: 3, uom: "cai" },
          { componentItemId: ITEM_FM02, qty: 1, uom: "cai" },
        ],
      },
      ACTOR,
    );
    expect(auditLog).toHaveLength(1);
    expect(auditLog[0]).toMatchObject({
      tenant_id: T1,
      actor_user_id: ACTOR.userId,
      actor_role: ACTOR.role,
      action: "bom.created",
      resource_type: "bom",
      resource_id: v1.id,
    });
    expect(auditLog[0]?.details).toEqual({
      itemId: ITEM_FM01,
      fromVersion: null,
      toVersion: 1,
      before: [],
      after: [
        { componentItemId: ITEM_FM03, qty: 3, uom: "cai" },
        { componentItemId: ITEM_FM02, qty: 1, uom: "cai" },
      ],
    });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.event_type).toBe("manufacturing.bom.created");
    expect(outbox[0]?.aggregate_type).toBe("bom");
    expect(outbox[0]?.aggregate_id).toBe(v1.id);
    expect(outbox[0]?.payload).toMatchObject({
      tenantId: T1,
      aggregateId: v1.id,
      aggregateVersion: 1,
      eventVersion: 1,
    });
    expect(outbox[0]?.payload.eventId).toBe(outbox[0]?.event_id);
    expect(outbox[0]?.payload.payload).toMatchObject({
      tenantId: T1,
      actorUserId: ACTOR.userId,
      actorRole: ACTOR.role,
      action: "bom.created",
      resourceType: "bom",
      resourceId: v1.id,
      reason: null,
      itemId: ITEM_FM01,
      fromVersion: null,
      toVersion: 1,
      before: [],
    });
  });

  it("writes bom.version_created audit + outbox with previous lines as before (int3)", async () => {
    const { pool, auditLog, outbox } = fakePool();
    const service = new BomsService(pool);
    const v1 = await service.create(
      T1,
      {
        itemId: ITEM_FM01,
        lines: [
          { componentItemId: ITEM_FM03, qty: 3, uom: "cai" },
          { componentItemId: ITEM_FM02, qty: 1, uom: "cai" },
        ],
      },
      ACTOR,
    );
    await service.update(
      T1,
      v1.id,
      {
        lines: [
          { componentItemId: ITEM_FM02, qty: 2, uom: "cai" },
          { componentItemId: ITEM_FM03, qty: 3, uom: "cai" },
        ],
      },
      ACTOR,
    );
    expect(auditLog.map((a) => a.action)).toEqual(["bom.created", "bom.version_created"]);
    expect(auditLog[1]).toMatchObject({
      actor_user_id: ACTOR.userId,
      actor_role: ACTOR.role,
      resource_type: "bom",
      resource_id: v1.id,
    });
    // before = v1 lines in input/position order, after = v2 input order.
    expect(auditLog[1]?.details).toEqual({
      itemId: ITEM_FM01,
      fromVersion: 1,
      toVersion: 2,
      before: [
        { componentItemId: ITEM_FM03, qty: 3, uom: "cai" },
        { componentItemId: ITEM_FM02, qty: 1, uom: "cai" },
      ],
      after: [
        { componentItemId: ITEM_FM02, qty: 2, uom: "cai" },
        { componentItemId: ITEM_FM03, qty: 3, uom: "cai" },
      ],
    });
    expect(outbox.map((o) => o.event_type)).toEqual([
      "manufacturing.bom.created",
      "manufacturing.bom.version_created",
    ]);
    expect(outbox[1]?.payload.payload).toMatchObject({
      action: "bom.version_created",
      fromVersion: 1,
      toVersion: 2,
    });
  });

  it("assigns 0-based position in input order and reads lines in that order (int3)", async () => {
    const { pool, sqlLog, lines } = fakePool();
    const service = new BomsService(pool);
    // Input order is deliberately not component-id order.
    const v1 = await service.create(
      T1,
      {
        itemId: ITEM_FM01,
        lines: [
          { componentItemId: ITEM_FM03, qty: 3, uom: "cai" },
          { componentItemId: ITEM_FM02, qty: 1, uom: "cai" },
        ],
      },
      ACTOR,
    );
    expect(lines.map((l) => [l.component_item_id, l.position])).toEqual([
      [ITEM_FM03, 0],
      [ITEM_FM02, 1],
    ]);
    expect(v1.lines.map((l) => l.componentItemId)).toEqual([ITEM_FM03, ITEM_FM02]);
    const latest = await service.get(T1, v1.id);
    expect(latest.lines.map((l) => l.componentItemId)).toEqual([ITEM_FM03, ITEM_FM02]);
    const listed = await service.list(T1);
    expect(listed[0]?.lines.map((l) => l.componentItemId)).toEqual([ITEM_FM03, ITEM_FM02]);
    const old = await service.getVersion(T1, v1.id, 1);
    expect(old.lines.map((l) => l.componentItemId)).toEqual([ITEM_FM03, ITEM_FM02]);
    const reads = sqlLog.filter((sql) => sql.startsWith("SELECT b.id AS bom_id"));
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) {
      expect(read).toContain("ORDER BY");
      expect(read).toContain("l.position ASC NULLS LAST, l.id ASC");
    }
  });
});
