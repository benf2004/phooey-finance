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
  await button("New limit").click();
  const category = dialog.getByRole("searchbox", { name: "Categories" });
  await category.fill("Bike repairs");
  await button("Create category Bike repairs").waitFor();
  await category.fill("Bicycle");
  await button("Create category Bicycle").click();
  await field("Bicycle limit").fill("45");
  await field("Roll over unused limit").check();
  await button("Save limit", dialog).click();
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

  // Gifts starts outside the budget, with $54 already spent this period.
  await visit("Organize");
  for (const name of ["Birthday", "Gift wrap"]) {
    await button("Add subcategory under Gifts").click();
    await page.getByLabel("Subcategory name").fill(name);
    await button("Save category").click();
    await button("Rename Gifts › " + name).waitFor();
  }
  await visit("Budget");
  const choose = (name) =>
    dialog.getByRole("checkbox", { name, exact: true }).check();
  const edit = async (name) => {
    await button("Open " + name + " details").click();
    await button("Edit limit").click();
  };
  const saveLimits = async () => {
    await button("Save limits", dialog).click();
    await button("Close details").click();
  };
  // Choosing all children should preserve the parent and stay local until save.
  await button("New limit").click();
  await choose("Gifts");
  await field("Gifts limit").fill("100");
  await button("Select all subcategories of Gifts", dialog).click();
  assert.equal(await field("Gifts limit").inputValue(), "100");
  await field("Birthday limit").fill("30");
  await field("Gift wrap limit").fill("10");
  await button("Cancel", dialog).click();
  await totals.getByText("$861.11").waitFor();

  await button("New limit").click();
  await choose("Gifts › Birthday");
  await field("Birthday limit").fill("30");
  await category.fill("Garden");
  await button("Create category Garden").click();
  await field("Garden limit").fill("120");
  await saveLimits();
  await totals.getByText("$1,011.11").waitFor();

  // Picking a parent preserves the typed amount and pulls in the saved child.
  await button("New limit").click();
  await choose("Gifts › Gift wrap");
  await field("Gift wrap limit").fill("10");
  await choose("Gifts");
  await field("Gifts limit").fill("100");
  assert.equal(await field("Birthday limit").inputValue(), "30.00");
  assert.equal(Number(await field("Gift wrap limit").inputValue()), 10);
  await field("Birthday limit").fill("80");
  assert.ok(
    await dialog
      .locator(".dialog-body")
      .evaluate((body) => body.scrollWidth <= body.clientWidth + 1),
    "The category limit form overflows",
  );
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 1280, height: 800 });
  assert.equal((await dialog.boundingBox()).width, 880);
  await page.setViewportSize(viewport);
  await saveLimits();
  // $861.11 + $120 + $100 - $54. The child amounts are inside the $100.
  await totals.getByText("$1,027.11").waitFor();
  const birthday = page.getByRole("row", { name: "Birthday within Gifts" });
  await button("Birthday balance details, $46.00 left", birthday).waitFor();
  await edit("Gifts");
  for (const [name, amount] of [
    ["Gifts", "100.00"],
    ["Birthday", "80.00"],
    ["Gift wrap", "10.00"],
  ]) {
    assert.equal(await field(name + " limit").inputValue(), amount);
  }
  await button("Cancel", dialog).click();
  await button("Close details").click();

  // Selecting or clearing a balance deadline used to expose a raw schema error.
  await button("New limit").click();
  await category.fill("Concerts");
  await button("Create category Concerts").click();
  await field("Concerts limit").fill("90");
  const more = dialog.getByText("More options", { exact: true });
  await more.click();
  await combobox("Limit rule").selectOption("balance");
  const deadline = field("Deadline");
  const start = await deadline.getAttribute("min");
  assert.match(start, /^\d{4}-\d{2}-\d{2}$/);
  const date = new Date(start);
  date.setUTCDate(date.getUTCDate() - 1);
  for (const value of ["", date.toISOString().slice(0, 10), start, ""]) {
    await deadline.fill(value);
    const text = await dialog.innerText();
    assert.doesNotMatch(text, /invalid_format|Invalid ISO date/);
    if (!value) assert.match(text, /Choose a deadline\./);
    else if (value < start) assert.match(text, /Choose a deadline on or after/);
    assert.equal(
      await button("Save limit", dialog).isEnabled(),
      value === start,
    );
  }
  await deadline.fill(start);
  await button("Save limit", dialog).click();
  await button("Close details").click();
  await edit("Concerts");
  if (!(await deadline.isVisible())) await more.click();
  assert.equal(await combobox("Limit rule").inputValue(), "balance");
  assert.equal(await deadline.inputValue(), start);
  assert.equal(await field("Pause until").inputValue(), "");
  await button("Cancel", dialog).click();
  await button("Close details").click();
  await visit("Dashboard");
  await page.reload();
  await metrics.getByText("$841.11").waitFor();
  assert.deepEqual(requests, []);
  await page.close();
  console.log(
    "Sample · keyboard, multiple limits, subcategories, deadlines, rollover, exceptions, splits, drill-down, accounts, transfers, scheduling, offline edits and reset passed.",
  );
}
