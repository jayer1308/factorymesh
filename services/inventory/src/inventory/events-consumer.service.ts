import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import type { Worker } from "bullmq";
import { startEventsConsumer } from "./events-consumer";
import { InventoryService } from "./inventory.service";

/**
 * Starts the BullMQ events consumer with the app. Skipped when
 * DATABASE_URL is unset (unit-test boots); startEventsConsumer itself
 * degrades to null with a warning when Redis is unreachable, so a
 * local boot without Redis still serves HTTP.
 */
@Injectable()
export class EventsConsumerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EventsConsumerService.name);
  private worker: Worker | null = null;

  constructor(
    @Inject(InventoryService)
    private readonly inventory: InventoryService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!process.env.DATABASE_URL) {
      this.logger.warn("DATABASE_URL not set; events consumer disabled");
      return;
    }
    this.worker = await startEventsConsumer({
      redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
      inventory: this.inventory,
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close().catch(() => undefined);
      this.worker = null;
    }
  }
}
