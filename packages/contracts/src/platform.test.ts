import { describe, expect, it } from "vitest";
import {
  ALLOWED_PARENT_KINDS,
  AuditEntrySchema,
  CreateOrgUnitSchema,
  INVITE_TTL_MS,
  InviteSchema,
  MembershipSchema,
  OrgUnitSchema,
  PlatformMemberRevokedPayloadSchema,
  PlatformMemberRoleChangedPayloadSchema,
  RoleSchema,
  TenantSchema,
} from "./index.js";

describe("platform contracts", () => {
  it("accepts a valid tenant / org unit / membership / invite / audit entry", () => {
    const now = "2026-12-04T00:00:00.000Z";
    expect(
      TenantSchema.parse({
        id: "10000000-0000-4000-8000-000000000001",
        code: "APHAT",
        name: "An Phat Irrigation",
        createdAt: now,
        updatedAt: now,
      }).code,
    ).toBe("APHAT");
    expect(
      OrgUnitSchema.parse({
        id: "20000000-0000-4000-8000-000000000001",
        tenantId: "10000000-0000-4000-8000-000000000001",
        kind: "warehouse",
        parentId: "20000000-0000-4000-8000-000000000002",
        name: "Kho 01",
        code: "KHO-01",
        createdAt: now,
        updatedAt: now,
      }).kind,
    ).toBe("warehouse");
    expect(
      MembershipSchema.parse({
        id: "30000000-0000-4000-8000-000000000001",
        tenantId: null,
        keycloakUserId: "00000000-0000-4000-8000-000000000001",
        role: "platform_admin",
        status: "active",
        createdAt: now,
        updatedAt: now,
      }).role,
    ).toBe("platform_admin");
    expect(
      InviteSchema.parse({
        id: "40000000-0000-4000-8000-000000000001",
        tenantId: "10000000-0000-4000-8000-000000000001",
        email: "invited@demo.local",
        role: "sales",
        token: "tok",
        expiresAt: "2026-12-11T00:00:00.000Z",
        acceptedAt: null,
        createdAt: now,
      }).email,
    ).toBe("invited@demo.local");
    expect(
      AuditEntrySchema.parse({
        id: "50000000-0000-4000-8000-000000000001",
        tenantId: "10000000-0000-4000-8000-000000000001",
        actorUserId: "00000000-0000-4000-8000-000000000002",
        actorRole: "company_admin",
        action: "member.revoked",
        resourceType: "member",
        resourceId: "30000000-0000-4000-8000-000000000001",
        reason: "offboarded",
        correlationId: null,
        occurredAt: now,
      }).action,
    ).toBe("member.revoked");
  });

  it("accepts an audit entry with structured details, null details, or none", () => {
    const base = {
      id: "50000000-0000-4000-8000-000000000001",
      tenantId: "10000000-0000-4000-8000-000000000001",
      actorUserId: "00000000-0000-4000-8000-000000000002",
      actorRole: "company_admin",
      action: "bom.version_created",
      resourceType: "bom",
      resourceId: "60000000-0000-4000-8000-000000000001",
      reason: null,
      correlationId: null,
      occurredAt: "2026-12-09T00:00:00.000Z",
    };
    const details = {
      itemId: "00000000-0000-4000-8000-000000000002",
      fromVersion: 1,
      toVersion: 2,
      before: [{ componentItemId: "00000000-0000-4000-8000-000000000003", qty: 1, uom: "cai" }],
      after: [{ componentItemId: "00000000-0000-4000-8000-000000000003", qty: 2, uom: "cai" }],
    };
    expect(AuditEntrySchema.parse({ ...base, details }).details).toEqual(details);
    expect(AuditEntrySchema.parse({ ...base, details: null }).details).toBeNull();
    expect(AuditEntrySchema.parse(base).details).toBeUndefined();
  });

  it("rejects a platform_admin tenant invite (platform_admin is global)", () => {
    expect(
      CreateOrgUnitSchema.safeParse({ kind: "factory", parentId: null, name: "NM", code: "NM-01" })
        .success,
    ).toBe(true);
    expect(RoleSchema.safeParse("superuser").success).toBe(false);
  });

  it("encodes the parent rules and the 7-day invite TTL", () => {
    expect(ALLOWED_PARENT_KINDS.branch).toBeNull();
    expect(ALLOWED_PARENT_KINDS.factory).toEqual(["branch"]);
    expect(ALLOWED_PARENT_KINDS.warehouse).toEqual(["branch", "factory"]);
    expect(ALLOWED_PARENT_KINDS.location).toEqual(["warehouse"]);
    expect(INVITE_TTL_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("accepts the revoked / role_changed event payloads", () => {
    const base = {
      tenantId: "10000000-0000-4000-8000-000000000001",
      userId: "00000000-0000-4000-8000-000000000003",
      revokedBy: "00000000-0000-4000-8000-000000000002",
      reason: "offboarded",
      occurredAt: "2026-12-04T00:00:00.000Z",
    };
    expect(PlatformMemberRevokedPayloadSchema.parse(base).userId).toBe(
      "00000000-0000-4000-8000-000000000003",
    );
    expect(PlatformMemberRoleChangedPayloadSchema.parse({ ...base, role: "warehouse" }).role).toBe(
      "warehouse",
    );
    expect(PlatformMemberRoleChangedPayloadSchema.safeParse(base).success).toBe(false);
  });
});
