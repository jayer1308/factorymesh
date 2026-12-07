import { Controller, Get } from "@nestjs/common";
import type { ServiceHealth, ServicesHealthResponse } from "@factorymesh/contracts";

interface ServiceTarget {
  name: string;
  envVar: string;
  defaultUrl: string;
}

const SERVICE_TARGETS: ServiceTarget[] = [
  { name: "platform", envVar: "PLATFORM_URL", defaultUrl: "http://localhost:3008" },
  { name: "orders", envVar: "ORDERS_URL", defaultUrl: "http://localhost:3001" },
  { name: "inventory", envVar: "INVENTORY_URL", defaultUrl: "http://localhost:3002" },
  {
    name: "manufacturing",
    envVar: "MANUFACTURING_URL",
    defaultUrl: "http://localhost:3003",
  },
  { name: "finance", envVar: "FINANCE_URL", defaultUrl: "http://localhost:3004" },
  { name: "purchasing", envVar: "PURCHASING_URL", defaultUrl: "http://localhost:3009" },
  { name: "telemetry", envVar: "TELEMETRY_URL", defaultUrl: "http://localhost:3005" },
];

const FETCH_TIMEOUT_MS = 2000;

@Controller()
export class HealthController {
  @Get("health")
  getHealth(): { service: string; status: string; version: string } {
    return { service: "web", status: "ok", version: "0.1.0" };
  }

  @Get("api/services/health")
  async getServicesHealth(): Promise<ServicesHealthResponse> {
    const checkedAt = new Date().toISOString();
    const services = await Promise.all(
      SERVICE_TARGETS.map(async (target): Promise<ServiceHealth> => {
        const url = process.env[target.envVar] ?? target.defaultUrl;
        try {
          const response = await fetch(`${url}/health`, {
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          return {
            name: target.name,
            url,
            status: response.ok ? "ok" : "unreachable",
            httpStatus: response.status,
          };
        } catch {
          return { name: target.name, url, status: "unreachable" };
        }
      }),
    );
    return { checkedAt, services };
  }
}
