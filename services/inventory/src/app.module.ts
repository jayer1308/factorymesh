import { Module } from "@nestjs/common";
import { HealthController } from "./health/health.controller";
import { HealthService } from "./health/health.service";
import { ItemsModule } from "./items/items.module";

@Module({
  imports: [ItemsModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class AppModule {}
