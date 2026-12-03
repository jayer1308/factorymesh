import type { NextFunction, Request, Response as ExpressResponse } from "express";
import type { BffSession } from "../auth/session.js";

/**
 * BFF proxy for /api/v1/*.
 *
 * Routing (coordinator contract): /partners -> orders :3001,
 * /items -> inventory :3002, /boms -> manufacturing :3003,
 * everything else under /tenants/* (and non-tenant /api/v1 paths)
 * -> platform :3008.
 *
 * Enforcement, before any forward:
 *  - a logged-in session with an access token (401 otherwise);
 *  - the tenant in the path must equal the session's selected tenant
 *    (403 TENANT_FORBIDDEN otherwise);
 *  - CSRF is enforced by the global CSRF middleware, not here.
 * The client's Authorization header is NEVER trusted: the BFF injects
 * its own `Authorization: Bearer <session access token>`.
 */

export type ProxyServiceName = "platform" | "orders" | "inventory" | "manufacturing";

export const SERVICE_BASE_URLS: Record<ProxyServiceName, string> = {
  platform: "http://localhost:3008",
  orders: "http://localhost:3001",
  inventory: "http://localhost:3002",
  manufacturing: "http://localhost:3003",
};

export const SERVICE_ENV_VARS: Record<ProxyServiceName, string> = {
  platform: "PLATFORM_URL",
  orders: "ORDERS_URL",
  inventory: "INVENTORY_URL",
  manufacturing: "MANUFACTURING_URL",
};

export function serviceBaseUrl(service: ProxyServiceName): string {
  return process.env[SERVICE_ENV_VARS[service]] ?? SERVICE_BASE_URLS[service];
}

/** Resolve which backend service owns a /api/v1/... path. */
export function resolveProxyTarget(pathname: string): ProxyServiceName | null {
  if (!pathname.startsWith("/api/v1/")) {
    return null;
  }
  const segments = pathname.split("/").filter((s) => s.length > 0);
  // segments: ["api", "v1", "tenants", "<tenantId>", "<resource>", ...]
  const resource = segments[1] === "v1" && segments[2] === "tenants" ? segments[4] : segments[2];
  if (resource === "partners") {
    return "orders";
  }
  if (resource === "items") {
    return "inventory";
  }
  if (resource === "boms") {
    return "manufacturing";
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
    // Mounted without a path prefix: only /api/v1/* is proxied.
    const fullPath = req.path;
    if (!fullPath.startsWith("/api/v1/")) {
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
    if (
      !checkTenantAccess(pathTenantId, session.selectedTenantId, session.isPlatformAdmin)
    ) {
      res.status(403).json({ code: "TENANT_FORBIDDEN", message: "Không thuộc tổ chức này." });
      return;
    }
    const query = req.originalUrl.includes("?")
      ? req.originalUrl.slice(req.originalUrl.indexOf("?"))
      : "";
    const upstreamUrl = `${serviceBaseUrl(target)}${fullPath}${query}`;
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
