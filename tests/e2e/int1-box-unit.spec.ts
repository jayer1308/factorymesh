// Intervention 1 (GOAL-005) — box-of-10 in the sales UI.
//
// Real browser login via Keycloak (same pattern as m3-purchasing.spec.ts):
// owner-t1 creates a sales order with a 2-box line (unit selector
// "Thùng 10") in the UI, opens the order detail and sees the recorded
// conversion "2 thùng 10 = 20 ..." next to the base quantity 20.
//
// DOCKER-GATED: runs against the live compose stack via
// scripts/check-ui-smoke.sh (playwright test, all specs). NOT run on
// the home VM (no Docker / Keycloak). DO NOT claim it green locally.
// The order is found via the BFF API by its unique total
// (2 boxes x 15,000,123), so it does not depend on other specs' data.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const T1 = "10000000-0000-4000-8000-000000000001";
const OWNER_T1 = { email: "owner-t1@demo.local", password: "demo-owner-2026" };
const TOTAL = 2 * 15000123;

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

interface ApiOrder {
  id: string;
  status: string;
  totalAmount: number;
  lines: {
    qtyOrdered: number;
    uom?: string;
    conversionFactor?: number;
    uomQty?: number;
    baseQty?: number;
  }[];
}

async function listOrders(request: APIRequestContext): Promise<ApiOrder[]> {
  const response = await request.get(`/api/v1/tenants/${T1}/orders`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as ApiOrder[];
}

test("owner creates a 2-box sales order line and sees the conversion", async ({ page }) => {
  await loginAs(page, OWNER_T1);
  await page.goto("/sales");
  await expect(page.getByRole("heading", { name: "Bán hàng", exact: true })).toBeVisible();

  await page
    .locator('[data-testid="order-partner"]')
    .selectOption({ label: "Nong trai An Phat (KH-01)" });
  await page
    .locator('[data-testid="order-line-item-0"]')
    .selectOption({ label: "Bo dieu khien tuoi thong minh FM-01 (FM-01)" });
  await page.locator('[data-testid="order-line-qty-0"]').fill("2");
  await page.locator('[data-testid="order-line-uom-0"]').selectOption("box-of-10");
  await page.locator('[data-testid="order-line-price-0"]').fill("15000123");
  await page.getByRole("button", { name: "Tạo đơn hàng", exact: true }).click();

  await expect
    .poll(
      async () => {
        const orders = await listOrders(page.request);
        return orders.some((o) => o.totalAmount === TOTAL);
      },
      { timeout: 15000 },
    )
    .toBe(true);
  const order = (await listOrders(page.request)).find((o) => o.totalAmount === TOTAL);
  expect(order).toBeDefined();
  expect(order!.lines[0]).toMatchObject({
    qtyOrdered: 20,
    uom: "box-of-10",
    conversionFactor: 10,
    uomQty: 2,
    baseQty: 20,
  });

  await page.locator(`[data-testid="order-link-${order!.id}"]`).click();
  await expect(page.getByRole("heading", { name: "Chi tiết đơn hàng" })).toBeVisible();
  await expect(page.getByText(/2 thùng 10 = 20/)).toBeVisible();
});
