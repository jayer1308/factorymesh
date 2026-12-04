import { Module } from "@nestjs/common";
import { HealthController } from "./health/health.controller";
import { HealthService } from "./health/health.service";
import { PartnersModule } from "./partners/partners.module";
import { SalesModule } from "./sales/sales.module";

@Module({
  imports: [PartnersModule, SalesModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class AppModule {}
