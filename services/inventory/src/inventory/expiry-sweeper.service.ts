import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { InventoryService } from "./inventory.service";

const SWEEP_INTERVAL_MS = 5000;

/**
 * Reservation expiry sweeper: every 5s, expires past-due active
 * reservations (status expired, held stock released, expire movement,
 * inventory.reservation.released event with reason 'expired').
 * Runs only when DATABASE_URL is set; a tick never overlaps the
 * previous one and never crashes the service on a DB error.
 */
@Injectable()
export class ExpirySweeperService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExpirySweeperService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(InventoryService)
    private readonly inventory: InventoryService,
  ) {}

  onModuleInit(): void {
    if (!process.env.DATABASE_URL) {
      this.logger.warn("DATABASE_URL not set; expiry sweeper disabled");
      return;
    }
    this.timer = setInterval(() => {
      void this.sweepOnce();
    }, SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** One sweep tick: expire every past-due active reservation. */
  async sweepOnce(): Promise<number> {
    if (this.running) {
      return 0;
    }
    this.running = true;
    try {
      const expired = await this.inventory.expireDue();
      if (expired.length > 0) {
        this.logger.log(`expired ${expired.length} reservation(s)`);
      }
      return expired.length;
    } catch (err: unknown) {
      this.logger.warn(
        `expiry sweep failed: ${err instanceof Error ? err.message : err}`,
      );
      return 0;
    } finally {
      this.running = false;
    }
  }
}
