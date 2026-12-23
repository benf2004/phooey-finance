import { strict as assert } from "node:assert";

// Uses the isolated sample ledger. This path should never send a bank or member request.
export async function testBudgetPurchases(page, base) {
  const requests = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.includes("/api/")) requests.push(r.method());
  });
  const dialog = page.getByRole("dialog");
  const button = (name, scope = page) =>
    scope.getByRole("button", { name, exact: true });
  const field = (name) => dialog.getByLabel(name, { exact: true });
  const combobox = (name) =>
    dialog.getByRole("combobox", { name, exact: true });
  async function pick(name, query, option) {
    await combobox(name).fill(query);
    await page.getByRole("option", { name: option, exact: true }).click();
  }
  async function submit(name) {
    await button(name, dialog).click();
    await dialog.waitFor({ state: "hidden" });
  }
  async function visit(name) {
    if (await button("Menu").isVisible()) await button("Menu").click();
    await button(name).click();
    await page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      name + " overflows",
    );
  }
  await page.goto(base + "/#demo/budget");
  const metrics = page.locator(".home-hero");
  const totals = page.locator(".pp-stats");
  await metrics.getByText("$841.11").waitFor();
  const add = button("Add transaction");
  await add.focus();
  await page.keyboard.press("Enter");
  await dialog.waitFor();
  assert.ok(
    await field("Amount (USD)").evaluate(
      (node) => document.activeElement === node,
    ),
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(await add.evaluate((node) => document.activeElement === node));
  // New items live with the transaction draft until the user saves it.
  await add.click();
  await field("Amount (USD)").fill("9.32");
  await combobox("Payee").fill("Bicycle Works");
  await dialog
    .getByRole("option", { name: "Create payee “Bicycle Works”" })
    .click();
  await button("Use payee", dialog).click();
  await combobox("Category").fill("Bike repairs");
  await dialog
    .getByRole("option", { name: "Create category “Bike repairs”" })
    .click();
  await pick("Parent category", "tran", "Transport");
  await button("Use category", dialog).click();
  assert.equal(
    await combobox("Category").inputValue(),
    "Transport › Bike repairs",
  );
  assert.equal(await combobox("Payee").inputValue(), "Bicycle Works");
  assert.equal(await field("Amount (USD)").inputValue(), "9.32");
  await button("Cancel", dialog).click();
  await dialog.waitFor({ state: "hidden" });
  await visit("Budget");
  await button("Add budget").click();
  await field("Budget name").fill("Bicycle");
  await field("Limit (USD)").fill("45");
  const category = dialog.getByRole("searchbox", { name: "Categories" });
  await category.fill("Bike repairs");
  await button("Create category Bike repairs").waitFor();
  await category.fill("Bicycle");
  await button("Create category Bicycle").click();
  await field("Roll over unused limit").check();
  await button("Add budget", dialog).click();
  await button("Close details").click();
  await totals.getByText("$886.11").waitFor();
  await button("Edit limit for Bicycle").click();
  await dialog.getByLabel("Apply to").selectOption("once");
  await field("Limit (USD)").fill("60");
  await submit("Save limit");
  await totals.getByText("$901.11").waitFor();
  await button("Next period").click();
  const bike = page.getByRole("row").filter({ hasText: "Bicycle" });
  await bike.getByText("$105.00").waitFor();
  await button("Today").click();
  await add.click();
  await field("Amount (USD)").fill("25");
  await combobox("Payee").fill("City Bikes");
  await page.keyboard.press("Tab");
  await pick("Category", "bicy", "Bicycle");
  await button("Split transaction").click();
  await field("Amount 1").fill("10");
  await pick("Category 2", "trans", "Transport");
  await field("Amount 2").fill("12");
  assert.ok(await button("Add transaction", dialog).isDisabled());
  await dialog.getByText("$3.00 left to assign").waitFor();
  await field("Amount 2").fill("");
  await button("Use remaining", dialog).click();
  assert.equal(await field("Amount 2").inputValue(), "15.00");
  await submit("Add transaction");
  await totals.getByText("$876.11").waitFor();
  await button("View Bicycle spending, $10.00").click();
  await button("City Bikes").click();
  await field("Amount 1").fill("15");
  await field("Amount 2").fill("10");
  await submit("Save transaction");
  await visit("Budget");
  await button("Next period").click();
  await bike.getByText("$90.00").waitFor();
  await button("Today").click();
  await visit("Accounts");
  await button("Add account").click();
  await field("Account name").fill("Wallet");
  await field("Opening balance").fill("40");
  await submit("Add account");
  await visit("Transactions");
  await button("Add transaction").click();
  await button("Transfer", dialog).click();
  await field("Amount (USD)").fill("50");
  await pick("To account", "wall", "Wallet");
  await submit("Add transaction");
  await visit("Accounts");
  await page
    .getByRole("row")
    .filter({ hasText: "Wallet" })
    .getByText("$90.00")
    .waitFor();
  await visit("Scheduled");
  await button("Add scheduled item").click();
  await combobox("Name").fill("Bike service");
  await page.keyboard.press("Tab");
  await field("Amount (USD)").fill("15");
  await pick("Category", "bicy", "Bicycle");
  await dialog
    .getByRole("combobox", { name: "How to budget", exact: true })
    .selectOption("due");
  await submit("Add item");
  await page
    .getByRole("row")
    .filter({ hasText: "Bike service" })
    .getByRole("button", { name: "Record", exact: true })
    .click();
  await submit("Add transaction");
  await page
    .getByRole("row")
    .filter({ hasText: "Bike service" })
    .getByText("Posted", { exact: true })
    .filter({ visible: true })
    .waitFor();
  await visit("Dashboard");
  await metrics.getByText("$861.11").waitFor();
  await page.reload();
  await metrics.getByText("$841.11").waitFor();
  assert.deepEqual(requests, []);
  await page.close();
  console.log(
    "Sample · keyboard, rollover, exceptions, splits, drill-down, accounts, transfers, scheduling, offline edits and reset passed.",
  );
}
