import type { ServicesHealthResponse } from "@factorymesh/contracts";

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
export async function getServicesHealth(
  baseUrl: string,
): Promise<ServicesHealthResponse> {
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
    throw new ApiClientError(
      `GET /health failed with status ${response.status}`,
      response.status,
    );
  }
  return (await response.json()) as {
    service: string;
    status: string;
    version: string;
  };
}
