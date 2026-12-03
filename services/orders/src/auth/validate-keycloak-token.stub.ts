import { createPublicKey, createVerify, type KeyObject } from "node:crypto";

/**
 * STUB (W2) — TEMPORARY, replace at merge.
 *
 * W1 owns the real helper `validateKeycloakToken` in
 * packages/contracts/src/jwt.ts (jsonwebtoken + jwks-rsa). That file is not
 * in this worktree yet, so this local stub provides the SAME export name
 * and signature so the catalog services build and verify tokens today.
 *
 * MERGE SWAP (coordinator): delete this file in services/orders,
 * services/inventory and services/manufacturing, and change the import in
 * tenant-auth.guard.ts from "./validate-keycloak-token.stub" to
 * "@factorymesh/contracts". The call site passes a single token string and
 * expects a payload with `sub`, which is the assumed W1 signature — if
 * W1's signature takes extra options, adapt the call site, not the guard.
 *
 * This stub is NOT fake auth: it verifies the RS256 signature against the
 * Keycloak JWKS, checks `exp` and `iss`, and fails closed (throws) when
 * Keycloak is unreachable and no keys are cached. It does not check `aud`
 * (Keycloak access-token audiences vary by client); W1's helper may.
 */

export interface KeycloakTokenPayload {
  sub: string;
  iss?: string;
  exp?: number;
  iat?: number;
  [claim: string]: unknown;
}

interface Jwk {
  kid: string;
  kty: string;
  n?: string;
  e?: string;
  // Index signature required for node:crypto's JsonWebKey type.
  [key: string]: unknown;
}

const JWKS_URL =
  process.env.KEYCLOAK_JWKS_URL ??
  "http://localhost:8080/realms/factorymesh/protocol/openid-connect/certs";
const ISSUER = process.env.KEYCLOAK_ISSUER ?? "http://localhost:8080/realms/factorymesh";

/** In-memory JWKS cache: kid -> public key. No expiry: keys rotate rarely
 * and an unknown kid triggers a refetch (see below). */
const keyCache = new Map<string, KeyObject>();

function base64UrlDecode(segment: string): Buffer {
  return Buffer.from(segment, "base64url");
}

async function fetchKeys(): Promise<Jwk[]> {
  const res = await fetch(JWKS_URL, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) {
    throw new Error(`JWKS fetch failed: ${res.status}`);
  }
  const body = (await res.json()) as { keys?: Jwk[] };
  return body.keys ?? [];
}

async function publicKeyFor(kid: string): Promise<KeyObject> {
  const cached = keyCache.get(kid);
  if (cached) return cached;
  const keys = await fetchKeys();
  for (const jwk of keys) {
    if (jwk.kty === "RSA" && jwk.n && jwk.e) {
      keyCache.set(jwk.kid, createPublicKey({ key: jwk, format: "jwk" }));
    }
  }
  const key = keyCache.get(kid);
  if (!key) {
    throw new Error(`no JWKS key for kid ${kid}`);
  }
  return key;
}

export async function validateKeycloakToken(token: string): Promise<KeycloakTokenPayload> {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("malformed token");
  }
  const [headerSegment, payloadSegment, signatureSegment] = parts;
  let header: { kid?: string; alg?: string };
  let payload: KeycloakTokenPayload;
  try {
    header = JSON.parse(base64UrlDecode(headerSegment).toString("utf8")) as {
      kid?: string;
      alg?: string;
    };
    payload = JSON.parse(base64UrlDecode(payloadSegment).toString("utf8")) as KeycloakTokenPayload;
  } catch {
    throw new Error("malformed token");
  }
  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("unsupported token algorithm");
  }
  if (!payload.sub || typeof payload.sub !== "string") {
    throw new Error("token has no sub");
  }
  if (payload.iss !== ISSUER) {
    throw new Error("token issuer mismatch");
  }
  if (typeof payload.exp === "number" && payload.exp * 1000 <= Date.now()) {
    throw new Error("token expired");
  }
  const key = await publicKeyFor(header.kid);
  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${headerSegment}.${payloadSegment}`);
  const valid = verifier.verify(key, base64UrlDecode(signatureSegment));
  if (!valid) {
    throw new Error("token signature invalid");
  }
  return payload;
}
