import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { codeChallenge, generateCodeVerifier, generateState } from "./pkce.js";
import {
  buildAuthorizeUrl,
  exchangeCodeForTokens,
  fetchMemberships,
  userFromAccessToken,
} from "./auth.service.js";

/**
 * The real validateKeycloakToken (RS256 against the Keycloak JWKS) cannot
 * run in unit tests — there is no Keycloak here. Mock it with a payload
 * decoder so userFromAccessToken's claim mapping is still tested; the real
 * validator is exercised by the Codespace gate against live Keycloak.
 */
vi.mock("@factorymesh/contracts", async (importOriginal) => {
  const original = await importOriginal<typeof import("@factorymesh/contracts")>();
  return {
    ...original,
    validateKeycloakToken: async (token: string) => {
      const parts = token.split(".");
      if (parts.length !== 3) {
        throw new Error("mock validator: malformed JWT");
      }
      const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<
        string,
        unknown
      >;
      if (typeof payload.sub !== "string") {
        throw new Error("mock validator: JWT payload has no sub");
      }
      return {
        sub: payload.sub,
        email: typeof payload.email === "string" ? payload.email : undefined,
        preferred_username:
          typeof payload.preferred_username === "string" ? payload.preferred_username : undefined,
        name: typeof payload.name === "string" ? payload.name : undefined,
        iss: "http://localhost:8080/realms/factorymesh",
        exp: 9999999999,
        iat: 0,
      };
    },
  };
});

const CONFIG = {
  keycloakUrl: "http://localhost:8080",
  clientId: "factorymesh-web",
  redirectUri: "http://localhost:3000/api/auth/callback",
};

describe("PKCE", () => {
  it("generates a 43-char verifier and the matching S256 challenge", () => {
    const verifier = generateCodeVerifier();
    expect(verifier).toHaveLength(43);
    expect(codeChallenge(verifier)).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });

  it("generates distinct states", () => {
    expect(generateState()).not.toBe(generateState());
  });
});

describe("buildAuthorizeUrl", () => {
  it("points at the factorymesh realm with PKCE S256 and the BFF callback", () => {
    const url = new URL(buildAuthorizeUrl(CONFIG, "state-1", "challenge-1"));
    expect(url.origin).toBe("http://localhost:8080");
    expect(url.pathname).toBe("/realms/factorymesh/protocol/openid-connect/auth");
    expect(url.searchParams.get("client_id")).toBe("factorymesh-web");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:3000/api/auth/callback");
    expect(url.searchParams.get("state")).toBe("state-1");
    expect(url.searchParams.get("code_challenge")).toBe("challenge-1");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });
});

describe("exchangeCodeForTokens", () => {
  it("posts the PKCE code exchange and returns the token set", async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ access_token: "at-1", refresh_token: "rt-1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const tokens = await exchangeCodeForTokens(CONFIG, "code-1", "verifier-1", fetchFn as never);
    expect(tokens.access_token).toBe("at-1");
    expect(tokens.refresh_token).toBe("rt-1");
    const [url, init] = fetchFn.mock.calls[0] as [string, Record<string, unknown>];
    expect(url).toBe("http://localhost:8080/realms/factorymesh/protocol/openid-connect/token");
    expect(init.method).toBe("POST");
    expect(String(init.body)).toContain("grant_type=authorization_code");
    expect(String(init.body)).toContain("code_verifier=verifier-1");
  });

  it("throws on a failed exchange", async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response("bad", { status: 400 }));
    await expect(
      exchangeCodeForTokens(CONFIG, "code-1", "verifier-1", fetchFn as never),
    ).rejects.toThrow(/status 400/);
  });
});

describe("userFromAccessToken", () => {
  it("decodes sub/email from the token payload (mocked validator)", async () => {
    const payload = Buffer.from(
      JSON.stringify({ sub: "00000000-0000-4000-8000-000000000002", email: "owner-t1@demo.local" }),
    ).toString("base64url");
    const user = await userFromAccessToken(`header.${payload}.sig`);
    expect(user.id).toBe("00000000-0000-4000-8000-000000000002");
    expect(user.email).toBe("owner-t1@demo.local");
  });
});

describe("fetchMemberships", () => {
  const headers = { authorization: "Bearer at-1" };
  const membership = {
    tenantId: "10000000-0000-4000-8000-000000000001",
    tenantCode: "APHAT",
    role: "company_admin",
  };

  it("uses GET /api/v1/members/me when the platform offers it", async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(JSON.stringify([membership]), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const result = await fetchMemberships("http://localhost:3008", "at-1", fetchFn as never);
    expect(result).toEqual({ memberships: [membership], isPlatformAdmin: false });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith("http://localhost:3008/api/v1/members/me", { headers });
  });

  it("flags platform_admin when members/me returns a null-tenant entry", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify([
            { tenantId: null, tenantCode: null, tenantName: null, role: "platform_admin" },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    const result = await fetchMemberships("http://localhost:3008", "at-1", fetchFn as never);
    expect(result).toEqual({ memberships: [], isPlatformAdmin: true });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("falls back to per-tenant probes when /members/me is 404", async () => {
    const fetchFn = vi.fn().mockImplementation((url: string) => {
      if (url.endsWith("/api/v1/members/me")) {
        return Promise.resolve(new Response("not found", { status: 404 }));
      }
      if (url.includes("10000000-0000-4000-8000-000000000001")) {
        return Promise.resolve(
          new Response(JSON.stringify(membership), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response("forbidden", { status: 403 }));
    });
    const result = await fetchMemberships("http://localhost:3008", "at-1", fetchFn as never, [
      "10000000-0000-4000-8000-000000000001",
      "10000000-0000-4000-8000-000000000002",
    ]);
    expect(result).toEqual({ memberships: [membership], isPlatformAdmin: false });
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("returns empty memberships without probing on 401", async () => {
    const fetchFn = vi.fn().mockResolvedValue(new Response("unauthorized", { status: 401 }));
    const result = await fetchMemberships("http://localhost:3008", "at-1", fetchFn as never);
    expect(result).toEqual({ memberships: [], isPlatformAdmin: false });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
