import type { OrgUnitKind, Role } from "@factorymesh/contracts";
import { ALLOWED_PARENT_KINDS, INVITE_TTL_MS } from "@factorymesh/contracts";
import { PlatformApiError } from "./errors";

/**
 * Pure permission + validation helpers for the platform service.
 * Kept free of Nest/DB so they are unit-testable in isolation.
 */

export interface Actor {
  userId: string;
  /** Null tenantId = the global platform_admin membership. */
  tenantId: string | null;
  role: Role;
  status: "active" | "revoked";
}

export function isPlatformAdmin(actor: Actor): boolean {
  return actor.role === "platform_admin" && actor.tenantId === null;
}

/** Actor belongs to this tenant (active membership). Platform admins pass for every tenant. */
export function isTenantMember(actor: Actor, tenantId: string): boolean {
  return isPlatformAdmin(actor) || (actor.tenantId === tenantId && actor.status === "active");
}

function assertMemberOrThrow(actor: Actor, tenantId: string): void {
  if (actor.tenantId === tenantId && actor.status === "revoked") {
    throw PlatformApiError.sessionRevoked();
  }
  if (!isTenantMember(actor, tenantId)) {
    throw PlatformApiError.notMember();
  }
}

/** Any active member (any role) may read tenant-scoped data. */
export function assertCanReadTenant(actor: Actor, tenantId: string): void {
  assertMemberOrThrow(actor, tenantId);
}

/**
 * M1 matrix: only company_admin writes the org tree of their own tenant.
 * platform_admin manages tenants/memberships/audit, not the org tree.
 */
export function assertCanWriteTenant(actor: Actor, tenantId: string): void {
  assertMemberOrThrow(actor, tenantId);
  if (actor.role !== "company_admin") {
    throw PlatformApiError.roleForbidden("Only company_admin may modify the org tree");
  }
}

/** Membership management: platform_admin (any tenant) or company_admin (own tenant). */
export function assertCanManageMembers(actor: Actor, tenantId: string): void {
  assertMemberOrThrow(actor, tenantId);
  if (!isPlatformAdmin(actor) && actor.role !== "company_admin") {
    throw PlatformApiError.roleForbidden(
      "Only platform_admin or company_admin may manage memberships",
    );
  }
}

/** Audit reads: platform_admin (any tenant) or company_admin (own tenant). */
export function assertCanReadAudit(actor: Actor, tenantId: string): void {
  assertCanManageMembers(actor, tenantId);
}

export function assertPlatformAdmin(actor: Actor): void {
  if (!isPlatformAdmin(actor)) {
    throw PlatformApiError.roleForbidden("Only platform_admin may perform this action");
  }
}

/**
 * Enforce the org-unit parent rules (M1):
 * branch parent must be null; factory parent must be a branch;
 * warehouse parent must be a branch or factory; location parent must be
 * a warehouse. `parentKind` is the kind of the referenced parent unit
 * (null when parentId is null).
 */
export function validateOrgUnitParent(
  kind: OrgUnitKind,
  parentId: string | null,
  parentKind: OrgUnitKind | null,
): void {
  if (kind === "branch") {
    if (parentId !== null) {
      throw PlatformApiError.validation("A branch must not have a parent");
    }
    return;
  }
  if (parentId === null) {
    throw PlatformApiError.validation(`A ${kind} must have a parent`);
  }
  const allowed = ALLOWED_PARENT_KINDS[kind];
  if (!allowed || parentKind === null || !allowed.includes(parentKind)) {
    throw PlatformApiError.validation(
      `A ${kind} parent must be ${allowed?.join(" or ") ?? "none"}, got ${parentKind ?? "none"}`,
    );
  }
}

/** Invites expire 7 days after creation (INVITE_TTL_MS). */
export function isInviteExpired(expiresAt: Date, now: Date = new Date()): boolean {
  return expiresAt.getTime() <= now.getTime();
}

export function inviteExpiresAt(createdAt: Date = new Date()): Date {
  return new Date(createdAt.getTime() + INVITE_TTL_MS);
}
