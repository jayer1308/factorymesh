import { Module } from "@nestjs/common";
import { HealthController } from "./health/health.controller";
import { HealthService } from "./health/health.service";
import { PaymentsModule } from "./payments/payments.module";

@Module({
  imports: [PaymentsModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class AppModule {}
