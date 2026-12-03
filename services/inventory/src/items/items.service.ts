import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  ConvertUomSchema,
  CreateItemSchema,
  UpdateItemSchema,
  type CreateItem,
  type Item,
  type UpdateItem,
} from "@factorymesh/contracts";
import type { Pool } from "pg";

/** Injection token for the service's pg Pool (created from DATABASE_URL). */
export const PG_POOL = "PG_POOL";

type Row = Record<string, unknown>;

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function mapItem(row: Row): Item {
  return {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    code: row["code"] as string,
    name: row["name"] as string,
    baseUom: row["base_uom"] as Item["baseUom"],
    createdAt: toIso(row["created_at"]),
  };
}

function validationFailed(message: string): HttpException {
  return new HttpException({ code: "VALIDATION_FAILED", message }, HttpStatus.BAD_REQUEST);
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "23505"
  );
}

const ITEM_COLUMNS = "id, tenant_id, code, name, base_uom, created_at";

/**
 * Items repository + validation (inventory service).
 * Every query filters by tenant_id from the URL path. `code` is unique
 * per tenant (DB constraint; a conflict surfaces as 409 VALIDATION_FAILED).
 * `baseUom` must be one of ALLOWED_UOMS (contracts).
 */
@Injectable()
export class ItemsService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async list(tenantId: string): Promise<Item[]> {
    const result = await this.pool.query<Row>(
      `SELECT ${ITEM_COLUMNS} FROM items WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    return result.rows.map(mapItem);
  }

  async create(tenantId: string, body: unknown): Promise<Item> {
    const parsed = CreateItemSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid item");
    }
    const input: CreateItem = parsed.data;
    try {
      const result = await this.pool.query<Row>(
        `INSERT INTO items (tenant_id, code, name, base_uom)
         VALUES ($1, $2, $3, $4)
         RETURNING ${ITEM_COLUMNS}`,
        [tenantId, input.code, input.name, input.baseUom],
      );
      const row = result.rows[0];
      if (!row)
        throw new HttpException(
          { code: "NOT_FOUND", message: "item not created" },
          HttpStatus.NOT_FOUND,
        );
      return mapItem(row);
    } catch (err: unknown) {
      if (err instanceof HttpException) throw err;
      if (isUniqueViolation(err)) {
        throw new HttpException(
          { code: "VALIDATION_FAILED", message: "code already exists for this tenant" },
          HttpStatus.CONFLICT,
        );
      }
      throw err;
    }
  }

  async get(tenantId: string, itemId: string): Promise<Item> {
    const result = await this.pool.query<Row>(
      `SELECT ${ITEM_COLUMNS} FROM items WHERE tenant_id = $1 AND id = $2`,
      [tenantId, itemId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new HttpException(
        { code: "NOT_FOUND", message: "item not found" },
        HttpStatus.NOT_FOUND,
      );
    }
    return mapItem(row);
  }

  async update(tenantId: string, itemId: string, body: unknown): Promise<Item> {
    const parsed = UpdateItemSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid item");
    }
    const input: UpdateItem = parsed.data;
    const columns: { column: string; value: unknown }[] = [];
    if (input.code !== undefined) columns.push({ column: "code", value: input.code });
    if (input.name !== undefined) columns.push({ column: "name", value: input.name });
    if (input.baseUom !== undefined) columns.push({ column: "base_uom", value: input.baseUom });
    const setClause = columns.map((col, i) => `${col.column} = $${i + 3}`).join(", ");
    try {
      const result = await this.pool.query<Row>(
        `UPDATE items SET ${setClause}
          WHERE tenant_id = $1 AND id = $2
          RETURNING ${ITEM_COLUMNS}`,
        [tenantId, itemId, ...columns.map((col) => col.value)],
      );
      const row = result.rows[0];
      if (!row) {
        throw new HttpException(
          { code: "NOT_FOUND", message: "item not found" },
          HttpStatus.NOT_FOUND,
        );
      }
      return mapItem(row);
    } catch (err: unknown) {
      if (err instanceof HttpException) throw err;
      if (isUniqueViolation(err)) {
        throw new HttpException(
          { code: "VALIDATION_FAILED", message: "code already exists for this tenant" },
          HttpStatus.CONFLICT,
        );
      }
      throw err;
    }
  }

  async remove(tenantId: string, itemId: string): Promise<void> {
    const result = await this.pool.query(`DELETE FROM items WHERE tenant_id = $1 AND id = $2`, [
      tenantId,
      itemId,
    ]);
    if ((result.rowCount ?? 0) === 0) {
      throw new HttpException(
        { code: "NOT_FOUND", message: "item not found" },
        HttpStatus.NOT_FOUND,
      );
    }
  }

  /**
   * UoM conversion (v1): each item has exactly one base UoM and there is
   * no conversion table, so every conversion is rejected with
   * UOM_CONVERSION_NOT_SUPPORTED — never silently converted. The item must
   * exist (404 otherwise) and the body must be well-formed (400
   * VALIDATION_FAILED otherwise) so callers can distinguish the cases.
   */
  async convert(tenantId: string, itemId: string, body: unknown): Promise<never> {
    await this.get(tenantId, itemId);
    const parsed = ConvertUomSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid conversion request");
    }
    throw new HttpException(
      {
        code: "UOM_CONVERSION_NOT_SUPPORTED",
        message: `no conversion from ${parsed.data.fromUom} to ${parsed.data.toUom} in v1: each item has one base UoM`,
      },
      HttpStatus.BAD_REQUEST,
    );
  }
}
