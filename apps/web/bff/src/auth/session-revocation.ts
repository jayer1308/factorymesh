import type { NextFunction, Request, Response } from "express";
import { SessionRevocationStatusSchema } from "@factorymesh/contracts";
import { isAuthenticated, type BffSession } from "./session.js";
import { getSessionRegistryOrNull } from "../session-store.js";

/**
 * Synchronous session-revocation check (AC-3: a revocation takes effect
 * on the very next request).
 *
 * The platform persists session revocations in `session_revocations`
 * (written by the revoke endpoint in the same transaction as the audit
 * entry and the outbox row). The BFF asks the platform for the caller's
 * own status and compares the latest revocation time with the session's
 * login time:
 *  - revokedAt strictly after loginAt -> this session predates the
 *    revoke: destroy it and answer 401.
 *  - no revocation, or a revocation at/before loginAt (a session created
 *    after the revoke, e.g. a re-login) -> the session lives.
 *  - the platform answers 401/403 (bad token, or the membership itself
 *    was revoked) -> the session is dead too.
 *  - the platform cannot be reached, answers 5xx, or returns a malformed
 *    body -> fail OPEN with a warning. A platform outage must not lock
 *    out every user; the async outbox -> BullMQ -> consumer path still
 *    destroys the session eventually.
 *
 * No caching: AC-3 requires the very next request to see the revoke.
 * One localhost platform call per authenticated /api request is the cost.
 */

const REVOKE_CHECK_TIMEOUT_MS = 2000;

/**
 * True when the session (logged in at `loginAt`) was revoked in
 * `tenantId`. Pure apart from the injected fetch, so it is unit-testable.
 */
export async function isSessionRevoked(
  platformUrl: string,
  accessToken: string,
  tenantId: string,
  loginAt: string,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const base = platformUrl.replace(/\/+$/, "");
  // NB: `Response` here is the fetch Response, not Express's — spell it
  // out so the Express import in this file cannot shadow it.
  let res: Awaited<ReturnType<typeof fetch>>;
  try {
    res = await fetchFn(`${base}/api/v1/tenants/${tenantId}/sessions/me/revoked`, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(REVOKE_CHECK_TIMEOUT_MS),
    });
  } catch (error) {
    console.warn(
      "[auth] session-revocation check failed (failing open):",
      error instanceof Error ? error.message : String(error),
    );
    return false;
  }
  if (!res.ok) {
    // The platform refuses the token or the membership: the session is
    // dead (a revoked membership also lands here via SESSION_REVOKED).
    if (res.status === 401 || res.status === 403) {
      return true;
    }
    console.warn(`[auth] session-revocation check failed (failing open): HTTP ${res.status}`);
    return false;
  }
  const parsed = SessionRevocationStatusSchema.safeParse(await res.json());
  if (!parsed.success) {
    console.warn("[auth] session-revocation check failed (failing open): malformed body");
    return false;
  }
  const { revoked, revokedAt } = parsed.data;
  if (!revoked || !revokedAt) {
    return false;
  }
  return new Date(revokedAt).getTime() > new Date(loginAt).getTime();
}

/** /api paths the middleware never revocation-checks (no session yet, or logout). */
const SKIP_PATHS = new Set(["/api/auth/login", "/api/auth/callback", "/api/auth/logout"]);

/**
 * Express middleware: on every authenticated /api request (except login /
 * callback / logout), ask the platform whether any of the session's
 * tenants revoked this user's sessions after the session was created.
 * On a revoke, destroy the session (and drop its registry index entry)
 * and answer 401 instead of reaching the route.
 *
 * A session revoke kills the user's WHOLE BFF session (the same semantics
 * as the events consumer's revokeUserSessions), so all membership tenants
 * are checked, not just the selected one.
 */
export function createSessionRevocationMiddleware(
  platformUrl: string,
  fetchFn: typeof fetch = fetch,
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.path.startsWith("/api/") || SKIP_PATHS.has(req.path)) {
      next();
      return;
    }
    const session = req.session as BffSession | undefined;
    if (!isAuthenticated(session) || !session!.accessToken) {
      next();
      return;
    }
    const loginAt = session!.loginAt;
    if (!loginAt) {
      // Sessions created before loginAt existed are not checked.
      next();
      return;
    }
    const tenantIds = (session!.memberships ?? [])
      .map((m) => m.tenantId)
      .filter((t): t is string => typeof t === "string" && t.length > 0);
    if (tenantIds.length === 0) {
      next();
      return;
    }
    for (const tenantId of tenantIds) {
      if (await isSessionRevoked(platformUrl, session!.accessToken, tenantId, loginAt, fetchFn)) {
        const registry = getSessionRegistryOrNull();
        const userId = session!.user?.id;
        if (userId && registry) {
          await registry.trackLogout(userId, req.sessionID).catch(() => undefined);
        }
        req.session.destroy(() => {
          res.status(401).json({ code: "UNAUTHORIZED", message: "Phiên đã bị thu hồi." });
        });
        return;
      }
    }
    next();
  };
}
