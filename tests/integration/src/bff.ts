// BFF session helper for the integration suites.
//
// Drives the real OIDC login flow with plain fetch (no browser): BFF
// /api/auth/login -> Keycloak authorize -> Keycloak login form -> BFF
// /api/auth/callback -> `fm_session` cookie. The flow follows the
// coordinator contract (public client `factorymesh-web`, PKCE, redirect
// URI http://localhost:3000/api/auth/callback).
//
// Keycloak 26 renders the login form INLINE with HTTP 200 for a fresh
// authorize request (the form's action is the /login-actions/authenticate
// URL); a 302 to the login page happens on resume/PAR paths. So step 2
// below accepts either a 302 (follow Location) or a 200 (the body is the
// login page) — see AuthorizationEndpointBase.handleBrowserAuthenticationRequest
// + AuthenticationProcessor.authenticate() in Keycloak 26.8.2.
//
// A tiny cookie jar is kept manually because fetch follows cross-origin
// redirects without carrying the Keycloak session cookies the login form
// needs, so every step runs with `redirect: "manual"`.

import { BFF_URL, KEYCLOAK_URL } from "./helpers.js";

export interface BffSession {
  /** `fm_session=<value>` cookie header value. */
  cookie: string;
  /** CSRF token fetched from GET /api/auth/csrf (needed for mutations). */
  csrfToken: string;
}

class CookieJar {
  private cookies = new Map<string, string>();

  store(setCookieHeaders: string[] | null | undefined): void {
    for (const header of setCookieHeaders ?? []) {
      const pair = header.split(";")[0].trim();
      const eq = pair.indexOf("=");
      if (eq > 0) this.cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
  }

  header(): string {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  get(name: string): string | undefined {
    return this.cookies.get(name);
  }
}

function setCookieValues(res: Response): string[] {
  // Node's fetch (undici) exposes getSetCookie().
  const anyRes = res as unknown as { getSetCookie?: () => string[] };
  if (typeof anyRes.getSetCookie === "function") return anyRes.getSetCookie();
  const single = res.headers.get("set-cookie");
  return single ? [single] : [];
}

async function fetchManual(url: string, jar: CookieJar, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const cookie = jar.header();
  if (cookie) headers.set("cookie", cookie);
  const res = await fetch(url, { ...init, headers, redirect: "manual" });
  jar.store(setCookieValues(res));
  return res;
}

function resolveUrl(maybeRelative: string, base: string): string {
  return new URL(maybeRelative, base).toString();
}

/**
 * Log in via the BFF + Keycloak and return the session cookie + CSRF token.
 * Throws with a descriptive message if any step of the flow fails.
 */
export async function loginBff(
  email: string,
  password: string,
  bffUrl: string = BFF_URL,
): Promise<BffSession> {
  const jar = new CookieJar();

  // 1. BFF login start -> 302 to the Keycloak authorize endpoint.
  let res = await fetchManual(`${bffUrl}/api/auth/login`, jar);
  if (res.status !== 302) {
    throw new Error(`BFF /api/auth/login: expected 302, got ${res.status}`);
  }
  const authorizeUrl = res.headers.get("location");
  if (!authorizeUrl) throw new Error("BFF /api/auth/login: no Location header");
  if (!authorizeUrl.includes("/realms/factorymesh/")) {
    throw new Error(`BFF login did not redirect to Keycloak: ${authorizeUrl}`);
  }

  // 2. Keycloak authorize -> the login page. Keycloak 26 renders the login
  // form inline with HTTP 200 for a fresh authorize request (the form's
  // action is the /login-actions/authenticate URL); a 302 to the login
  // page happens on resume/PAR paths. Accept either.
  res = await fetchManual(authorizeUrl, jar);
  let html: string;
  let loginPageUrl: string;
  if (res.status === 302) {
    loginPageUrl = resolveUrl(res.headers.get("location") ?? "", KEYCLOAK_URL);
    // 3. GET the login page; the form's action URL carries the flow state.
    res = await fetchManual(loginPageUrl, jar);
    if (res.status !== 200) {
      throw new Error(`Keycloak login page: expected 200, got ${res.status}`);
    }
    html = await res.text();
  } else if (res.status === 200) {
    // Login form rendered inline at the authorize endpoint.
    loginPageUrl = authorizeUrl;
    html = await res.text();
  } else {
    const snippet = (await res.text()).slice(0, 300);
    throw new Error(`Keycloak authorize: expected 302 or 200, got ${res.status}: ${snippet}`);
  }
  const actionMatch = html.match(/<form[^>]*action="([^"]+)"/i);
  if (!actionMatch) {
    throw new Error(
      `Keycloak login page: no <form action> found (page changed?): ${html.slice(0, 300)}`,
    );
  }
  const actionUrl = resolveUrl(actionMatch[1].replaceAll("&amp;", "&"), loginPageUrl);

  // 4. POST the credentials -> 302 back to the BFF callback with a code.
  res = await fetchManual(actionUrl, jar, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username: email, password, credentialId: "" }),
  });
  if (res.status !== 302) {
    const snippet = (await res.text()).slice(0, 200);
    throw new Error(`Keycloak login submit: expected 302, got ${res.status}: ${snippet}`);
  }
  const callbackUrl = resolveUrl(res.headers.get("location") ?? "", bffUrl);
  if (!callbackUrl.includes("/api/auth/callback")) {
    throw new Error(`Keycloak login did not return to the BFF callback: ${callbackUrl}`);
  }

  // 5. BFF callback exchanges the code -> 302 to / + fm_session cookie.
  res = await fetchManual(callbackUrl, jar);
  if (res.status !== 302 && res.status !== 200) {
    throw new Error(`BFF /api/auth/callback: expected 302, got ${res.status}`);
  }
  const session = jar.get("fm_session");
  if (!session) {
    throw new Error("BFF callback did not set the fm_session cookie");
  }
  const cookie = `fm_session=${session}`;

  // 6. Fetch the per-session CSRF token (GET /api/auth/csrf).
  const csrfRes = await fetch(`${bffUrl}/api/auth/csrf`, {
    headers: { cookie },
    redirect: "manual",
  });
  if (csrfRes.status !== 200) {
    throw new Error(`BFF /api/auth/csrf: expected 200, got ${csrfRes.status}`);
  }
  const csrfBody = (await csrfRes.json()) as { csrfToken?: string; token?: string };
  const csrfToken = csrfBody.csrfToken ?? csrfBody.token;
  if (!csrfToken) {
    throw new Error(`BFF /api/auth/csrf: no token in ${JSON.stringify(csrfBody)}`);
  }
  return { cookie, csrfToken };
}

/** GET through the BFF with the session cookie. Returns the raw Response. */
export async function bffFetch(
  session: BffSession,
  path: string,
  init: RequestInit = {},
  bffUrl: string = BFF_URL,
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("cookie", session.cookie);
  return fetch(`${bffUrl}${path}`, { ...init, headers, redirect: "manual" });
}

/** POST/PATCH/DELETE through the BFF with session cookie + CSRF header. */
export async function bffMutate(
  session: BffSession,
  method: string,
  path: string,
  body: unknown,
  bffUrl: string = BFF_URL,
): Promise<Response> {
  return bffFetch(
    session,
    path,
    {
      method,
      headers: {
        "content-type": "application/json",
        "X-CSRF-Token": session.csrfToken,
      },
      body: JSON.stringify(body),
    },
    bffUrl,
  );
}

/** Select the active tenant for a BFF session. */
export async function bffSelectTenant(
  session: BffSession,
  tenantId: string,
  bffUrl: string = BFF_URL,
): Promise<Response> {
  return bffMutate(session, "POST", "/api/auth/select-tenant", { tenantId }, bffUrl);
}
