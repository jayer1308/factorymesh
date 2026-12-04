import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { sagaStepTimeoutMs } from "@factorymesh/contracts";
import type { Pool, QueryResultRow } from "pg";
import { PG_POOL } from "../partners/partners.service";
import { buildEnvelope, insertOutbox } from "../events/outbox";

/** How often the sweeper looks for timed-out saga steps (env-overridable). */
const SAGA_SWEEP_INTERVAL_MS = Number(process.env.SAGA_SWEEP_INTERVAL_MS ?? 10000);

/**
 * Saga timeout sweeper (orders service): a saga step that produces no
 * result within SAGA_STEP_TIMEOUT_MS (default 30000, env-overridable)
 * fails the saga — the order shows waiting/failed (its sagaStatus) —
 * and compensation publishes inventory.reservation.released for every
 * reservation the saga created, so Inventory releases the hold when it
 * returns. Stock never goes negative: nothing is reserved twice and
 * the release is idempotent in Inventory (W2).
 */
@Injectable()
export class SagaSweeperService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SagaSweeperService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  onModuleInit(): void {
    if (!process.env.DATABASE_URL) {
      this.logger.warn("DATABASE_URL not set; saga sweeper disabled");
      return;
    }
    this.timer = setInterval(() => {
      void this.checkTimeouts();
    }, SAGA_SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * One sweep: fail every in-progress saga whose current step started
   * longer than the timeout ago, and publish compensation releases.
   * Returns the number of sagas failed.
   */
  async checkTimeouts(now: Date = new Date()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      const timeoutMs = sagaStepTimeoutMs();
      const cutoff = new Date(now.getTime() - timeoutMs);
      const { rows: sagas } = await this.pool.query<QueryResultRow>(
        `SELECT * FROM saga_instances
          WHERE status = 'in_progress' AND step_started_at < $1
          ORDER BY step_started_at ASC`,
        [cutoff.toISOString()],
      );
      let failed = 0;
      for (const saga of sagas) {
        const client = await this.pool.connect();
        try {
          await client.query("BEGIN");
          const locked = await client.query<QueryResultRow>(
            `SELECT * FROM saga_instances WHERE id = $1 FOR UPDATE`,
            [saga["id"]],
          );
          const row = locked.rows[0];
          if (!row || row["status"] !== "in_progress") {
            await client.query("ROLLBACK");
            continue;
          }
          const step = String(row["current_step"]);
          const reason = `saga step ${step} timed out after ${timeoutMs}ms with no result`;
          await client.query(
            `UPDATE saga_instances
                SET status = 'failed', failure_reason = $1, updated_at = now()
              WHERE id = $2`,
            [reason, row["id"]],
          );
          const { rows: lines } = await client.query<QueryResultRow>(
            `SELECT reservation_id FROM order_lines
              WHERE order_id = $1 AND reservation_id IS NOT NULL`,
            [row["order_id"]],
          );
          for (const line of lines) {
            await insertOutbox(
              client,
              buildEnvelope(
                "inventory.reservation.released",
                String(row["tenant_id"]),
                String(row["order_id"]),
                {
                  tenantId: String(row["tenant_id"]),
                  orderId: String(row["order_id"]),
                  reservationId: String(line["reservation_id"]),
                  correlationId: String(row["correlation_id"]),
                  reason: "saga timeout compensation",
                },
              ),
            );
          }
          await client.query("COMMIT");
          failed += 1;
          this.logger.warn(
            `Saga ${String(row["correlation_id"])} (order ${String(row["order_id"])}) timed out at step ${step}; compensation released ${lines.length} reservation(s)`,
          );
        } catch (err) {
          await client.query("ROLLBACK").catch(() => undefined);
          this.logger.warn(
            `Saga sweeper failed for saga ${String(saga["id"])}: ${err instanceof Error ? err.message : err}`,
          );
        } finally {
          client.release();
        }
      }
      return failed;
    } finally {
      this.running = false;
    }
  }
}
