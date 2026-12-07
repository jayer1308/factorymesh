import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Queue } from "bullmq";
import type { Pool } from "pg";
import { queueForEventType } from "@factorymesh/contracts";
import { PG_POOL } from "../items/items.service";

export const EVENTS_QUEUE = "factorymesh-events";
const RELAY_INTERVAL_MS = 2000;

/**
 * Outbox relay: every 2s, publishes unpublished outbox rows to BullMQ
 * (Redis) and stamps published_at. A publish failure leaves the row
 * unpublished for the next tick — the relay never loses an event and
 * never crashes the service when Redis is down (it logs once until
 * Redis recovers). Each event type goes to its handling service's
 * queue (queueForEventType, contracts) — a shared queue lets an idle
 * worker win the race for every forwarded job and starve the handler
 * (observed 07/12: a saga event bounced 50 times and was lost).
 *
 * The job name is the event_type COLUMN (platform pattern, M1 relay
 * bug): the envelope payload carries no eventType field, so reading
 * the type from the payload would queue every event under a wrong
 * fallback name and consumers would reject it as unknown.
 */
@Injectable()
export class OutboxRelayService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxRelayService.name);
  private timer: NodeJS.Timeout | null = null;
  private queues = new Map<string, Queue>();
  private redisDownLogged = false;
  private running = false;

  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  onModuleInit(): void {
    if (!process.env.DATABASE_URL) {
      this.logger.warn("DATABASE_URL not set; outbox relay disabled");
      return;
    }
    this.timer = setInterval(() => {
      void this.relayOnce();
    }, RELAY_INTERVAL_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const queue of this.queues.values()) {
      await queue.close().catch(() => undefined);
    }
    this.queues.clear();
  }

  /** One relay tick: publish every unpublished row, oldest first. */
  async relayOnce(): Promise<number> {
    if (this.running) {
      return 0;
    }
    this.running = true;
    try {
      const { rows } = await this.pool.query(
        `SELECT id, event_id, event_type, payload FROM outbox
          WHERE published_at IS NULL ORDER BY created_at ASC LIMIT 100`,
      );
      let published = 0;
      for (const row of rows) {
        try {
          const payload =
            typeof row.payload === "string" ? JSON.parse(row.payload as string) : row.payload;
          const jobName = (row.event_type as string) || payload?.eventType || "inventory.event";
          const queue = this.getQueueFor(jobName);
          await queue.add(jobName, payload, {
            jobId: row.event_id as string,
          });
          await this.pool.query(`UPDATE outbox SET published_at = now() WHERE id = $1`, [row.id]);
          published += 1;
          this.redisDownLogged = false;
        } catch (err) {
          // A duplicate jobId means a previous tick published the row
          // but crashed before stamping it: the event is already on
          // the queue, so stamp it and move on.
          if (err instanceof Error && /already exist/i.test(err.message)) {
            await this.pool.query(`UPDATE outbox SET published_at = now() WHERE id = $1`, [row.id]);
            published += 1;
            continue;
          }
          if (!this.redisDownLogged) {
            this.logger.warn(
              `Outbox relay cannot reach Redis; will retry: ${err instanceof Error ? err.message : err}`,
            );
            this.redisDownLogged = true;
          }
          break;
        }
      }
      return published;
    } catch (err) {
      this.logger.warn(`Outbox relay tick failed: ${err instanceof Error ? err.message : err}`);
      return 0;
    } finally {
      this.running = false;
    }
  }

  /** Each event type goes to its handling service's queue (contracts). */
  private getQueueFor(jobName: string): Queue {
    return this.getQueue(queueForEventType(jobName));
  }

  private getQueue(queueName: string): Queue {
    let queue = this.queues.get(queueName);
    if (!queue) {
      const url = process.env.REDIS_URL ?? "redis://localhost:6379";
      queue = new Queue(queueName, { connection: parseRedisUrl(url) });
      queue.on("error", (err: Error) => {
        if (!this.redisDownLogged) {
          this.logger.warn(`BullMQ queue error: ${err.message}`);
          this.redisDownLogged = true;
        }
      });
      this.queues.set(queueName, queue);
    }
    return queue;
  }
}

/** Parse a redis:// URL into BullMQ/ioredis connection options. */
export function parseRedisUrl(url: string): {
  host: string;
  port: number;
  username?: string;
  password?: string;
  tls?: Record<string, unknown>;
} {
  const parsed = new URL(url);
  const options: {
    host: string;
    port: number;
    username?: string;
    password?: string;
    tls?: Record<string, unknown>;
  } = {
    host: parsed.hostname || "localhost",
    port: Number(parsed.port || 6379),
  };
  if (parsed.username) {
    options.username = decodeURIComponent(parsed.username);
  }
  if (parsed.password) {
    options.password = decodeURIComponent(parsed.password);
  }
  if (parsed.protocol === "rediss:") {
    options.tls = {};
  }
  return options;
}
