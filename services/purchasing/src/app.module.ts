import { Module } from "@nestjs/common";
import { HealthController } from "./health/health.controller";
import { HealthService } from "./health/health.service";
import { PurchasingModule } from "./purchasing/purchasing.module";

@Module({
  imports: [PurchasingModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class AppModule {}
