import { Module } from "@nestjs/common";
import { Pool } from "pg";
import { fetchMembership } from "../auth/membership-client";
import {
  DEFAULT_TOKEN_VALIDATOR,
  MEMBERSHIP_CLIENT,
  TOKEN_VALIDATOR,
  TenantAuthGuard,
} from "../auth/tenant-auth.guard";
import { MqttIngestionService } from "./mqtt-ingestion.service";
import { TelemetryController } from "./telemetry.controller";
import { TELEMETRY_PG_POOL, TelemetryService } from "./telemetry.service";

@Module({
  controllers: [TelemetryController],
  providers: [
    TelemetryService,
    MqttIngestionService,
    TenantAuthGuard,
    {
      provide: TELEMETRY_PG_POOL,
      useFactory: () => new Pool({ connectionString: process.env.DATABASE_URL, max: 10 }),
    },
    { provide: TOKEN_VALIDATOR, useValue: DEFAULT_TOKEN_VALIDATOR },
    {
      provide: MEMBERSHIP_CLIENT,
      useValue: (tenantId: string, token: string) => fetchMembership(tenantId, token),
    },
  ],
})
export class TelemetryModule {}
