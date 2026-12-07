import { Module } from "@nestjs/common";
import { HealthController } from "./health/health.controller";
import { HealthService } from "./health/health.service";
import { BomsModule } from "./boms/boms.module";
import { QcModule } from "./qc/qc.module";

@Module({
  imports: [BomsModule, QcModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class AppModule {}
