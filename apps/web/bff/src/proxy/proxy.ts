import type { NextFunction, Request, Response as ExpressResponse } from "express";
import type { BffSession } from "../auth/session.js";

/**
 * BFF proxy for /api/v1/*.
 *
 * Routing (coordinator contract, M2): /partners -> orders :3001,
 * /items -> inventory :3002, /boms -> manufacturing :3003,
 * /quotes, /orders, /demands -> orders :3001;
 * /reservations, /stock, /stock-movements -> inventory :3002;
 * /payments -> finance :3004; everything else under /tenants/*
 * (and non-tenant /api/v1 paths) -> platform :3008.
 *
 * M3 adds: /prs, /pos, /receipts -> purchasing :3009;
 * /qc/* (inspections, audit) -> manufacturing :3003.
 * M4 (GOAL-007) adds: /machines, /work-orders, /production, /serials,
 * /lots -> manufacturing :3003. (GET /stock/lots stays inventory via
 * the /stock resource above.)
 * M5 (GOAL-009) adds: /shipments, /returns -> orders :3001;
 * /collections, /refunds, /finance -> finance :3004.
 * M6 (GOAL-010) adds: /telemetry/* -> telemetry :3005.
 * M7 (GOAL-011) adds: /recalls, /warranty -> manufacturing :3003.
 * Intervention 2 (GOAL-006) adds /over-receipt-policy -> purchasing,
 * plus the session-tenant alias GET/PUT /api/purchasing/over-receipt-policy,
 * rewritten to /api/v1/tenants/<selectedTenantId>/over-receipt-policy.
 *
 * Enforcement, before any forward:
 *  - a logged-in session with an access token (401 otherwise);
 *  - the tenant in the path must equal the session's selected tenant
 *    (403 TENANT_FORBIDDEN otherwise);
 *  - CSRF is enforced by the global CSRF middleware, not here.
 * The client's Authorization header is NEVER trusted: the BFF injects
 * its own `Authorization: Bearer <session access token>`.
 * Upstream error bodies (including 409 SHIP_CONFLICT) are passed
 * through unchanged: status, content-type and body are all forwarded.
 */

export type ProxyServiceName =
  "platform" | "orders" | "inventory" | "manufacturing" | "finance" | "purchasing" | "telemetry";

export const SERVICE_BASE_URLS: Record<ProxyServiceName, string> = {
  platform: "http://localhost:3008",
  orders: "http://localhost:3001",
  inventory: "http://localhost:3002",
  manufacturing: "http://localhost:3003",
  finance: "http://localhost:3004",
  purchasing: "http://localhost:3009",
  telemetry: "http://localhost:3005",
};

export const SERVICE_ENV_VARS: Record<ProxyServiceName, string> = {
  platform: "PLATFORM_URL",
  orders: "ORDERS_URL",
  inventory: "INVENTORY_URL",
  manufacturing: "MANUFACTURING_URL",
  finance: "FINANCE_URL",
  purchasing: "PURCHASING_URL",
  telemetry: "TELEMETRY_URL",
};

export function serviceBaseUrl(service: ProxyServiceName): string {
  return process.env[SERVICE_ENV_VARS[service]] ?? SERVICE_BASE_URLS[service];
}

/** Session-tenant alias for the over-receipt tolerance policy (GOAL-006). */
export const OVER_RECEIPT_POLICY_ALIAS = "/api/purchasing/over-receipt-policy";

/** Resolve which backend service owns a /api/v1/... path. */
export function resolveProxyTarget(pathname: string): ProxyServiceName | null {
  if (pathname === OVER_RECEIPT_POLICY_ALIAS) {
    return "purchasing";
  }
  if (!pathname.startsWith("/api/v1/")) {
    return null;
  }
  const segments = pathname.split("/").filter((s) => s.length > 0);
  // segments: ["api", "v1", "tenants", "<tenantId>", "<resource>", ...]
  const resource = segments[1] === "v1" && segments[2] === "tenants" ? segments[4] : segments[2];
  if (
    resource === "partners" ||
    resource === "quotes" ||
    resource === "orders" ||
    resource === "demands" ||
    resource === "shipments" ||
    resource === "returns"
  ) {
    return "orders";
  }
  if (
    resource === "items" ||
    resource === "reservations" ||
    resource === "stock" ||
    resource === "stock-movements"
  ) {
    return "inventory";
  }
  if (
    resource === "boms" ||
    resource === "qc" ||
    resource === "machines" ||
    resource === "work-orders" ||
    resource === "production" ||
    resource === "serials" ||
    resource === "lots" ||
    resource === "recalls" ||
    resource === "warranty"
  ) {
    return "manufacturing";
  }
  if (
    resource === "payments" ||
    resource === "collections" ||
    resource === "refunds" ||
    resource === "finance"
  ) {
    return "finance";
  }
  if (
    resource === "prs" ||
    resource === "pos" ||
    resource === "receipts" ||
    resource === "over-receipt-policy"
  ) {
    return "purchasing";
  }
  if (resource === "telemetry") {
    return "telemetry";
  }
  return "platform";
}

/** The tenant id in a /api/v1/tenants/:tenantId/... path, if any. */
export function extractPathTenantId(pathname: string): string | null {
  const segments = pathname.split("/").filter((s) => s.length > 0);
  if (segments[0] === "api" && segments[1] === "v1" && segments[2] === "tenants") {
    return segments[3] ?? null;
  }
  return null;
}

/**
 * Tenant binding check: the path tenant must equal the session's
 * selected tenant. Paths without a tenant segment are allowed through
 * (the upstream service enforces membership itself).
 */
export function checkTenantAccess(
  pathTenantId: string | null,
  selectedTenantId: string | null | undefined,
  isPlatformAdmin = false,
): boolean {
  if (!pathTenantId) {
    return true;
  }
  // platform_admin may administer any tenant; the downstream service
  // re-checks the membership server-side, so this stays a UX guard.
  if (isPlatformAdmin) {
    return true;
  }
  return selectedTenantId === pathTenantId;
}

function readRequestBody(req: Request): Promise<Buffer | undefined> {
  if (req.method === "GET" || req.method === "HEAD") {
    return Promise.resolve(undefined);
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(chunks.length > 0 ? Buffer.concat(chunks) : undefined));
    req.on("error", reject);
  });
}

export interface ProxyOptions {
  fetchFn?: typeof fetch;
}

export function createProxyMiddleware(options: ProxyOptions = {}) {
  const fetchFn = options.fetchFn ?? fetch;
  return async (req: Request, res: ExpressResponse, next: NextFunction): Promise<void> => {
    // Mounted without a path prefix: /api/v1/* plus the over-receipt
    // policy alias are proxied.
    const fullPath = req.path;
    const isPolicyAlias = fullPath === OVER_RECEIPT_POLICY_ALIAS;
    if (!fullPath.startsWith("/api/v1/") && !isPolicyAlias) {
      next();
      return;
    }
    const target = resolveProxyTarget(fullPath);
    if (!target) {
      next();
      return;
    }
    const session = req.session as BffSession | undefined;
    if (!session?.user || !session.accessToken) {
      res.status(401).json({ code: "UNAUTHORIZED", message: "Chưa đăng nhập." });
      return;
    }
    const pathTenantId = extractPathTenantId(fullPath);
    if (!checkTenantAccess(pathTenantId, session.selectedTenantId, session.isPlatformAdmin)) {
      res.status(403).json({ code: "TENANT_FORBIDDEN", message: "Không thuộc tổ chức này." });
      return;
    }
    // The alias carries no tenant in the path: the session's selected
    // tenant scopes it, exactly like the tenant check above.
    let upstreamPath = fullPath;
    if (isPolicyAlias) {
      if (!session.selectedTenantId) {
        res.status(403).json({ code: "TENANT_FORBIDDEN", message: "Vui lòng chọn một tổ chức." });
        return;
      }
      upstreamPath = `/api/v1/tenants/${session.selectedTenantId}/over-receipt-policy`;
    }
    const query = req.originalUrl.includes("?")
      ? req.originalUrl.slice(req.originalUrl.indexOf("?"))
      : "";
    const upstreamUrl = `${serviceBaseUrl(target)}${upstreamPath}${query}`;
    let body: Buffer | undefined;
    try {
      body = await readRequestBody(req);
    } catch {
      res.status(400).json({ code: "VALIDATION_FAILED", message: "Không đọc được nội dung." });
      return;
    }
    const headers: Record<string, string> = {
      authorization: `Bearer ${session.accessToken}`,
    };
    if (req.headers["content-type"]) {
      headers["content-type"] = req.headers["content-type"];
    }
    if (req.headers.accept) {
      headers.accept = req.headers.accept;
    }
    let upstream: Response;
    try {
      upstream = await fetchFn(upstreamUrl, {
        method: req.method,
        headers,
        // Uint8Array is a valid BodyInit under both the DOM and Node fetch types.
        body: body ? new Uint8Array(body) : undefined,
        signal: AbortSignal.timeout(10000),
      });
    } catch (error) {
      console.error(`[proxy] ${target} unreachable (${upstreamUrl}):`, error);
      res
        .status(502)
        .json({ code: "UPSTREAM_UNREACHABLE", message: "Dịch vụ không kết nối được." });
      return;
    }
    res.status(upstream.status);
    const contentType = upstream.headers.get("content-type");
    if (contentType) {
      res.setHeader("content-type", contentType);
    }
    if (upstream.status === 204 || upstream.status === 304) {
      res.end();
      return;
    }
    const buffer = Buffer.from(await upstream.arrayBuffer());
    res.send(buffer);
  };
}
