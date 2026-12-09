import { Module } from "@nestjs/common";
import { HealthController } from "./health/health.controller";
import { HealthService } from "./health/health.service";
import { TelemetryModule } from "./telemetry/telemetry.module";

@Module({
  imports: [TelemetryModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class AppModule {}
