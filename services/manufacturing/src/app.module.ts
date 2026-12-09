import { Module } from "@nestjs/common";
import { HealthController } from "./health/health.controller";
import { HealthService } from "./health/health.service";
import { BomsModule } from "./boms/boms.module";
import { QcModule } from "./qc/qc.module";
import { ProductionModule } from "./production/production.module";

@Module({
  imports: [BomsModule, QcModule, ProductionModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class AppModule {}
