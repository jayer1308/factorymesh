import { Inject, Injectable, OnModuleDestroy } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  type AuditEntry,
  type CreateInvite,
  type CreateOrgUnit,
  type CreateTenant,
  type EventEnvelope,
  type Invite,
  type Membership,
  type MyMembershipsEntry,
  type OrgUnit,
  type OrgUnitKind,
  type Role,
  type SessionRevocationStatus,
  type Tenant,
  type UpdateOrgUnit,
  type UpdateTenant,
} from "@factorymesh/contracts";
import { PlatformApiError } from "./errors";
import {
  assertCanManageMembers,
  assertCanReadAudit,
  assertCanReadTenant,
  assertCanWriteTenant,
  assertPlatformAdmin,
  inviteExpiresAt,
  isInviteExpired,
  isPlatformAdmin,
  validateOrgUnitParent,
  type Actor,
} from "./permissions";

export const PG_POOL = "PG_POOL";

interface WriteOpts {
  correlationId?: string;
  reason?: string;
}

const toIso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : v);

function mapTenant(row: QueryResultRow): Tenant {
  return {
    id: row.id as string,
    code: row.code as string,
    name: row.name as string,
    createdAt: toIso(row.created_at as Date),
    updatedAt: toIso(row.updated_at as Date),
  };
}

function mapOrgUnit(row: QueryResultRow): OrgUnit {
  return {
    id: row.id as string,
    tenantId: row.tenant_id as string,
    kind: row.kind as OrgUnitKind,
    parentId: (row.parent_id as string | null) ?? null,
    name: row.name as string,
    code: row.code as string,
    createdAt: toIso(row.created_at as Date),
    updatedAt: toIso(row.updated_at as Date),
  };
}

function mapMembership(row: QueryResultRow): Membership {
  return {
    id: row.id as string,
    tenantId: (row.tenant_id as string | null) ?? null,
    keycloakUserId: row.keycloak_user_id as string,
    role: row.role as Role,
    status: row.status as "active" | "revoked",
    createdAt: toIso(row.created_at as Date),
    updatedAt: toIso(row.updated_at as Date),
  };
}

function mapInvite(row: QueryResultRow): Invite {
  return {
    id: row.id as string,
    tenantId: row.tenant_id as string,
    email: row.email as string,
    role: row.role as Role,
    token: row.token as string,
    expiresAt: toIso(row.expires_at as Date),
    acceptedAt: row.accepted_at ? toIso(row.accepted_at as Date) : null,
    createdAt: toIso(row.created_at as Date),
  };
}

function mapAudit(row: QueryResultRow): AuditEntry {
  return {
    id: row.id as string,
    tenantId: row.tenant_id as string,
    actorUserId: row.actor_user_id as string,
    actorRole: row.actor_role as string,
    action: row.action as string,
    resourceType: row.resource_type as string,
    resourceId: (row.resource_id as string | null) ?? null,
    reason: (row.reason as string | null) ?? null,
    correlationId: (row.correlation_id as string | null) ?? null,
    occurredAt: toIso(row.occurred_at as Date),
  };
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
 * Platform domain service: tenants, org tree, memberships, invites,
 * audit. Every write to memberships / invites / org-units also writes an
 * audit_log row; revokes and role changes also write an outbox row IN THE
 * SAME TRANSACTION as the state change (the relay publishes it later).
 */
@Injectable()
export class PlatformService implements OnModuleDestroy {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  async onModuleDestroy(): Promise<void> {
    await this.pool.end().catch(() => undefined);
  }

  // -- transactions + shared helpers -------------------------------------

  private async withTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async insertAudit(
    client: PoolClient,
    entry: {
      tenantId: string;
      actorUserId: string;
      actorRole: string;
      action: string;
      resourceType: string;
      resourceId?: string | null;
      reason?: string | null;
      correlationId?: string | null;
    },
  ): Promise<void> {
    await client.query(
      `INSERT INTO audit_log
         (tenant_id, actor_user_id, actor_role, action, resource_type,
          resource_id, reason, correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        entry.tenantId,
        entry.actorUserId,
        entry.actorRole,
        entry.action,
        entry.resourceType,
        entry.resourceId ?? null,
        entry.reason ?? null,
        entry.correlationId ?? null,
      ],
    );
  }

  private async insertOutbox(
    client: PoolClient,
    event: { eventType: string; aggregateId: string; envelope: EventEnvelope },
  ): Promise<void> {
    await client.query(
      `INSERT INTO outbox
         (event_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        event.envelope.eventId,
        "member",
        event.aggregateId,
        event.eventType,
        JSON.stringify(event.envelope),
      ],
    );
  }

  private memberEventEnvelope(
    eventType: "platform.member.revoked" | "platform.member.role_changed",
    tenantId: string,
    userId: string,
    revokedBy: string,
    reason: string | null,
    extra: Record<string, unknown> = {},
  ): EventEnvelope {
    const occurredAt = new Date().toISOString();
    return {
      eventId: randomUUID(),
      tenantId,
      aggregateId: userId,
      aggregateVersion: 1,
      eventVersion: 1,
      occurredAt,
      payload: { tenantId, userId, revokedBy, reason, occurredAt, ...extra },
    };
  }

  /**
   * Resolve the caller's membership for a tenant: the tenant-scoped row
   * wins; otherwise a global platform_admin row applies to every tenant.
   * Returns null when the user has no membership at all.
   */
  private async resolveActor(
    db: Pool | PoolClient,
    tenantId: string | null,
    userId: string,
  ): Promise<Actor | null> {
    const { rows } = await db.query(
      `SELECT id, tenant_id, role, status FROM memberships
        WHERE keycloak_user_id = $1
          AND (tenant_id = $2 OR tenant_id IS NULL)`,
      [userId, tenantId],
    );
    if (rows.length === 0) {
      return null;
    }
    const scoped = tenantId
      ? rows.find((r) => (r.tenant_id as string | null) === tenantId)
      : undefined;
    const global = rows.find((r) => (r.tenant_id as string | null) === null);
    const row = scoped ?? global;
    if (!row) {
      return null;
    }
    return {
      userId,
      tenantId: (row.tenant_id as string | null) ?? null,
      role: row.role as Role,
      status: row.status as "active" | "revoked",
    };
  }

  /** Actor for tenant-independent operations (create/list tenants). */
  private async resolveGlobalActor(userId: string): Promise<Actor | null> {
    const { rows } = await this.pool.query(
      `SELECT id, tenant_id, role, status FROM memberships
        WHERE keycloak_user_id = $1 AND tenant_id IS NULL`,
      [userId],
    );
    if (rows.length === 0) {
      return null;
    }
    const row = rows[0];
    return {
      userId,
      tenantId: null,
      role: row.role as Role,
      status: row.status as "active" | "revoked",
    };
  }

  private async requireActor(tenantId: string, userId: string): Promise<Actor> {
    const actor = await this.resolveActor(this.pool, tenantId, userId);
    if (!actor) {
      throw PlatformApiError.notMember();
    }
    if (actor.status === "revoked") {
      throw PlatformApiError.sessionRevoked();
    }
    return actor;
  }

  private async requireTenantExists(db: Pool | PoolClient, tenantId: string): Promise<void> {
    const { rows } = await db.query(`SELECT id FROM tenants WHERE id = $1`, [tenantId]);
    if (rows.length === 0) {
      throw PlatformApiError.notFound("Tenant not found");
    }
  }

  // -- tenants ------------------------------------------------------------

  async listTenants(userId: string): Promise<Tenant[]> {
    const actor = await this.resolveGlobalActor(userId);
    if (!actor || !isPlatformAdmin(actor) || actor.status !== "active") {
      throw PlatformApiError.roleForbidden("Only platform_admin may list tenants");
    }
    const { rows } = await this.pool.query(`SELECT * FROM tenants ORDER BY code`);
    return rows.map(mapTenant);
  }

  async createTenant(userId: string, input: CreateTenant, opts: WriteOpts = {}): Promise<Tenant> {
    const actor = await this.resolveGlobalActor(userId);
    if (!actor || !isPlatformAdmin(actor) || actor.status !== "active") {
      throw PlatformApiError.roleForbidden("Only platform_admin may create tenants");
    }
    try {
      const tenant = await this.withTx(async (client) => {
        const { rows } = await client.query(
          `INSERT INTO tenants (code, name) VALUES ($1, $2)
           RETURNING *`,
          [input.code, input.name],
        );
        const created = mapTenant(rows[0]);
        await this.insertAudit(client, {
          tenantId: created.id,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: "tenant.created",
          resourceType: "tenant",
          resourceId: created.id,
          correlationId: opts.correlationId,
        });
        return created;
      });
      return tenant;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw PlatformApiError.validation(`Tenant code ${input.code} already exists`);
      }
      throw err;
    }
  }

  async getTenant(userId: string, tenantId: string): Promise<Tenant> {
    const actor = await this.requireActor(tenantId, userId);
    assertCanReadTenant(actor, tenantId);
    const { rows } = await this.pool.query(`SELECT * FROM tenants WHERE id = $1`, [tenantId]);
    if (rows.length === 0) {
      throw PlatformApiError.notFound("Tenant not found");
    }
    return mapTenant(rows[0]);
  }

  async updateTenant(
    userId: string,
    tenantId: string,
    input: UpdateTenant,
    opts: WriteOpts = {},
  ): Promise<Tenant> {
    const actor = await this.resolveGlobalActor(userId);
    if (!actor) {
      throw PlatformApiError.notMember();
    }
    assertPlatformAdmin(actor);
    try {
      return await this.withTx(async (client) => {
        const { rows } = await client.query(
          `UPDATE tenants SET code = COALESCE($2, code), name = COALESCE($3, name),
             updated_at = now()
           WHERE id = $1 RETURNING *`,
          [tenantId, input.code ?? null, input.name ?? null],
        );
        if (rows.length === 0) {
          throw PlatformApiError.notFound("Tenant not found");
        }
        const updated = mapTenant(rows[0]);
        await this.insertAudit(client, {
          tenantId,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: "tenant.updated",
          resourceType: "tenant",
          resourceId: tenantId,
          correlationId: opts.correlationId,
        });
        return updated;
      });
    } catch (err) {
      if (err instanceof PlatformApiError) {
        throw err;
      }
      if (isUniqueViolation(err)) {
        throw PlatformApiError.validation(`Tenant code ${input.code} already exists`);
      }
      throw err;
    }
  }

  async deleteTenant(userId: string, tenantId: string, opts: WriteOpts = {}): Promise<void> {
    const actor = await this.resolveGlobalActor(userId);
    if (!actor) {
      throw PlatformApiError.notMember();
    }
    assertPlatformAdmin(actor);
    await this.withTx(async (client) => {
      const { rows } = await client.query(`SELECT id FROM tenants WHERE id = $1`, [tenantId]);
      if (rows.length === 0) {
        throw PlatformApiError.notFound("Tenant not found");
      }
      // Audit first; the row is cascade-deleted with the tenant, which is
      // acceptable — the tenant itself no longer exists to audit against.
      await this.insertAudit(client, {
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: "tenant.deleted",
        resourceType: "tenant",
        resourceId: tenantId,
        correlationId: opts.correlationId,
      });
      await client.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    });
  }

  // -- org units ----------------------------------------------------------

  async listOrgUnits(userId: string, tenantId: string, kind?: OrgUnitKind): Promise<OrgUnit[]> {
    const actor = await this.requireActor(tenantId, userId);
    assertCanReadTenant(actor, tenantId);
    const { rows } = kind
      ? await this.pool.query(
          `SELECT * FROM org_units WHERE tenant_id = $1 AND kind = $2 ORDER BY code`,
          [tenantId, kind],
        )
      : await this.pool.query(`SELECT * FROM org_units WHERE tenant_id = $1 ORDER BY code`, [
          tenantId,
        ]);
    return rows.map(mapOrgUnit);
  }

  async getOrgUnit(userId: string, tenantId: string, unitId: string): Promise<OrgUnit> {
    const actor = await this.requireActor(tenantId, userId);
    assertCanReadTenant(actor, tenantId);
    const { rows } = await this.pool.query(
      `SELECT * FROM org_units WHERE id = $1 AND tenant_id = $2`,
      [unitId, tenantId],
    );
    if (rows.length === 0) {
      throw PlatformApiError.notFound("Org unit not found");
    }
    return mapOrgUnit(rows[0]);
  }

  async createOrgUnit(
    userId: string,
    tenantId: string,
    input: CreateOrgUnit,
    opts: WriteOpts = {},
  ): Promise<OrgUnit> {
    const actor = await this.requireActor(tenantId, userId);
    assertCanWriteTenant(actor, tenantId);
    try {
      return await this.withTx(async (client) => {
        await this.requireTenantExists(client, tenantId);
        let parentKind: OrgUnitKind | null = null;
        if (input.parentId !== null) {
          const { rows } = await client.query(
            `SELECT kind FROM org_units WHERE id = $1 AND tenant_id = $2`,
            [input.parentId, tenantId],
          );
          if (rows.length === 0) {
            throw PlatformApiError.notFound("Parent org unit not found");
          }
          parentKind = rows[0].kind as OrgUnitKind;
        }
        validateOrgUnitParent(input.kind, input.parentId, parentKind);
        const { rows } = await client.query(
          `INSERT INTO org_units (tenant_id, kind, parent_id, name, code)
           VALUES ($1, $2, $3, $4, $5) RETURNING *`,
          [tenantId, input.kind, input.parentId, input.name, input.code],
        );
        const created = mapOrgUnit(rows[0]);
        await this.insertAudit(client, {
          tenantId,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: "org_unit.created",
          resourceType: "org_unit",
          resourceId: created.id,
          correlationId: opts.correlationId,
        });
        return created;
      });
    } catch (err) {
      if (err instanceof PlatformApiError) {
        throw err;
      }
      if (isUniqueViolation(err)) {
        throw PlatformApiError.validation(
          `Org unit code ${input.code} already exists in this tenant`,
        );
      }
      throw err;
    }
  }

  async updateOrgUnit(
    userId: string,
    tenantId: string,
    unitId: string,
    input: UpdateOrgUnit,
    opts: WriteOpts = {},
  ): Promise<OrgUnit> {
    const actor = await this.requireActor(tenantId, userId);
    assertCanWriteTenant(actor, tenantId);
    try {
      return await this.withTx(async (client) => {
        const { rows: existing } = await client.query(
          `SELECT * FROM org_units WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
          [unitId, tenantId],
        );
        if (existing.length === 0) {
          throw PlatformApiError.notFound("Org unit not found");
        }
        const current = mapOrgUnit(existing[0]);
        let parentId = current.parentId;
        if (input.parentId !== undefined) {
          parentId = input.parentId;
        }
        let parentKind: OrgUnitKind | null = null;
        if (parentId !== null) {
          if (parentId === unitId) {
            throw PlatformApiError.validation("An org unit cannot be its own parent");
          }
          const { rows } = await client.query(
            `SELECT id, kind, parent_id FROM org_units WHERE id = $1 AND tenant_id = $2`,
            [parentId, tenantId],
          );
          if (rows.length === 0) {
            throw PlatformApiError.notFound("Parent org unit not found");
          }
          parentKind = rows[0].kind as OrgUnitKind;
          // Walk up from the new parent: moving under one of our own
          // descendants would create a cycle.
          let cursor: { id: string; parent_id: string | null } = rows[0] as {
            id: string;
            parent_id: string | null;
          };
          for (let depth = 0; depth < 100 && cursor.parent_id !== null; depth++) {
            if (cursor.parent_id === unitId) {
              throw PlatformApiError.validation(
                "An org unit cannot be moved under its own descendant",
              );
            }
            const { rows: up } = await client.query(
              `SELECT id, parent_id FROM org_units WHERE id = $1 AND tenant_id = $2`,
              [cursor.parent_id, tenantId],
            );
            if (up.length === 0) {
              break;
            }
            cursor = up[0] as { id: string; parent_id: string | null };
          }
        }
        validateOrgUnitParent(current.kind, parentId, parentKind);
        const { rows } = await client.query(
          `UPDATE org_units
              SET parent_id = $2, name = COALESCE($3, name), code = COALESCE($4, code),
                  updated_at = now()
            WHERE id = $1 RETURNING *`,
          [unitId, parentId, input.name ?? null, input.code ?? null],
        );
        const updated = mapOrgUnit(rows[0]);
        await this.insertAudit(client, {
          tenantId,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: "org_unit.updated",
          resourceType: "org_unit",
          resourceId: unitId,
          correlationId: opts.correlationId,
        });
        return updated;
      });
    } catch (err) {
      if (err instanceof PlatformApiError) {
        throw err;
      }
      if (isUniqueViolation(err)) {
        throw PlatformApiError.validation(
          `Org unit code ${input.code} already exists in this tenant`,
        );
      }
      throw err;
    }
  }

  async deleteOrgUnit(
    userId: string,
    tenantId: string,
    unitId: string,
    opts: WriteOpts = {},
  ): Promise<void> {
    const actor = await this.requireActor(tenantId, userId);
    assertCanWriteTenant(actor, tenantId);
    await this.withTx(async (client) => {
      const { rows } = await client.query(
        `SELECT id FROM org_units WHERE id = $1 AND tenant_id = $2`,
        [unitId, tenantId],
      );
      if (rows.length === 0) {
        throw PlatformApiError.notFound("Org unit not found");
      }
      const { rows: children } = await client.query(
        `SELECT id FROM org_units WHERE parent_id = $1 LIMIT 1`,
        [unitId],
      );
      if (children.length > 0) {
        throw PlatformApiError.validation("Org unit has children and cannot be deleted");
      }
      await client.query(`DELETE FROM org_units WHERE id = $1`, [unitId]);
      await this.insertAudit(client, {
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: "org_unit.deleted",
        resourceType: "org_unit",
        resourceId: unitId,
        correlationId: opts.correlationId,
      });
    });
  }

  // -- members ------------------------------------------------------------

  async listMembers(userId: string, tenantId: string): Promise<Membership[]> {
    const actor = await this.requireActor(tenantId, userId);
    assertCanManageMembers(actor, tenantId);
    const { rows } = await this.pool.query(
      `SELECT * FROM memberships WHERE tenant_id = $1 ORDER BY created_at`,
      [tenantId],
    );
    return rows.map(mapMembership);
  }

  async addMember(
    userId: string,
    tenantId: string,
    input: { keycloakUserId: string; role: Role },
    opts: WriteOpts = {},
  ): Promise<Membership> {
    const actor = await this.requireActor(tenantId, userId);
    assertCanManageMembers(actor, tenantId);
    if (input.role === "platform_admin") {
      throw PlatformApiError.validation("platform_admin is global, not tenant-scoped");
    }
    return this.withTx(async (client) => {
      await this.requireTenantExists(client, tenantId);
      const { rows: existing } = await client.query(
        `SELECT * FROM memberships WHERE tenant_id = $1 AND keycloak_user_id = $2`,
        [tenantId, input.keycloakUserId],
      );
      let member: Membership;
      if (existing.length > 0) {
        const current = mapMembership(existing[0]);
        if (current.status === "active") {
          throw PlatformApiError.validation("User is already a member of this tenant");
        }
        // Reactivate a previously revoked membership with the new role.
        const { rows } = await client.query(
          `UPDATE memberships SET role = $2, status = 'active', updated_at = now()
           WHERE id = $1 RETURNING *`,
          [current.id, input.role],
        );
        member = mapMembership(rows[0]);
      } else {
        const { rows } = await client.query(
          `INSERT INTO memberships (tenant_id, keycloak_user_id, role)
           VALUES ($1, $2, $3) RETURNING *`,
          [tenantId, input.keycloakUserId, input.role],
        );
        member = mapMembership(rows[0]);
      }
      await this.insertAudit(client, {
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: "member.added",
        resourceType: "member",
        resourceId: member.id,
        correlationId: opts.correlationId,
      });
      return member;
    });
  }

  async changeMemberRole(
    userId: string,
    tenantId: string,
    memberId: string,
    role: Role,
    opts: WriteOpts = {},
  ): Promise<Membership> {
    const actor = await this.requireActor(tenantId, userId);
    assertCanManageMembers(actor, tenantId);
    if (role === "platform_admin") {
      throw PlatformApiError.validation("platform_admin is global, not tenant-scoped");
    }
    return this.withTx(async (client) => {
      const { rows } = await client.query(
        `SELECT * FROM memberships WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [memberId, tenantId],
      );
      if (rows.length === 0) {
        throw PlatformApiError.notFound("Member not found");
      }
      const current = mapMembership(rows[0]);
      if (current.status === "revoked") {
        throw PlatformApiError.validation("Cannot change the role of a revoked member");
      }
      const { rows: updated } = await client.query(
        `UPDATE memberships SET role = $2, updated_at = now()
         WHERE id = $1 RETURNING *`,
        [memberId, role],
      );
      const member = mapMembership(updated[0]);
      await this.insertAudit(client, {
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: "member.role_changed",
        resourceType: "member",
        resourceId: memberId,
        reason: opts.reason ?? null,
        correlationId: opts.correlationId,
      });
      // Outbox IN THE SAME TRANSACTION as the role change.
      await this.insertOutbox(client, {
        eventType: "platform.member.role_changed",
        aggregateId: member.keycloakUserId,
        envelope: this.memberEventEnvelope(
          "platform.member.role_changed",
          tenantId,
          member.keycloakUserId,
          actor.userId,
          opts.reason ?? null,
          { role },
        ),
      });
      return member;
    });
  }

  async revokeMember(
    userId: string,
    tenantId: string,
    memberId: string,
    opts: WriteOpts = {},
  ): Promise<Membership> {
    const actor = await this.requireActor(tenantId, userId);
    assertCanManageMembers(actor, tenantId);
    return this.withTx(async (client) => {
      const { rows } = await client.query(
        `SELECT * FROM memberships WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [memberId, tenantId],
      );
      if (rows.length === 0) {
        throw PlatformApiError.notFound("Member not found");
      }
      const current = mapMembership(rows[0]);
      if (current.status === "revoked") {
        // Idempotent: a re-revoke returns the revoked membership without
        // emitting a second event.
        return current;
      }
      const { rows: updated } = await client.query(
        `UPDATE memberships SET status = 'revoked', updated_at = now()
         WHERE id = $1 RETURNING *`,
        [memberId],
      );
      const member = mapMembership(updated[0]);
      await this.insertAudit(client, {
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: "member.revoked",
        resourceType: "member",
        resourceId: memberId,
        reason: opts.reason ?? null,
        correlationId: opts.correlationId,
      });
      // Outbox IN THE SAME TRANSACTION as the revoke.
      await this.insertOutbox(client, {
        eventType: "platform.member.revoked",
        aggregateId: member.keycloakUserId,
        envelope: this.memberEventEnvelope(
          "platform.member.revoked",
          tenantId,
          member.keycloakUserId,
          actor.userId,
          opts.reason ?? null,
        ),
      });
      return member;
    });
  }

  // -- invites ------------------------------------------------------------

  async createInvite(
    userId: string,
    tenantId: string,
    input: CreateInvite,
    opts: WriteOpts = {},
  ): Promise<Invite> {
    const actor = await this.requireActor(tenantId, userId);
    assertCanManageMembers(actor, tenantId);
    return this.withTx(async (client) => {
      await this.requireTenantExists(client, tenantId);
      const token = randomUUID();
      const expiresAt = inviteExpiresAt(new Date());
      const { rows } = await client.query(
        `INSERT INTO invites (tenant_id, email, role, token, expires_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [tenantId, input.email, input.role, token, expiresAt.toISOString()],
      );
      const invite = mapInvite(rows[0]);
      await this.insertAudit(client, {
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: "invite.created",
        resourceType: "invite",
        resourceId: invite.id,
        correlationId: opts.correlationId,
      });
      return invite;
    });
  }

  async acceptInvite(userId: string, token: string, opts: WriteOpts = {}): Promise<Membership> {
    return this.withTx(async (client) => {
      const { rows } = await client.query(`SELECT * FROM invites WHERE token = $1 FOR UPDATE`, [
        token,
      ]);
      if (rows.length === 0) {
        throw PlatformApiError.notFound("Invite not found");
      }
      const invite = mapInvite(rows[0]);
      if (invite.acceptedAt !== null) {
        throw PlatformApiError.validation("Invite has already been accepted");
      }
      if (isInviteExpired(new Date(invite.expiresAt))) {
        throw PlatformApiError.inviteExpired();
      }
      const { rows: existing } = await client.query(
        `SELECT * FROM memberships WHERE tenant_id = $1 AND keycloak_user_id = $2`,
        [invite.tenantId, userId],
      );
      let member: Membership;
      if (existing.length > 0) {
        const current = mapMembership(existing[0]);
        if (current.status === "active") {
          member = current;
        } else {
          const { rows: reactivated } = await client.query(
            `UPDATE memberships SET role = $2, status = 'active', updated_at = now()
             WHERE id = $1 RETURNING *`,
            [current.id, invite.role],
          );
          member = mapMembership(reactivated[0]);
        }
      } else {
        const { rows: created } = await client.query(
          `INSERT INTO memberships (tenant_id, keycloak_user_id, role)
           VALUES ($1, $2, $3) RETURNING *`,
          [invite.tenantId, userId, invite.role],
        );
        member = mapMembership(created[0]);
      }
      await client.query(`UPDATE invites SET accepted_at = now() WHERE id = $1`, [invite.id]);
      // Actor role for the audit row: the invite's role (the user has no
      // membership yet at accept time).
      await this.insertAudit(client, {
        tenantId: invite.tenantId,
        actorUserId: userId,
        actorRole: invite.role,
        action: "invite.accepted",
        resourceType: "invite",
        resourceId: invite.id,
        correlationId: opts.correlationId,
      });
      return member;
    });
  }

  // -- sessions + me + audit ----------------------------------------------

  async revokeSessions(
    userId: string,
    tenantId: string,
    targetUserId: string,
    opts: WriteOpts = {},
  ): Promise<void> {
    const actor = await this.requireActor(tenantId, userId);
    assertCanManageMembers(actor, tenantId);
    await this.withTx(async (client) => {
      const { rows } = await client.query(
        `SELECT id FROM memberships WHERE tenant_id = $1 AND keycloak_user_id = $2`,
        [tenantId, targetUserId],
      );
      if (rows.length === 0) {
        throw PlatformApiError.notFound("Member not found");
      }
      await this.insertAudit(client, {
        tenantId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: "session.revoked",
        resourceType: "member",
        resourceId: rows[0].id as string,
        reason: opts.reason ?? null,
        correlationId: opts.correlationId,
      });
      // Durable read model for the revocation, in the SAME transaction:
      // the BFF checks this table synchronously on each authenticated
      // request, so the revocation takes effect on the very next request
      // (AC-3) instead of waiting for the async outbox -> BullMQ ->
      // consumer path. The outbox event below remains the durable
      // propagation; this row is the synchronous read model for it.
      await client.query(
        `INSERT INTO session_revocations
           (tenant_id, keycloak_user_id, reason, correlation_id)
         VALUES ($1, $2, $3, $4)`,
        [tenantId, targetUserId, opts.reason ?? null, opts.correlationId ?? null],
      );
      // Outbox IN THE SAME TRANSACTION; the BFF consumer deletes the
      // user's sessions when it processes this event.
      await this.insertOutbox(client, {
        eventType: "platform.member.revoked",
        aggregateId: targetUserId,
        envelope: this.memberEventEnvelope(
          "platform.member.revoked",
          tenantId,
          targetUserId,
          actor.userId,
          opts.reason ?? null,
        ),
      });
    });
  }

  async getMyMembership(
    userId: string,
    tenantId: string,
  ): Promise<{ userId: string; tenantId: string; role: Role }> {
    const actor = await this.resolveActor(this.pool, tenantId, userId);
    if (!actor) {
      throw PlatformApiError.notMember();
    }
    if (actor.status === "revoked") {
      throw PlatformApiError.sessionRevoked();
    }
    return { userId, tenantId, role: actor.role };
  }

  /**
   * The caller's own session-revocation status in a tenant (GET
   * /tenants/:tenantId/sessions/me/revoked, used by the BFF on every
   * authenticated request). A revoked membership throws SESSION_REVOKED,
   * like getMyMembership — the BFF treats that as a dead session too.
   * Returns the latest revocation, or revoked=false when the user has
   * no session revocation in the tenant.
   */
  async getMySessionRevocation(
    userId: string,
    tenantId: string,
  ): Promise<SessionRevocationStatus> {
    const actor = await this.resolveActor(this.pool, tenantId, userId);
    if (!actor) {
      throw PlatformApiError.notMember();
    }
    if (actor.status === "revoked") {
      throw PlatformApiError.sessionRevoked();
    }
    const { rows } = await this.pool.query(
      `SELECT revoked_at FROM session_revocations
        WHERE tenant_id = $1 AND keycloak_user_id = $2
        ORDER BY revoked_at DESC LIMIT 1`,
      [tenantId, userId],
    );
    if (rows.length === 0) {
      return { revoked: false, revokedAt: null };
    }
    const revokedAt = rows[0].revoked_at as Date | string;
    return {
      revoked: true,
      revokedAt:
        revokedAt instanceof Date ? revokedAt.toISOString() : String(revokedAt),
    };
  }

  /**
   * All ACTIVE memberships of a user across tenants (GET /api/v1/members/me,
   * used by the BFF at login). Revoked memberships are excluded. The global
   * platform_admin membership has tenantId/tenantCode/tenantName null.
   */
  async listMyMemberships(userId: string): Promise<MyMembershipsEntry[]> {
    const { rows } = await this.pool.query(
      `SELECT m.tenant_id, m.role, t.code AS tenant_code, t.name AS tenant_name
         FROM memberships m LEFT JOIN tenants t ON t.id = m.tenant_id
        WHERE m.keycloak_user_id = $1 AND m.status = 'active'
        ORDER BY m.created_at`,
      [userId],
    );
    return rows.map((row) => ({
      tenantId: (row.tenant_id as string | null) ?? null,
      tenantCode: (row.tenant_code as string | null) ?? null,
      tenantName: (row.tenant_name as string | null) ?? null,
      role: row.role as Role,
    }));
  }

  async listAudit(userId: string, tenantId: string, limit = 100): Promise<AuditEntry[]> {
    const actor = await this.requireActor(tenantId, userId);
    assertCanReadAudit(actor, tenantId);
    const safeLimit = Math.min(Math.max(limit, 1), 500);
    const { rows } = await this.pool.query(
      `SELECT * FROM audit_log WHERE tenant_id = $1
        ORDER BY occurred_at DESC LIMIT $2`,
      [tenantId, safeLimit],
    );
    return rows.map(mapAudit);
  }
}
