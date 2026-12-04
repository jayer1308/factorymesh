import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { SagaCompensatePayloadSchema, sagaStepTimeoutMs } from "@factorymesh/contracts";
import type { Pool, QueryResultRow } from "pg";
import { PG_POOL } from "../partners/partners.service";
import { buildEnvelope, insertOutbox } from "../events/outbox";

/** How often the sweeper looks for timed-out saga steps (env-overridable). */
const SAGA_SWEEP_INTERVAL_MS = Number(process.env.SAGA_SWEEP_INTERVAL_MS ?? 10000);

/**
 * Saga timeout sweeper (orders service): a saga step that produces no
 * result within SAGA_STEP_TIMEOUT_MS (default 30000, env-overridable)
 * fails the saga — the order shows waiting/failed (its sagaStatus) —
 * and compensation publishes ONE orders.saga.compensate event listing
 * every reservation the saga created, so Inventory releases the hold
 * when it returns (Inventory is the only handler of that event; the
 * released announcement flows the other way, Inventory -> orders).
 * The orders lines are reconciled locally in the same transaction
 * (qty_reserved zeroed, reservation cleared), so the order never keeps
 * phantom reserved stock waiting on event delivery. Stock never goes
 * negative: nothing is reserved twice and the release is idempotent
 * in Inventory (W2).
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
          const reservationIds = lines
            .map((l) => String(l["reservation_id"]))
            .filter((id) => id.length > 0);
          // Reconcile the order locally first: the hold is being
          // released, so the lines must not keep counting it.
          await client.query(
            `UPDATE order_lines SET qty_reserved = 0, reservation_id = NULL WHERE order_id = $1`,
            [row["order_id"]],
          );
          if (reservationIds.length > 0) {
            const compensate = {
              tenantId: String(row["tenant_id"]),
              orderId: String(row["order_id"]),
              correlationId: String(row["correlation_id"]),
              reservationIds,
              reason: "saga timeout compensation",
            };
            const checked = SagaCompensatePayloadSchema.safeParse(compensate);
            if (!checked.success) {
              throw new Error(`cannot build compensate event: ${checked.error.message}`);
            }
            await insertOutbox(
              client,
              buildEnvelope(
                "orders.saga.compensate",
                String(row["tenant_id"]),
                String(row["order_id"]),
                checked.data,
              ),
            );
          }
          await client.query("COMMIT");
          failed += 1;
          this.logger.warn(
            `Saga ${String(row["correlation_id"])} (order ${String(row["order_id"])}) timed out at step ${step}; compensation released ${reservationIds.length} reservation(s)`,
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
    } catch (err) {
      // A failed sweep must never kill the service: the DB may be
      // temporarily down, or the migrations may not have run yet (the
      // integration gate boots the stack without migrations, so the
      // saga_instances table does not exist). Log and retry on the
      // next tick — same rule as the outbox relay and the inventory
      // expiry sweeper. Without this, the first tick (~10s after boot)
      // throws an unhandled rejection and Node exits (M2 CI lesson).
      this.logger.warn(
        `Saga sweeper tick failed: ${err instanceof Error ? err.message : err}`,
      );
      return 0;
    } finally {
      this.running = false;
    }
  }
}
