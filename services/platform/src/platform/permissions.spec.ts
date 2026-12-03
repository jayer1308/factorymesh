import { describe, expect, it } from "vitest";
import { PlatformApiError } from "./errors";
import {
  assertCanManageMembers,
  assertCanReadTenant,
  assertCanWriteTenant,
  inviteExpiresAt,
  isInviteExpired,
  validateOrgUnitParent,
  type Actor,
} from "./permissions";

/** Run fn, expect a PlatformApiError, and return its contract code. */
function errorCode(fn: () => void): string {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(PlatformApiError);
    return (err as PlatformApiError).code;
  }
  throw new Error("expected a PlatformApiError but nothing was thrown");
}

const companyAdmin: Actor = {
  userId: "admin-1",
  tenantId: "10000000-0000-4000-8000-000000000001",
  role: "company_admin",
  status: "active",
};
const sales: Actor = { ...companyAdmin, userId: "sales-1", role: "sales" };
const executive: Actor = { ...companyAdmin, userId: "exec-1", role: "executive" };
const platformAdmin: Actor = {
  userId: "00000000-0000-4000-8000-000000000001",
  tenantId: null,
  role: "platform_admin",
  status: "active",
};
const otherTenantAdmin: Actor = {
  ...companyAdmin,
  userId: "admin-2",
  tenantId: "10000000-0000-4000-8000-000000000002",
};
const revokedAdmin: Actor = { ...companyAdmin, status: "revoked" };
const T1 = "10000000-0000-4000-8000-000000000001";

describe("validateOrgUnitParent (parent rules)", () => {
  it.each([
    ["branch", null, null],
    ["factory", "x", "branch"],
    ["warehouse", "x", "branch"],
    ["warehouse", "x", "factory"],
    ["location", "x", "warehouse"],
  ] as const)("accepts %s under %s", (kind, parentId, parentKind) => {
    expect(() => validateOrgUnitParent(kind, parentId, parentKind)).not.toThrow();
  });

  it.each([
    ["branch", "x", "branch", "A branch must not have a parent"],
    ["factory", null, null, "A factory must have a parent"],
    ["factory", "x", "factory", "A factory parent must be branch"],
    ["factory", "x", "warehouse", "A factory parent must be branch"],
    ["warehouse", "x", "location", "A warehouse parent must be branch or factory"],
    ["warehouse", null, null, "A warehouse must have a parent"],
    ["location", "x", "branch", "A location parent must be warehouse"],
    ["location", "x", "factory", "A location parent must be warehouse"],
    ["location", null, null, "A location must have a parent"],
  ] as const)("rejects %s under %s", (kind, parentId, parentKind, message) => {
    expect(() => validateOrgUnitParent(kind, parentId, parentKind)).toThrow(message);
  });
});

describe("role enforcement (M1 permission matrix)", () => {
  it("company_admin can write their own tenant's org tree", () => {
    expect(() => assertCanWriteTenant(companyAdmin, T1)).not.toThrow();
  });

  it.each([
    ["sales", sales],
    ["executive", executive],
    ["platform_admin", platformAdmin],
    ["other tenant's company_admin", otherTenantAdmin],
  ])("%s cannot write the org tree", (_label, actor) => {
    expect(() => assertCanWriteTenant(actor, T1)).toThrow();
  });

  it("read-only roles can read their own tenant", () => {
    expect(() => assertCanReadTenant(sales, T1)).not.toThrow();
    expect(() => assertCanReadTenant(executive, T1)).not.toThrow();
  });

  it("platform_admin can read any tenant", () => {
    expect(() => assertCanReadTenant(platformAdmin, T1)).not.toThrow();
  });

  it("a member of another tenant cannot read this tenant", () => {
    expect(errorCode(() => assertCanReadTenant(otherTenantAdmin, T1))).toBe("NOT_MEMBER");
  });

  it("a revoked member is refused with SESSION_REVOKED, not NOT_MEMBER", () => {
    expect(errorCode(() => assertCanReadTenant(revokedAdmin, T1))).toBe("SESSION_REVOKED");
    expect(errorCode(() => assertCanWriteTenant(revokedAdmin, T1))).toBe("SESSION_REVOKED");
  });

  it("only platform_admin or company_admin may manage members", () => {
    expect(() => assertCanManageMembers(companyAdmin, T1)).not.toThrow();
    expect(() => assertCanManageMembers(platformAdmin, T1)).not.toThrow();
    expect(errorCode(() => assertCanManageMembers(sales, T1))).toBe("ROLE_FORBIDDEN");
    expect(() => assertCanManageMembers(otherTenantAdmin, T1)).toThrow();
  });
});

describe("invite expiry (7 days)", () => {
  it("an invite created now expires in 7 days", () => {
    const created = new Date("2026-12-04T00:00:00.000Z");
    expect(inviteExpiresAt(created).toISOString()).toBe("2026-12-11T00:00:00.000Z");
  });

  it("is not expired before the deadline and is expired at/after it", () => {
    const expiresAt = new Date("2026-12-11T00:00:00.000Z");
    expect(isInviteExpired(expiresAt, new Date("2026-12-10T23:59:59.000Z"))).toBe(false);
    expect(isInviteExpired(expiresAt, new Date("2026-12-11T00:00:00.000Z"))).toBe(true);
    expect(isInviteExpired(expiresAt, new Date("2026-12-12T00:00:00.000Z"))).toBe(true);
  });
});
