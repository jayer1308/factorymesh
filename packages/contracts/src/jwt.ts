import jwt from "jsonwebtoken";
import jwksClient, { type JwksClient } from "jwks-rsa";

/**
 * Keycloak token validation (shared by every service).
 *
 * Validates a Keycloak access token: RS256 signature against the realm
 * JWKS, issuer + expiry checked. FAILS CLOSED: any error (bad signature,
 * expired, wrong issuer, Keycloak unreachable with no cached keys) throws
 * and the caller must answer 401.
 *
 * Defaults point at the compose Keycloak realm; override via env or opts.
 * The JWKS client caches keys in memory, so a short Keycloak outage does
 * not lock out already-seen keys — but with no cached keys at all the
 * request fails closed.
 */

export const DEFAULT_KEYCLOAK_ISSUER = "http://localhost:8080/realms/factorymesh";
export const DEFAULT_KEYCLOAK_JWKS_URI =
  "http://localhost:8080/realms/factorymesh/protocol/openid-connect/certs";

export interface KeycloakTokenPayload {
  sub: string;
  email?: string;
  preferred_username?: string;
  iss: string;
  exp: number;
  iat: number;
  [key: string]: unknown;
}

export interface ValidateTokenOptions {
  jwksUri?: string;
  issuer?: string;
}

let client: JwksClient | null = null;
let clientUri: string | null = null;

function getClient(jwksUri: string): JwksClient {
  if (!client || clientUri !== jwksUri) {
    client = jwksClient({ jwksUri, cache: true, rateLimit: true });
    clientUri = jwksUri;
  }
  return client;
}

export async function validateKeycloakToken(
  token: string,
  opts: ValidateTokenOptions = {},
): Promise<KeycloakTokenPayload> {
  const jwksUri = opts.jwksUri ?? process.env.KEYCLOAK_JWKS_URL ?? DEFAULT_KEYCLOAK_JWKS_URI;
  const issuer = opts.issuer ?? process.env.KEYCLOAK_ISSUER ?? DEFAULT_KEYCLOAK_ISSUER;
  if (!token) {
    throw new Error("Missing token");
  }
  const decoded = jwt.decode(token, { complete: true });
  if (!decoded || typeof decoded === "string" || !decoded.header?.kid) {
    throw new Error("Token has no key id");
  }
  const key = await new Promise<string>((resolve, reject) => {
    getClient(jwksUri).getSigningKey(decoded.header.kid as string, (err, signingKey) => {
      if (err || !signingKey) {
        reject(err ?? new Error("No signing key"));
        return;
      }
      resolve(signingKey.getPublicKey());
    });
  });
  const payload = await new Promise<jwt.JwtPayload>((resolve, reject) => {
    jwt.verify(token, key, { algorithms: ["RS256"], issuer }, (err, verified) => {
      if (err || !verified || typeof verified === "string") {
        reject(err ?? new Error("Token verification failed"));
        return;
      }
      resolve(verified);
    });
  });
  if (typeof payload.sub !== "string" || !payload.sub) {
    throw new Error("Token has no subject");
  }
  return payload as KeycloakTokenPayload;
}
