import { describe, expect, it } from "vitest";
import { AuthMeResponseSchema, CsrfResponseSchema, SelectTenantRequestSchema } from "./bff.js";

describe("bff schemas", () => {
  it("accepts a logged-in /api/auth/me response", () => {
    const parsed = AuthMeResponseSchema.parse({
      authenticated: true,
      user: { id: "00000000-0000-4000-8000-000000000002", email: "owner-t1@demo.local" },
      memberships: [
        {
          tenantId: "10000000-0000-4000-8000-000000000001",
          tenantCode: "APHAT",
          role: "company_admin",
        },
      ],
      selectedTenantId: "10000000-0000-4000-8000-000000000001",
      isPlatformAdmin: false,
    });
    expect(parsed.memberships).toHaveLength(1);
    expect(parsed.memberships[0].role).toBe("company_admin");
  });

  it("accepts an anonymous /api/auth/me response", () => {
    const parsed = AuthMeResponseSchema.parse({
      authenticated: false,
      user: null,
      memberships: [],
      selectedTenantId: null,
      isPlatformAdmin: false,
    });
    expect(parsed.authenticated).toBe(false);
  });

  it("rejects a me response with a non-UUID tenant id", () => {
    const result = AuthMeResponseSchema.safeParse({
      authenticated: true,
      user: { id: "00000000-0000-4000-8000-000000000002", email: "owner-t1@demo.local" },
      memberships: [{ tenantId: "not-a-uuid", role: "sales" }],
      selectedTenantId: null,
    });
    expect(result.success).toBe(false);
  });

  it("accepts a CSRF response and rejects an empty token", () => {
    expect(CsrfResponseSchema.parse({ csrfToken: "abc" }).csrfToken).toBe("abc");
    expect(CsrfResponseSchema.safeParse({ csrfToken: "" }).success).toBe(false);
  });

  it("accepts a select-tenant request and rejects a bad tenant id", () => {
    expect(
      SelectTenantRequestSchema.parse({ tenantId: "10000000-0000-4000-8000-000000000001" }),
    ).toBeTruthy();
    expect(SelectTenantRequestSchema.safeParse({ tenantId: "x" }).success).toBe(false);
  });
});
