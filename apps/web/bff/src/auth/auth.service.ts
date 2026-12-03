import type { BffMembership } from "@factorymesh/contracts";
import { validateKeycloakToken } from "@factorymesh/contracts";

/** Fixed demo tenant ids (coordinator contract) used only as a fallback. */
export const KNOWN_TENANT_IDS = [
  "10000000-0000-4000-8000-000000000001",
  "10000000-0000-4000-8000-000000000002",
  "10000000-0000-4000-8000-000000000003",
];

export interface KeycloakConfig {
  keycloakUrl: string;
  clientId: string;
  redirectUri: string;
}

export function buildAuthorizeUrl(
  config: KeycloakConfig,
  state: string,
  challenge: string,
): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    scope: "openid",
    redirect_uri: config.redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return `${config.keycloakUrl.replace(/\/+$/, "")}/realms/factorymesh/protocol/openid-connect/auth?${params.toString()}`;
}

export interface TokenSet {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

/** Exchange the authorization code for tokens (PKCE, public client). */
export async function exchangeCodeForTokens(
  config: KeycloakConfig,
  code: string,
  verifier: string,
  fetchFn: typeof fetch = fetch,
): Promise<TokenSet> {
  const tokenUrl = `${config.keycloakUrl.replace(/\/+$/, "")}/realms/factorymesh/protocol/openid-connect/token`;
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.clientId,
    code,
    redirect_uri: config.redirectUri,
    code_verifier: verifier,
  });
  const response = await fetchFn(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  if (!response.ok) {
    throw new Error(`Keycloak token exchange failed with status ${response.status}`);
  }
  const tokens = (await response.json()) as Partial<TokenSet>;
  if (typeof tokens.access_token !== "string" || tokens.access_token.length === 0) {
    throw new Error("Keycloak token exchange returned no access_token");
  }
  return tokens as TokenSet;
}

export interface SessionUserInfo {
  id: string;
  email: string;
  name?: string;
}

/** Derive the session user from the access token claims. */
export async function userFromAccessToken(accessToken: string): Promise<SessionUserInfo> {
  const claims = await validateKeycloakToken(accessToken);
  const email = claims.email ?? claims.preferred_username ?? "";
  return {
    id: claims.sub,
    email,
    name: typeof claims.name === "string" ? claims.name : undefined,
  };
}

function toMembership(raw: unknown): BffMembership | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.tenantId !== "string" || typeof record.role !== "string") {
    return null;
  }
  return {
    tenantId: record.tenantId,
    tenantCode: typeof record.tenantCode === "string" ? record.tenantCode : undefined,
    tenantName: typeof record.tenantName === "string" ? record.tenantName : undefined,
    role: record.role,
  };
}

/** Memberships of the token owner, plus whether they hold the global platform_admin membership. */
export interface MembershipsResult {
  memberships: BffMembership[];
  isPlatformAdmin: boolean;
}

/** Split raw members/me entries into tenant memberships + the platform_admin flag. */
function collectMemberships(list: unknown[]): MembershipsResult {
  const memberships: BffMembership[] = [];
  let isPlatformAdmin = false;
  for (const raw of list) {
    const record = raw as Record<string, unknown>;
    if (
      record &&
      typeof record === "object" &&
      record.tenantId === null &&
      record.role === "platform_admin"
    ) {
      isPlatformAdmin = true;
      continue;
    }
    const parsed = toMembership(raw);
    if (parsed) {
      memberships.push(parsed);
      if (parsed.role === "platform_admin") {
        isPlatformAdmin = true;
      }
    }
  }
  return { memberships, isPlatformAdmin };
}

/**
 * Fetch all memberships of the token owner from the platform service.
 *
 * Primary path: GET /api/v1/members/me (all memberships of token.sub).
 * That endpoint is defined by the M1 contract for the BFF but owned by
 * W1 — if the platform does not implement it yet (404), fall back to
 * probing GET /tenants/:tenantId/members/me for each known tenant and
 * collecting the 200s. A 401/403 on the primary path is NOT retried:
 * the token is not a member anywhere.
 */
export async function fetchMemberships(
  platformUrl: string,
  accessToken: string,
  fetchFn: typeof fetch = fetch,
  knownTenantIds: string[] = KNOWN_TENANT_IDS,
): Promise<MembershipsResult> {
  const headers = { authorization: `Bearer ${accessToken}` };
  const base = platformUrl.replace(/\/+$/, "");
  const primary = await fetchFn(`${base}/api/v1/members/me`, { headers });
  if (primary.ok) {
    const body = (await primary.json()) as unknown;
    const list = Array.isArray(body) ? body : (body as { memberships?: unknown }).memberships;
    if (Array.isArray(list)) {
      return collectMemberships(list);
    }
    return { memberships: [], isPlatformAdmin: false };
  }
  if (primary.status !== 404) {
    // Auth failure or platform error: do not probe further.
    return { memberships: [], isPlatformAdmin: false };
  }
  const memberships: BffMembership[] = [];
  let isPlatformAdmin = false;
  for (const tenantId of knownTenantIds) {
    const response = await fetchFn(`${base}/api/v1/tenants/${tenantId}/members/me`, { headers });
    if (!response.ok) {
      continue;
    }
    const parsed = toMembership(await response.json());
    if (!parsed) {
      continue;
    }
    if (parsed.role === "platform_admin") {
      isPlatformAdmin = true;
    }
    memberships.push(parsed);
  }
  return { memberships, isPlatformAdmin };
}
