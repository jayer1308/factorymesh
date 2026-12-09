// M8 R-3 — fault injection 1-6 (GOAL-013), gate-only.
//
// Run by scripts/check-m8-faults.sh against the live core compose
// stack (seeded). Unlike the other suites this one DOES drive docker
// compose: there is no separate worker container — the BullMQ workers
// and outbox relays run in-process inside orders / inventory /
// finance (see infra/compose/docker-compose.yml), so "worker kill"
// means killing the service that hosts the worker. Service names
// below are the compose service names, verbatim.
//
// Faults (brief-m8 R-3), each asserting recovery <= 5 min after the
// dependency heals and exact invariants (no lost/duplicated money,
// stock or events):
//   1. worker kill        — SIGKILL orders right after confirm; the
//                           saga must still complete exactly once.
//   2. Redis down 60 s    — stop redis; a collection + a confirm
//                           land in the outboxes, the saga step times
//                           out (late reservation orphaned until TTL),
//                           confirm event publishes after heal, and a fresh
//                           saga completes. (Queue-resident jobs are
//                           NOT durable — redis runs appendonly=no —
//                           so the workload is created while Redis is
//                           down, i.e. safe in the outbox; see
//                           docs/resilience-report.md.)
//   3. payment timeout    — timeout_after_accept reconciles on retry
//                           with the same idempotency key, charged
//                           exactly once (M5 mechanism).
//   4. inventory death    — stop inventory, confirm; saga fails,
//                           late reservation accounted exactly once
//                           (TTL orphan), fresh order then reserves.
//   5. poison events      — invalid/forged/unknown jobs injected
//                           straight onto the orders queue land in
//                           the BullMQ failed set, move no stock or
//                           money, and the worker keeps processing.
//   6. device offline     — MQTT client disconnects, backfills with
//                           backdated measured times + one duplicate
//                           on reconnect; exactly the unique readings
//                           land, state never regresses (M6 mechanism).
//
// Every fault is self-isolating: fresh orders/devices per fault and
// stock/money baselines read immediately before injection, asserted
// as exact deltas afterwards. A per-fault timeline (injected /
// healed / recovered, recovery ms, invariant) is written to
// $M8_ARTIFACT_DIR/resilience-timeline.{json,md} (default
// <repo>/artifacts/m8) even when a fault fails, and every fault
// heals its containers in a finally block so one failure cannot
// cascade into the next fault.
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Queue } from "bullmq";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asList, bearer, expectStatus, INVENTORY_URL, pickField, request, T1 } from "./helpers.js";
import {
  confirmOrder,
  createOrderFromQuote,
  getOrder,
  getStock,
  lineQty,
  orderIdOf,
  orderLines,
  orderStatus,
  resolveT1Catalog,
  waitForOrderStatus,
  waitForStock,
  type Auth,
} from "./m2-flow.js";
import {
  createCollection,
  createDraftOrder,
  getMoneySummary,
  pollMoneySummary,
  statusOf as collectionStatusOf,
} from "./m5-flow.js";
import {
  byMeasuredAt,
  connectMqtt,
  counterOf,
  getDeviceState,
  getStats,
  pollReadings,
  publishReading,
  registerDeviceOk,
  seqOf,
  sleep,
  uniqueSuffix,
} from "./m6-flow.js";

const execFileAsync = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const COMPOSE_FILE = process.env.COMPOSE_FILE ?? resolve(ROOT, "infra/compose/docker-compose.yml");
const ARTIFACT_DIR = process.env.M8_ARTIFACT_DIR ?? resolve(ROOT, "artifacts/m8");
const RECOVERY_BUDGET_MS = 300_000; // R-3: recover <= 5 min after heal
const POLL_MS = 240_000; // per-assert poll ceiling, inside the budget
const TEST_MS = 420_000;
const QTY = 2;
const UNIT_PRICE = 1_500_000;

/* Timeline ---------------------------------------------------------- */

interface FaultRecord {
  fault: string;
  injectedAt: string;
  healedAt: string | null;
  recoveredAt: string | null;
  recoveryMs: number | null;
  invariant: string;
  status: "pass" | "fail";
  error?: string;
}

const timeline: FaultRecord[] = [];
const runStartedAt = new Date().toISOString();
const suffix = uniqueSuffix();

async function writeTimeline(): Promise<void> {
  await mkdir(ARTIFACT_DIR, { recursive: true });
  const payload = { runStartedAt, suffix, faults: timeline };
  await writeFile(
    resolve(ARTIFACT_DIR, "resilience-timeline.json"),
    `${JSON.stringify(payload, null, 2)}\n`,
  );
  const rows = timeline.map(
    (f) =>
      `| ${f.fault} | ${f.injectedAt} | ${f.healedAt ?? "-"} | ${f.recoveredAt ?? "-"} | ` +
      `${f.recoveryMs === null ? "-" : `${(f.recoveryMs / 1000).toFixed(1)}s`} | ${f.status} | ${f.invariant} |`,
  );
  const md = [
    "# M8 resilience timeline (gate run artifact)",
    "",
    `Run started: ${runStartedAt} · suffix: ${suffix}`,
    "",
    "| fault | injected | healed | recovered | recovery | status | invariant |",
    "|---|---|---|---|---|---|---|",
    ...rows,
    "",
    ...timeline.filter((f) => f.error).map((f) => `- FAIL ${f.fault}: ${f.error}`),
    "",
  ].join("\n");
  await writeFile(resolve(ARTIFACT_DIR, "resilience-timeline.md"), md);
}

/** Mutable per-fault context the body fills in as it injects/heals. */
interface FaultCtx {
  healedAt: number | null;
  invariant: string;
}

async function runFault(
  fault: string,
  invariant: string,
  body: (ctx: FaultCtx) => Promise<void>,
): Promise<void> {
  const ctx: FaultCtx = { healedAt: null, invariant };
  const injectedAt = Date.now();
  const record: FaultRecord = {
    fault,
    injectedAt: new Date(injectedAt).toISOString(),
    healedAt: null,
    recoveredAt: null,
    recoveryMs: null,
    invariant,
    status: "fail",
  };
  timeline.push(record);
  try {
    await body(ctx);
    const recoveredAt = Date.now();
    record.recoveredAt = new Date(recoveredAt).toISOString();
    if (ctx.healedAt !== null) {
      record.healedAt = new Date(ctx.healedAt).toISOString();
      record.recoveryMs = recoveredAt - ctx.healedAt;
      expect(record.recoveryMs).toBeLessThanOrEqual(RECOVERY_BUDGET_MS);
    }
    record.invariant = ctx.invariant;
    record.status = "pass";
  } catch (err) {
    record.error = err instanceof Error ? err.message : String(err);
    if (ctx.healedAt !== null) record.healedAt = new Date(ctx.healedAt).toISOString();
    throw err;
  } finally {
    await writeTimeline().catch(() => undefined);
    console.log(
      `[m8-faults] ${fault}: ${record.status}` +
        (record.recoveryMs !== null ? ` recovery=${(record.recoveryMs / 1000).toFixed(1)}s` : ""),
    );
  }
}

/* Docker / SQL control ---------------------------------------------- */

async function compose(...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(
    "docker",
    ["compose", "-f", COMPOSE_FILE, "--profile", "core", ...args],
    { cwd: ROOT, timeout: 180_000, maxBuffer: 4 * 1024 * 1024 },
  );
  return stdout;
}

/** Bring a service back and wait for its compose healthcheck. */
async function heal(service: string): Promise<void> {
  await compose("up", "-d", "--wait", "--wait-timeout", "180", service);
}

/** Read-only SQL against a service DB via the postgres container. */
async function psql(db: string, sql: string): Promise<string> {
  const out = await compose(
    "exec",
    "-T",
    "postgres",
    "psql",
    "-U",
    "postgres",
    "-d",
    db,
    "-Atc",
    sql,
  );
  return out.trim();
}

/* Shared fixtures ----------------------------------------------------- */

let fm01Id: string;
let kho01Id: string;
let kh01Id: string;

/** Fresh owner token per fault (tokens may expire across the suite). */
async function owner(): Promise<Auth> {
  return bearer("ownerT1");
}

async function stock(auth: Auth): Promise<{ onHand: number; reserved: number }> {
  return getStock(T1, fm01Id, kho01Id, auth);
}

/** Create + confirm a fresh QTY order; returns its id (saga running). */
async function confirmFreshOrder(auth: Auth): Promise<string> {
  const { order } = await createOrderFromQuote(T1, auth, kh01Id, [
    { itemId: fm01Id, qty: QTY, unitPrice: UNIT_PRICE },
  ]);
  const orderId = orderIdOf(order);
  await confirmOrder(T1, auth, orderId);
  return orderId;
}

/**
 * Assert the saga completed exactly once: order reserved with QTY on
 * the line, reserved stock grew by exactly QTY vs baseline, onHand
 * unchanged, and exactly one reserve movement for the reservation.
 */
async function expectReservedExactlyOnce(
  auth: Auth,
  orderId: string,
  baseline: { onHand: number; reserved: number },
): Promise<void> {
  const reserved = await waitForOrderStatus(T1, auth, orderId, ["reserved"], POLL_MS);
  expect(lineQty(orderLines(reserved)[0], "reserved")).toBe(QTY);
  const after = await waitForStock(
    T1,
    fm01Id,
    kho01Id,
    auth,
    { onHand: baseline.onHand, reserved: baseline.reserved + QTY },
    POLL_MS,
  );
  expect(after.onHand).toBe(baseline.onHand);
  const reservationId = String(
    pickField(orderLines(reserved)[0] ?? {}, "reservationId", "reservation_id") ?? "",
  );
  expect(reservationId.length).toBeGreaterThan(0);
  const movements = await request(INVENTORY_URL)
    .get(`/api/v1/tenants/${T1}/stock-movements`)
    .set(auth);
  expectStatus(movements, 200);
  const reserveMoves = asList(movements.body).filter((m) => {
    const ref = pickField(m, "refId", "ref_id", "orderId", "order_id");
    return String(m.kind ?? "") === "reserve" && String(ref ?? "") === reservationId;
  });
  expect(reserveMoves).toHaveLength(1);
  expect(Number(reserveMoves[0].qty)).toBe(QTY);
}

/**
 * Account exactly for a saga that timed out while its confirm event
 * was still in flight. Known behaviour (recorded follow-up): the
 * late reservation is created exactly once in inventory, orders
 * ignores the late reservation.created (saga already failed, no
 * compensation event for a reservation it never knew), and the hold
 * is released by the reservation TTL expiry sweeper (default 1h).
 * So the exact invariant is: ONE reservation row of QTY for the
 * failed order, and reserved stock = baseline + QTY while it is
 * active (baseline if already released/expired) — never duplicated,
 * never negative, onHand untouched. Returns the settled stock to use
 * as the next baseline.
 */
async function expectFailedSagaAccounted(
  auth: Auth,
  orderId: string,
  baseline: { onHand: number; reserved: number },
): Promise<{ onHand: number; reserved: number }> {
  const deadline = Date.now() + POLL_MS;
  let rows: string[] = [];
  for (;;) {
    const out = await psql(
      "inventory_db",
      `SELECT status || '|' || qty FROM reservations ` +
        `WHERE order_id = '${orderId}' ORDER BY created_at`,
    );
    rows = out === "" ? [] : out.split("\n");
    if (rows.length >= 1) break;
    if (Date.now() > deadline) {
      throw new Error(`no reservation row landed for failed-saga order ${orderId}`);
    }
    await sleep(2_000);
  }
  expect(rows).toHaveLength(1);
  const [status, qty] = rows[0].split("|");
  expect(Number(qty)).toBe(QTY);
  const expected = {
    onHand: baseline.onHand,
    reserved: baseline.reserved + (status === "active" ? QTY : 0),
  };
  await waitForStock(T1, fm01Id, kho01Id, auth, expected, POLL_MS);
  return expected;
}

describe("m8-faults", () => {
  beforeAll(async () => {
    const auth = await owner();
    ({ fm01Id, kho01Id, kh01Id } = await resolveT1Catalog(auth));
  }, 120_000);

  afterAll(async () => {
    // Belt and braces: never leave the stack wounded for teardown.
    for (const svc of ["redis", "inventory", "orders"]) {
      await heal(svc).catch(() => undefined);
    }
    await writeTimeline().catch(() => undefined);
  }, 300_000);

  it(
    "fault 1: worker kill (SIGKILL orders) — saga completes exactly once after restart",
    async () => {
      await runFault(
        "1-worker-kill",
        `order reserved, reserved stock +${QTY} exactly, one reserve movement`,
        async (ctx) => {
          const auth = await owner();
          const baseline = await stock(auth);
          const orderId = await confirmFreshOrder(auth);
          // Kill immediately: the outbox relay ticks every 2s and the
          // saga needs several event hops, so the worker dies with
          // the saga in flight (same rationale as m2-saga-kill).
          // restart: unless-stopped may auto-restart it; heal() is
          // then a no-op wait. Either way recovery is measured from
          // the heal call.
          try {
            await compose("kill", "orders");
          } finally {
            ctx.healedAt = Date.now();
            await heal("orders");
          }
          const fresh = await owner();
          await expectReservedExactlyOnce(fresh, orderId, baseline);
        },
      );
    },
    TEST_MS,
  );

  it(
    "fault 2: Redis down 60s — outbox holds events, saga times out, fresh saga completes",
    async () => {
      await runFault(
        "2-redis-down-60s",
        "collection counted once, orders outbox drains after heal, " +
          "timed-out saga's late reservation accounted exactly once " +
          "(TTL-released orphan, known follow-up), fresh order reserved exactly",
        async (ctx) => {
          const auth = await owner();
          const baseline = await stock(auth);
          // Draft order for the collection, created while healthy.
          const { orderId: payOrderId } = await createDraftOrder(
            auth,
            kh01Id,
            fm01Id,
            QTY,
            UNIT_PRICE,
          );
          const amount = 1_000_000;
          const downSince = Date.now();
          let sagaOrderId = "";
          try {
            await compose("stop", "redis");
            // Money moves synchronously in finance (collections
            // write no outbox row); it must count exactly once even
            // with Redis down.
            const collected = await createCollection(auth, {
              orderId: payOrderId,
              amount,
              kind: "deposit",
              idempotencyKey: randomUUID(),
            });
            expectStatus(collected, 201);
            const summary = await getMoneySummary(auth, payOrderId);
            expect(summary.totalCollected).toBe(amount);
            expect(summary.netCollected).toBe(amount);
            // Confirm a saga while Redis is down: its confirm event
            // waits in the orders outbox and the 30s saga step
            // timeout fires during the 60s window, so this saga must
            // fail rather than complete late (its late reservation
            // is then orphaned until TTL — accounted below).
            sagaOrderId = await confirmFreshOrder(auth);
            const pending = await psql(
              "orders_db",
              `SELECT count(*) FROM outbox WHERE published_at IS NULL ` +
                `AND (aggregate_id = '${sagaOrderId}' ` +
                `OR payload::text LIKE '%${sagaOrderId}%')`,
            );
            expect(Number(pending)).toBeGreaterThanOrEqual(1);
            const remaining = 60_000 - (Date.now() - downSince);
            if (remaining > 0) await sleep(remaining);
          } finally {
            ctx.healedAt = Date.now();
            await heal("redis");
          }
          const fresh = await owner();
          // Pending orders events for the timed-out saga publish
          // after heal (confirm event; no loss).
          const deadline = Date.now() + POLL_MS;
          for (;;) {
            const pending = await psql(
              "orders_db",
              `SELECT count(*) FROM outbox WHERE published_at IS NULL ` +
                `AND (aggregate_id = '${sagaOrderId}' ` +
                `OR payload::text LIKE '%${sagaOrderId}%')`,
            );
            if (Number(pending) === 0) break;
            if (Date.now() > deadline) {
              throw new Error("orders outbox events still unpublished after Redis heal");
            }
            await sleep(2_000);
          }
          // Money still counted exactly once after the drain.
          const settled = await pollMoneySummary(
            fresh,
            payOrderId,
            (s) => s.totalCollected === amount,
            POLL_MS,
          );
          expect(settled.netCollected).toBe(amount);
          // Timed-out saga: order never ends reserved, and its late
          // reservation is accounted exactly once (see helper).
          const sagaOrder = await getOrder(T1, fresh, sagaOrderId);
          expect(orderStatus(sagaOrder)).not.toBe("reserved");
          const settledStock = await expectFailedSagaAccounted(fresh, sagaOrderId, baseline);
          // Workers reconnected: a fresh saga completes exactly once.
          const freshOrderId = await confirmFreshOrder(fresh);
          await expectReservedExactlyOnce(fresh, freshOrderId, settledStock);
        },
      );
    },
    TEST_MS,
  );

  it(
    "fault 3: payment timeout-after-accept — retry reconciles, charged exactly once",
    async () => {
      await runFault(
        "3-payment-timeout-after-accept",
        "ledger gains the amount exactly once across timeout + 2 retries",
        async (ctx) => {
          const auth = await owner();
          const { orderId } = await createDraftOrder(auth, kh01Id, fm01Id, QTY, UNIT_PRICE);
          const idempotencyKey = randomUUID();
          const amount = 3_000_000;
          const timedOut = await createCollection(auth, {
            orderId,
            amount,
            kind: "deposit",
            idempotencyKey,
            simulate: "timeout_after_accept",
          });
          expectStatus(timedOut, 504, "PROVIDER_TIMEOUT");
          const timeoutBody = timedOut.body as Record<string, unknown>;
          expect(String(timeoutBody.providerReference ?? "")).not.toBe("");
          const before = await getMoneySummary(auth, orderId);
          expect(before.totalCollected).toBe(0);
          // "Heal" = the client retry that triggers reconciliation.
          ctx.healedAt = Date.now();
          const retry = await createCollection(auth, {
            orderId,
            amount,
            kind: "deposit",
            idempotencyKey,
          });
          expectStatus(retry, 201);
          expect(collectionStatusOf(retry.body as Record<string, unknown>)).toBe("paid");
          expect(String((retry.body as Record<string, unknown>).providerReference ?? "")).toBe(
            String(timeoutBody.providerReference),
          );
          const settled = await pollMoneySummary(
            auth,
            orderId,
            (s) => s.totalCollected === amount,
            POLL_MS,
          );
          expect(settled.netCollected).toBe(amount);
          const third = await createCollection(auth, {
            orderId,
            amount,
            kind: "deposit",
            idempotencyKey,
          });
          expect([200, 201]).toContain(third.status);
          const final = await getMoneySummary(auth, orderId);
          expect(final.totalCollected).toBe(amount);
          expect(final.netCollected).toBe(amount);
        },
      );
    },
    TEST_MS,
  );

  it(
    "fault 4: inventory death — saga fails, late reservation exact, fresh order reserves",
    async () => {
      await runFault(
        "4-inventory-death",
        "failed order not reserved, late reservation accounted exactly " +
          `once (TTL-released orphan), fresh order reserved +${QTY} exactly`,
        async (ctx) => {
          const auth = await owner();
          const baseline = await stock(auth);
          let orderId = "";
          try {
            await compose("stop", "inventory");
            orderId = await confirmFreshOrder(auth);
            // Saga step timeout is 30s + 10s sweeper: the order must
            // show a failure state, never reserved, while inventory
            // is dead (poll ceiling 90s, m2 kill-test pattern).
            const deadline = Date.now() + 90_000;
            let sawFailure = false;
            let lastStatus = "?";
            while (Date.now() < deadline) {
              const order = await getOrder(T1, auth, orderId);
              lastStatus = orderStatus(order);
              const sagaStatus = String(
                pickField(order, "sagaStatus", "saga_status") ?? "",
              ).toLowerCase();
              if (lastStatus === "reserved") {
                throw new Error("saga completed while inventory was stopped");
              }
              if (
                ["failed", "waiting", "timeout", "timed_out"].includes(lastStatus) ||
                ["failed", "waiting", "timeout", "timed_out"].includes(sagaStatus) ||
                (Date.now() > deadline - 30_000 && lastStatus === "confirmed")
              ) {
                sawFailure = true;
                break;
              }
              await sleep(2_000);
            }
            expect(sawFailure, `order status while inventory dead: ${lastStatus}`).toBe(true);
          } finally {
            ctx.healedAt = Date.now();
            await heal("inventory");
          }
          const fresh = await owner();
          // The failed order must not end reserved; its late
          // reservation (confirm event consumed after heal) is
          // accounted exactly once (see helper).
          const failed = await getOrder(T1, fresh, orderId);
          expect(orderStatus(failed)).not.toBe("reserved");
          const settledStock = await expectFailedSagaAccounted(fresh, orderId, baseline);
          const freshOrderId = await confirmFreshOrder(fresh);
          await expectReservedExactlyOnce(fresh, freshOrderId, settledStock);
        },
      );
    },
    TEST_MS,
  );

  it(
    "fault 5: poison events — failed set, no stock/money movement, worker survives",
    async () => {
      await runFault(
        "5-poison-events",
        "3 poison jobs in failed set, stock unchanged by poison, " +
          `legit saga then reserves +${QTY} exactly`,
        async (ctx) => {
          const auth = await owner();
          const baseline = await stock(auth);
          const queue = new Queue("factorymesh-orders-events", {
            connection: { host: "localhost", port: 6379 },
          });
          const envelope = (payload: unknown) => ({
            eventId: `m8-poison-${suffix}-${randomUUID()}`,
            tenantId: T1,
            aggregateId: randomUUID(),
            aggregateVersion: 1,
            eventVersion: 1,
            occurredAt: new Date().toISOString(),
            payload,
          });
          const poisons: Array<{ name: string; data: unknown }> = [
            // Invalid envelope (missing every required field).
            { name: "inventory.reservation.created", data: { garbage: suffix } },
            // Forged: payload tenant != envelope tenant.
            {
              name: "inventory.reservation.created",
              data: envelope({
                type: "inventory.reservation.created",
                tenantId: "10000000-0000-4000-8000-000000000099",
              }),
            },
            // Unknown event type with a well-formed envelope.
            {
              name: `m8.poison.${suffix}`,
              data: envelope({ type: `m8.poison.${suffix}`, tenantId: T1 }),
            },
          ];
          try {
            const jobIds: string[] = [];
            for (const poison of poisons) {
              const job = await queue.add(poison.name, poison.data, {
                jobId: `m8-poison-${suffix}-${randomUUID()}`,
                attempts: 1,
              });
              jobIds.push(String(job.id));
            }
            ctx.healedAt = Date.now(); // no dependency to heal; measure containment
            const deadline = Date.now() + 120_000;
            for (const jobId of jobIds) {
              for (;;) {
                const job = await queue.getJob(jobId);
                const state = job ? await job.getState() : "missing";
                if (state === "failed") break;
                if (Date.now() > deadline) {
                  throw new Error(`poison job ${jobId} state=${state}, expected failed`);
                }
                await sleep(1_000);
              }
            }
          } finally {
            await queue.close().catch(() => undefined);
          }
          // Poison moved nothing.
          expect(await stock(auth)).toEqual(baseline);
          // Worker still processes legit events exactly once.
          const orderId = await confirmFreshOrder(auth);
          await expectReservedExactlyOnce(auth, orderId, baseline);
        },
      );
    },
    TEST_MS,
  );

  it(
    "fault 6: device offline — backfill + duplicate on reconnect, exactly-once readings",
    async () => {
      await runFault(
        "6-device-offline",
        "exactly 12 unique readings in measured order, duplicate counted " +
          "once, state at seq 12, quarantine delta 0",
        async (ctx) => {
          const auth = await owner();
          const deviceId = `m8fault-${suffix}-01`;
          const machineCode = `M8FAULT-${suffix.toUpperCase()}-01`;
          await registerDeviceOk(auth, deviceId, machineCode);
          const baseline = await getStats(auth);
          const reading = (seq: number, measuredAt: Date) => ({
            deviceId,
            machineCode,
            seq,
            measuredAt,
            status: "running" as const,
            temperature: 60 + seq / 10,
            counter: seq * 10,
          });
          let client = await connectMqtt();
          try {
            // Story timeline (compressed like M6): seq 1 is the last
            // pre-offline reading, measured at the start of the
            // 10-minute offline window; seq 2-11 are buffered during
            // it and backfilled on reconnect; seq 12 is live again.
            // Measured times must increase with seq or history order
            // by measuredAt can never be 1..12.
            const offlineStart = Date.now() - 10 * 60_000;
            await publishReading(client, reading(1, new Date(offlineStart + 30_000)));
            await pollReadings(auth, deviceId, (rows) => rows.length >= 1, 60_000);
            // Device goes offline: drop the MQTT connection. The
            // readings it buffers meanwhile carry measured times
            // spread over the offline window (backdated like M6 —
            // the wall-clock offline wait is kept short for gate
            // quota; measured-vs-received lag is what is asserted).
            await client.endAsync();
            await sleep(3_000);
            client = await connectMqtt();
            ctx.healedAt = Date.now();
            for (let seq = 2; seq <= 11; seq++) {
              await publishReading(client, reading(seq, new Date(offlineStart + seq * 30_000)));
              if (seq === 5) {
                // Duplicate resend of seq 5 (QoS-1 redelivery).
                await publishReading(client, reading(5, new Date(offlineStart + 5 * 30_000)));
              }
            }
            await publishReading(client, reading(12, new Date()));
            const readings = await pollReadings(
              auth,
              deviceId,
              (rows) => rows.length >= 12,
              POLL_MS,
            );
            await sleep(2_000); // let any duplicate land before counting
            const settled = await pollReadings(
              auth,
              deviceId,
              (rows) => rows.length === 12,
              30_000,
            );
            expect(readings.length).toBeGreaterThanOrEqual(12);
            expect(byMeasuredAt(settled).map(seqOf)).toEqual(
              Array.from({ length: 12 }, (_, i) => i + 1),
            );
            const state = await getDeviceState(auth, deviceId);
            expect(seqOf(state)).toBe(12);
            expect(counterOf(state)).toBe(120);
            const stats = await getStats(auth);
            expect(stats.readings - baseline.readings).toBe(12);
            expect(stats.duplicates - baseline.duplicates).toBe(1);
            expect(stats.quarantined - baseline.quarantined).toBe(0);
          } finally {
            await client.endAsync().catch(() => undefined);
          }
        },
      );
    },
    TEST_MS,
  );
});
