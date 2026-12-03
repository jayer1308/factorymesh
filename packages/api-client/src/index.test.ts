import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClientError, getHealth, getServicesHealth } from "./index.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api-client", () => {
  it("parses a good services-health response", async () => {
    const body = {
      checkedAt: "2026-12-03T12:00:00.000Z",
      services: [{ name: "orders", status: "ok", url: "http://localhost:3001" }],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const result = await getServicesHealth("http://localhost:3000");
    expect(result.services).toHaveLength(1);
    expect(result.services[0].name).toBe("orders");
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:3000/api/services/health",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("throws ApiClientError on a 500 response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("boom", { status: 500 })),
    );
    await expect(getServicesHealth("http://localhost:3000")).rejects.toBeInstanceOf(
      ApiClientError,
    );
    await expect(getServicesHealth("http://localhost:3000")).rejects.toMatchObject({
      status: 500,
    });
  });

  it("getHealth parses a single-service health response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ service: "web", status: "ok", version: "0.1.0" }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const result = await getHealth("http://localhost:3000");
    expect(result).toEqual({ service: "web", status: "ok", version: "0.1.0" });
  });
});
