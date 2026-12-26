// No Worker, API credentials or real records. The marketing dashboard has its own in-memory fixture.
import { chromium, expect } from "@playwright/test";
import { build, preview } from "vite";
import react from "@vitejs/plugin-react";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
const root = await mkdtemp(".finance-check-");
const config = {
  configFile: false,
  plugins: [react()],
  logLevel: "warn",
  build: { outDir: root },
  preview: { host: "127.0.0.1", port: 0, open: false },
};
let browser, server;
try {
  await build(config);
  server = await preview(config);
  const address = server.httpServer.address();
  const url = "http://127.0.0.1:" + address.port + "/dashboard-preview";
  browser = await chromium.launch(
    existsSync(chromium.executablePath()) ? {} : { channel: "chrome" },
  );
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) => {
    const target = new URL(route.request().url());
    if (
      target.origin !== new URL(url).origin ||
      target.pathname.startsWith("/api/")
    ) {
      errors.push("Unexpected request " + target.pathname);
      return route.abort();
    }
    return route.continue();
  });
  const review = async (name) => {
    if (process.env.PHOOEY_REVIEW === "1") {
      await mkdir("test-results", { recursive: true });
      await page.screenshot({ path: "test-results/finance-" + name + ".png" });
    }
  };
  const viewport = async (width, height = width <= 800 ? 820 : 900) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      )
      .toBe(true);
  };
  // Opt in with PHOOEY_PROMO_SHOTS=1. Each screen loads from the
  // same public, in-memory demo as its link on the marketing page.
  if (process.env.PHOOEY_PROMO_SHOTS === "1") {
    for (const [key, view, ready] of [
      ["overview", "", ".flow-categories button"],
      ["transactions", "transactions", ".transactions-table tbody tr"],
      ["payees", "payees", ".pf-table button"],
      ["tax", "taxes", ".quarter-heading[aria-label]"],
    ]) {
      await viewport(1440);
      await page.goto(view ? url + "?view=" + view : url);
      await page.locator(ready).first().waitFor({ timeout: 6000 });
      if (view === "payees") {
        // Save a few defaults through the actual form. Reloading clears them.
        for (const [payee, category, tag] of [
          ["Paper & Ink", "Office supplies", "Business"],
          ["Studio Market", "Office supplies", "Studio"],
          ["Workshop travel", "Travel", "Business"],
          ["Tern Design", "Client services", "Client"],
          ["Cedar Print", "Production", "Print"],
          ["Studio software", "Software", "Subscriptions"],
          ["Studio North", "Client services", "Client"],
        ]) {
          const row = page
            .locator(".pf-table button")
            .filter({ hasText: payee });
          await row.click();
          await page.getByRole("button", { name: "Default category" }).click();
          await page
            .getByRole("option", { name: new RegExp(category) })
            .click();
          const tags = page.getByRole("combobox", { name: "Default tags" });
          await tags.fill(tag);
          await tags.press("Enter");
          await page.getByRole("button", { name: "Save payee" }).click();
          await expect(row).toContainText(category);
          await page
            .getByRole("button", { name: "Dismiss notification" })
            .click();
        }
      }
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready);
      for (const width of [1440, 390]) {
        await viewport(width, width === 390 ? 796 : 900);
        const suffix = width === 390 ? "-mobile" : "";
        await page.screenshot({
          path: "apps/finance/public/business/assets/finance-" + key + suffix + ".png",
          animations: "disabled",
        });
      }
    }
    await viewport(1440);
  }
  await page.goto(url);
  const supplies = page.getByRole("button", { name: /Office supplies.*82/ });
  const breakdown = page.locator(".report-breakdown");
  const details = page.locator(".transaction-editor");
  await expect(supplies).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await review("overview");
  await supplies.click();
  await expect(breakdown.locator(".report-total")).toContainText("$82.00");
  await expect(
    breakdown.getByRole("button", { name: /Paper & Ink/ }),
  ).toContainText("$52.00");
  const split = breakdown.getByRole("button", { name: /Studio Market/ });
  await expect(split).toContainText("$30.00");
  await page.evaluate(() => scrollTo(0, 0));
  await page.mouse.move(0, 0);
  if (process.env.PHOOEY_PROMO_SHOTS === "1") {
    await page.screenshot({
      path: "apps/finance/public/business/assets/office-supplies.png",
    });
  }
  await review("breakdown");
  await split.click();
  await expect(details.getByLabel("Split 1 amount")).toHaveValue("-30.00");
  await expect(details.getByLabel("Split 2 amount")).toHaveValue("-70.00");
  await expect(details.locator(".transaction-summary")).toContainText(
    "$100.00",
  );
  await review("split");
  await details.getByLabel("Description").fill("Retain this draft");
  await viewport(390);
  await expect(page.locator("dialog:modal.transaction-editor")).toBeVisible();
  await expect(details.getByLabel("Description")).toHaveValue(
    "Retain this draft",
  );
  await review("mobile-split");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.keyboard.press("Escape");
  await expect(details).toBeVisible();
  page.once("dialog", (dialog) => dialog.accept());
  await details.getByRole("button", { name: /Back to breakdown/ }).click();
  await expect(breakdown).toBeVisible();
  await review("mobile-breakdown");
  await page.keyboard.press("Escape");
  await expect(breakdown).toHaveCount(0);
  await viewport(390);
  await review("mobile-overview");
  await viewport(1280);
  await page.getByLabel("Group cash flow by").selectOption("Quarterly");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await page.locator(".flow-table button").first().click();
  await expect(breakdown).toBeVisible();
  await supplies.click();
  await breakdown.getByRole("button", { name: "Open ledger" }).click();
  await expect(page.locator(".transactions-table tbody tr")).toHaveCount(2);
  await review("ledger");
  const market = page
    .locator(".transactions-table tr")
    .filter({ hasText: "Studio Market" });
  await market.getByRole("checkbox").check();
  await market
    .getByRole("button", { name: "Studio Market", exact: true })
    .click();
  await expect(details).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(market.getByRole("checkbox")).toBeChecked();
  await expect(
    market.getByRole("button", { name: "Studio Market", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Filters" }).click();
  const accountFilter = page.getByRole("button", { name: "Filter by account" });
  await accountFilter.tap();
  await page.getByRole("option", { name: /Business card/ }).tap();
  await expect(accountFilter).toContainText("Business card");
  await page.getByRole("button", { name: "Back to Overview" }).click();
  await expect(page.getByLabel("Group cash flow by")).toHaveValue("Quarterly");
  await expect(page.locator(".flow-table")).toBeVisible();
  await expect(breakdown.locator(".report-total")).toContainText("$82.00");
  await split.click();
  await details.getByRole("button", { name: "Split 1 category" }).click();
  await page
    .getByRole("combobox", { name: "Search Split 1 category" })
    .fill("soft");
  await page.keyboard.press("Enter");
  await details.getByRole("button", { name: "Save transaction" }).click();
  await expect(breakdown.locator(".report-total")).toContainText("$52.00");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await expect(
    page.getByRole("link", { name: "Reports", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Transactions", exact: true }).click();
  await page.getByRole("button", { name: "Page 2", exact: true }).click();
  await expect(page.locator(".ledger-pages")).toContainText("51–");
  const row = page.locator(".transactions-table tbody tr").first();
  await row.getByRole("checkbox").check();
  const categoryButton = row.getByRole("button", {
    name: /Change category for/,
  });
  const categoryBefore = await categoryButton.getAttribute("aria-label");
  await categoryButton.click();
  await page.getByRole("option", { name: /Office supplies/ }).click();
  await page
    .getByRole("button", { name: /Set Office supplies as default/ })
    .click();
  await expect(page.locator(".correction-notice")).toContainText(
    "Default saved",
  );
  await row.getByRole("button", { name: /^Open .* details/ }).click();
  await expect(details).toBeVisible();
  await details.getByRole("button", { name: "Category", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(
    details.getByRole("button", { name: "Category", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(categoryButton).toHaveAttribute("aria-label", categoryBefore);
  await expect(row.getByRole("checkbox")).toBeChecked();
  await page.getByRole("button", { name: "Page 1", exact: true }).click();
  await expect(page.locator(".ledger-pages")).toContainText("1–50");
  await expect(page.locator(".transactions-table input:checked")).toHaveCount(
    0,
  );
  await row.getByRole("button", { name: /^Mark/ }).click();
  await expect(
    row.getByRole("button", { name: /Mark for review/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Amount", exact: true }).click();
  await expect(page.locator(".transactions-table th.amount")).toHaveAttribute(
    "aria-sort",
    "ascending",
  );
  await page
    .getByRole("searchbox", { name: "Search transactions" })
    .fill("Paper & Ink");
  await expect(page.locator(".transactions-table tbody tr")).toHaveCount(1);
  await page.getByRole("searchbox", { name: "Search transactions" }).fill("");
  await expect(page.locator(".transactions-table tbody tr")).toHaveCount(50);
  await review("register");
  await viewport(390);
  await review("mobile-register");
  await viewport(1440);
  await page
    .getByRole("link", { name: "Categories & rules", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Edit Office supplies", exact: true })
    .click();
  await page.getByRole("button", { name: "Category icon" }).click();
  await page
    .getByRole("combobox", { name: "Search Category icon" })
    .fill("Camera");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Save category" }).click();
  await expect(page.locator('.category-list [data-icon="Camera"]')).toHaveCount(
    1,
  );
  await page.getByRole("link", { name: "Transactions", exact: true }).click();
  await expect(
    page.locator('.transactions-table [data-icon="Camera"]').first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Spreadsheet", exact: true }).click();
  await page.getByRole("button", { name: "Page 2", exact: true }).click();
  await expect(page.locator(".ledger-pages")).toContainText("51–");
  await page.getByRole("button", { name: "List", exact: true }).click();
  const software = page
    .getByRole("button", { name: /Change category for Studio software/ })
    .first();
  await software.click();
  await page.getByRole("option", { name: /Tax payments/ }).click();
  const taxEditor = page.locator("dialog.transaction-editor");
  await taxEditor.getByLabel("Jurisdiction").selectOption("state");
  await taxEditor.getByLabel("Tax year").fill("2020");
  await taxEditor.getByRole("button", { name: "Save tax payment" }).click();
  await expect(taxEditor).not.toBeVisible();
  const marked = page
    .locator(".transactions-table tbody tr")
    .filter({
      has: page.getByRole("button", {
        name: /Change category for .*Tax payments/,
      }),
    })
    .first();
  await marked.getByRole("button", { name: /^Open .* details/ }).click();
  await expect(taxEditor.getByLabel("Jurisdiction")).toHaveValue("state");
  await expect(taxEditor.getByLabel("Tax year")).toHaveValue("2020");
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Tax planner", exact: true }).click();
  const quarters = page.locator(".quarter-heading[aria-label]");
  await expect(quarters).toHaveCount(4);
  const cells = (label) =>
    page
      .locator("#tax-summary tbody tr")
      .filter({
        has: page.getByRole("rowheader", { name: label, exact: true }),
      })
      .locator("td");
  await expect(
    page.getByRole("button", { name: "Cards", exact: true }),
  ).toHaveCount(0);
  await expect(cells("Net profit")).toHaveCount(5);
  await expect(cells("Est. tax due")).toHaveCount(5);
  await expect(cells("Tax payments")).toHaveCount(5);
  await expect(cells("Income")).toHaveCount(0);
  await review("tax-summary");
  await quarters.last().click();
  const taxPanel = page.locator(".tax-details");
  await expect(taxPanel).toContainText("Prior unpaid");
  await expect(taxPanel.getByText("Included transactions")).toBeVisible();

  await review("tax-table-panel");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Total unpaid.*breakdown/ }).click();
  await expect(taxPanel.getByText("Federal calculation")).toBeVisible();
  await taxPanel.locator(".contribution").first().click();
  await page.getByRole("button", { name: "Back to breakdown" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Tax year" }).click();
  await page.getByRole("combobox", { name: "Search Tax year" }).fill("2019");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Calculate through")).toHaveValue("2019-12-31");
  await page.getByLabel("Calculate through").fill("2019-04-01");
  await expect(quarters.last()).toHaveAccessibleName(/Future/);
  await page.getByText("Rates & payment dates", { exact: true }).click();
  await page.getByLabel("State tax structure").selectOption("flat");
  await page.getByLabel("State flat rate (%)").fill("5");
  await page.getByLabel("Q1 state due").fill("2019-04-22");
  await page.getByText("Income & deductions", { exact: true }).click();
  await page.getByLabel("Other taxable income to date").fill("10000");
  await page.getByLabel("Annual federal deduction").fill("0");
  await page.getByLabel("Federal withholding to date").fill("40");
  await page.getByLabel("State withholding to date").fill("20");
  await expect(cells("Est. tax due")).toHaveText([
    "$750",
    "$750",
    "—",
    "—",
    "$1,500",
  ]);
  await expect(cells("Federal")).toHaveText([
    "$500",
    "$500",
    "—",
    "—",
    "$1,000",
  ]);
  await expect(cells("State")).toHaveText(["$250", "$250", "—", "—", "$500"]);
  await page
    .getByRole("button", { name: "Record payment", exact: true })
    .click();
  const payment = page.getByRole("dialog", { name: "Record a tax payment" });
  await payment.getByLabel("Amount paid").fill("45.68");
  await payment.getByLabel("Payment date").fill("2019-04-01");
  await payment
    .getByRole("button", { name: "Record payment", exact: true })
    .click();
  await expect(cells("Tax payments").first()).toHaveText("$45.68");
  await expect(cells("Est. tax due")).toHaveText([
    "$750",
    "$750",
    "—",
    "—",
    "$1,500",
  ]);
  await expect(cells("Federal paid").first()).toHaveText("$45.68");
  await expect(cells("State paid").first()).toHaveText("$0");
  await page.getByRole("button", { name: "More detail" }).click();
  await expect(cells("State due date").first()).toHaveText("Apr 22");
  await quarters.nth(1).click();
  await expect(
    taxPanel
      .locator(".tax-line")
      .filter({ hasText: "Quarterly estimate" })
      .locator("b"),
  ).toHaveText(["$750", "$500", "$250"]);
  await page.keyboard.press("Escape");
  await expect(cells("Federal unpaid")).toHaveText([
    "$434",
    "$914",
    "—",
    "—",
    "$914",
  ]);
  await expect(cells("State unpaid")).toHaveText([
    "$240",
    "$480",
    "—",
    "—",
    "$480",
  ]);
  await expect(cells("Unpaid to date")).toHaveText([
    "$674",
    "$1,394",
    "—",
    "—",
    "$1,394",
  ]);
  await expect(page.locator(".tax-unpaid b")).toHaveText(["$914", "$480"]);
  await expect(page.locator(".tax-highlight strong")).toHaveText("$1,394");
  await page.getByRole("button", { name: "Less detail" }).click();
  await page
    .locator(".page-heading")
    .getByRole("button", { name: "Save plan" })
    .click();
  await expect(page.locator(".tax-saved")).toHaveText("Saved plan");
  await page
    .locator(".tax-disclosure summary")
    .filter({ hasText: "Payment history" })
    .click();
  const history = page.locator(".tax-payment");
  const edit = page.getByRole("dialog", { name: "Edit tax payment" });
  await expect(history).toHaveCount(1);
  await expect(history).toContainText("$45.68");
  await history.getByRole("button", { name: "Edit payment" }).click();
  await edit.getByLabel("Amount paid").fill("125.00");
  await edit.getByLabel("Jurisdiction").selectOption("state");
  await edit.getByLabel("Notes").fill("State installment");
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(history).toHaveCount(1);
  await expect(history).toContainText("State installment");
  await expect(page.locator(".tax-unpaid b")).toHaveText(["$960", "$355"]);
  await expect(cells("State paid").first()).toHaveText("$125");
  await expect(cells("Federal paid").first()).toHaveText("$0");
  const frequency = page.getByRole("group", { name: "State payments" });
  await frequency.getByRole("button", { name: "Once a year" }).click();
  await expect(page.getByLabel("Q1 state due")).toHaveCount(0);
  await expect(page.getByLabel("Annual state due date")).toHaveValue("");
  await page.getByLabel("Annual state due date").fill("2020-04-21");
  await expect(page.locator(".tax-dates")).toContainText("Apr 21, 2020");
  await expect(cells("Est. tax due")).toHaveText([
    "$500",
    "$500",
    "—",
    "—",
    "$1,500",
  ]);
  await expect(cells("State (annual)")).toHaveText([
    "—",
    "—",
    "—",
    "—",
    "$500",
  ]);
  await expect(cells("State paid")).toHaveText([
    "$0",
    "$125",
    "—",
    "—",
    "$125",
  ]);
  await expect(page.locator(".tax-unpaid b")).toHaveText(["$960", "$355"]);
  await page.getByRole("button", { name: "More detail" }).click();
  await expect(cells("State due date")).toHaveText([
    "—",
    "—",
    "—",
    "—",
    "Apr 21, 2020",
  ]);
  await expect(cells("Unpaid to date")).toHaveText([
    "$480",
    "$960",
    "—",
    "—",
    "$1,315",
  ]);
  await page.getByRole("button", { name: "Less detail" }).click();
  await frequency.getByRole("button", { name: "Quarterly" }).click();
  await expect(page.getByLabel("Q1 state due")).toHaveValue("2019-04-22");
  await expect(cells("State paid").first()).toHaveText("$125");
  await frequency.getByRole("button", { name: "Once a year" }).click();
  await expect(page.getByLabel("Annual state due date")).toHaveValue(
    "2020-04-21",
  );
  await page.getByRole("button", { name: "Save plan" }).click();
  await expect(page.locator(".tax-saved")).toHaveText("Saved plan");
  await history.getByRole("button", { name: "Link transaction" }).click();
  await edit.getByLabel("Find a transaction").fill("Studio software");
  await edit
    .getByRole("button", { name: /Studio software/ })
    .first()
    .click();
  await expect(edit.getByLabel("Amount paid")).toBeDisabled();
  await expect(edit.getByLabel("Payment date")).toHaveValue("2019-04-01");
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(history).toHaveCount(1);
  await history.getByRole("button", { name: "Linked transaction" }).click();
  await expect(edit).toContainText("Studio software");
  await edit.getByRole("button", { name: "Unlink" }).click();
  await edit.getByRole("button", { name: "Save changes" }).click();
  await expect(history).toContainText("Link transaction");
  await history.getByRole("button", { name: "Edit payment" }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Delete payment" }).click();
  await expect(cells("Tax payments").first()).toHaveText("$0");
  await expect(page.locator(".tax-unpaid b")).toHaveText(["$960", "$480"]);
  await viewport(390);
  await review("mobile-tax-table");
  await viewport(1440);
  await page.getByRole("button", { name: "Use dark theme" }).click();
  for (const [view, name] of [
    ["Overview", "overview"],
    ["Transactions", "transactions"],
    ["Accounts", "accounts"],
    ["Categories & rules", "categories"],
    ["Tags", "tags"],
    ["Tax planner", "taxes"],
  ]) {
    await page.getByRole("link", { name: view, exact: true }).click();
    await expect(page.locator("h1").first()).toBeVisible();
    await review("dark-" + name);
    await viewport(390);
    if (name === "transactions") {
      await expect(
        page.locator(".transactions-table tbody tr .money").first(),
      ).toBeInViewport();
      await expect
        .poll(() =>
          page
            .locator(".transactions-table")
            .evaluate((t) => t.scrollWidth <= t.clientWidth + 1),
        )
        .toBe(true);
    }
    await review("phone-" + name);
    await viewport(1440);
  }
  await page.getByRole("link", { name: /account settings/ }).click();
  await expect(
    page.getByRole("heading", { name: "Settings", exact: true }),
  ).toBeVisible();
  await review("settings");
  await viewport(390);
  await review("phone-settings");
  expect(errors).toEqual([]);
  console.log("Finance preview passed at 390, 768, 1280 and 1440px.");
} finally {
  await browser?.close();
  await server?.close();
  await rm(root, { recursive: true, force: true });
}
