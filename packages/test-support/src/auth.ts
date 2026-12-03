/**
 * Keycloak password-grant login for the M1 demo users.
 *
 * The `factorymesh-web` client is public with direct access grants enabled
 * (coordinator contract), so the integration suites can log in with a plain
 * password grant and get a Bearer access token per demo user — no browser
 * needed. Node's global `fetch` is used; no new dependency.
 */

export interface DemoUser {
  /** Key in {@link DEMO_USERS}. */
  key: string;
  email: string;
  password: string;
  /** Fixed Keycloak user id from the coordinator contract. */
  keycloakUserId: string;
}

export const DEMO_USERS = {
  admin: {
    key: "admin",
    email: "admin@factorymesh.local",
    password: "demo-admin-2026",
    keycloakUserId: "00000000-0000-4000-8000-000000000001",
  },
  ownerT1: {
    key: "ownerT1",
    email: "owner-t1@demo.local",
    password: "demo-owner-2026",
    keycloakUserId: "00000000-0000-4000-8000-000000000002",
  },
  salesT1: {
    key: "salesT1",
    email: "sales-t1@demo.local",
    password: "demo-sales-2026",
    keycloakUserId: "00000000-0000-4000-8000-000000000003",
  },
  execT1: {
    key: "execT1",
    email: "exec-t1@demo.local",
    password: "demo-exec-2026",
    keycloakUserId: "00000000-0000-4000-8000-000000000004",
  },
  ownerT2: {
    key: "ownerT2",
    email: "owner-t2@demo.local",
    password: "demo-owner-2026",
    keycloakUserId: "00000000-0000-4000-8000-000000000005",
  },
  ownerT3: {
    key: "ownerT3",
    email: "owner-t3@demo.local",
    password: "demo-owner-2026",
    keycloakUserId: "00000000-0000-4000-8000-000000000006",
  },
  invited: {
    key: "invited",
    email: "invited@demo.local",
    password: "demo-invited-2026",
    keycloakUserId: "00000000-0000-4000-8000-000000000007",
  },
} as const satisfies Record<string, DemoUser>;

export type DemoUserKey = keyof typeof DEMO_USERS;

export interface KeycloakToken {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  tokenType: string;
}

/** Keycloak base URL; override with KEYCLOAK_URL (default http://localhost:8080). */
export function keycloakUrl(): string {
  return (process.env.KEYCLOAK_URL ?? "http://localhost:8080").replace(/\/$/, "");
}

export function keycloakTokenUrl(baseUrl: string = keycloakUrl()): string {
  return `${baseUrl}/realms/factorymesh/protocol/openid-connect/token`;
}

/**
 * Log in with the resource-owner password grant against the public
 * `factorymesh-web` client and return the tokens. Throws on any
 * non-2xx response (wrong credentials, realm/client not imported, or
 * Keycloak down) with the status in the message.
 */
export async function login(
  email: string,
  password: string,
  baseUrl: string = keycloakUrl(),
): Promise<KeycloakToken> {
  const res = await fetch(keycloakTokenUrl(baseUrl), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "password",
      client_id: "factorymesh-web",
      username: email,
      password,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 200);
    throw new Error(`Keycloak login failed for ${email}: HTTP ${res.status} ${detail}`);
  }
  const body = (await res.json()) as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
    token_type: string;
  };
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresIn: body.expires_in,
    tokenType: body.token_type,
  };
}

/** Log in as one of the demo users and return the tokens. */
export async function loginAs(
  key: DemoUserKey,
  baseUrl: string = keycloakUrl(),
): Promise<KeycloakToken> {
  const user = DEMO_USERS[key];
  return login(user.email, user.password, baseUrl);
}

/** `Authorization: Bearer <token>` header object for API calls. */
export function authHeaders(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}
