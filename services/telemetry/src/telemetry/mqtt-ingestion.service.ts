import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { connect, type MqttClient } from "mqtt";
import { TelemetryService } from "./telemetry.service";

/** Subscription covering every tenant/device telemetry topic (QoS 1). */
export const TELEMETRY_SUBSCRIPTION = "factorymesh/#";
const MAX_BACKOFF_MS = 30000;

/**
 * MQTT ingestion lifecycle (M6): subscribes `factorymesh/#` QoS 1 on
 * MQTT_URL (default mqtt://localhost:1883) and forwards every message
 * to TelemetryService.handleMessage. A broker outage never crashes the
 * HTTP API: connection failures log and retry with exponential
 * backoff (1s doubling to 30s). TELEMETRY_MQTT_ENABLED=false disables
 * the subscription entirely (unit tests).
 */
@Injectable()
export class MqttIngestionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MqttIngestionService.name);
  private client: MqttClient | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private backoffMs = 1000;
  private shuttingDown = false;

  constructor(
    @Inject(TelemetryService)
    private readonly telemetry: TelemetryService,
  ) {}

  onModuleInit(): void {
    if (process.env.TELEMETRY_MQTT_ENABLED === "false") {
      this.logger.log("MQTT ingestion disabled (TELEMETRY_MQTT_ENABLED=false)");
      return;
    }
    this.connectOnce();
  }

  onModuleDestroy(): void {
    this.shuttingDown = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.client) {
      this.client.removeAllListeners();
      this.client.end(true);
      this.client = null;
    }
  }

  private connectOnce(): void {
    if (this.shuttingDown) return;
    const url = process.env.MQTT_URL ?? "mqtt://localhost:1883";
    const client = connect(url, {
      connectTimeout: 5000,
      // Manual reconnect below: backoff instead of a fixed period.
      reconnectPeriod: 0,
      clean: true,
    });
    this.client = client;

    client.on("connect", () => {
      this.backoffMs = 1000;
      client.subscribe(TELEMETRY_SUBSCRIPTION, { qos: 1 }, (err) => {
        if (err) {
          this.logger.error(`MQTT subscribe ${TELEMETRY_SUBSCRIPTION} failed: ${err.message}`);
          return;
        }
        this.logger.log(`MQTT subscribed ${TELEMETRY_SUBSCRIPTION} (QoS 1) on ${url}`);
      });
    });
    client.on("message", (topic, payload) => {
      void this.telemetry.handleMessage(topic, payload).catch((err: unknown) => {
        this.logger.error(
          `telemetry ingestion failed for ${topic}: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    });
    client.on("error", (err) => {
      // Log only; the following close event schedules the retry.
      this.logger.warn(`MQTT error (${url}): ${err.message}`);
    });
    client.on("close", () => {
      if (this.client === client) this.client = null;
      client.removeAllListeners();
      this.scheduleReconnect(url);
    });
  }

  private scheduleReconnect(url: string): void {
    if (this.shuttingDown || this.reconnectTimer) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
    this.logger.warn(`MQTT disconnected (${url}); retrying in ${delay}ms`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectOnce();
    }, delay);
    this.reconnectTimer.unref?.();
  }
}
