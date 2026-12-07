import { afterEach, describe, expect, it, vi } from "vitest";
import { HealthController } from "./health.controller.js";

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.PLATFORM_URL;
  delete process.env.ORDERS_URL;
  delete process.env.INVENTORY_URL;
  delete process.env.MANUFACTURING_URL;
  delete process.env.FINANCE_URL;
  delete process.env.PURCHASING_URL;
  delete process.env.TELEMETRY_URL;
});

describe("HealthController", () => {
  it("GET /health returns the web service identity", () => {
    const controller = new HealthController();
    expect(controller.getHealth()).toEqual({
      service: "web",
      status: "ok",
      version: "0.1.0",
    });
  });

  it("aggregates ok/unreachable across the 7 services in parallel", async () => {
    const controller = new HealthController();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((url: string) => {
        if (url.startsWith("http://localhost:3008")) {
          return Promise.resolve(new Response("{}", { status: 200 }));
        }
        if (url.startsWith("http://localhost:3001")) {
          return Promise.resolve(new Response("{}", { status: 200 }));
        }
        if (url.startsWith("http://localhost:3002")) {
          return Promise.resolve(new Response("{}", { status: 500 }));
        }
        return Promise.reject(new Error("connect ECONNREFUSED"));
      }),
    );
    const result = await controller.getServicesHealth();
    expect(result.services).toHaveLength(7);
    expect(result.services.map((s) => s.name)).toEqual([
      "platform",
      "orders",
      "inventory",
      "manufacturing",
      "finance",
      "purchasing",
      "telemetry",
    ]);
    const byName = Object.fromEntries(result.services.map((s) => [s.name, s]));
    expect(byName.platform.status).toBe("ok");
    expect(byName.platform.httpStatus).toBe(200);
    expect(byName.orders.status).toBe("ok");
    expect(byName.orders.httpStatus).toBe(200);
    expect(byName.inventory.status).toBe("unreachable");
    expect(byName.inventory.httpStatus).toBe(500);
    expect(byName.manufacturing.status).toBe("unreachable");
    expect(byName.manufacturing.httpStatus).toBeUndefined();
    expect(byName.finance.status).toBe("unreachable");
    expect(byName.telemetry.status).toBe("unreachable");
    expect(Number.isNaN(Date.parse(result.checkedAt))).toBe(false);
  });

  it("honours the *_URL env overrides", async () => {
    process.env.ORDERS_URL = "http://127.0.0.1:3999";
    const controller = new HealthController();
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await controller.getServicesHealth();
    expect(result.services[1].name).toBe("orders");
    expect(result.services[1].url).toBe("http://127.0.0.1:3999");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:3999/health",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
});
