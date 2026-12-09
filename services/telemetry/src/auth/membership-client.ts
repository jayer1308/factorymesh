/**
 * Membership lookup against the platform service.
 *
 * GET /api/v1/tenants/:tenantId/members/me (Bearer token forwarded) ->
 * { userId, tenantId, role } or 403. Called before acting on every
 * tenant-scoped request; NO caching anywhere in M1, so a revocation bites
 * on the very next request. Fail closed: any failure to confirm membership
 * is an error, never a pass.
 */

export interface Membership {
  userId: string;
  tenantId: string;
  role: string;
}

export class MembershipCheckError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Membership client: (tenantId, bearerToken) -> membership. */
export type MembershipClient = (tenantId: string, bearerToken: string) => Promise<Membership>;

const PLATFORM_URL = (): string => process.env.PLATFORM_URL ?? "http://localhost:3008";

export async function fetchMembership(tenantId: string, bearerToken: string): Promise<Membership> {
  let res: Response;
  try {
    res = await fetch(`${PLATFORM_URL()}/api/v1/tenants/${tenantId}/members/me`, {
      headers: { authorization: `Bearer ${bearerToken}` },
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new MembershipCheckError(403, "NOT_MEMBER", "membership check unavailable");
  }
  if (res.status === 401) {
    throw new MembershipCheckError(401, "UNAUTHORIZED", "token rejected by platform");
  }
  if (res.status === 404) {
    throw new MembershipCheckError(404, "NOT_FOUND", "tenant not found");
  }
  if (!res.ok) {
    throw new MembershipCheckError(403, "NOT_MEMBER", "not a member of this tenant");
  }
  const body = (await res.json()) as Membership;
  if (!body.userId || !body.tenantId || !body.role) {
    throw new MembershipCheckError(403, "NOT_MEMBER", "invalid membership response");
  }
  return body;
}
