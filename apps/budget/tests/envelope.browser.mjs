// Run from budget with a local Vite server and disposable Chrome profiles.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "@playwright/test";
import { createServer } from "vite";
const server = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  server: { host: "127.0.0.1", port: 5482, strictPort: true, hmr: false },
});
let browser;
try {
  await server.listen();
  browser = process.env.BUDGET_WEBKIT
    ? await webkit.launch()
    : await chromium.launch({ channel: "chrome" });
  const { initial } = await server.ssrLoadModule("/src/initial.ts");
  const { dateInZone, addDays } = await server.ssrLoadModule(
    "/src/engine-calendar.ts",
  );
  const { runFunding } = await server.ssrLoadModule("/src/envelopes.ts");
  const day = dateInZone("UTC");
  const fixture = initial(day);
  fixture.accounts = [
    {
      id: "checking",
      name: "Cash",
      balance: 10000,
      kind: "cash",
      date: addDays(day, -1),
      currency: "USD",
    },
  ];
  fixture.funding = [{ id: "household", accounts: ["checking"], days: 30 }];
  fixture.goals = [
    { id: "old", name: "Bike", target: 40000, balance: 18000, contribution: 0 },
  ];
  for (const [id, name, contribution, days] of [
    ["holiday", "Holiday", 12000, 90],
    ["repair", "Repairs", 8000, 30],
  ]) {
    fixture.categories.push({ id: id + "-cat", name });
    (fixture.envelopes ??= []).push({
      id,
      name,
      from: day,
      categories: [id + "-cat"],
      target: 50000,
      due: addDays(day, days),
      schedule: { unit: "month", interval: 1, anchor: day },
      contribution,
    });
  }
  assert(runFunding(fixture, day));
  assert.equal(fixture.reviews.length, 1);
  assert.equal(fixture.allocations?.length ?? 0, 0);

  for (const width of [1440, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: width > 800 ? 820 : 850 },
    });
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(e.message));
    const button = (name, within = page) =>
      within.getByRole("button", { name, exact: true });
    const form = page
      .locator("dialog[open]")
      .filter({ has: page.locator("form") })
      .last();
    const check = async (stage) => {
      assert.deepEqual(errors, []);
      const overflow = await page.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll("dialog[open]"),
        ].map((el) => el.scrollWidth - el.clientWidth),
      );
      assert(
        overflow.every((n) => n < 2),
        stage + " overflow " + overflow,
      );
    };
    try {
      await page.goto("http://127.0.0.1:5482/#demo/plan");
      await page
        .getByRole("button", { name: /Summer trip/ })
        .first()
        .waitFor();
      const help = page.getByRole("link", {
        name: /How savings envelopes work/,
      });
      const tip = help.getByRole("tooltip");
      assert.equal(
        await help.getAttribute("href"),
        "https://docs.phooey.foo/budget/savings-envelopes/",
      );
      await help.hover();
      await tip.waitFor();
      await check("envelope help");
      await page.mouse.move(0, 0);
      await tip.waitFor({ state: "hidden" });
      await help.focus();
      await tip.waitFor();
      await help.press("Escape");
      await tip.waitFor({ state: "hidden" });
      await button("Change funding accounts").click();
      await form.getByRole("checkbox", { name: /Everyday checking/ }).check();
      await form.getByLabel("Payment protection days").fill("14");
      await check("funding");
      await button("Save funding accounts", form).click();
      await form.waitFor({ state: "hidden" });
      await button("Add envelope").click();
      await form.getByLabel("Name", { exact: true }).fill("Cabin weekend");
      await form.getByLabel("Goal (USD)").fill("500");
      await form.getByLabel("Set aside now").fill("120");
      await form
        .getByPlaceholder("Search or create a category")
        .fill("Cabin bookings");
      await button("Create category Cabin bookings", form).click();
      await button("Automatic", form).click();
      await form.getByLabel("Contribution", { exact: true }).fill("35");
      await check("automatic");
      await button("Create envelope", form).click();
      const panel = page.getByRole("dialog", {
        name: "Cabin weekend",
        exact: true,
      });
      await panel.getByText("$120.00", { exact: true }).first().waitFor();
      await check("created");
      await button("Fund envelope", panel).click();
      await form.getByLabel("Amount (USD)").fill("600");
      assert(await button("Set aside", form).isDisabled());
      await form.getByLabel("Amount (USD)").fill("30");
      await button("Set aside", form).click();
      await panel.getByText("$150.00", { exact: true }).first().waitFor();
      await button("Adjust $30.00 contribution", panel).click();
      await form.getByLabel("Amount (USD)").fill("10");
      await button("Release funds", form).click();
      await panel.getByText("$140.00", { exact: true }).first().waitFor();
      await check("adjustment");
      await button("Close details", panel).click();
      await button("Period & accounts").click();
      await button("Envelope funding", form).click();
      assert.equal(
        await form.getByLabel("Payment protection days").inputValue(),
        "14",
      );
      assert(
        await form
          .getByRole("checkbox", { name: /Everyday checking/ })
          .isChecked(),
      );
      await button("Cancel", form).click();
      await check("settings");
      // Only replace the local Vite demo factory. The actual scheduler above
      // produced these two requests and the normal editor saves the decision.
      await page.route(/\/src\/demo\.ts(\?.*)?$/, (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body:
            "export function demo(){return " + JSON.stringify(fixture) + "}",
        }),
      );
      await page.reload();
      await button("Review funding").click();
      assert.equal(await form.getByLabel("Fund Repairs").inputValue(), "80.00");
      assert.equal(await form.getByLabel("Fund Holiday").inputValue(), "20.00");
      await form.getByLabel("Fund Holiday").fill("120");
      assert(await button("Confirm funding", form).isDisabled());
      await button("Skip Holiday", form).click();
      await check("shortfall");
      await button("Confirm funding", form).click();
      await page.getByRole("button", { name: /Repairs.*80.00/ }).waitFor();
      assert.equal(await button("Review funding").count(), 0);
      await button("Review goal").click();
      assert.equal(await form.getByLabel("Set aside now").inputValue(), "");
      await form.getByLabel("Set aside now").fill("25");
      await form
        .getByPlaceholder("Search or create a category")
        .fill("Cycling");
      await button("Create category Cycling", form).click();
      await button("Convert to envelope", form).click();
      await form
        .getByRole("alert")
        .getByText(/opening amount up to/i)
        .or(form.getByText(/opening amount up to/i))
        .first()
        .waitFor();
      await form.getByLabel("Set aside now").fill("20");
      await button("Convert to envelope", form).click();
      await page
        .getByRole("dialog", { name: "Bike", exact: true })
        .getByText(/prior progress.*180.00/)
        .waitFor();
      await check("legacy goal");
      console.log(
        "Envelope funding, adjustments, shortfall and conversion passed at",
        width,
      );
    } catch (e) {
      console.error(
        "Errors",
        errors,
        "Current view",
        (await page.locator("body").innerText()).slice(-850),
      );
      throw e;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
