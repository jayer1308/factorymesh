// M6 shared flow helpers for the IoT/maintenance integration suites
// (GOAL-010).
//
// The suites assume the core compose stack is already up (including
// Mosquitto and the telemetry service) and the demo seed has run (the
// gate scripts bring the stack up and seed it first). They never boot
// compose themselves.
//
// API/TOPIC CONTRACT (coordinator contract for GOAL-010):
// - MQTT broker mqtt://localhost:1883. Topic
//   factorymesh/{tenantId}/devices/{deviceId}/telemetry; payload
//   { deviceId, tenantId, machineCode, seq, measuredAt (ISO),
//   status: "running"|"stopped", temperature, counter }, published
//   QoS 1.
// - Telemetry service :3005, base
//   /api/v1/tenants/:tenantId/telemetry (owner token =
//   company_admin; writes company_admin+production):
//   POST devices { deviceId, machineCode, name? } -> 201;
//   GET devices; GET devices/:deviceId/state;
//   GET devices/:deviceId/readings?limit=;
//   GET stats -> { tenantId, devices, readings, duplicates,
//   quarantined, openTickets };
//   GET quarantine?limit= -> [{ id, tenantId, deviceId, topic,
//   reason, payload, receivedAt }] with reason one of invalid_topic,
//   malformed_payload, tenant_mismatch, unknown_device,
//   machine_mismatch;
//   POST threshold-rules { code, name?, metric: "temperature",
//   operator: ">", threshold, effectiveFrom }; GET threshold-rules;
//   GET tickets?status=; POST tickets/:ticketId/resolve { note? };
//   POST tickets/:ticketId/close { note? }.
// - Simulator CLI: pnpm --filter @factorymesh/telemetry run simulator
//   -- --broker mqtt://localhost:1883 --tenant <id> --devices 20
//   --prefix <p> --machine-prefix <mp> --seconds 60
//   --interval-ms 1000 --duplicate-every 10 --seed 42; the final
//   stdout line is JSON { sent, unique, duplicatesInjected, devices,
//   seconds }. Device i is `${prefix}-${pad2(i)}` on machine
//   `${machinePrefix}-${pad2(i)}` and must be pre-registered.
//
// ISOLATION: every suite registers its own devices (and, for alerts,
// its own threshold rule) under a unique per-run suffix, and reads
// runtime baselines from GET stats before publishing, so suites can
// share one stack in any order (the seed suite runs first and only
// reads). Ingestion is asynchronous (MQTT -> telemetry service), so
// assertions poll with a timeout instead of reading once.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import mqtt, { type MqttClient } from "mqtt";
import { asList, asObject, expectStatus, pickField, pollUntil, request, T1 } from "./helpers.js";
import type { Auth } from "./m2-flow.js";

export type { Auth };

export const TELEMETRY_URL = process.env.TELEMETRY_URL ?? "http://localhost:3005";
export const MQTT_URL = process.env.MQTT_URL ?? "mqtt://localhost:1883";

const BASE = `/api/v1/tenants/${T1}/telemetry`;

/** Unique per-run suffix, e.g. `m6k3x9ab12cd` (device-id safe). */
export function uniqueSuffix(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* Local types (contracts telemetry types are not imported here) -------- */

export interface TelemetryStats {
  tenantId: string;
  devices: number;
  readings: number;
  duplicates: number;
  quarantined: number;
  openTickets: number;
}

export interface ReadingInput {
  deviceId: string;
  machineCode: string;
  seq: number;
  measuredAt: Date;
  status?: "running" | "stopped";
  temperature?: number;
  counter?: number;
  tenantId?: string;
}

export interface SimulatorSummary {
  sent: number;
  unique: number;
  duplicatesInjected: number;
  devices: number;
  seconds: number;
}

function numField(obj: Record<string, unknown>, ...names: string[]): number {
  const value = pickField(obj, ...names);
  if (typeof value !== "number") {
    throw new Error(`expected numeric ${names[0]}, got: ${JSON.stringify(obj)?.slice(0, 300)}`);
  }
  return value;
}

/* Field accessors (tolerate last* naming on device state) -------------- */

export function seqOf(obj: Record<string, unknown>): number {
  return numField(obj, "seq", "lastSeq", "sequence", "lastSequence");
}

export function temperatureOf(obj: Record<string, unknown>): number {
  return numField(obj, "temperature", "lastTemperature");
}

export function counterOf(obj: Record<string, unknown>): number {
  return numField(obj, "counter", "lastCounter");
}

export function statusOf(obj: Record<string, unknown>): string {
  return String(pickField(obj, "status", "lastStatus", "runStatus") ?? "");
}

export function measuredAtOf(obj: Record<string, unknown>): number {
  const value = pickField(obj, "measuredAt", "lastMeasuredAt", "measured_at");
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  if (Number.isNaN(ms)) {
    throw new Error(`expected measuredAt timestamp, got: ${JSON.stringify(obj)?.slice(0, 300)}`);
  }
  return ms;
}

export function receivedAtOf(obj: Record<string, unknown>): number {
  const value = pickField(obj, "receivedAt", "received_at");
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  if (Number.isNaN(ms)) {
    throw new Error(`expected receivedAt timestamp, got: ${JSON.stringify(obj)?.slice(0, 300)}`);
  }
  return ms;
}

export function deviceIdOf(obj: Record<string, unknown>): string {
  return String(pickField(obj, "deviceId", "device_id") ?? "");
}

export function breachCountOf(ticket: Record<string, unknown>): number {
  return numField(ticket, "breachCount", "breach_count", "count");
}

export function ruleVersionOf(obj: Record<string, unknown>): number {
  return numField(obj, "ruleVersion", "thresholdVersion", "version");
}

export function ruleCodeOf(ticket: Record<string, unknown>): string {
  return String(pickField(ticket, "ruleCode", "thresholdCode", "rule_code") ?? "");
}

/* HTTP: devices, state, readings, stats, quarantine -------------------- */

/** Raw device registration, for suites asserting refusals. */
export async function registerDevice(
  auth: Auth,
  deviceId: string,
  machineCode: string,
  name?: string,
): Promise<request.Response> {
  return request(TELEMETRY_URL)
    .post(`${BASE}/devices`)
    .set(auth)
    .send({ deviceId, machineCode, ...(name ? { name } : {}) });
}

/** Device registration that must succeed (201); returns the device. */
export async function registerDeviceOk(
  auth: Auth,
  deviceId: string,
  machineCode: string,
  name?: string,
): Promise<Record<string, unknown>> {
  const res = await registerDevice(auth, deviceId, machineCode, name);
  expectStatus(res, 201);
  return asObject(res.body);
}

export async function listDevices(auth: Auth): Promise<Record<string, unknown>[]> {
  const res = await request(TELEMETRY_URL).get(`${BASE}/devices`).set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

export async function getDeviceState(
  auth: Auth,
  deviceId: string,
): Promise<Record<string, unknown>> {
  const res = await request(TELEMETRY_URL)
    .get(`${BASE}/devices/${encodeURIComponent(deviceId)}/state`)
    .set(auth);
  expectStatus(res, 200);
  return asObject(res.body);
}

export async function getReadings(
  auth: Auth,
  deviceId: string,
  limit = 100,
): Promise<Record<string, unknown>[]> {
  const res = await request(TELEMETRY_URL)
    .get(`${BASE}/devices/${encodeURIComponent(deviceId)}/readings?limit=${limit}`)
    .set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

export async function getStats(auth: Auth): Promise<TelemetryStats> {
  const res = await request(TELEMETRY_URL).get(`${BASE}/stats`).set(auth);
  expectStatus(res, 200);
  const body = asObject(res.body);
  return {
    tenantId: String(pickField(body, "tenantId", "tenant_id") ?? ""),
    devices: numField(body, "devices"),
    readings: numField(body, "readings"),
    duplicates: numField(body, "duplicates"),
    quarantined: numField(body, "quarantined"),
    openTickets: numField(body, "openTickets", "open_tickets"),
  };
}

export async function getQuarantine(auth: Auth, limit = 100): Promise<Record<string, unknown>[]> {
  const res = await request(TELEMETRY_URL).get(`${BASE}/quarantine?limit=${limit}`).set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

/* HTTP: threshold rules and maintenance tickets ------------------------ */

export async function createThresholdRuleOk(
  auth: Auth,
  input: { code: string; threshold: number; effectiveFrom: Date; name?: string },
): Promise<Record<string, unknown>> {
  const res = await request(TELEMETRY_URL)
    .post(`${BASE}/threshold-rules`)
    .set(auth)
    .send({
      code: input.code,
      ...(input.name ? { name: input.name } : {}),
      metric: "temperature",
      operator: ">",
      threshold: input.threshold,
      effectiveFrom: input.effectiveFrom.toISOString(),
    });
  expectStatus(res, 201);
  return asObject(res.body);
}

export async function listThresholdRules(auth: Auth): Promise<Record<string, unknown>[]> {
  const res = await request(TELEMETRY_URL).get(`${BASE}/threshold-rules`).set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

export async function listTickets(auth: Auth, status?: string): Promise<Record<string, unknown>[]> {
  const query = status ? `?status=${encodeURIComponent(status)}` : "";
  const res = await request(TELEMETRY_URL).get(`${BASE}/tickets${query}`).set(auth);
  expectStatus(res, 200);
  return asList(res.body);
}

/** Raw ticket resolve/close, for suites asserting role refusals. */
export async function ticketAction(
  auth: Auth,
  ticketId: string,
  action: "resolve" | "close",
  note?: string,
): Promise<request.Response> {
  return request(TELEMETRY_URL)
    .post(`${BASE}/tickets/${encodeURIComponent(ticketId)}/${action}`)
    .set(auth)
    .send(note ? { note } : {});
}

/** Ticket resolve/close that must succeed; returns the response body. */
export async function ticketActionOk(
  auth: Auth,
  ticketId: string,
  action: "resolve" | "close",
  note?: string,
): Promise<Record<string, unknown>> {
  const res = await ticketAction(auth, ticketId, action, note);
  if (![200, 201].includes(res.status)) {
    throw new Error(
      `ticket ${action} failed: HTTP ${res.status}: ${JSON.stringify(res.body)?.slice(0, 500)}`,
    );
  }
  return asObject(res.body);
}

/* MQTT publishing -------------------------------------------------------- */

export function telemetryTopic(deviceId: string, tenantId: string = T1): string {
  return `factorymesh/${tenantId}/devices/${deviceId}/telemetry`;
}

export function readingPayload(input: ReadingInput): Record<string, unknown> {
  return {
    deviceId: input.deviceId,
    tenantId: input.tenantId ?? T1,
    machineCode: input.machineCode,
    seq: input.seq,
    measuredAt: input.measuredAt.toISOString(),
    status: input.status ?? "running",
    temperature: input.temperature ?? 60,
    counter: input.counter ?? input.seq * 10,
  };
}

/** Connected MQTT client (QoS 1 publishing); caller must end() it. */
export async function connectMqtt(): Promise<MqttClient> {
  return mqtt.connectAsync(MQTT_URL, { connectTimeout: 10_000 });
}

export async function publishRaw(
  client: MqttClient,
  topic: string,
  payload: string,
): Promise<void> {
  await client.publishAsync(topic, payload, { qos: 1 });
}

export async function publishReading(client: MqttClient, input: ReadingInput): Promise<void> {
  await publishRaw(client, telemetryTopic(input.deviceId), JSON.stringify(readingPayload(input)));
}

/* Polling (async ingestion) ---------------------------------------------- */

/**
 * Poll stats until the delta against `baseline` satisfies `predicate`;
 * the error names the last stats seen.
 */
export async function pollStats(
  auth: Auth,
  baseline: TelemetryStats,
  predicate: (delta: TelemetryStats, current: TelemetryStats) => boolean,
  timeoutMs = 60_000,
): Promise<TelemetryStats> {
  let last: TelemetryStats | undefined;
  try {
    await pollUntil(
      "telemetry stats to reach the expected delta",
      async () => {
        last = await getStats(auth);
        const delta: TelemetryStats = {
          tenantId: last.tenantId,
          devices: last.devices - baseline.devices,
          readings: last.readings - baseline.readings,
          duplicates: last.duplicates - baseline.duplicates,
          quarantined: last.quarantined - baseline.quarantined,
          openTickets: last.openTickets - baseline.openTickets,
        };
        return predicate(delta, last);
      },
      timeoutMs,
      500,
    );
  } catch {
    throw new Error(
      `telemetry stats never matched; baseline: ${JSON.stringify(baseline)}, last: ${JSON.stringify(last)}`,
    );
  }
  return last as TelemetryStats;
}

/** Poll one device's readings until `predicate` holds. */
export async function pollReadings(
  auth: Auth,
  deviceId: string,
  predicate: (readings: Record<string, unknown>[]) => boolean,
  timeoutMs = 60_000,
): Promise<Record<string, unknown>[]> {
  let last: Record<string, unknown>[] = [];
  try {
    await pollUntil(
      `readings of ${deviceId} to reach the expected state`,
      async () => {
        last = await getReadings(auth, deviceId);
        return predicate(last);
      },
      timeoutMs,
      500,
    );
  } catch {
    throw new Error(
      `readings of ${deviceId} never matched; last count: ${last.length}, seqs: ${last
        .map((r) => {
          try {
            return seqOf(r);
          } catch {
            return "?";
          }
        })
        .join(",")}`,
    );
  }
  return last;
}

/** Poll the ticket list (optionally status-filtered) until predicate. */
export async function pollTickets(
  auth: Auth,
  predicate: (tickets: Record<string, unknown>[]) => boolean,
  status?: string,
  timeoutMs = 60_000,
): Promise<Record<string, unknown>[]> {
  let last: Record<string, unknown>[] = [];
  try {
    await pollUntil(
      "maintenance tickets to reach the expected state",
      async () => {
        last = await listTickets(auth, status);
        return predicate(last);
      },
      timeoutMs,
      500,
    );
  } catch {
    throw new Error(`tickets never matched; last: ${JSON.stringify(last)?.slice(0, 500)}`);
  }
  return last;
}

/** Poll quarantine until `predicate` holds. */
export async function pollQuarantine(
  auth: Auth,
  predicate: (rows: Record<string, unknown>[]) => boolean,
  timeoutMs = 60_000,
): Promise<Record<string, unknown>[]> {
  let last: Record<string, unknown>[] = [];
  try {
    await pollUntil(
      "quarantine to reach the expected state",
      async () => {
        last = await getQuarantine(auth);
        return predicate(last);
      },
      timeoutMs,
      500,
    );
  } catch {
    throw new Error(
      `quarantine never matched; last count: ${last.length}, reasons: ${last
        .map((r) => String(r.reason ?? "?"))
        .join(",")}`,
    );
  }
  return last;
}

/** Readings sorted ascending by measured time (history order check). */
export function byMeasuredAt(readings: Record<string, unknown>[]): Record<string, unknown>[] {
  return [...readings].sort((a, b) => measuredAtOf(a) - measuredAtOf(b));
}

/** True when the API returned history monotonic in measured time. */
export function isMeasuredMonotonic(readings: Record<string, unknown>[]): boolean {
  const times = readings.map(measuredAtOf);
  const ascending = times.every((t, i) => i === 0 || t >= times[i - 1]);
  const descending = times.every((t, i) => i === 0 || t <= times[i - 1]);
  return ascending || descending;
}

/* Simulator CLI ------------------------------------------------------------ */

/**
 * Run the telemetry simulator CLI from the repo root and parse its
 * final stdout JSON line. Devices must already be registered.
 */
export async function runSimulator(input: {
  prefix: string;
  machinePrefix: string;
  devices: number;
  seconds: number;
  intervalMs: number;
  duplicateEvery: number;
  seed: number;
}): Promise<SimulatorSummary> {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const args = [
    "--filter",
    "@factorymesh/telemetry",
    "run",
    "simulator",
    "--",
    "--broker",
    MQTT_URL,
    "--tenant",
    T1,
    "--devices",
    String(input.devices),
    "--prefix",
    input.prefix,
    "--machine-prefix",
    input.machinePrefix,
    "--seconds",
    String(input.seconds),
    "--interval-ms",
    String(input.intervalMs),
    "--duplicate-every",
    String(input.duplicateEvery),
    "--seed",
    String(input.seed),
  ];
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      "pnpm",
      args,
      { cwd: root, timeout: (input.seconds + 60) * 1000, maxBuffer: 4 * 1024 * 1024 },
      (error, out, stderr) => {
        if (error) {
          reject(
            new Error(
              `simulator CLI failed: ${error.message}\nstdout: ${out.slice(-1000)}\nstderr: ${stderr.slice(-1000)}`,
            ),
          );
        } else {
          resolve(out);
        }
      },
    );
  });
  const lines = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{"));
  const lastLine = lines[lines.length - 1];
  if (!lastLine) {
    throw new Error(`simulator CLI printed no JSON summary; stdout: ${stdout.slice(-1000)}`);
  }
  const summary = JSON.parse(lastLine) as SimulatorSummary;
  for (const key of ["sent", "unique", "duplicatesInjected", "devices", "seconds"] as const) {
    if (typeof summary[key] !== "number") {
      throw new Error(`simulator summary missing numeric ${key}: ${lastLine}`);
    }
  }
  return summary;
}
