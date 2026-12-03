import type { AuthMeResponse, CsrfResponse, ServicesHealthResponse } from "@factorymesh/contracts";

/** Org unit (branch / factory / warehouse / location), platform service. */
export interface OrgUnit {
  id: string;
  tenantId: string;
  kind: "branch" | "factory" | "warehouse" | "location";
  parentId: string | null;
  name: string;
  code: string;
}

export interface OrgUnitInput {
  kind: OrgUnit["kind"];
  parentId: string | null;
  name: string;
  code: string;
}

export interface OrgUnitUpdate {
  parentId?: string | null;
  name?: string;
  code?: string;
}

/** Tenant, platform service. */
export interface Tenant {
  id: string;
  code: string;
  name: string;
}

/** Partner (customer / supplier), orders service. */
export interface Partner {
  id: string;
  tenantId: string;
  type: "customer" | "supplier";
  name: string;
  code: string;
}

export interface PartnerInput {
  type: Partner["type"];
  name: string;
  code: string;
}

export interface PartnerUpdate {
  name?: string;
  code?: string;
}

/** Item, inventory service. */
export interface Item {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  baseUom: string;
}

export interface ItemInput {
  code: string;
  name: string;
  baseUom: string;
}

export interface ItemUpdate {
  name?: string;
  baseUom?: string;
}

/** BOM version, manufacturing service. */
export interface BomLine {
  componentItemId: string;
  qty: number;
  uom: string;
}

export interface BomVersion {
  id: string;
  tenantId: string;
  itemId: string;
  version: number;
  lines: BomLine[];
}

export interface BomInput {
  itemId: string;
  lines: BomLine[];
}

export interface BomUpdate {
  lines: BomLine[];
}

/** Error thrown by the typed client on transport or HTTP failures. */
export class ApiClientError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
  }
}

async function fetchJson(url: string, timeoutMs: number): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new ApiClientError(
      `Request to ${url} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return response;
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${path}`;
}

/**
 * GET /api/services/health from the BFF.
 * `baseUrl` is the BFF origin ("" for same-origin in the browser).
 * Throws ApiClientError on non-2xx responses.
 */
export async function getServicesHealth(baseUrl: string): Promise<ServicesHealthResponse> {
  const response = await fetchJson(joinUrl(baseUrl, "/api/services/health"), 5000);
  if (!response.ok) {
    throw new ApiClientError(
      `GET /api/services/health failed with status ${response.status}`,
      response.status,
    );
  }
  return (await response.json()) as ServicesHealthResponse;
}

/** GET /health of a single service (BFF or any backend service). */
export async function getHealth(
  baseUrl: string,
): Promise<{ service: string; status: string; version: string }> {
  const response = await fetchJson(joinUrl(baseUrl, "/health"), 5000);
  if (!response.ok) {
    throw new ApiClientError(`GET /health failed with status ${response.status}`, response.status);
  }
  return (await response.json()) as {
    service: string;
    status: string;
    version: string;
  };
}

/** Shared JSON request helper: throws ApiClientError on non-2xx. */
async function requestJson<T>(
  baseUrl: string,
  path: string,
  init: RequestInit & { csrfToken?: string } = {},
): Promise<T> {
  const { csrfToken, ...requestInit } = init;
  const headers: Record<string, string> = {
    ...(requestInit.headers as Record<string, string> | undefined),
  };
  if (csrfToken) {
    headers["X-CSRF-Token"] = csrfToken;
  }
  if (requestInit.body !== undefined && !headers["content-type"]) {
    headers["content-type"] = "application/json";
  }
  const response = await fetchJsonWithInit(joinUrl(baseUrl, path), 5000, {
    ...requestInit,
    headers,
  });
  if (!response.ok) {
    throw new ApiClientError(
      `${requestInit.method ?? "GET"} ${path} failed with status ${response.status}`,
      response.status,
    );
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

async function fetchJsonWithInit(
  url: string,
  timeoutMs: number,
  init: RequestInit,
): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new ApiClientError(
      `Request to ${url} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** GET /api/auth/me — session info (user, memberships, selected tenant). */
export async function getAuthMe(baseUrl: string): Promise<AuthMeResponse> {
  return requestJson<AuthMeResponse>(baseUrl, "/api/auth/me");
}

/** GET /api/auth/csrf — per-session CSRF token (kept in memory only). */
export async function getCsrfToken(baseUrl: string): Promise<string> {
  const body = await requestJson<CsrfResponse>(baseUrl, "/api/auth/csrf");
  return body.csrfToken;
}

/** POST /api/auth/logout — destroys the server-side session. */
export async function logout(baseUrl: string, csrfToken: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(baseUrl, "/api/auth/logout", {
    method: "POST",
    csrfToken,
  });
}

/** POST /api/auth/select-tenant — switch the session's selected tenant. */
export async function selectTenant(
  baseUrl: string,
  tenantId: string,
  csrfToken: string,
): Promise<AuthMeResponse> {
  return requestJson<AuthMeResponse>(baseUrl, "/api/auth/select-tenant", {
    method: "POST",
    body: JSON.stringify({ tenantId }),
    csrfToken,
  });
}

/** GET /api/v1/tenants (platform_admin only). */
export async function listTenants(baseUrl: string): Promise<Tenant[]> {
  return requestJson<Tenant[]>(baseUrl, "/api/v1/tenants");
}

/** GET /api/v1/tenants/:tenantId/org-units (optional ?kind= filter). */
export async function listOrgUnits(
  baseUrl: string,
  tenantId: string,
  kind?: OrgUnit["kind"],
): Promise<OrgUnit[]> {
  const query = kind ? `?kind=${encodeURIComponent(kind)}` : "";
  return requestJson<OrgUnit[]>(baseUrl, `/api/v1/tenants/${tenantId}/org-units${query}`);
}

/** POST /api/v1/tenants/:tenantId/org-units */
export async function createOrgUnit(
  baseUrl: string,
  tenantId: string,
  input: OrgUnitInput,
  csrfToken: string,
): Promise<OrgUnit> {
  return requestJson<OrgUnit>(baseUrl, `/api/v1/tenants/${tenantId}/org-units`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** PATCH /api/v1/tenants/:tenantId/org-units/:unitId */
export async function updateOrgUnit(
  baseUrl: string,
  tenantId: string,
  unitId: string,
  input: OrgUnitUpdate,
  csrfToken: string,
): Promise<OrgUnit> {
  return requestJson<OrgUnit>(baseUrl, `/api/v1/tenants/${tenantId}/org-units/${unitId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** DELETE /api/v1/tenants/:tenantId/org-units/:unitId */
export async function deleteOrgUnit(
  baseUrl: string,
  tenantId: string,
  unitId: string,
  csrfToken: string,
): Promise<void> {
  await requestJson<void>(baseUrl, `/api/v1/tenants/${tenantId}/org-units/${unitId}`, {
    method: "DELETE",
    csrfToken,
  });
}

/** GET /api/v1/tenants/:tenantId/partners */
export async function listPartners(baseUrl: string, tenantId: string): Promise<Partner[]> {
  return requestJson<Partner[]>(baseUrl, `/api/v1/tenants/${tenantId}/partners`);
}

/** POST /api/v1/tenants/:tenantId/partners */
export async function createPartner(
  baseUrl: string,
  tenantId: string,
  input: PartnerInput,
  csrfToken: string,
): Promise<Partner> {
  return requestJson<Partner>(baseUrl, `/api/v1/tenants/${tenantId}/partners`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** PATCH /api/v1/tenants/:tenantId/partners/:partnerId */
export async function updatePartner(
  baseUrl: string,
  tenantId: string,
  partnerId: string,
  input: PartnerUpdate,
  csrfToken: string,
): Promise<Partner> {
  return requestJson<Partner>(baseUrl, `/api/v1/tenants/${tenantId}/partners/${partnerId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** DELETE /api/v1/tenants/:tenantId/partners/:partnerId */
export async function deletePartner(
  baseUrl: string,
  tenantId: string,
  partnerId: string,
  csrfToken: string,
): Promise<void> {
  await requestJson<void>(baseUrl, `/api/v1/tenants/${tenantId}/partners/${partnerId}`, {
    method: "DELETE",
    csrfToken,
  });
}

/** GET /api/v1/tenants/:tenantId/items */
export async function listItems(baseUrl: string, tenantId: string): Promise<Item[]> {
  return requestJson<Item[]>(baseUrl, `/api/v1/tenants/${tenantId}/items`);
}

/** POST /api/v1/tenants/:tenantId/items */
export async function createItem(
  baseUrl: string,
  tenantId: string,
  input: ItemInput,
  csrfToken: string,
): Promise<Item> {
  return requestJson<Item>(baseUrl, `/api/v1/tenants/${tenantId}/items`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** PATCH /api/v1/tenants/:tenantId/items/:itemId */
export async function updateItem(
  baseUrl: string,
  tenantId: string,
  itemId: string,
  input: ItemUpdate,
  csrfToken: string,
): Promise<Item> {
  return requestJson<Item>(baseUrl, `/api/v1/tenants/${tenantId}/items/${itemId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** DELETE /api/v1/tenants/:tenantId/items/:itemId */
export async function deleteItem(
  baseUrl: string,
  tenantId: string,
  itemId: string,
  csrfToken: string,
): Promise<void> {
  await requestJson<void>(baseUrl, `/api/v1/tenants/${tenantId}/items/${itemId}`, {
    method: "DELETE",
    csrfToken,
  });
}

/** GET /api/v1/tenants/:tenantId/boms (latest version of each BOM). */
export async function listBoms(baseUrl: string, tenantId: string): Promise<BomVersion[]> {
  return requestJson<BomVersion[]>(baseUrl, `/api/v1/tenants/${tenantId}/boms`);
}

/** GET /api/v1/tenants/:tenantId/boms/:bomId (latest version). */
export async function getBom(
  baseUrl: string,
  tenantId: string,
  bomId: string,
): Promise<BomVersion> {
  return requestJson<BomVersion>(baseUrl, `/api/v1/tenants/${tenantId}/boms/${bomId}`);
}

/** GET /api/v1/tenants/:tenantId/boms/:bomId/versions/:version (read-only old version). */
export async function getBomVersion(
  baseUrl: string,
  tenantId: string,
  bomId: string,
  version: number,
): Promise<BomVersion> {
  return requestJson<BomVersion>(
    baseUrl,
    `/api/v1/tenants/${tenantId}/boms/${bomId}/versions/${version}`,
  );
}

/** POST /api/v1/tenants/:tenantId/boms (creates version 1). */
export async function createBom(
  baseUrl: string,
  tenantId: string,
  input: BomInput,
  csrfToken: string,
): Promise<BomVersion> {
  return requestJson<BomVersion>(baseUrl, `/api/v1/tenants/${tenantId}/boms`, {
    method: "POST",
    body: JSON.stringify(input),
    csrfToken,
  });
}

/** PATCH /api/v1/tenants/:tenantId/boms/:bomId (creates version N+1). */
export async function updateBom(
  baseUrl: string,
  tenantId: string,
  bomId: string,
  input: BomUpdate,
  csrfToken: string,
): Promise<BomVersion> {
  return requestJson<BomVersion>(baseUrl, `/api/v1/tenants/${tenantId}/boms/${bomId}`, {
    method: "PATCH",
    body: JSON.stringify(input),
    csrfToken,
  });
}
