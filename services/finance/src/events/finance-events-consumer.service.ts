import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import type { Worker } from "bullmq";
import type { Pool } from "pg";
import { PG_POOL } from "../payments/payments.service";
import { startFinanceEventsConsumer } from "../events/finance-events.consumer";
import { PaymentsService } from "../payments/payments.service";

/**
 * NestJS wrapper that starts the BullMQ events consumer on module init.
 * The consumer degrades gracefully when Redis is unreachable (REST API
 * keeps serving; the start function logs a warning and returns null).
 */
@Injectable()
export class FinanceEventsConsumerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FinanceEventsConsumerService.name);
  private worker: Worker | null = null;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(PaymentsService) private readonly payments: PaymentsService,
  ) {}

  async onModuleInit(): Promise<void> {
    const logger = {
      info: (message: string, ...args: unknown[]) => this.logger.log(message, ...args),
      warn: (message: string, ...args: unknown[]) => this.logger.warn(message, ...args),
      error: (message: string, ...args: unknown[]) => this.logger.error(message, ...args),
    };
    this.worker = await startFinanceEventsConsumer({
      redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
      payments: this.payments,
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
