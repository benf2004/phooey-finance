// Run from budget/ with node tests/sheet-tags.browser.mjs. Demo household only.
import { chromium, expect, webkit } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const server = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  server: { host: "127.0.0.1", watch: null, hmr: false, port: 0 },
});
let browser;
try {
  await server.listen();
  browser = process.env.BUDGET_WEBKIT
    ? await webkit.launch({ executablePath: process.env.BUDGET_WEBKIT_PATH })
    : await chromium.launch({ channel: "chrome" });
  for (const width of [1360, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      hasTouch: width < 500,
    });
    page.setDefaultTimeout(5000);
    await page.goto(server.resolvedUrls.local[0] + "#demo/transactions");
    await page
      .getByRole("button", { name: "Spreadsheet", exact: true })
      .click();
    const grid = page.getByRole("grid", { name: "Transactions spreadsheet" });
    const cells = grid.locator('td[data-field="tags"]');
    const cell = cells.nth(2);
    const input = cell.getByRole("combobox", { name: "Tags" });
    await cell.dblclick();
    await expect(input).toBeFocused();
    await input.fill("Coffee");
    await input.press("Enter");
    await input.fill("essen");
    await cell.getByRole("option", { name: "Essentials" }).click();
    await cell.getByRole("button", { name: "Remove tag Coffee" }).click();
    await expect(input).toBeFocused();
    await input.fill("Café");
    await input.press("Tab");
    await expect(grid.locator('td[data-field="date"]').nth(3)).toBeFocused();
    await expect(cell).toHaveAttribute("title", "Essentials, Café");
    await expect(cell).toContainText("+1");

    await cell.press("X");
    await expect(input).toHaveValue("X");
    await input.press("Enter");
    await input.fill("Discard");
    await input.press("Escape");
    await expect(cell).toBeFocused();
    await expect(cell).toHaveAttribute("title", "Essentials, Café");
    await cell.press("F2");
    await input.fill("On blur");
    await page.locator(".sheet-status").click();
    await expect(cell).toHaveAttribute("title", "Essentials, Café, On blur");

    // A copied cell contains the entire original list, never the compact count.
    await cell.click();
    const text = await cell.evaluate((el) => {
      const clipboardData = new DataTransfer();
      el.dispatchEvent(
        new ClipboardEvent("copy", { clipboardData, bubbles: true }),
      );
      return clipboardData.getData("text/plain");
    });
    expect(text).toBe("Essentials, Café, On blur");

    const blank = cells.last();
    await blank.dblclick();
    const fresh = blank.getByRole("combobox", { name: "Tags" });
    await fresh.fill("essen");
    const suggestion = blank.getByRole("option", { name: "Essentials" });
    await expect(suggestion).toBeInViewport({ ratio: 0.98 });
    await suggestion.click();
    await fresh.fill("New row");
    await fresh.press("Shift+Tab");
    await expect(grid.locator('td[data-field="note"]').last()).toBeFocused();
    await expect(blank).toHaveAttribute("title", "Essentials, New row");
    await page.close();
  }
  console.log("Budget spreadsheet tags passed on desktop and mobile.");
} finally {
  await browser?.close();
  await server.close();
}
