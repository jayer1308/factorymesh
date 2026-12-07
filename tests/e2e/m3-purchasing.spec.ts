// M3 — purchasing UI flow (GOAL-004, AC-2).
//
// Real browser login via Keycloak (same pattern as m1-ui.spec.ts):
// owner-t1 creates a PR in the UI, approves it, creates a PO from it,
// opens the PO detail, receives part of it, creates a QC inspection
// and passes it — the PO line then shows the QC-passed quantity.
//
// DOCKER-GATED: this spec runs against the live compose stack. It was
// NOT run on the home VM (no Docker / Keycloak there) — written
// against the W4 purchasing pages (data-testids in PurchasingPage /
// PurchaseOrderDetailPage). DO NOT claim it green locally.
//
// NOTE: `check-ui-smoke.sh` runs `playwright test` (all specs), so
// this spec also runs in the CI e2e-smoke job. It creates its own PR
// with a unique total (5 x 1,400,000) and finds it via the BFF API, so
// it does not depend on any other spec's data.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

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

interface ApiPr {
  id: string;
  code: string;
  status: string;
  totalAmount: number;
}

interface ApiPo {
  id: string;
  code: string;
  prId: string;
  status: string;
}

async function listPrs(request: APIRequestContext): Promise<ApiPr[]> {
  const response = await request.get(`/api/v1/tenants/${T1}/prs`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as ApiPr[];
}

async function listPos(request: APIRequestContext): Promise<ApiPo[]> {
  const response = await request.get(`/api/v1/tenants/${T1}/pos`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as ApiPo[];
}

test("owner creates + approves a PR, creates a PO, receives and QC-passes it in the UI", async ({
  page,
}) => {
  await loginAs(page, OWNER_T1);
  await page.goto("/purchasing");
  await expect(page.getByRole("heading", { name: "Mua hàng", exact: true })).toBeVisible();

  // Seeded T1 data is visible (PR-001 approved, PR-002 draft).
  await expect(page.getByText("PR-001", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("PR-002", { exact: true }).first()).toBeVisible();

  // Create a PR: supplier NCC-01, FM-01 x5 @ 1,400,000 (total 7,000,000).
  await page
    .locator('[data-testid="pr-supplier"]')
    .selectOption({ label: "Cong ty Vat tu Nong nghiep Sai Gon (NCC-01)" });
  await page
    .locator('[data-testid="pr-line-item-0"]')
    .selectOption({ label: "Bo dieu khien tuoi thong minh FM-01 (FM-01)" });
  await page.locator('[data-testid="pr-line-qty-0"]').fill("5");
  await page.locator('[data-testid="pr-line-price-0"]').fill("1400000");
  await page
    .locator('[data-testid="create-pr-form"]')
    .getByRole("button", { name: "Tạo yêu cầu" })
    .click();

  // Find the new PR via the BFF API (unique total 7,000,000, draft).
  await expect
    .poll(
      async () => {
        const prs = await listPrs(page.request);
        return prs.some((p) => p.status === "draft" && p.totalAmount === 7000000);
      },
      { timeout: 15000 },
    )
    .toBe(true);
  const pr = (await listPrs(page.request)).find(
    (p) => p.status === "draft" && p.totalAmount === 7000000,
  );
  expect(pr).toBeDefined();
  const prId = pr!.id;
  const prCode = pr!.code;

  // Approve it in the UI; the row then shows "Đã duyệt".
  await page.locator(`[data-testid="approve-pr-${prId}"]`).click();
  await expect
    .poll(
      async () => {
        const prs = await listPrs(page.request);
        return prs.find((p) => p.id === prId)?.status;
      },
      { timeout: 15000 },
    )
    .toBe("approved");

  // Create a PO from the approved PR in the UI.
  const prOptionValue = await page
    .locator('[data-testid="po-pr"] option', { hasText: prCode })
    .evaluate((el) => (el as HTMLOptionElement).value);
  await page.locator('[data-testid="po-pr"]').selectOption(prOptionValue);
  await page
    .locator('[data-testid="create-po-form"]')
    .getByRole("button", { name: "Tạo đơn mua hàng" })
    .click();
  await expect
    .poll(
      async () => {
        const pos = await listPos(page.request);
        return pos.some((p) => p.prId === prId);
      },
      { timeout: 15000 },
    )
    .toBe(true);
  const po = (await listPos(page.request)).find((p) => p.prId === prId);
  expect(po).toBeDefined();
  const poId = po!.id;
  const poCode = po!.code;

  // Open the PO detail and receive 2 of 5 into KHO-01.
  await page.locator(`[data-testid="po-link-${poId}"]`).click();
  await expect(page.getByRole("heading", { name: new RegExp(`${poCode} —`) })).toBeVisible();
  // selectOption takes a string label, not a RegExp — resolve the
  // option's value first (same pattern as the po-pr select above).
  const receiveLineValue = await page
    .locator('[data-testid="receive-line"] option', {
      hasText: /Bo dieu khien tuoi thong minh FM-01 \(FM-01\) — còn nhận 5/,
    })
    .evaluate((el) => (el as HTMLOptionElement).value);
  await page.locator('[data-testid="receive-line"]').selectOption(receiveLineValue);
  await page.locator('[data-testid="receive-qty"]').fill("2");
  await page
    .locator('[data-testid="receive-warehouse"]')
    .selectOption({ label: "Kho 01 (KHO-01)" });
  await page
    .locator('[data-testid="receive-form"]')
    .getByRole("button", { name: "Nhận hàng" })
    .click();

  // The QC panel appears for the received receipt; create an inspection
  // and pass the line — the PO line then shows ordered 5, received 2,
  // QC-passed 2, QC-failed 0, cancelled 0.
  await expect(page.locator('[data-testid="qc-section"]')).toBeVisible();
  await page.locator('[data-testid="create-inspection"]').click();
  await expect(page.locator('[data-testid="decide-form"]')).toBeVisible();
  await page.locator('[data-testid^="decide-result-"]').first().selectOption("pass");
  await page
    .locator('[data-testid="decide-form"]')
    .getByRole("button", { name: "Ghi quyết định QC" })
    .click();
  // The PO line row renders each quantity in its own <td>; the row's
  // textContent concatenates the cells with NO whitespace between them
  // ("...FM-01)52200"), so a regex over the whole row with \s+ between
  // the numbers never matches. Assert each quantity in its own column
  // instead — same values, pinned to the right column (ordered 5,
  // received 2, QC-passed 2, QC-failed 0, cancelled 0).
  const lineRow = page.locator('[data-testid^="po-line-"]').first();
  await expect(lineRow.locator("td").nth(0)).toContainText("FM-01");
  await expect(lineRow.locator("td").nth(1)).toHaveText("5");
  await expect(lineRow.locator("td").nth(2)).toHaveText("2", { timeout: 15000 });
  await expect(lineRow.locator("td").nth(3)).toHaveText("2", { timeout: 15000 });
  await expect(lineRow.locator("td").nth(4)).toHaveText("0");
  await expect(lineRow.locator("td").nth(5)).toHaveText("0");
});
