import { Module } from "@nestjs/common";
import { HealthController } from "./health/health.controller";
import { HealthService } from "./health/health.service";
import { BomsModule } from "./boms/boms.module";
import { QcModule } from "./qc/qc.module";
import { ProductionModule } from "./production/production.module";
import { RecallModule } from "./recall/recall.module";
import { WarrantyModule } from "./warranty/warranty.module";

@Module({
  imports: [BomsModule, QcModule, ProductionModule, RecallModule, WarrantyModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class AppModule {}
