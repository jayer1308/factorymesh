/**
 * Token validation for the BFF.
 *
 * W3 STUB — DO NOT TREAT AS VERIFIED: this only decodes the JWT payload
 * (base64url, no signature check). It is safe to use on the callback path
 * because the token comes straight from Keycloak's token endpoint over
 * TLS in the code exchange, but it MUST be replaced by W1's real
 * `validateKeycloakToken` (RS256 against the Keycloak JWKS) from
 * `packages/contracts/src/jwt.ts` as soon as that lands — the BFF must
 * never trust a bearer token presented by a client on the strength of
 * this stub. The export name and signature intentionally match the
 * planned contracts helper so the swap is a one-line import change.
 */

export interface KeycloakTokenClaims {
  sub: string;
  email?: string;
  name?: string;
  preferred_username?: string;
  exp?: number;
  iss?: string;
}

export async function validateKeycloakToken(token: string): Promise<KeycloakTokenClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("validateKeycloakToken (stub): malformed JWT");
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  } catch {
    throw new Error("validateKeycloakToken (stub): unreadable JWT payload");
  }
  if (
    typeof payload !== "object" ||
    payload === null ||
    typeof (payload as Record<string, unknown>).sub !== "string"
  ) {
    throw new Error("validateKeycloakToken (stub): JWT payload has no sub");
  }
  const claims = payload as Record<string, unknown>;
  return {
    sub: claims.sub as string,
    email: typeof claims.email === "string" ? claims.email : undefined,
    name: typeof claims.name === "string" ? claims.name : undefined,
    preferred_username:
      typeof claims.preferred_username === "string" ? claims.preferred_username : undefined,
    exp: typeof claims.exp === "number" ? claims.exp : undefined,
    iss: typeof claims.iss === "string" ? claims.iss : undefined,
  };
}
