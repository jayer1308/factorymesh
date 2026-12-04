import { Module } from "@nestjs/common";
import { HealthController } from "./health/health.controller";
import { HealthService } from "./health/health.service";
import { InventoryModule } from "./inventory/inventory.module";
import { ItemsModule } from "./items/items.module";

@Module({
  imports: [ItemsModule, InventoryModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class AppModule {}
