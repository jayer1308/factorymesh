// M1 CHK-6 — org/catalog UI per role (AC-6).
//
// Real browser login via Keycloak: goto / -> Keycloak login page -> fill
// demo credentials -> back with a session. Admin creates a warehouse in
// the UI; an executive sees no create/edit controls; a T2 admin never
// sees T1 data. The M0 smoke.spec.ts is untouched and must keep passing.
//
// UI FACTS (reconciled with W3's OrgPage at merge time, 2026-12-04):
//   - Org-tree page lives at /org and lists org-unit codes in a table.
//   - A single-tenant user lands on their tenant's tree: the BFF
//     auto-selects the tenant at login (no manual pick needed).
//   - The create form is always visible (no button opens it). Its kind
//     select defaults to branch: the test selects warehouse and a parent
//     factory, because the platform rejects a warehouse without a parent.
//     Submit button is "Thêm đơn vị"; fields are labelled "Mã" and "Tên".
//   - Keycloak's login page uses the standard theme ids (#username,
//     #password, #kc-login).
import { expect, test, type Page } from "@playwright/test";

const KEYCLOAK_URL = process.env.KEYCLOAK_URL ?? "http://localhost:8080";

const USERS = {
  ownerT1: { email: "owner-t1@demo.local", password: "demo-owner-2026" },
  execT1: { email: "exec-t1@demo.local", password: "demo-exec-2026" },
  ownerT2: { email: "owner-t2@demo.local", password: "demo-owner-2026" },
};

/** Log in through Keycloak; returns with a BFF session on the app. */
async function loginAs(page: Page, user: { email: string; password: string }): Promise<void> {
  await page.goto("/");
  // Unauthenticated users are redirected to Keycloak.
  await page
    .waitForURL(new RegExp(`^${KEYCLOAK_URL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), {
      timeout: 15000,
    })
    .catch(() => {
      // Already logged in (or the app shows its own login) — continue.
    });
  if (page.url().includes("/realms/factorymesh/")) {
    await page.locator("#username").fill(user.email);
    await page.locator("#password").fill(user.password);
    await page.locator("#kc-login").click();
    await page.waitForURL((url) => !url.toString().includes("/realms/factorymesh/"), {
      timeout: 15000,
    });
  }
}

async function gotoOrg(page: Page): Promise<void> {
  await page.goto("/org");
  await expect(page.locator("body")).toBeVisible();
}

test("admin creates a warehouse in the UI", async ({ page }) => {
  await loginAs(page, USERS.ownerT1);
  await gotoOrg(page);

  // Seeded T1 data is visible.
  await expect(page.getByText("KHO-01", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("NM-01", { exact: true }).first()).toBeVisible();

  const code = `KHO-UI${Date.now().toString(36).toUpperCase()}`;
  // The create form is always visible (no button opens it). A warehouse
  // needs a kind and a parent factory — the platform rejects a warehouse
  // without a parent.
  await page.getByLabel(/loại đơn vị/i).selectOption("warehouse");
  await page.getByLabel(/đơn vị cha/i).selectOption({ label: "Nha may 01 (NM-01)" });
  await page.getByLabel(/mã/i).first().fill(code);
  await page.getByLabel(/tên/i).first().fill(`Kho ${code}`);
  await page.getByRole("button", { name: "Thêm đơn vị" }).click();

  await expect(page.getByText(code, { exact: true }).first()).toBeVisible();
});

test("executive sees no create/edit controls", async ({ page }) => {
  await loginAs(page, USERS.execT1);
  await gotoOrg(page);

  await expect(page.getByText("KHO-01", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /thêm đơn vị/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /sửa|chỉnh sửa|edit/i })).toHaveCount(0);
});

test("T2 admin never sees T1 data", async ({ page }) => {
  await loginAs(page, USERS.ownerT2);
  await gotoOrg(page);

  await expect(page.getByText("KHO-04", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("KHO-01", { exact: true })).toHaveCount(0);
  await expect(page.getByText("KHO-02", { exact: true })).toHaveCount(0);
  await expect(page.getByText("KHO-03", { exact: true })).toHaveCount(0);
  await expect(page.getByText("NM-01", { exact: true })).toHaveCount(0);
});
