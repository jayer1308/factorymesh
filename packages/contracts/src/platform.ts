import { z } from "zod";

/**
 * Platform contracts (M1): tenants, org tree, memberships, invites, audit.
 * Business roles live in the app (platform DB), NOT in Keycloak (ADR-003).
 */

/** Every business role in the system. `customer`/`supplier` are partner-scoped and NOT implemented as user roles in M1. */
export const RoleSchema = z.enum([
  "platform_admin",
  "company_admin",
  "sales",
  "purchasing",
  "warehouse",
  "production",
  "quality",
  "maintenance",
  "delivery",
  "finance",
  "approver",
  "executive",
  "customer",
  "supplier",
]);
export type Role = z.infer<typeof RoleSchema>;

/** Roles allowed to write (org tree / catalog / memberships) inside their own tenant in M1. */
export const WRITABLE_ROLES: readonly Role[] = ["company_admin"] as const;

/** Roles that are read-only inside their own tenant in M1. */
export const READ_ONLY_ROLES: readonly Role[] = [
  "sales",
  "purchasing",
  "warehouse",
  "production",
  "quality",
  "maintenance",
  "delivery",
  "finance",
  "approver",
  "executive",
] as const;

/** Roles that may be granted by a tenant invite / membership add. platform_admin is global, never tenant-scoped. */
export const TENANT_ROLES: readonly Role[] = [
  "company_admin",
  "sales",
  "purchasing",
  "warehouse",
  "production",
  "quality",
  "maintenance",
  "delivery",
  "finance",
  "approver",
  "executive",
] as const;

export const TenantSchema = z.object({
  id: z.string().uuid(),
  code: z.string().min(1),
  name: z.string().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Tenant = z.infer<typeof TenantSchema>;

export const CreateTenantSchema = z.object({
  code: z.string().min(1).max(32),
  name: z.string().min(1).max(200),
});
export type CreateTenant = z.infer<typeof CreateTenantSchema>;

export const UpdateTenantSchema = z.object({
  code: z.string().min(1).max(32).optional(),
  name: z.string().min(1).max(200).optional(),
});
export type UpdateTenant = z.infer<typeof UpdateTenantSchema>;

export const OrgUnitKindSchema = z.enum(["branch", "factory", "warehouse", "location"]);
export type OrgUnitKind = z.infer<typeof OrgUnitKindSchema>;

/**
 * Parent rules (enforced server-side, M1): branch parent must be null;
 * factory parent must be a branch; warehouse parent must be a branch or
 * factory; location parent must be a warehouse.
 */
export const ALLOWED_PARENT_KINDS: Record<OrgUnitKind, readonly OrgUnitKind[] | null> = {
  branch: null,
  factory: ["branch"],
  warehouse: ["branch", "factory"],
  location: ["warehouse"],
};

export const OrgUnitSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  kind: OrgUnitKindSchema,
  parentId: z.string().uuid().nullable(),
  name: z.string().min(1),
  code: z.string().min(1),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type OrgUnit = z.infer<typeof OrgUnitSchema>;

export const CreateOrgUnitSchema = z.object({
  kind: OrgUnitKindSchema,
  parentId: z.string().uuid().nullable(),
  name: z.string().min(1).max(200),
  code: z.string().min(1).max(64),
});
export type CreateOrgUnit = z.infer<typeof CreateOrgUnitSchema>;

export const UpdateOrgUnitSchema = z.object({
  parentId: z.string().uuid().nullable().optional(),
  name: z.string().min(1).max(200).optional(),
  code: z.string().min(1).max(64).optional(),
});
export type UpdateOrgUnit = z.infer<typeof UpdateOrgUnitSchema>;

export const MembershipStatusSchema = z.enum(["active", "revoked"]);
export type MembershipStatus = z.infer<typeof MembershipStatusSchema>;

export const MembershipSchema = z.object({
  id: z.string().uuid(),
  /** Null for the global platform_admin membership. */
  tenantId: z.string().uuid().nullable(),
  keycloakUserId: z.string().min(1),
  role: RoleSchema,
  status: MembershipStatusSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Membership = z.infer<typeof MembershipSchema>;

export const AddMemberSchema = z.object({
  keycloakUserId: z.string().min(1),
  role: z.enum(TENANT_ROLES as [Role, ...Role[]]),
});
export type AddMember = z.infer<typeof AddMemberSchema>;

export const ChangeMemberRoleSchema = z.object({
  role: z.enum(TENANT_ROLES as [Role, ...Role[]]),
});
export type ChangeMemberRole = z.infer<typeof ChangeMemberRoleSchema>;

/** What GET /tenants/:tenantId/members/me returns. */
export const MyMembershipSchema = z.object({
  userId: z.string().min(1),
  tenantId: z.string().uuid(),
  role: RoleSchema,
});
export type MyMembership = z.infer<typeof MyMembershipSchema>;

/**
 * One entry of GET /api/v1/members/me: an active membership of token.sub.
 * tenantId is null for the global platform_admin membership.
 */
export const MyMembershipsEntrySchema = z.object({
  tenantId: z.string().uuid().nullable(),
  tenantCode: z.string().min(1).nullable(),
  tenantName: z.string().min(1).nullable(),
  role: RoleSchema,
});
export type MyMembershipsEntry = z.infer<typeof MyMembershipsEntrySchema>;

export const InviteSchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  email: z.string().email(),
  role: RoleSchema,
  token: z.string().min(1),
  expiresAt: z.string().datetime(),
  acceptedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type Invite = z.infer<typeof InviteSchema>;

export const CreateInviteSchema = z.object({
  email: z.string().email(),
  role: z.enum(TENANT_ROLES as [Role, ...Role[]]),
});
export type CreateInvite = z.infer<typeof CreateInviteSchema>;

/** Invites expire 7 days after creation. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const AuditEntrySchema = z.object({
  id: z.string().uuid(),
  tenantId: z.string().uuid(),
  actorUserId: z.string().min(1),
  actorRole: z.string().min(1),
  action: z.string().min(1),
  resourceType: z.string().min(1),
  resourceId: z.string().nullable(),
  reason: z.string().nullable(),
  correlationId: z.string().nullable(),
  occurredAt: z.string().datetime(),
  /**
   * Structured extra payload of the audited change (e.g. BOM
   * before/after material lines, intervention 3). Null for entries
   * written before the details column existed; optional so producers
   * that do not emit it stay valid.
   */
  details: z.record(z.string(), z.unknown()).nullable().optional(),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export const RevokeSessionSchema = z.object({
  reason: z.string().max(500).optional(),
});
export type RevokeSession = z.infer<typeof RevokeSessionSchema>;

/**
 * Caller's own session-revocation status in a tenant
 * (GET /tenants/:tenantId/sessions/me/revoked). `revokedAt` is the latest
 * revocation time, null when the user has no session revocation in the
 * tenant. The BFF compares it with the session's login time so a
 * revocation takes effect on the very next request (AC-3).
 */
export const SessionRevocationStatusSchema = z.object({
  revoked: z.boolean(),
  revokedAt: z.string().datetime().nullable(),
});
export type SessionRevocationStatus = z.infer<typeof SessionRevocationStatusSchema>;

/** platform.member.revoked v1 payload. */
export const PlatformMemberRevokedPayloadSchema = z.object({
  tenantId: z.string().uuid(),
  userId: z.string().min(1),
  revokedBy: z.string().min(1),
  reason: z.string().nullable(),
  occurredAt: z.string().datetime(),
});
export type PlatformMemberRevokedPayload = z.infer<typeof PlatformMemberRevokedPayloadSchema>;

/** platform.member.role_changed v1 payload (same shape as revoked, plus the new role). */
export const PlatformMemberRoleChangedPayloadSchema = PlatformMemberRevokedPayloadSchema.extend({
  role: RoleSchema,
});
export type PlatformMemberRoleChangedPayload = z.infer<
  typeof PlatformMemberRoleChangedPayloadSchema
>;
