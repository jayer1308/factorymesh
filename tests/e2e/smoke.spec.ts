import { expect, test } from "@playwright/test";

const SERVICE_NAMES = [
  "platform",
  "orders",
  "inventory",
  "manufacturing",
  "finance",
  "purchasing",
  "telemetry",
];

test("health page lists all 7 services with a status", async ({ page }) => {
  const apiResponse = page.waitForResponse(
    (response) =>
      response.url().includes("/api/services/health") && response.request().method() === "GET",
  );

  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Tình trạng dịch vụ" })).toBeVisible();
  const table = page.getByRole("table");
  await expect(table).toBeVisible();

  for (const name of SERVICE_NAMES) {
    await expect(table.getByRole("cell", { name, exact: true })).toBeVisible();
  }

  // Each row shows a status (Hoạt động or Không kết nối được).
  const statusCells = await page.locator("tbody tr td:nth-child(2)").allTextContents();
  expect(statusCells).toHaveLength(7);
  for (const text of statusCells) {
    expect(["Hoạt động", "Không kết nối được"]).toContain(text.trim());
  }

  // The page made a real API call to the BFF.
  const response = await apiResponse;
  expect(response.status()).toBe(200);
  const body = await response.json();
  expect(body.services).toHaveLength(7);
});
