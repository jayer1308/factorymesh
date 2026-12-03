import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  CreatePartnerSchema,
  UpdatePartnerSchema,
  type CreatePartner,
  type Partner,
  type UpdatePartner,
} from "@factorymesh/contracts";
import type { Pool } from "pg";

/** Injection token for the service's pg Pool (created from DATABASE_URL). */
export const PG_POOL = "PG_POOL";

type Row = Record<string, unknown>;

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function mapPartner(row: Row): Partner {
  const partner: Partner = {
    id: row["id"] as string,
    tenantId: row["tenant_id"] as string,
    type: row["type"] as Partner["type"],
    name: row["name"] as string,
    code: row["code"] as string,
    createdAt: toIso(row["created_at"]),
  };
  const contactName = optionalString(row["contact_name"]);
  if (contactName !== undefined) partner.contactName = contactName;
  const email = optionalString(row["email"]);
  if (email !== undefined) partner.email = email;
  const phone = optionalString(row["phone"]);
  if (phone !== undefined) partner.phone = phone;
  const address = optionalString(row["address"]);
  if (address !== undefined) partner.address = address;
  return partner;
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

/**
 * Partners repository + validation (orders service).
 * Every query filters by tenant_id from the URL path — never by any
 * caller-supplied tenant value. `code` is unique per tenant (DB constraint;
 * a conflict surfaces as 409 VALIDATION_FAILED).
 */
@Injectable()
export class PartnersService {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async list(tenantId: string): Promise<Partner[]> {
    const result = await this.pool.query<Row>(
      `SELECT id, tenant_id, type, name, code, contact_name, email, phone, address, created_at
         FROM partners WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenantId],
    );
    return result.rows.map(mapPartner);
  }

  async create(tenantId: string, body: unknown): Promise<Partner> {
    const parsed = CreatePartnerSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid partner");
    }
    const input: CreatePartner = parsed.data;
    try {
      const result = await this.pool.query<Row>(
        `INSERT INTO partners (tenant_id, type, name, code, contact_name, email, phone, address)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, tenant_id, type, name, code, contact_name, email, phone, address, created_at`,
        [
          tenantId,
          input.type,
          input.name,
          input.code,
          input.contactName ?? null,
          input.email ?? null,
          input.phone ?? null,
          input.address ?? null,
        ],
      );
      const row = result.rows[0];
      if (!row)
        throw new HttpException(
          { code: "NOT_FOUND", message: "partner not created" },
          HttpStatus.NOT_FOUND,
        );
      return mapPartner(row);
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

  async get(tenantId: string, partnerId: string): Promise<Partner> {
    const result = await this.pool.query<Row>(
      `SELECT id, tenant_id, type, name, code, contact_name, email, phone, address, created_at
         FROM partners WHERE tenant_id = $1 AND id = $2`,
      [tenantId, partnerId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new HttpException(
        { code: "NOT_FOUND", message: "partner not found" },
        HttpStatus.NOT_FOUND,
      );
    }
    return mapPartner(row);
  }

  async update(tenantId: string, partnerId: string, body: unknown): Promise<Partner> {
    const parsed = UpdatePartnerSchema.safeParse(body);
    if (!parsed.success) {
      throw validationFailed(parsed.error.issues[0]?.message ?? "invalid partner");
    }
    const input: UpdatePartner = parsed.data;
    const columns: { column: string; value: unknown }[] = [];
    if (input.type !== undefined) columns.push({ column: "type", value: input.type });
    if (input.name !== undefined) columns.push({ column: "name", value: input.name });
    if (input.code !== undefined) columns.push({ column: "code", value: input.code });
    if (input.contactName !== undefined)
      columns.push({ column: "contact_name", value: input.contactName });
    if (input.email !== undefined) columns.push({ column: "email", value: input.email });
    if (input.phone !== undefined) columns.push({ column: "phone", value: input.phone });
    if (input.address !== undefined) columns.push({ column: "address", value: input.address });
    const setClause = columns.map((col, i) => `${col.column} = $${i + 3}`).join(", ");
    try {
      const result = await this.pool.query<Row>(
        `UPDATE partners SET ${setClause}
          WHERE tenant_id = $1 AND id = $2
          RETURNING id, tenant_id, type, name, code, contact_name, email, phone, address, created_at`,
        [tenantId, partnerId, ...columns.map((col) => col.value)],
      );
      const row = result.rows[0];
      if (!row) {
        throw new HttpException(
          { code: "NOT_FOUND", message: "partner not found" },
          HttpStatus.NOT_FOUND,
        );
      }
      return mapPartner(row);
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

  async remove(tenantId: string, partnerId: string): Promise<void> {
    const result = await this.pool.query(`DELETE FROM partners WHERE tenant_id = $1 AND id = $2`, [
      tenantId,
      partnerId,
    ]);
    if ((result.rowCount ?? 0) === 0) {
      throw new HttpException(
        { code: "NOT_FOUND", message: "partner not found" },
        HttpStatus.NOT_FOUND,
      );
    }
  }
}
