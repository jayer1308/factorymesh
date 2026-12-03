import { HttpException } from "@nestjs/common";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { ItemsService } from "./items.service";

const T1 = "10000000-0000-4000-8000-000000000001";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "00000000-0000-4000-8000-000000000002",
    tenant_id: T1,
    code: "FM-01",
    name: "Bo dieu khien tuoi thong minh FM-01",
    base_uom: "cai",
    created_at: new Date("2026-12-04T00:00:00.000Z"),
    ...overrides,
  };
}

function stubPool(impl: (sql: string, params?: unknown[]) => unknown) {
  const calls: { sql: string; params?: unknown[] }[] = [];
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });
    return impl(sql, params);
  });
  return { pool: { query } as unknown as Pool, query, calls };
}

function errorBody(err: unknown): { code: string; message: string } {
  expect(err).toBeInstanceOf(HttpException);
  return (err as HttpException).getResponse() as { code: string; message: string };
}

describe("ItemsService", () => {
  it("lists items scoped to the tenant", async () => {
    const { pool, calls } = stubPool(() => ({ rows: [row()], rowCount: 1 }));
    const service = new ItemsService(pool);
    const items = await service.list(T1);
    expect(items).toHaveLength(1);
    expect(items[0].baseUom).toBe("cai");
    expect(calls[0].sql).toContain("tenant_id = $1");
    expect(calls[0].params).toEqual([T1]);
  });

  it("rejects a bad baseUom and accepts a valid one", async () => {
    const { pool } = stubPool((_sql: string, params?: unknown[]) => ({
      rows: [row({ code: params?.[1], name: params?.[2], base_uom: params?.[3] })],
      rowCount: 1,
    }));
    const service = new ItemsService(pool);
    try {
      await service.create(T1, { code: "FM-02", name: "Sensor", baseUom: "box" });
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
    const created = await service.create(T1, { code: "FM-02", name: "Sensor", baseUom: "cai" });
    expect(created.code).toBe("FM-02");
    try {
      await service.update(T1, "item-1", { baseUom: "piece" });
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
  });

  it("rejects every UoM conversion with UOM_CONVERSION_NOT_SUPPORTED", async () => {
    const { pool } = stubPool(() => ({ rows: [row()], rowCount: 1 }));
    const service = new ItemsService(pool);
    try {
      await service.convert(T1, "item-1", { fromUom: "hop", toUom: "cai", qty: 2 });
      expect.unreachable();
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(400);
      expect(errorBody(err).code).toBe("UOM_CONVERSION_NOT_SUPPORTED");
    }
  });

  it("returns 404 for convert on a missing item and 400 for a bad body", async () => {
    const { pool } = stubPool(() => ({ rows: [], rowCount: 0 }));
    const service = new ItemsService(pool);
    await expect(
      service.convert(T1, "missing", { fromUom: "hop", toUom: "cai", qty: 2 }),
    ).rejects.toMatchObject({ status: 404 });
    const { pool: pool2 } = stubPool(() => ({ rows: [row()], rowCount: 1 }));
    const service2 = new ItemsService(pool2);
    try {
      await service2.convert(T1, "item-1", { fromUom: "box", toUom: "cai", qty: 2 });
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
  });

  it("deletes only within the tenant", async () => {
    const { pool, calls } = stubPool((sql: string) =>
      sql.startsWith("DELETE") ? { rows: [], rowCount: 1 } : { rows: [row()], rowCount: 1 },
    );
    const service = new ItemsService(pool);
    await service.remove(T1, "item-1");
    const del = calls.find((c) => c.sql.startsWith("DELETE"));
    expect(del?.sql).toContain("tenant_id = $1 AND id = $2");
    expect(del?.params).toEqual([T1, "item-1"]);
  });
});
