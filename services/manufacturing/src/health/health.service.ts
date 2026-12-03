import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { Pool } from "pg";

export interface HealthStatus {
  service: string;
  status: string;
  version: string;
}

export interface ReadinessResult {
  ready: boolean;
  reason?: string;
}

@Injectable()
export class HealthService implements OnModuleDestroy {
  private pool: Pool | null = null;

  check(): HealthStatus {
    return { service: "manufacturing", status: "ok", version: "0.1.0" };
  }

  async ready(): Promise<ReadinessResult> {
    const url = process.env.DATABASE_URL;
    if (!url) {
      return { ready: false, reason: "DATABASE_URL is not configured" };
    }
    try {
      if (!this.pool) {
        this.pool = new Pool({
          connectionString: url,
          max: 1,
          connectionTimeoutMillis: 2000,
        });
      }
      await this.pool.query("SELECT 1");
      return { ready: true };
    } catch (err: unknown) {
      const reason =
        err instanceof Error ? err.message : "database check failed";
      return { ready: false, reason };
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }
}
