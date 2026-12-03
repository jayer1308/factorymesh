import { Module } from "@nestjs/common";
import { Pool } from "pg";
import { HealthController } from "./health/health.controller";
import { HealthService } from "./health/health.service";
import { JwtAuthGuard } from "./platform/auth.guard";
import { OutboxRelayService } from "./platform/outbox-relay.service";
import { PlatformController } from "./platform/platform.controller";
import { PG_POOL, PlatformService } from "./platform/platform.service";

@Module({
  controllers: [HealthController, PlatformController],
  providers: [
    HealthService,
    JwtAuthGuard,
    PlatformService,
    OutboxRelayService,
    {
      provide: PG_POOL,
      useFactory: () =>
        new Pool({
          connectionString: process.env.DATABASE_URL ?? "",
          max: 10,
        }),
    },
  ],
})
export class AppModule {}
