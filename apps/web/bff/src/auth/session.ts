import { randomBytes } from "node:crypto";
import type { BffMembership, BffSessionUser } from "@factorymesh/contracts";
import type { Session } from "express-session";

/**
 * Server-side session shape. Tokens live ONLY here (Redis-backed);
 * they are never set as cookies and never sent to the SPA.
 */
declare module "express-session" {
  interface SessionData {
    user?: BffSessionUser;
    accessToken?: string;
    refreshToken?: string;
    memberships?: BffMembership[];
    isPlatformAdmin?: boolean;
    selectedTenantId?: string | null;
    csrfToken?: string;
    pkce?: { verifier: string; state: string };
  }
}

export type BffSession = Session & {
  user?: BffSessionUser;
  accessToken?: string;
  refreshToken?: string;
  memberships?: BffMembership[];
  isPlatformAdmin?: boolean;
  selectedTenantId?: string | null;
  csrfToken?: string;
  pkce?: { verifier: string; state: string };
  /**
   * ISO timestamp of the login that created this session (set in the
   * OIDC callback). The revocation middleware compares it with the
   * platform's latest session-revocation time: a session created before
   * the revoke is dead, a session created after it (re-login) lives.
   */
  loginAt?: string;
};

export function isAuthenticated(session: BffSession | undefined | null): boolean {
  return Boolean(session?.user && session?.accessToken);
}

/** Return the session's CSRF token, creating one if needed. */
export function ensureCsrfToken(session: BffSession): string {
  if (!session.csrfToken) {
    session.csrfToken = randomBytes(32).toString("hex");
  }
  return session.csrfToken;
}

/** Membership of the selected tenant, if any. */
export function selectedMembership(
  session: BffSession | undefined | null,
): BffMembership | undefined {
  if (!session?.selectedTenantId) {
    return undefined;
  }
  return session.memberships?.find((m) => m.tenantId === session.selectedTenantId);
}

/** Roles allowed to write org-tree / catalog data in M1. */
export const WRITABLE_ROLES = new Set(["company_admin", "platform_admin"]);

export function canWrite(session: BffSession | undefined | null): boolean {
  const role = selectedMembership(session)?.role;
  return role !== undefined && WRITABLE_ROLES.has(role);
}
