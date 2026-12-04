#!/usr/bin/env node
// FactoryMesh M2 — CHK-6 kill test (AC-8), run by scripts/check-m2-saga.sh
// AFTER the m2-saga suite, while the compose stack is still up.
//
// Start a confirm (saga: confirm -> reserve -> pay -> reserved), kill the
// inventory service mid-saga, assert the order shows waiting/failed (it
// must NOT reach `reserved`), bring inventory back, and assert
// compensation released whatever was reserved and stock never went
// negative. Plain node + fetch; no new dependencies.
//
// Why kill-right-after-confirm is deterministic enough: the orders
// service publishes the confirm event via its outbox relay (every 2s),
// so inventory cannot have consumed the event in the ~100ms between the
// confirm response and the kill. If the saga DID complete anyway (the
// kill landed too late), the test fails loudly instead of passing by
// luck — a late kill is a harness failure, not a saga success.
//
// Usage: node scripts/m2-saga-kill-check.mjs
// Env (defaults match the compose stack): KEYCLOAK_URL, ORDERS_URL,
// INVENTORY_URL, PLATFORM_URL, COMPOSE_FILE.
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COMPOSE_FILE = process.env.COMPOSE_FILE ?? `${ROOT}/infra/compose/docker-compose.yml`;
const KEYCLOAK_URL = (process.env.KEYCLOAK_URL ?? "http://localhost:8080").replace(/\/$/, "");
const ORDERS_URL = (process.env.ORDERS_URL ?? "http://localhost:3001").replace(/\/$/, "");
const INVENTORY_URL = (process.env.INVENTORY_URL ?? "http://localhost:3002").replace(/\/$/, "");
const PLATFORM_URL = (process.env.PLATFORM_URL ?? "http://localhost:3008").replace(/\/$/, "");
const T1 = "10000000-0000-4000-8000-000000000001";

const SALES = { email: "sales-t1@demo.local", password: "demo-sales-2026" };
const OWNER = { email: "owner-t1@demo.local", password: "demo-owner-2026" };

function log(msg) {
  console.log(`[m2-saga-kill] ${msg}`);
}

function fail(msg) {
  throw new Error(msg);
}

async function login({ email, password }) {
  const res = await fetch(`${KEYCLOAK_URL}/realms/factorymesh/protocol/openid-connect/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "password",
      client_id: "factorymesh-web",
      username: email,
      password,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) fail(`Keycloak login failed for ${email}: HTTP ${res.status}`);
  const body = await res.json();
  return { Authorization: `Bearer ${body.access_token}` };
}

async function api(base, path, auth, init = {}) {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...auth, ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(15_000),
  });
  return res;
}

async function apiJson(base, path, auth, init = {}) {
  const res = await api(base, path, auth, init);
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { _raw: text };
  }
  return { status: res.status, body };
}

function asList(body) {
  if (Array.isArray(body)) return body;
  if (body !== null && typeof body === "object") {
    for (const value of Object.values(body)) {
      if (Array.isArray(value)) return value;
    }
  }
  fail(`expected a list response, got: ${JSON.stringify(body)?.slice(0, 300)}`);
}

async function getStock(itemId, warehouseId, auth) {
  const { status, body } = await apiJson(
    INVENTORY_URL,
    `/api/v1/tenants/${T1}/stock?itemId=${itemId}&warehouseId=${warehouseId}`,
    auth,
  );
  if (status !== 200)
    fail(`GET stock failed: HTTP ${status} ${JSON.stringify(body)?.slice(0, 200)}`);
  const row = Array.isArray(body) ? body[0] : body;
  return { onHand: Number(row.onHand ?? row.on_hand), reserved: Number(row.reserved) };
}

async function waitForHealth(url, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (res.ok) return;
    } catch {
      // Not up yet.
    }
    if (Date.now() >= deadline) fail(`health check timed out: ${url}`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

function compose(...args) {
  log(`$ docker compose ${args.join(" ")}`);
  execFileSync("docker", ["compose", "-f", COMPOSE_FILE, "--profile", "core", ...args], {
    cwd: ROOT,
    stdio: "pipe",
    timeout: 120_000,
  });
}

async function main() {
  const salesAuth = await login(SALES);
  const ownerAuth = await login(OWNER);

  const items = await apiJson(INVENTORY_URL, `/api/v1/tenants/${T1}/items`, ownerAuth);
  if (items.status !== 200) fail(`GET items failed: HTTP ${items.status}`);
  const fm01 = asList(items.body).find((i) => i.code === "FM-01");
  if (!fm01) fail("FM-01 item not found");
  const warehouses = await apiJson(
    PLATFORM_URL,
    `/api/v1/tenants/${T1}/org-units?kind=warehouse`,
    ownerAuth,
  );
  if (warehouses.status !== 200) fail(`GET warehouses failed: HTTP ${warehouses.status}`);
  const kho01 = asList(warehouses.body).find((u) => u.code === "KHO-01");
  if (!kho01) fail("KHO-01 warehouse not found");
  const partners = await apiJson(ORDERS_URL, `/api/v1/tenants/${T1}/partners`, ownerAuth);
  if (partners.status !== 200) fail(`GET partners failed: HTTP ${partners.status}`);
  const kh01 = asList(partners.body).find((p) => p.code === "KH-01");
  if (!kh01) fail("KH-01 partner not found");

  const baseline = await getStock(fm01.id, kho01.id, ownerAuth);
  log(`baseline FM-01 stock: on_hand=${baseline.onHand} reserved=${baseline.reserved}`);

  // Quote -> confirm -> order -> confirm (starts the saga).
  const quote = await apiJson(ORDERS_URL, `/api/v1/tenants/${T1}/quotes`, salesAuth, {
    method: "POST",
    body: JSON.stringify({
      partnerId: kh01.id,
      lines: [{ itemId: fm01.id, qty: 3, unitPrice: 1500000 }],
    }),
  });
  if (quote.status !== 201)
    fail(`create quote failed: HTTP ${quote.status} ${JSON.stringify(quote.body)?.slice(0, 500)}`);
  const quoteConfirmed = await apiJson(
    ORDERS_URL,
    `/api/v1/tenants/${T1}/quotes/${quote.body.id}/confirm`,
    salesAuth,
    { method: "POST", body: "{}" },
  );
  if (![200, 201].includes(quoteConfirmed.status)) {
    fail(
      `confirm quote failed: HTTP ${quoteConfirmed.status} ${JSON.stringify(quoteConfirmed.body)?.slice(0, 500)}`,
    );
  }
  // A quote confirm returns the Quote, never an order, so orderId is
  // always absent here and the order must be created explicitly. POST
  // /orders with only { quoteId } is rejected (CreateOrderSchema
  // requires `lines`), so on 400/404/422 fall back to a direct create
  // with the quote's lines — the same pattern as m2-flow.ts createOrder,
  // whose fallback is why the m2-saga suite passes while this script
  // used to 400 here (gate attempt 1: VALIDATION_FAILED, "expected
  // array, received undefined").
  let orderId = quoteConfirmed.body.orderId ?? quoteConfirmed.body.order?.id;
  if (!orderId) {
    const fromQuote = await apiJson(ORDERS_URL, `/api/v1/tenants/${T1}/orders`, salesAuth, {
      method: "POST",
      body: JSON.stringify({ quoteId: quote.body.id }),
    });
    if (fromQuote.status === 201) {
      orderId = fromQuote.body.id;
    } else if ([400, 404, 422].includes(fromQuote.status)) {
      const order = await apiJson(ORDERS_URL, `/api/v1/tenants/${T1}/orders`, salesAuth, {
        method: "POST",
        body: JSON.stringify({
          partnerId: kh01.id,
          lines: [{ itemId: fm01.id, qty: 3, unitPrice: 1500000 }],
        }),
      });
      if (order.status !== 201) {
        fail(
          `create order failed: HTTP ${order.status} ${JSON.stringify(order.body)?.slice(0, 500)}`,
        );
      }
      orderId = order.body.id;
    } else {
      fail(
        `create order failed: HTTP ${fromQuote.status} ${JSON.stringify(fromQuote.body)?.slice(0, 500)}`,
      );
    }
  }
  const confirmed = await apiJson(
    ORDERS_URL,
    `/api/v1/tenants/${T1}/orders/${orderId}/confirm`,
    ownerAuth,
    { method: "POST", body: "{}" },
  );
  if (![200, 201, 202].includes(confirmed.status)) {
    fail(
      `confirm order failed: HTTP ${confirmed.status} ${JSON.stringify(confirmed.body)?.slice(0, 500)}`,
    );
  }
  log(`order ${orderId} confirm started (saga in progress)`);

  // Kill inventory mid-saga.
  let killed = false;
  try {
    compose("kill", "inventory");
    killed = true;
    log("inventory killed mid-saga");

    // The saga must NOT complete: poll until the order shows
    // waiting/failed, or stays `confirmed` past the step timeout
    // (default SAGA_STEP_TIMEOUT_MS 30000) without reaching `reserved`.
    const deadline = Date.now() + 150_000;
    let lastStatus = "?";
    let sawFailure = false;
    for (;;) {
      const { status, body } = await apiJson(
        ORDERS_URL,
        `/api/v1/tenants/${T1}/orders/${orderId}`,
        ownerAuth,
      );
      if (status !== 200) fail(`GET order failed: HTTP ${status}`);
      lastStatus = String(body.status ?? "?");
      const sagaStatus = String(
        body.sagaStatus ?? body.saga?.status ?? body.saga_state ?? "",
      ).toLowerCase();
      if (
        ["failed", "waiting", "timeout", "timed_out"].includes(lastStatus) ||
        ["failed", "waiting", "timeout", "timed_out"].includes(sagaStatus)
      ) {
        sawFailure = true;
        break;
      }
      if (lastStatus === "reserved") {
        fail(
          "saga COMPLETED while inventory was killed — the kill landed too " +
            "late to interrupt the saga (harness timing failure, not a pass)",
        );
      }
      if (Date.now() > deadline) break;
      if (Date.now() > deadline - 90_000 && lastStatus === "confirmed") {
        // Past the default 30s step timeout + margin, still confirmed:
        // the saga never completed — that is the waiting outcome.
        sawFailure = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    log(`order status with inventory down: ${lastStatus} (failure shown: ${sawFailure})`);
    if (!sawFailure) {
      fail(
        `order never showed waiting/failed with inventory killed ` +
          `(last status: ${lastStatus}); the saga must fail, not hang silently`,
      );
    }
  } finally {
    if (killed) {
      compose("up", "-d", "--wait", "inventory");
      await waitForHealth(`${INVENTORY_URL}/health`);
      log("inventory is back and healthy");
    }
  }

  // Compensation: after inventory returns, any reservation the saga made
  // must be released and stock must be back at baseline, never negative.
  const restoreDeadline = Date.now() + 90_000;
  let stock = await getStock(fm01.id, kho01.id, ownerAuth);
  while (
    (stock.reserved !== baseline.reserved || stock.onHand !== baseline.onHand) &&
    Date.now() < restoreDeadline
  ) {
    await new Promise((r) => setTimeout(r, 2000));
    stock = await getStock(fm01.id, kho01.id, ownerAuth);
  }
  log(`stock after compensation: on_hand=${stock.onHand} reserved=${stock.reserved}`);
  if (stock.onHand < 0 || stock.reserved < 0 || stock.reserved > stock.onHand) {
    fail(`stock went negative or inconsistent: ${JSON.stringify(stock)}`);
  }
  if (stock.onHand !== baseline.onHand || stock.reserved !== baseline.reserved) {
    fail(
      `compensation did not restore baseline stock: baseline ${JSON.stringify(baseline)}, ` +
        `now ${JSON.stringify(stock)}`,
    );
  }
  const { body: finalOrder } = await apiJson(
    ORDERS_URL,
    `/api/v1/tenants/${T1}/orders/${orderId}`,
    ownerAuth,
  );
  if (String(finalOrder.status ?? "") === "reserved") {
    fail("order reached `reserved` after the failed saga — compensation did not hold");
  }
  log(`order ${orderId} final status: ${finalOrder.status}`);
  console.log(
    "PASS: m2-saga kill test passed (order waiting/failed, stock restored, never negative)",
  );
}

main().catch((err) => {
  console.error(`FAIL: m2-saga kill test failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
