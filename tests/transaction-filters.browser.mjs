// Run after npm run preview:demo. Only the local synthetic workspace is used.
import { chromium, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
const origin =
  "http://127.0.0.1:" + Number(process.env.PHOOEY_PREVIEW_PORT || 5174);
const browser = await chromium.launch(
  existsSync(chromium.executablePath()) ? {} : { channel: "chrome" },
);
try {
  for (const app of ["Finance", "Budget"])
    {
      const layout = "floating";
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(5000);
      await page.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin
          ? route.continue()
          : route.abort(),
      );
      await page.goto(origin + (app === "Finance" ? "/" : "/budget/#demo/transactions"));
      if (app === "Finance")
        await page
          .getByRole("link", { name: "Transactions", exact: true })
          .press("Enter");
      const trigger = page.getByRole("button", {
        name: "Filters",
        exact: true,
      });
      await trigger.press("Enter");
      const card = page.getByRole("region", { name: "Transaction filters" });
      await expect(card).toHaveClass(new RegExp(layout));
      await expect(card.getByRole("tab", { name: "Details" })).toBeFocused();
      const press = (key) => page.keyboard.press(key);
      await press("ArrowRight");
      await expect(
        card.getByRole("tab", { name: "Date & amount" }),
      ).toBeFocused();
      await press("End");
      await expect(card.getByRole("tab", { name: "Advanced" })).toBeFocused();
      await press("Home");
      await press("Tab");
      if (app === "Finance") await press("Enter");
      const input = card.getByRole("combobox", {
        name: app === "Finance" ? "Search Filter by account" : "Account",
        exact: true,
      });
      await expect(input).toBeFocused();
      await input.fill(
        app === "Finance" ? "business checking" : "everyday checking",
      );
      await press("Enter");
      const summary = page.getByRole("group", { name: "Active filters" });
      await expect(summary).toContainText(/checking/i);
      await press("Escape");
      await expect(trigger).toBeFocused();
      await summary.getByRole("button", { name: "Reset all" }).press("Enter");
      await expect(trigger).toBeFocused();
      await expect(summary).toHaveCount(0);
      console.log(app, layout, "keyboard check passed");
      if (app === "Finance") {
        // A click outside the floating card must commit a valid, focused
        // amount draft before its input is unmounted by the pointerdown.
        await trigger.click();
        await card.getByRole("tab", { name: "Date & amount" }).click();
        await card
          .getByRole("textbox", { name: "Minimum amount" })
          .fill("12.50");
        await page
          .getByRole("heading", { name: "Transactions", exact: true })
          .click();
        await expect(card).toHaveCount(0);
        await expect(summary).toContainText("Min 12.50");
        await expect(page).toHaveURL(/(?:[?&])min=1250(?:&|$)/);
        const amountExport = page.getByRole("link", {
          name: "Export",
          exact: true,
        });
        await expect(amountExport).toHaveAttribute("href", /min=1250/);
        const filteredAmount = await page.request.get(
          origin + "/api/transactions?min=1250",
        );
        expect(filteredAmount.ok()).toBeTruthy();
        const payload = await filteredAmount.json();
        expect(payload.items.length).toBeGreaterThan(0);
        expect(
          payload.items.every((item) => Math.abs(item.amount) >= 1250),
        ).toBeTruthy();
        // The local Finance design preview intentionally blocks CSV downloads.
        // Verify the export destination uses the same committed query.
        console.log(app, layout, "outside amount commit/export link checks passed");
        await summary.getByRole("button", { name: "Reset all" }).click();
        await expect(summary).toHaveCount(0);
        // Both saved and bookmarked views can outlive catalog records.
        const stale = new URLSearchParams({
          account: "deleted-account",
          category: "deleted-category",
        });
        await page.goto(origin + "/transactions?" + stale);
        await expect(trigger.locator(".filter-count")).toHaveText("2");
        await expect(
          summary.getByRole("button", {
            name: "Remove account: Unavailable account",
          }),
        ).toBeVisible();
        await expect(
          summary.getByRole("button", {
            name: "Remove category: Unavailable category",
          }),
        ).toBeVisible();
        const exported = page.getByRole("link", {
          name: "Export",
          exact: true,
        });
        await expect(exported).toHaveAttribute(
          "href",
          /account=deleted-account/,
        );
        await expect(exported).toHaveAttribute(
          "href",
          /category=deleted-category/,
        );
        const filtered = await page.request.get(
          origin + "/api/transactions?" + stale,
        );
        expect(filtered.ok()).toBeTruthy();
        expect((await filtered.json()).total).toBe(0);
        await trigger.click();
        await expect(
          card.getByRole("button", { name: "Reset all" }),
        ).toBeEnabled();
        const saved = "Stale filters " + layout;
        page.once("dialog", (dialog) => dialog.accept(saved));
        await card.getByRole("button", { name: "Save view" }).click();
        await expect(
          page.getByRole("button", { name: saved, exact: true }),
        ).toBeVisible();
        await card.getByRole("button", { name: "Reset all" }).click();
        await expect(summary).toHaveCount(0);
        await expect(exported).not.toHaveAttribute("href", /deleted-/);
        await card.getByRole("button", { name: "Done" }).click();
        await page.getByRole("button", { name: saved, exact: true }).click();
        await expect(trigger.locator(".filter-count")).toHaveText("2");
        await summary
          .getByRole("button", { name: "Remove account: Unavailable account" })
          .click();
        await expect(trigger.locator(".filter-count")).toHaveText("1");
        await expect(exported).not.toHaveAttribute(
          "href",
          /account=deleted-account/,
        );
        await expect(exported).toHaveAttribute(
          "href",
          /category=deleted-category/,
        );
        await summary
          .getByRole("button", {
            name: "Remove category: Unavailable category",
          })
          .click();
        await expect(summary).toHaveCount(0);
        await expect(exported).not.toHaveAttribute("href", /deleted-/);
        const unfiltered = await page.request.get(origin + "/api/transactions");
        expect((await unfiltered.json()).total).toBeGreaterThan(0);
        console.log(app, layout, "stale bookmarked/saved view checks passed");
      } else {
        // Verify report scopes stay visible and Reset all removes them.
        await page
          .getByRole("button", { name: "Reports", exact: true })
          .first()
          .click();
        await page
          .getByRole("button", { name: /^Expenses .*view transactions$/ })
          .click();
        await expect(
          summary.getByRole("button", {
            name: "Remove report: Report selection",
          }),
        ).toBeVisible();
        const register = page.locator(".register-count");
        await expect(register).toContainText("from report");
        await card.getByRole("button", { name: "Reset all" }).click();
        await expect(summary).toHaveCount(0);
        await expect(register).not.toContainText("from report");
        await card.getByRole("button", { name: "Done" }).click();
        await page.getByRole("button", { name: "Transaction tools" }).click();
        const exportButton = page.getByRole("button", {
          name: /^Export [1-9][0-9]*$/,
        });
        await expect(exportButton).toBeEnabled();
        const count = Number(
          (await exportButton.innerText()).match(/Export (\d+)/)[1],
        );
        const download = page.waitForEvent("download");
        await exportButton.click();
        const path = await (await download).path();
        const csv = await readFile(path, "utf8");
        expect(csv.trim().split(/\r?\n/)).toHaveLength(count + 1);
        console.log(app, layout, "report scope reset/export checks passed");
      }
      await page.close();
    }
} finally {
  await browser.close();
}
