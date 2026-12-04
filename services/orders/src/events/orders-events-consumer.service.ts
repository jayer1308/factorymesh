import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import type { Worker } from "bullmq";
import type { Pool } from "pg";
import { PG_POOL } from "../partners/partners.service";
import { startOrdersEventsConsumer } from "../events/orders-events.consumer";
import { SalesService } from "../sales/sales.service";

/**
 * NestJS wrapper that starts the BullMQ events consumer on module init.
 * The consumer degrades gracefully when Redis is unreachable (REST API
 * keeps serving; the start function logs a warning and returns null).
 */
@Injectable()
export class OrdersEventsConsumerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrdersEventsConsumerService.name);
  private worker: Worker | null = null;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(SalesService) private readonly sales: SalesService,
  ) {}

  async onModuleInit(): Promise<void> {
    // NestJS Logger has log(), not info(): adapt it to ConsumerLogger.
    const logger = {
      info: (message: string, ...args: unknown[]) => this.logger.log(message, ...args),
      warn: (message: string, ...args: unknown[]) => this.logger.warn(message, ...args),
      error: (message: string, ...args: unknown[]) => this.logger.error(message, ...args),
    };
    this.worker = await startOrdersEventsConsumer({
      redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
      sales: this.sales,
      pool: this.pool,
      logger,
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close().catch(() => undefined);
      this.worker = null;
    }
  }
}
