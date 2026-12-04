// M2 CHK-5 — offline PWA sync without double-shipping (AC-7).
//
// DOCKER-GATED: this spec runs against the live compose stack in the
// Codespace gate (scripts/check-m2-offline.sh). It was NOT run on the
// home VM (no Docker / Keycloak there) — written carefully against
// the W3 UI + api-client shapes below. DO NOT claim it green locally.
//
// Scenario (two browser contexts = two devices, same tenant T1):
//   - Setup: log in as owner-t1 (company_admin: can create/confirm
//     AND ship), create an order for 10x FM-01 via the BFF API,
//     confirm it, wait until the saga leaves it "reserved".
//   - Conflict test: B ships 6 online in the UI. A goes offline,
//     ships 6 in the UI (mutation queued — the queued panel shows
//     it). A reconnects -> sync runs -> the conflict screen appears
//     and the API shows the line shipped exactly 6 (never 12).
//   - Happy-path test: A goes offline, ships 2 in the UI, reconnects
//     -> the mutation syncs, the line shows shipped 2, no conflict.
//
// UI FACTS (W3 sales pages):
//   - Login: /login -> click "Đăng nhập với Keycloak" -> Keycloak
//     form #username / #password / #kc-login (same as m1-ui.spec.ts).
//   - Order page lives at /sales/orders/:id; the ship form has a
//     line select [data-testid="ship-line"], qty input
//     [data-testid="ship-qty"] and an "Xuất kho" button. A queued
//     offline ship shows [data-testid="ship-queued"]. The offline
//     banner is [data-testid="offline-banner"], the queued panel
//     [data-testid="queued-mutations-panel"], the conflict screen
//     [data-testid="conflict-screen"], a line row
//     [data-testid="order-line-<lineId>"] with cells
//     item | ordered | reserved | shipped | returned | cancelled.
//   - Ship is role-gated to warehouse + company_admin; owner-t1 is a
//     company_admin, so both contexts log in as owner-t1.
//
// API SHAPES (coordinator contract; W1 owns the services — if a body
// shape differs, this spec is the reconciliation point):
//   - POST /api/v1/tenants/:id/orders { partnerId, lines: [{ itemId,
//     qty, unitPrice }] } -> { id, lines: [{ id, ... }], status }
//   - POST /api/v1/tenants/:id/orders/:id/confirm -> starts the saga;
//     the order becomes "reserved" once reserve + (simulated) pay
//     complete.
//   - GET /api/v1/tenants/:id/orders/:id -> order with per-line
//     qtyOrdered / qtyReserved / qtyShipped / qtyReturned /
//     qtyCancelled.
//   - POST /api/v1/tenants/:id/orders/:id/ship { lineId, qty,
//     clientMutationId } -> 409 { code: "SHIP_CONFLICT" } when the
//     ship would exceed the remaining quantity.
//   - All mutations need the X-CSRF-Token header (GET /api/auth/csrf).
//   - Seed (W4): T1 has FM-01 with 120 on hand in KHO-01 and at
//     least one customer partner.
import { expect, test, type APIRequestContext, type Browser, type Page } from "@playwright/test";

const T1 = "10000000-0000-4000-8000-000000000001";
const OWNER_T1 = { email: "owner-t1@demo.local", password: "demo-owner-2026" };

/** Log in through Keycloak; returns with a BFF session on the app. */
async function loginAs(page: Page, user: { email: string; password: string }): Promise<void> {
  await page.goto("/login");
  await page.getByRole("link", { name: /đăng nhập với keycloak/i }).click();
  await page.locator("#username").fill(user.email);
  await page.locator("#password").fill(user.password);
  await page.locator("#kc-login").click();
  await page.waitForURL((url) => !url.toString().includes("/realms/factorymesh/"), {
    timeout: 15000,
  });
}

async function getCsrf(request: APIRequestContext): Promise<string> {
  const response = await request.get("/api/auth/csrf");
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { csrfToken: string };
  return body.csrfToken;
}

interface ApiOrder {
  id: string;
  status: string;
  lines: { id: string; qtyOrdered: number; qtyShipped: number }[];
}

/**
 * Create a 10x FM-01 order and wait for the confirm saga to leave it
 * "reserved" (ready to ship). Returns the order id + first line id.
 */
async function createReservedOrder(
  request: APIRequestContext,
): Promise<{ orderId: string; lineId: string }> {
  const csrf = await getCsrf(request);
  const partnersRes = await request.get(`/api/v1/tenants/${T1}/partners`);
  expect(partnersRes.ok()).toBeTruthy();
  const partners = (await partnersRes.json()) as { id: string; type: string }[];
  const customer = partners.find((p) => p.type === "customer");
  expect(customer, "seed must provide a customer partner in T1").toBeTruthy();

  const itemsRes = await request.get(`/api/v1/tenants/${T1}/items`);
  expect(itemsRes.ok()).toBeTruthy();
  const items = (await itemsRes.json()) as { id: string; code: string }[];
  const fm01 = items.find((i) => i.code === "FM-01");
  expect(fm01, "seed must provide FM-01 in T1").toBeTruthy();

  const createRes = await request.post(`/api/v1/tenants/${T1}/orders`, {
    headers: { "X-CSRF-Token": csrf },
    data: {
      partnerId: customer!.id,
      lines: [{ itemId: fm01!.id, qty: 10, unitPrice: 1000 }],
    },
  });
  expect(createRes.ok()).toBeTruthy();
  const order = (await createRes.json()) as ApiOrder;

  const confirmRes = await request.post(`/api/v1/tenants/${T1}/orders/${order.id}/confirm`, {
    headers: { "X-CSRF-Token": csrf },
  });
  expect(confirmRes.ok()).toBeTruthy();

  // The saga (reserve -> simulated pay) is async; poll for "reserved".
  // The poll allows the same 120s the integration suite's SAGA_TIMEOUT
  // gives the same saga — on a loaded 2-core CI runner the 7-service
  // compose stack + Chromium can push the saga well past the 30s
  // default Playwright test timeout. The assertion is unchanged.
  let current: ApiOrder = order;
  await expect
    .poll(
      async () => {
        const res = await request.get(`/api/v1/tenants/${T1}/orders/${order.id}`);
        expect(res.ok()).toBeTruthy();
        current = (await res.json()) as ApiOrder;
        return current.status;
      },
      { timeout: 120000 },
    )
    .toBe("reserved");
  return { orderId: order.id, lineId: current.lines[0].id };
}

async function getOrder(request: APIRequestContext, orderId: string): Promise<ApiOrder> {
  const res = await request.get(`/api/v1/tenants/${T1}/orders/${orderId}`);
  expect(res.ok()).toBeTruthy();
  return (await res.json()) as ApiOrder;
}

/** Ship `qty` on the order's first line through the UI ship form. */
async function shipInUi(page: Page, orderId: string, qty: number): Promise<void> {
  await page.goto(`/sales/orders/${orderId}`);
  await expect(page.getByRole("button", { name: "Xuất kho" })).toBeVisible();
  await page.getByTestId("ship-qty").fill(String(qty));
  await page.getByRole("button", { name: "Xuất kho" }).click();
}

function forwardQueueLogs(page: Page, label: string): void {
  // TEMP-DIAG (round 14): forward the queue's browser console trace
  // to the Playwright stdout so the CI log shows where enqueue hangs.
  page.on("console", (msg) => {
    const text = msg.text();
    if (text.startsWith("[diag-queue]")) {
      console.log(`[browser:${label}]`, text);
    }
  });
  // TEMP-DIAG (round 14): also surface any uncaught page error and
  // console error — a throw inside the form submit handler would
  // silently kill the submit (neither onValid nor onInvalid runs).
  page.on("pageerror", (error) => {
    console.log(
      `[browser:${label}] PAGEERROR`,
      error instanceof Error ? error.message : String(error),
    );
  });
  page.on("console", (msg) => {
    if (msg.type() === "error" && !msg.text().startsWith("[diag-queue]")) {
      console.log(`[browser:${label}] CONSOLE-ERROR`, msg.text());
    }
  });
  // TEMP-DIAG (round 16): handleSubmit returns a promise the form
  // never awaits — if it rejects (resolver throws, onValid throws),
  // the rejection is unhandled and invisible to pageerror. Surface
  // it so the CI log shows the exact failure.
  void page.evaluate(() => {
    window.addEventListener("unhandledrejection", (event) => {
      console.log(
        "[diag-queue] UNHANDLED-REJECTION",
        event.reason instanceof Error ? event.reason.message : String(event.reason),
      );
    });
  });
}

async function dumpOfflineShipState(page: Page, label: string): Promise<void> {
  const state = await page.evaluate(async () => {
    const onLine = navigator.onLine;
    const lineSelect = document.querySelector(
      '[data-testid="ship-line"]',
    ) as HTMLSelectElement | null;
    const qtyInput = document.querySelector('[data-testid="ship-qty"]') as HTMLInputElement | null;
    const shipButton = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Xuất kho"),
    ) as HTMLButtonElement | undefined;
    const formValues = {
      lineId: lineSelect?.value ?? null,
      lineOptions: lineSelect ? [...lineSelect.options].map((o) => o.value) : null,
      qty: qtyInput?.value ?? null,
      qtyValueAsNumber: qtyInput?.valueAsNumber ?? null,
      buttonDisabled: shipButton?.disabled ?? null,
    };
    let queue: unknown = "indexedDB-unavailable";
    try {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open("factorymesh-pwa", 1);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const items = await new Promise<unknown[]>((resolve, reject) => {
        const req = db
          .transaction("queued-mutations", "readonly")
          .objectStore("queued-mutations")
          .getAll();
        req.onsuccess = () => resolve(req.result as unknown[]);
        req.onerror = () => reject(req.error);
      });
      db.close();
      queue = items.map((i) => {
        const x = i as { kind?: unknown; status?: unknown; url?: unknown };
        return { kind: x.kind, status: x.status, url: x.url };
      });
    } catch (e) {
      queue = `error: ${e instanceof Error ? e.message : String(e)}`;
    }
    const shipQueued = document.querySelector('[data-testid="ship-queued"]') !== null;
    const shipError = document.body.textContent?.includes("Không xuất kho được.") ?? false;
    const queuedPanel = document.querySelector('[data-testid="queued-mutations-panel"]') !== null;
    return { onLine, formValues, queue, shipQueued, shipError, queuedPanel };
  });
  // Diagnostic (temporary): prints the browser-side offline state to
  // the Playwright stdout so the CI log shows what actually happened.
  console.log(`[diag:${label}]`, JSON.stringify(state));
}

test("offline ship conflicts with an online ship — unit shipped exactly once", async ({
  browser,
}: {
  browser: Browser;
}) => {
  // The saga poll in createReservedOrder allows 120s (see the helper);
  // the default 30s Playwright test timeout would kill the test first.
  test.setTimeout(150_000);
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  try {
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    await loginAs(pageA, OWNER_T1);
    await loginAs(pageB, OWNER_T1);
    forwardQueueLogs(pageA, "conflict");

    const { orderId, lineId } = await createReservedOrder(pageA.request);

    // A opens the order page FIRST, while the order is still fully
    // reserved (remaining 10) — A's UI is stale once B ships below,
    // which is exactly the offline-conflict scenario: A attempts to
    // ship 6 that B already shipped, and the server must refuse it
    // on sync. (Loading the page after B ships would show remaining
    // 4, and the browser would block shipping 6.)
    await pageA.goto(`/sales/orders/${orderId}`);
    await expect(pageA.getByRole("button", { name: "Xuất kho" })).toBeVisible();

    // B ships 6 online.
    await shipInUi(pageB, orderId, 6);
    await expect(pageB.getByTestId(`order-line-${lineId}`).locator("td").nth(3)).toHaveText("6", {
      timeout: 15000,
    });

    // A goes offline and ships the same 6 in the UI: the mutation is
    // queued, not lost and not sent.
    await contextA.setOffline(true);
    await expect(pageA.getByTestId("offline-banner")).toBeVisible();
    await pageA.getByTestId("ship-qty").fill("6");
    await dumpOfflineShipState(pageA, "conflict-before-click");
    await pageA.getByRole("button", { name: "Xuất kho" }).click();
    await pageA.waitForTimeout(1500);
    await dumpOfflineShipState(pageA, "conflict");
    await expect(pageA.getByTestId("ship-queued")).toBeVisible();
    await expect(pageA.getByTestId("queued-mutations-panel")).toBeVisible();
    await expect(pageA.getByTestId("queued-mutation")).toHaveCount(1);

    // A reconnects: the sync replays the ship, the server refuses it
    // with 409 SHIP_CONFLICT, and the UI shows the conflict screen.
    await contextA.setOffline(false);
    await expect(pageA.getByTestId("conflict-screen")).toBeVisible({ timeout: 15000 });
    await expect(pageA.getByTestId("conflict-screen")).toContainText("đã được xuất kho");

    // The unit was shipped exactly once: the API still shows 6.
    const order = await getOrder(pageA.request, orderId);
    expect(order.lines[0].qtyShipped).toBe(6);
  } finally {
    await contextA.close();
    await contextB.close();
  }
});

test("offline ship syncs on reconnect and lands exactly once", async ({
  browser,
}: {
  browser: Browser;
}) => {
  // The saga poll in createReservedOrder allows 120s (see the helper);
  // the default 30s Playwright test timeout would kill the test first.
  test.setTimeout(150_000);
  const contextA = await browser.newContext();
  try {
    const pageA = await contextA.newPage();
    await loginAs(pageA, OWNER_T1);
    forwardQueueLogs(pageA, "sync");

    const { orderId, lineId } = await createReservedOrder(pageA.request);

    // A goes offline, ships 2 in the UI, and the mutation is queued.
    await pageA.goto(`/sales/orders/${orderId}`);
    await expect(pageA.getByRole("button", { name: "Xuất kho" })).toBeVisible();
    await contextA.setOffline(true);
    await expect(pageA.getByTestId("offline-banner")).toBeVisible();
    await pageA.getByTestId("ship-qty").fill("2");
    await dumpOfflineShipState(pageA, "sync-before-click");
    await pageA.getByRole("button", { name: "Xuất kho" }).click();
    await pageA.waitForTimeout(1500);
    await dumpOfflineShipState(pageA, "sync");
    await expect(pageA.getByTestId("ship-queued")).toBeVisible();
    await expect(pageA.getByTestId("queued-mutation")).toHaveCount(1);

    // Reconnect: the sync replays the ship once; no conflict appears.
    await contextA.setOffline(false);
    await expect(pageA.getByTestId("conflict-screen")).toHaveCount(0);
    await expect(pageA.getByTestId(`order-line-${lineId}`).locator("td").nth(3)).toHaveText("2", {
      timeout: 15000,
    });
    await expect(pageA.getByTestId("queued-mutation")).toHaveCount(0);

    const order = await getOrder(pageA.request, orderId);
    expect(order.lines[0].qtyShipped).toBe(2);
  } finally {
    await contextA.close();
  }
});
