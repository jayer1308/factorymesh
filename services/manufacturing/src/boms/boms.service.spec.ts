import { HttpException } from "@nestjs/common";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { BomsService } from "./boms.service";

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
}

/** In-memory store answering the exact SQL the service issues, via both
 * pool.query (reads) and pool.connect() transactions (writes). */
function fakePool() {
  const boms: StoredBom[] = [];
  const versions: StoredVersion[] = [];
  const lines: StoredLine[] = [];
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
      for (const line of lines.filter((l) => l.bom_version_id === wanted.id)) {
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
        id: `bom-${++seq}`,
        tenant_id: params[0] as string,
        item_id: params[1] as string,
        created_at: CREATED,
      };
      boms.push(bom);
      return { rows: [bom], rowCount: 1 };
    }
    if (normalized.startsWith("INSERT INTO bom_versions")) {
      const version: StoredVersion = {
        id: `ver-${++seq}`,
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
        id: `line-${++seq}`,
        bom_version_id: params[0] as string,
        component_item_id: params[1] as string,
        qty: params[2] as number,
        uom: params[3] as string,
      };
      lines.push(line);
      return { rows: [line], rowCount: 1 };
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
  return { pool, sqlLog };
}

function errorBody(err: unknown): { code: string; message: string } {
  expect(err).toBeInstanceOf(HttpException);
  return (err as HttpException).getResponse() as { code: string; message: string };
}

describe("BomsService", () => {
  it("creates version 1 and keeps v1 retrievable after an edit creates v2", async () => {
    const { pool, sqlLog } = fakePool();
    const service = new BomsService(pool);
    const v1 = await service.create(T1, {
      itemId: ITEM_FM01,
      lines: [
        { componentItemId: ITEM_FM02, qty: 1, uom: "cai" },
        { componentItemId: ITEM_FM03, qty: 1, uom: "cai" },
      ],
    });
    expect(v1.version).toBe(1);
    expect(v1.lines).toHaveLength(2);
    expect(v1.tenantId).toBe(T1);

    const v2 = await service.update(T1, v1.id, {
      lines: [
        { componentItemId: ITEM_FM02, qty: 2, uom: "cai" },
        { componentItemId: ITEM_FM03, qty: 1, uom: "cai" },
      ],
    });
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
      await service.create(T1, { itemId: ITEM_FM01, lines: [] });
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
    const line = { componentItemId: ITEM_FM02, qty: 1, uom: "cai" };
    try {
      await service.create(T1, { itemId: ITEM_FM01, lines: [line, line] });
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
  });

  it("scopes reads to the tenant and 404s across tenants", async () => {
    const { pool, sqlLog } = fakePool();
    const service = new BomsService(pool);
    const created = await service.create(T1, {
      itemId: ITEM_FM01,
      lines: [{ componentItemId: ITEM_FM02, qty: 1, uom: "cai" }],
    });
    await expect(service.get(T2, created.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.getVersion(T2, created.id, 1)).rejects.toMatchObject({ status: 404 });
    await expect(
      service.update(T2, created.id, {
        lines: [{ componentItemId: ITEM_FM02, qty: 1, uom: "cai" }],
      }),
    ).rejects.toMatchObject({ status: 404 });
    const read = sqlLog.find((sql) => sql.startsWith("SELECT b.id AS bom_id"));
    expect(read).toContain("b.tenant_id = $1");
  });
});
