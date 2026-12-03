import { z } from "zod";

/**
 * One tenant membership of the logged-in user, as the BFF returns it
 * from GET /api/auth/me. Roles live in the platform DB (ADR-003);
 * Keycloak only authenticates.
 */
export const BffMembershipSchema = z.object({
  tenantId: z.string().uuid(),
  tenantCode: z.string().min(1).optional(),
  tenantName: z.string().min(1).optional(),
  role: z.string().min(1),
});
export type BffMembership = z.infer<typeof BffMembershipSchema>;

/** The logged-in user, as stored in the server-side session. */
export const BffSessionUserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  name: z.string().min(1).optional(),
});
export type BffSessionUser = z.infer<typeof BffSessionUserSchema>;

/** GET /api/auth/me response. `authenticated: false` when no session. */
export const AuthMeResponseSchema = z.object({
  authenticated: z.boolean(),
  user: BffSessionUserSchema.nullable(),
  memberships: z.array(BffMembershipSchema),
  selectedTenantId: z.string().uuid().nullable(),
  /** True when the user holds the global platform_admin membership. */
  isPlatformAdmin: z.boolean(),
});
export type AuthMeResponse = z.infer<typeof AuthMeResponseSchema>;

/** GET /api/auth/csrf response. The token lives in memory only (SPA). */
export const CsrfResponseSchema = z.object({
  csrfToken: z.string().min(1),
});
export type CsrfResponse = z.infer<typeof CsrfResponseSchema>;

/** POST /api/auth/select-tenant request body. */
export const SelectTenantRequestSchema = z.object({
  tenantId: z.string().uuid(),
});
export type SelectTenantRequest = z.infer<typeof SelectTenantRequestSchema>;

/** POST /api/auth/select-tenant response (same shape as /api/auth/me). */
export const SelectTenantResponseSchema = AuthMeResponseSchema;
export type SelectTenantResponse = z.infer<typeof SelectTenantResponseSchema>;
