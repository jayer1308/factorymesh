import { HttpException } from "@nestjs/common";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { PartnersService } from "./partners.service";

const T1 = "10000000-0000-4000-8000-000000000001";
const T2 = "10000000-0000-4000-8000-000000000002";

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    tenant_id: T1,
    type: "customer",
    name: "Cong ty A",
    code: "CUST-001",
    contact_name: null,
    email: null,
    phone: null,
    address: null,
    created_at: new Date("2026-12-04T00:00:00.000Z"),
    ...overrides,
  };
}

/** Minimal stub pool: records every query, answers from `impl`. */
function stubPool(impl: (sql: string, params?: unknown[]) => unknown) {
  const calls: { sql: string; params?: unknown[] }[] = [];
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params });
    return impl(sql, params);
  });
  return { pool: { query } as unknown as Pool, query, calls };
}

function errorStatus(err: unknown): number {
  expect(err).toBeInstanceOf(HttpException);
  return (err as HttpException).getStatus();
}

function errorBody(err: unknown): { code: string; message: string } {
  return (err as HttpException).getResponse() as { code: string; message: string };
}

describe("PartnersService", () => {
  it("lists partners scoped to the tenant", async () => {
    const { pool, calls } = stubPool(() => ({
      rows: [row(), row({ id: "p2", code: "CUST-002" })],
      rowCount: 2,
    }));
    const service = new PartnersService(pool);
    const partners = await service.list(T1);
    expect(partners).toHaveLength(2);
    expect(partners[0].tenantId).toBe(T1);
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain("tenant_id = $1");
    expect(calls[0].params).toEqual([T1]);
  });

  it("creates a partner and rejects a bad type", async () => {
    const { pool } = stubPool((_sql: string, params?: unknown[]) => ({
      rows: [row({ type: params?.[1], name: params?.[2], code: params?.[3] })],
      rowCount: 1,
    }));
    const service = new PartnersService(pool);
    const created = await service.create(T1, { type: "supplier", name: "NCC B", code: "SUP-001" });
    expect(created.type).toBe("supplier");
    await expect(
      service.create(T1, { type: "employee", name: "X", code: "X-001" }),
    ).rejects.toMatchObject({ status: 400 });
    try {
      await service.create(T1, { type: "employee", name: "X", code: "X-001" });
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorStatus(err)).toBe(400);
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
  });

  it("maps a duplicate code to 409 VALIDATION_FAILED", async () => {
    const { pool } = stubPool(() => {
      const err = new Error("duplicate key") as Error & { code: string };
      err.code = "23505";
      throw err;
    });
    const service = new PartnersService(pool);
    try {
      await service.create(T1, { type: "customer", name: "A", code: "CUST-001" });
      expect.unreachable();
    } catch (err: unknown) {
      expect(errorStatus(err)).toBe(409);
      expect(errorBody(err).code).toBe("VALIDATION_FAILED");
    }
  });

  it("returns 404 for a partner of another tenant", async () => {
    const { pool, calls } = stubPool(() => ({ rows: [], rowCount: 0 }));
    const service = new PartnersService(pool);
    await expect(service.get(T2, "00000000-0000-4000-8000-000000000001")).rejects.toMatchObject({
      status: 404,
    });
    expect(calls[0].sql).toContain("tenant_id = $1 AND id = $2");
    expect(calls[0].params).toEqual([T2, "00000000-0000-4000-8000-000000000001"]);
  });

  it("rejects an empty update and deletes only within the tenant", async () => {
    const { pool, calls } = stubPool((sql: string, params?: unknown[]) => {
      if (sql.startsWith("DELETE")) {
        return { rows: [], rowCount: params?.[1] === "missing" ? 0 : 1 };
      }
      return { rows: [row()], rowCount: 1 };
    });
    const service = new PartnersService(pool);
    await expect(service.update(T1, "p1", {})).rejects.toMatchObject({ status: 400 });
    await service.remove(T1, "p1");
    const del = calls.find((c) => c.sql.startsWith("DELETE"));
    expect(del?.sql).toContain("tenant_id = $1 AND id = $2");
    expect(del?.params).toEqual([T1, "p1"]);
    await expect(service.remove(T1, "missing")).rejects.toMatchObject({ status: 404 });
  });
});
