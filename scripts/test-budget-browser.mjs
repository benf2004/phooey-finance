// Run only against the disposable fixture created by budget/scripts/integration.mjs.
import { testBudgetPurchases } from "./test-budget-purchases.mjs";
import { chromium, webkit } from "@playwright/test";
import { strict as assert } from "node:assert";
import { readFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";

export async function testBudgetBrowser(base, admin) {
  assert.equal(new URL(base).hostname, "127.0.0.1");
  const browser = process.env.BUDGET_WEBKIT
    ? await webkit.launch()
    : await chromium.launch({ channel: "chrome" });
  const errors = [];
  const out = resolve(
    import.meta.dirname,
    "../test-results/budget" + (base.endsWith("/budget") ? "-suite" : ""),
  );
  await mkdir(out, { recursive: true });
  async function open(width, height) {
    const page = await browser.newPage({
      viewport: { width, height },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(6500);
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("response", (r) => {
      if (r.status() >= 500)
        errors.push(new URL(r.url()).pathname + " " + r.status());
    });
    return page;
  }
  const button = (page, name) =>
    page.getByRole("button", { name, exact: true });
  const heading = (page, name) =>
    page.getByRole("heading", { name, exact: true });
  async function check(page, name) {
    await page.evaluate(() => document.fonts.ready);
    const width = await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    );
    assert.ok(width <= 1, name + " overflowed by " + width + "px");
    await page.screenshot({
      path: resolve(out, name + ".png"),
      fullPage: true,
    });
  }
  try {
    const owner = await open(1440, 900);
    await owner.goto(base + "/#sign-in");
    await heading(owner, "Sign in to Budget").waitFor();
    await check(owner, "sign-in");
    await owner.getByLabel("Access key", { exact: true }).fill(admin);
    await owner.keyboard.press("Enter");
    await heading(owner, "Dashboard").waitFor();
    if (base.endsWith("/budget")) {
      const invoice = owner.getByRole("link", {
        name: "Invoicer",
        exact: true,
      });
      assert.equal(await invoice.getAttribute("href"), "/invoicer/");
      assert.equal(
        await owner
          .getByRole("link", { name: "Finance", exact: true })
          .getAttribute("href"),
        "/",
      );
      await invoice.click();
      await heading(owner, "Sign in to Invoicer").waitFor();
      await owner.goBack();
      await heading(owner, "Dashboard").waitFor();
    }
    await button(owner, "Settings").click();
    await owner
      .getByRole("group", { name: "Settings sections" })
      .getByRole("button", { name: "Budget", exact: true })
      .click();
    await button(owner, "Change schedule").click();
    await owner.getByLabel("Frequency").selectOption("week");
    assert.equal(await owner.locator(".preview-periods > div").count(), 3);
    await owner.keyboard.press("Escape");
    await owner.getByRole("dialog").waitFor({ state: "hidden" });
    await button(owner, "Edit settings").click();
    await owner.getByLabel("Household name").fill("Test household");
    await button(owner, "Save settings").click();
    await owner
      .getByText("Household settings saved.", { exact: false })
      .first()
      .waitFor();
    await check(owner, "settings");
    await button(owner, "Household & sharing").click();
    await button(owner, "Invite member").click();
    await button(owner, "Create invitation").click();
    const invitation = await owner.getByLabel("Invitation link").inputValue();
    assert.ok(invitation.startsWith(base + "/#invite="));
    await owner.keyboard.press("Escape");
    const phone = await open(390, 844);
    await phone.goto(invitation);
    await phone.getByLabel("Your name").fill("Jo");
    await button(phone, "Join household").click();
    await button(phone, "I’ve saved my key").click();
    await heading(phone, "Dashboard").waitFor();
    await phone
      .getByText("You have read-only access to this household.")
      .waitFor();
    assert.equal(await button(phone, "Add transaction").count(), 0);
    await check(phone, "viewer");
    await owner.reload();
    await button(owner, "Household & sharing").click();
    const role = owner.getByLabel("Role for Jo");
    await role.waitFor();
    await check(owner, "household");
    await role.selectOption("editor");
    await button(owner, "Change role").click();
    await owner.getByText("Role updated.", { exact: false }).first().waitFor();
    await phone.reload();
    await button(phone, "Add transaction").waitFor();
    await phone.goto(base + "/#settings");
    await phone
      .getByRole("group", { name: "Settings sections" })
      .getByRole("button", { name: "Budget", exact: true })
      .click();
    await button(phone, "Change schedule").click();
    await check(phone, "phone-schedule");
    await phone.keyboard.press("Escape");
    await phone.goto(base + "/#household");
    await heading(phone, "Your access").waitFor();
    assert.equal(await button(phone, "Export JSON").count(), 0);
    await button(owner, "Danger zone").click();
    const download = owner.waitForEvent("download");
    await button(owner, "Export JSON").click();
    const backup = JSON.parse(
      await readFile(await (await download).path(), "utf8"),
    );
    assert.equal(backup.settings.name, "Test household");
    assert.equal(backup.transactions.length, 76);
    assert.ok(!JSON.stringify(backup).includes(admin));
    await button(owner, "Household & sharing").click();
    await button(owner, "Remove").click();
    await button(owner, "Remove member").click();
    await owner
      .getByText("Member removed.", { exact: false })
      .first()
      .waitFor();
    await phone.reload();
    await heading(phone, "Sign in to Budget").waitFor();
    for (const [width, height] of [
      [390, 844],
      [768, 1024],
      [1280, 720],
      [1440, 900],
    ]) {
      const page = await open(width, height);
      await page.goto(base + "/#demo/budget");
      await heading(page, "Dashboard").waitFor();
      await check(page, "demo-" + width);
      await page.goto(base + "/#demo/reports");
      await heading(page, "Money flow").waitFor();
      await check(page, "reports-" + width);
      const dates = page.getByRole("combobox", { name: "Date range" });
      assert.equal(await dates.inputValue(), "month");
      assert.equal(await button(page, "Previous period").count(), 0);
      await button(page, "Filters").click();
      assert.equal(await page.locator('input[type="date"]').count(), 0);
      await page
        .getByRole("combobox", { name: "Type", exact: true })
        .selectOption("expense");
      await dates.selectOption("quarter");
      await button(page, "Clear filters").click();
      assert.equal(await dates.inputValue(), "quarter");
      await button(page, "Filters").click();
      await dates.selectOption("custom");
      await page.getByLabel("From", { exact: true }).fill("2028-02-29");
      await page.getByLabel("Through", { exact: true }).fill("2028-02-28");
      assert.ok(await button(page, "Apply").isDisabled());
      await button(page, "Cancel").click();
      assert.equal(await dates.inputValue(), "quarter");
      await dates.selectOption("month");
      await button(page, "Donut chart").click();
      await page
        .getByRole("img", { name: "Positive spending by category" })
        .waitFor();
      const donut = page.locator(".donut-chart");
      await donut.getByText("Net spending", { exact: true }).waitFor();
      await check(page, "donut-" + width);
      await page.locator(".rp-spending tbody .rp-link").first().focus();
      await donut.getByText("Housing", { exact: true }).waitFor();
      await page.getByLabel("Group spending by").selectOption("payee");
      await page
        .getByRole("img", { name: "Positive spending by payee" })
        .waitFor();
      await button(page, "Pivot").click();
      await button(page, "Save view").waitFor();
      await check(page, "pivot-" + width);
      for (const name of [
        "transactions",
        "payees",
        "accounts",
        "wealth",
        "settings",
      ]) {
        await page.goto(base + "/#demo/" + name);
        await page.locator("main h1").waitFor();
        if (name === "transactions") {
          const ledger = page.getByRole("table", {
            name: "Transactions",
            exact: true,
          });
          await ledger.waitFor();
          if (width >= 1280) {
            assert.deepEqual(
              await ledger.locator("thead button").allTextContents(),
              [
                "Date",
                "Category",
                "Amount",
                "Base amount",
                "Account",
                "Payee",
                "Note",
                "Tags",
              ],
            );
            assert.ok(
              (await ledger.locator("tbody tr").first().boundingBox()).height <=
                37,
            );
            await button(page, "Collapse sidebar").click();
            await page.reload();
            await button(page, "Expand sidebar").click();
          }
          await button(page, "Add transaction").click();
          const dialog = page.getByRole("dialog");
          const extra = await dialog
            .locator(".dialog-body")
            .evaluate((el) => el.scrollHeight - el.clientHeight);
          assert.ok(
            extra <= 1,
            "Default entry form requires " +
              extra +
              "px of scrolling at " +
              width,
          );
          await dialog.getByLabel("Tags", { exact: true }).fill("Test");
          await dialog.getByLabel("Tags", { exact: true }).press("Enter");
          await button(dialog, "Remove tag Test").click();
          await dialog.getByText("More details", { exact: true }).click();
          await dialog.getByLabel("Location", { exact: true }).fill("Test");
          await button(dialog, "Close dialog").click();
          await check(page, "register-" + width);
          await button(page, "Spreadsheet").click();
        }
        if (name === "settings")
          await button(page, "Household & sharing").click();
        await check(page, name + "-" + width);
      }
      await button(page, "Data").click();
      await heading(page, "JSON backup").waitFor();
      await check(page, "data-" + width);
      await page.close();
    }
    await testBudgetPurchases(await open(390, 844), base);
    assert.deepEqual(errors, []);
    console.log(
      "Browser · settings, sharing, role changes, downloads, removal and responsive demo passed at four widths.",
    );
  } finally {
    await browser.close();
  }
}
