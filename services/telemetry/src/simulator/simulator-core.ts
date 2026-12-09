/**
 * Deterministic device-simulator core (M6, GOAL-010).
 *
 * Pure logic only: argument parsing, the mulberry32 PRNG and the
 * message plan. `main.ts` owns the MQTT connection and pacing, so the
 * exact publish sequence for a given seed can be unit-tested without a
 * broker. Devices must be pre-registered through the telemetry API by
 * the caller; the simulator only publishes.
 */

export interface SimulatorOptions {
  broker: string;
  tenant: string;
  devices: number;
  prefix: string;
  machinePrefix: string;
  seconds: number;
  intervalMs: number;
  /** 0 = off; K > 0 resends every Kth unique message once, immediately. */
  duplicateEvery: number;
  seed: number;
  tempBase: number;
  tempAmplitude: number;
  startSeq: number;
}

export const DEFAULT_OPTIONS: SimulatorOptions = {
  broker: "mqtt://localhost:1883",
  tenant: "demo",
  devices: 20,
  prefix: "sim",
  machinePrefix: "MAY-SIM",
  seconds: 60,
  intervalMs: 1000,
  duplicateEvery: 0,
  seed: 42,
  tempBase: 65,
  tempAmplitude: 10,
  startSeq: 1,
};

export type DeviceStatus = "running" | "stopped";

export interface TelemetryPayload {
  deviceId: string;
  tenantId: string;
  machineCode: string;
  seq: number;
  measuredAt: string;
  status: DeviceStatus;
  temperature: number;
  counter: number;
}

export interface PlannedPublish {
  /** 0-based tick this publish belongs to (drives pacing in main). */
  tick: number;
  topic: string;
  payload: TelemetryPayload;
  /** True for an injected duplicate resend of the previous unique message. */
  isDuplicate: boolean;
}

export interface SimulatorPlan {
  /** Publishes in wire order, duplicates included right after their original. */
  publishes: PlannedPublish[];
  unique: number;
  duplicatesInjected: number;
  ticks: number;
}

/** mulberry32: small deterministic PRNG, returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function deviceIdFor(prefix: string, index1Based: number): string {
  return `${prefix}-${String(index1Based).padStart(2, "0")}`;
}

export function machineCodeFor(machinePrefix: string, index1Based: number): string {
  return `${machinePrefix}-${String(index1Based).padStart(2, "0")}`;
}

export function topicFor(tenant: string, deviceId: string): string {
  return `factorymesh/${tenant}/devices/${deviceId}/telemetry`;
}

/** Number of ticks per device: one message per interval for `seconds`. */
export function tickCount(options: SimulatorOptions): number {
  return Math.max(1, Math.round((options.seconds * 1000) / options.intervalMs));
}

/**
 * Deterministic stopped windows: in every 20-tick cycle a device is
 * stopped for 3 ticks, phase-shifted per device so the fleet does not
 * stop in lockstep.
 */
export function statusAt(deviceIndex0Based: number, tick: number): DeviceStatus {
  return (tick + deviceIndex0Based * 3) % 20 >= 17 ? "stopped" : "running";
}

/**
 * Build the full publish plan. `startTimeMs` anchors measuredAt:
 * measuredAt = start + tick * intervalMs (never wall-clock jitter), so
 * two runs with the same seed and start produce identical payloads.
 * Temperature is tempBase + amplitude * (0.7 * sine + 0.3 * PRNG
 * jitter), rounded to 2 decimals; each device has its own PRNG stream
 * derived from the seed, so a device's series does not depend on how
 * many other devices are simulated. The counter increments only while
 * running and never decreases.
 */
export function buildPlan(options: SimulatorOptions, startTimeMs: number): SimulatorPlan {
  const ticks = tickCount(options);
  const publishes: PlannedPublish[] = [];
  let unique = 0;
  let duplicatesInjected = 0;

  interface DeviceState {
    rng: () => number;
    counter: number;
  }
  const states: DeviceState[] = [];
  for (let i = 0; i < options.devices; i += 1) {
    states.push({
      rng: mulberry32((options.seed ^ Math.imul(i + 1, 0x9e3779b9)) >>> 0),
      counter: 0,
    });
  }

  for (let tick = 0; tick < ticks; tick += 1) {
    for (let i = 0; i < options.devices; i += 1) {
      const state = states[i];
      const status = statusAt(i, tick);
      if (status === "running") state.counter += 1;
      const jitter = state.rng() * 2 - 1;
      const wave = Math.sin(tick / 6 + i);
      const temperature =
        Math.round((options.tempBase + options.tempAmplitude * (0.7 * wave + 0.3 * jitter)) * 100) /
        100;
      const deviceId = deviceIdFor(options.prefix, i + 1);
      const payload: TelemetryPayload = {
        deviceId,
        tenantId: options.tenant,
        machineCode: machineCodeFor(options.machinePrefix, i + 1),
        seq: options.startSeq + tick,
        measuredAt: new Date(startTimeMs + tick * options.intervalMs).toISOString(),
        status,
        temperature,
        counter: state.counter,
      };
      const topic = topicFor(options.tenant, deviceId);
      publishes.push({ tick, topic, payload, isDuplicate: false });
      unique += 1;
      if (options.duplicateEvery > 0 && unique % options.duplicateEvery === 0) {
        publishes.push({ tick, topic, payload, isDuplicate: true });
        duplicatesInjected += 1;
      }
    }
  }
  return { publishes, unique, duplicatesInjected, ticks };
}

const NUMERIC_FLAGS: Record<string, keyof SimulatorOptions> = {
  "--devices": "devices",
  "--seconds": "seconds",
  "--interval-ms": "intervalMs",
  "--duplicate-every": "duplicateEvery",
  "--seed": "seed",
  "--temp-base": "tempBase",
  "--temp-amplitude": "tempAmplitude",
  "--start-seq": "startSeq",
};

const STRING_FLAGS: Record<string, keyof SimulatorOptions> = {
  "--broker": "broker",
  "--tenant": "tenant",
  "--prefix": "prefix",
  "--machine-prefix": "machinePrefix",
};

export const USAGE = [
  "Usage: pnpm --filter @factorymesh/telemetry run simulator -- [args]",
  "",
  "Publishes deterministic simulated device telemetry over MQTT (QoS 1).",
  "Devices must be pre-registered via the telemetry API; the simulator",
  "does not register them.",
  "",
  "  --broker <url>         MQTT broker (default mqtt://localhost:1883)",
  "  --tenant <id>          Tenant id in topic + payload (default demo)",
  "  --devices <n>          Number of devices (default 20)",
  "  --prefix <p>           Device id prefix: <p>-01.. (default sim)",
  "  --machine-prefix <p>   Machine code prefix: <p>-01.. (default MAY-SIM)",
  "  --seconds <n>          Run length in seconds (default 60)",
  "  --interval-ms <n>      Per-device publish interval (default 1000)",
  "  --duplicate-every <k>  Resend every kth unique message once (default 0 = off)",
  "  --seed <n>             PRNG seed (default 42)",
  "  --temp-base <n>        Temperature base in C (default 65)",
  "  --temp-amplitude <n>   Temperature amplitude in C (default 10)",
  "  --start-seq <n>        First sequence number per device (default 1)",
  "  --help                 Show this help",
  "",
  "On success prints one JSON line: {sent, unique, duplicatesInjected, devices, seconds}.",
].join("\n");

function assertTopicSegment(flag: string, value: string): void {
  if (!value || /[\s/+#]/.test(value)) {
    throw new Error(`${flag} must be a non-empty value without whitespace, '/', '+' or '#'`);
  }
}

function validate(options: SimulatorOptions): void {
  assertTopicSegment("--tenant", options.tenant);
  assertTopicSegment("--prefix", options.prefix);
  assertTopicSegment("--machine-prefix", options.machinePrefix);
  if (!options.broker) throw new Error("--broker must not be empty");
  const positiveInt = (flag: string, value: number) => {
    if (!Number.isInteger(value) || value < 1) {
      throw new Error(`${flag} must be a positive integer, got ${value}`);
    }
  };
  positiveInt("--devices", options.devices);
  positiveInt("--interval-ms", options.intervalMs);
  if (!Number.isFinite(options.seconds) || options.seconds <= 0) {
    throw new Error(`--seconds must be a positive number, got ${options.seconds}`);
  }
  if (!Number.isInteger(options.duplicateEvery) || options.duplicateEvery < 0) {
    throw new Error(
      `--duplicate-every must be a non-negative integer, got ${options.duplicateEvery}`,
    );
  }
  if (!Number.isInteger(options.seed)) {
    throw new Error(`--seed must be an integer, got ${options.seed}`);
  }
  if (!Number.isInteger(options.startSeq) || options.startSeq < 0) {
    throw new Error(`--start-seq must be a non-negative integer, got ${options.startSeq}`);
  }
  if (!Number.isFinite(options.tempBase) || !Number.isFinite(options.tempAmplitude)) {
    throw new Error("--temp-base and --temp-amplitude must be finite numbers");
  }
}

/** Parse CLI args (`--flag value` or `--flag=value`). Throws on bad input. */
export function parseArgs(argv: string[]): SimulatorOptions {
  const options: SimulatorOptions = { ...DEFAULT_OPTIONS };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    // `pnpm run simulator -- --devices 5` forwards the separator itself.
    if (arg === "--") continue;
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const inlineValue = eq === -1 ? undefined : arg.slice(eq + 1);
    const takeValue = (): string => {
      if (inlineValue !== undefined) return inlineValue;
      i += 1;
      if (i >= argv.length) throw new Error(`${flag} requires a value`);
      return argv[i];
    };
    if (flag in STRING_FLAGS) {
      const key = STRING_FLAGS[flag];
      (options[key] as string) = takeValue();
    } else if (flag in NUMERIC_FLAGS) {
      const key = NUMERIC_FLAGS[flag];
      const raw = takeValue();
      const value = Number(raw);
      if (raw.trim() === "" || Number.isNaN(value)) {
        throw new Error(`${flag} must be a number, got "${raw}"`);
      }
      (options[key] as number) = value;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  validate(options);
  return options;
}
