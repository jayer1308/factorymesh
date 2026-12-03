import { randomBytes, createHash } from "node:crypto";

/** PKCE helpers (RFC 7636) for the Keycloak authorization-code flow. */

export function generateCodeVerifier(): string {
  // 32 random bytes -> 43 base64url chars (within the 43..128 range).
  return randomBytes(32).toString("base64url");
}

export function codeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** Opaque `state` value bound to the login attempt (CSRF on the flow). */
export function generateState(): string {
  return randomBytes(16).toString("base64url");
}
