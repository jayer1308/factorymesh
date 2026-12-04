// Shared helpers for the M1 integration suites.
//
// The suites assume the core compose stack is already up and the demo seed
// has run (the gate scripts bring the stack up and seed it first). They
// never boot compose themselves. Service URLs come from env with the
// compose port-map defaults.
import request from "supertest";
import { authHeaders, loginAs, waitFor, type DemoUserKey } from "@factorymesh/test-support";

export const PLATFORM_URL = process.env.PLATFORM_URL ?? "http://localhost:3008";
export const ORDERS_URL = process.env.ORDERS_URL ?? "http://localhost:3001";
export const INVENTORY_URL = process.env.INVENTORY_URL ?? "http://localhost:3002";
export const MANUFACTURING_URL = process.env.MANUFACTURING_URL ?? "http://localhost:3003";
export const FINANCE_URL = process.env.FINANCE_URL ?? "http://localhost:3004";
export const BFF_URL = process.env.BFF_URL ?? "http://localhost:3000";
export const KEYCLOAK_URL = process.env.KEYCLOAK_URL ?? "http://localhost:8080";
export const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

// Fixed tenant ids from the coordinator contract.
export const T1 = "10000000-0000-4000-8000-000000000001";
export const T2 = "10000000-0000-4000-8000-000000000002";
export const T3 = "10000000-0000-4000-8000-000000000003";

/** Log in as a demo user and return the Bearer header object. */
export async function bearer(key: DemoUserKey): Promise<{ Authorization: string }> {
  const tokens = await loginAs(key, KEYCLOAK_URL);
  return authHeaders(tokens.accessToken);
}

/** Short unique code, e.g. `KHO-t1x9ab`. */
export function uniqueCode(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
}

// ---------------------------------------------------------------------------
// Response-shape tolerance.
//
// The contract fixes paths and error bodies ({ code, message }) but not
// whether list endpoints return a bare array or an envelope object. Accept
// either: a bare array, or an object whose first array-valued property is
// the list. Object endpoints are returned as-is.
// ---------------------------------------------------------------------------
export function asList(body: unknown): Record<string, unknown>[] {
  if (Array.isArray(body)) return body as Record<string, unknown>[];
  if (body !== null && typeof body === "object") {
    for (const value of Object.values(body)) {
      if (Array.isArray(value)) return value as Record<string, unknown>[];
    }
  }
  throw new Error(`expected a list response, got: ${JSON.stringify(body)?.slice(0, 300)}`);
}

export function asObject(body: unknown): Record<string, unknown> {
  if (body !== null && typeof body === "object" && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  throw new Error(`expected an object response, got: ${JSON.stringify(body)?.slice(0, 300)}`);
}

/** Assert a response has the expected HTTP status (and error code, if given). */
export function expectStatus(res: request.Response, status: number, code?: string): void {
  if (res.status !== status) {
    throw new Error(
      `expected HTTP ${status}, got ${res.status}: ${JSON.stringify(res.body)?.slice(0, 500)}`,
    );
  }
  if (code !== undefined) {
    const body = asObject(res.body);
    if (body.code !== code) {
      throw new Error(
        `expected error code ${code}, got ${JSON.stringify(res.body)?.slice(0, 300)}`,
      );
    }
  }
}

/** Assert a response is a 403 refusal with a well-formed contract error body. */
export function expectForbidden(res: request.Response): void {
  if (res.status !== 403) {
    throw new Error(
      `expected HTTP 403, got ${res.status}: ${JSON.stringify(res.body)?.slice(0, 500)}`,
    );
  }
  const body = asObject(res.body);
  const known = [
    "TENANT_FORBIDDEN",
    "NOT_MEMBER",
    "ROLE_FORBIDDEN",
    "NOT_FOUND",
    "VALIDATION_FAILED",
    "UOM_CONVERSION_NOT_SUPPORTED",
    "BOM_VERSION_IMMUTABLE",
    "INVITE_EXPIRED",
    "SESSION_REVOKED",
    "UNAUTHORIZED",
    // M2 codes (coordinator contract).
    "INSUFFICIENT_STOCK",
    "RESERVATION_EXPIRED",
    "ORDER_STATE_INVALID",
    "SAGA_FAILED",
    "SHIP_CONFLICT",
    "DEMAND_EXISTS",
  ];
  if (typeof body.code !== "string" || !known.includes(body.code)) {
    throw new Error(
      `expected a contract error code, got ${JSON.stringify(res.body)?.slice(0, 300)}`,
    );
  }
  if (typeof body.message !== "string" || body.message.length === 0) {
    throw new Error(`expected an error message, got ${JSON.stringify(res.body)?.slice(0, 300)}`);
  }
}

/** Poll `fn` until it returns true (M2: saga completion, reservation expiry). */
export async function pollUntil(
  label: string,
  fn: () => boolean | Promise<boolean>,
  timeoutMs = 90_000,
  intervalMs = 1_000,
): Promise<void> {
  try {
    await waitFor(fn, { timeoutMs, intervalMs });
  } catch {
    throw new Error(`poll timed out after ${timeoutMs}ms: ${label}`);
  }
}

/** First defined field among the given names (tolerates camelCase/snake_case). */
export function pickField(obj: Record<string, unknown>, ...names: string[]): unknown {
  for (const name of names) {
    if (obj[name] !== undefined && obj[name] !== null) return obj[name];
  }
  return undefined;
}

export { request };
