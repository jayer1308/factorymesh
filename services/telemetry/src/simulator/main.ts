/**
 * Device simulator CLI (M6, GOAL-010).
 *
 * Run: pnpm --filter @factorymesh/telemetry run simulator -- [args]
 * Publishes the deterministic plan from simulator-core.ts to Mosquitto
 * at QoS 1, waiting for each publish ack, paced by tick. Devices must
 * be pre-registered via the telemetry API by the caller.
 * On success prints exactly one JSON line to stdout:
 *   {"sent":N,"unique":N,"duplicatesInjected":N,"devices":N,"seconds":S}
 * Broker unreachable / publish failure: clear error on stderr, exit 1.
 * Bad arguments: usage on stderr, exit 2.
 */
import mqtt from "mqtt";
import { buildPlan, parseArgs, USAGE, type SimulatorOptions } from "./simulator-core";

const CONNECT_TIMEOUT_MS = 5000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run(options: SimulatorOptions): Promise<void> {
  const client = mqtt.connect(options.broker, {
    connectTimeout: CONNECT_TIMEOUT_MS,
    reconnectPeriod: 0,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `cannot connect to MQTT broker ${options.broker} (timeout after ${CONNECT_TIMEOUT_MS}ms)`,
          ),
        );
      }, CONNECT_TIMEOUT_MS + 1000);
      client.once("connect", () => {
        clearTimeout(timer);
        resolve();
      });
      client.once("error", (err) => {
        clearTimeout(timer);
        const detail = err.message || (err as NodeJS.ErrnoException).code || String(err);
        reject(new Error(`cannot connect to MQTT broker ${options.broker}: ${detail}`));
      });
    });

    const startTimeMs = Date.now();
    const plan = buildPlan(options, startTimeMs);
    let sent = 0;
    let currentTick = 0;
    for (const publish of plan.publishes) {
      if (publish.tick > currentTick) {
        currentTick = publish.tick;
        const waitMs = startTimeMs + currentTick * options.intervalMs - Date.now();
        if (waitMs > 0) await sleep(waitMs);
      }
      await new Promise<void>((resolve, reject) => {
        client.publish(publish.topic, JSON.stringify(publish.payload), { qos: 1 }, (err) => {
          if (err) {
            reject(new Error(`publish to ${publish.topic} failed: ${err.message}`));
          } else {
            resolve();
          }
        });
      });
      sent += 1;
    }

    console.log(
      JSON.stringify({
        sent,
        unique: plan.unique,
        duplicatesInjected: plan.duplicatesInjected,
        devices: options.devices,
        seconds: options.seconds,
      }),
    );
  } finally {
    client.end(true);
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return;
  }
  let options: SimulatorOptions;
  try {
    options = parseArgs(argv);
  } catch (err) {
    console.error(`simulator: ${(err as Error).message}`);
    console.error(USAGE);
    process.exit(2);
  }
  try {
    await run(options);
  } catch (err) {
    console.error(`simulator: ${(err as Error).message}`);
    process.exit(1);
  }
}

void main();
