// Run after npm run build. Every request stays inside an isolated browser and Worker.
import { chromium, expect } from "@playwright/test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { hash } from "bcryptjs";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";

const origin = "http://127.0.0.1";
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    scriptPath: "dist/phooey_finance/index.js",
    compatibilityDate: "2026-11-12",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: { DB: "transfer-ui" },
    r2Buckets: ["FILES"],
    queueProducers: { JOBS: "jobs" },
    outboundService: () =>
      new Response("External requests are disabled", { status: 403 }),
    bindings: {
      ADMIN_USERNAME: "test-admin",
      ADMIN_PASSWORD_HASH: await hash("test-only original password", 4),
      ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    },
  }),
);
let browser;
try {
  const db = await mf.getD1Database("DB");
  for (const file of (await readdir("apps/finance/migrations")).sort())
    await db.exec(
      (await readFile("apps/finance/migrations/" + file, "utf8")).replaceAll(
        "\n",
        " ",
      ),
    );
  await db.exec(
    `
    INSERT INTO accounts(id,name,kind,balance) VALUES('bank','Checking','checking',123456),('card','Visa','credit',-31400),('other','Amex','credit',-7700);
    INSERT INTO categories(id,name,type) VALUES('office','Office','expense'),('sales','Sales','income'),('repayment','Card repayment','transfer');
    INSERT INTO transactions(id,account_id,posted,amount,description,type,category_id,reviewed) VALUES
    ('withdrawal','bank','2026-12-20',-50000,'Card payment','expense','office',1),
    ('visa','card','2026-12-22',50000,'Visa payment','income',NULL,1),
    ('amex','other','2026-12-22',50000,'Amex payment','income',NULL,0),
    ('late','card','2026-12-29',50000,'Late credit','income',NULL,0),
    ('wire-out','bank','2026-11-01',-12840,'Reserve withdrawal','expense','office',1),
    ('wire-in','card','2026-11-27',12840,'Wire settlement','income','sales',1),
    ('auto-out','bank','2026-10-01',-32742,'Automatic payment','expense','office',1),
    ('auto-in','card','2026-10-04',32742,'Card account deposit','income','sales',1),
    ('unmatched','bank','2026-09-09',-1987,'Unmatched debit','expense','office',0);
  `.replaceAll("\n", " "),
  );
  browser = await chromium.launch(
    existsSync(chromium.executablePath())
      ? {}
      : {
          executablePath:
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        },
  );
  const page = await browser.newPage({
    viewport: { width: 1200, height: 900 },
  });
  const errors = [];
  const creates = [];
  async function capture(stage) {
    if (process.env.PHOOEY_TRANSFER_SHOTS !== "1") return;
    await mkdir(".private", { recursive: true });
    await page.screenshot({
      animations: "disabled",
      path: `.private/finance-transfer-${page.viewportSize().width}-${stage}.png`,
    });
  }
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (request.method() === "POST" && url.pathname === "/api/transactions")
      creates.push(request.postDataJSON());
    if (url.pathname.startsWith("/api/")) {
      const response = await mf.dispatchFetch(url.href, {
        method: request.method(),
        headers: await request.allHeaders(),
        body: request.postData() ?? undefined,
      });
      const body = await response.text();
      if (
        !response.ok &&
        !(url.pathname === "/api/session" && response.status === 401)
      )
        errors.push([request.method(), url.pathname, response.status, body]);
      const cookie = response.headers.get("Set-Cookie");
      return route.fulfill({
        status: response.status,
        contentType: "application/json",
        ...(cookie ? { headers: { "Set-Cookie": cookie } } : {}),
        body,
      });
    }
    const file =
      url.pathname === "/transactions" ? "/index.html" : url.pathname;
    return route.fulfill({ path: "dist/client" + file });
  });
  const button = (scope, name) =>
    scope.getByRole("button", { name, exact: true });
  const editor = page.getByRole("dialog", { name: "Transaction details" });
  const register = page.getByRole("table", { name: "Transactions" });
  const results = page.getByRole("region", { name: "Transfer results" });
  const details = editor.getByRole("region", { name: "Transfer" });
  const search = details.getByRole("searchbox", {
    name: "Search for the other transaction",
  });
  const row = (scope, match) =>
    scope.getByRole("listitem").filter({ hasText: match });
  const pairSearch = page.getByRole("searchbox", {
    name: "Search transfer pairs",
    exact: true,
  });
  const wire = row(results, "Reserve withdrawal");
  const read = (path) =>
    page.evaluate(async (path) => {
      const response = await fetch("/api/" + path);
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    }, path);
  async function mutate(action, method, path, expected = 200) {
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === method &&
          new URL(r.url()).pathname === "/api/transfers" + path,
      ),
      action.click(),
    ]);
    expect(response.status(), await response.text()).toBe(expected);
    if (expected !== 200)
      expect(errors.pop()).toEqual([
        method,
        "/api/transfers" + path,
        expected,
        await response.text(),
      ]);
    return response.json();
  }
  async function confirmCandidate(description) {
    await button(row(details, description), "Select").click();
    await expect(details).toContainText(description);
    await expect(button(editor, "Save transaction")).toHaveCount(0);
    const linked = await mutate(button(details, "Confirm link"), "POST", "");
    expect(linked.transfer_id).toEqual(expect.any(String));
    await expect(button(details, "Unlink transfer")).toBeVisible();
    return linked.transfer_id;
  }
  async function filterCandidates(value, count) {
    const [response] = await Promise.all([
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === "/api/transfers/candidates" &&
          url.searchParams.get("q") === value
        );
      }),
      search.fill(value),
    ]);
    expect((await response.json()).items).toHaveLength(count);
    await expect(details.getByRole("listitem")).toHaveCount(count);
  }
  async function checkPair(out, incoming, month, amount, transferId) {
    const [debit, credit, report, accounts] = await Promise.all([
      read("transactions/" + out),
      read("transactions/" + incoming),
      read(`report?from=2026-${month}-01&to=2026-${month}-30`),
      read("accounts"),
    ]);
    expect(debit).toMatchObject({
      account_id: "bank",
      amount: -amount,
      transfer_id: transferId,
      category_id: transferId ? null : "office",
      type: transferId ? "transfer" : "expense",
    });
    expect(credit).toMatchObject({
      account_id: "card",
      amount,
      transfer_id: transferId,
      category_id: transferId ? null : "sales",
      type: transferId ? "transfer" : "income",
    });
    expect(report.groups.USD).toMatchObject({
      income: transferId ? 0 : amount,
      expenses: transferId ? 0 : amount,
      net: 0,
    });
    expect(accounts.find((a) => a.id === "bank").balance).toBe(123456);
    expect(accounts.find((a) => a.id === "card").balance).toBe(-31400);
  }
  async function findPairs() {
    await button(page, "Find a match").click();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === "/transactions" &&
        url.searchParams.get("account") === "bank" &&
        url.searchParams.get("transfers") === "find",
    );
    await expect(pairSearch).toBeVisible();
    await expect(wire).toContainText("Wire settlement");
  }
  async function linkWire() {
    const linked = await mutate(button(wire, "Link transfer"), "POST", "");
    expect(linked.transfer_id).toEqual(expect.any(String));
    await expect(wire).toHaveCount(0);
    await expect(results.getByRole("status")).toHaveCount(0);
    await expect(pairSearch).toBeVisible();
    await expect(wire).toHaveCount(0);
    await button(page, "Linked").click();
    await expect(wire).toContainText("Wire settlement");
    await expect(button(wire, "Unlink")).toBeVisible();
    await page.reload();
    await expect(wire).toContainText("Linked manually");
    await checkPair("wire-out", "wire-in", "11", 12840, linked.transfer_id);
  }
  await page.goto(origin + "/transactions?account=bank");
  await page.getByLabel("Username").fill("test-admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill("test-only original password");
  await button(page, "Sign in").click();
  await expect(
    button(register, "Linked transfer for Automatic payment"),
  ).toBeVisible();
  const autoId = (await read("transactions/auto-out")).transfer_id;
  expect(autoId).toEqual(expect.any(String));
  await page.reload();
  await checkPair("auto-out", "auto-in", "10", 32742, autoId);
  await button(register, "Unmatched debit").click();
  await button(details, "Link the other side").click();
  await expect(details).toContainText("No posted, unlinked transaction");
  await expect(button(details, "Select")).toHaveCount(0);
  await button(editor, "Close dialog").click();
  await button(page, "Transfer matches").click();
  const auto = row(results, "Automatic payment");
  await expect(auto).toContainText("Auto-linked");
  await mutate(button(auto, "Unlink"), "DELETE", "/auto-out");
  await page.reload();
  await checkPair("auto-out", "auto-in", "10", 32742, null);
  await expect(results.getByRole("listitem")).toHaveCount(2);
  await button(row(results, "Amex payment"), "Dismiss").click();
  await expect(results.getByRole("listitem")).toHaveCount(1);
  const chosen = await mutate(
    button(row(results, "Visa payment"), "Link"),
    "POST",
    "",
  );
  await page.reload();
  expect((await read("transactions/visa")).transfer_id).toEqual(
    chosen.transfer_id,
  );
  expect((await read("transactions/amex")).transfer_id).toBeNull();
  await expect(
    results.getByText("Linked manually", { exact: true }),
  ).toBeVisible();
  // A ledger with only linked transfers still needs a way to start a new match.
  await expect(results.getByRole("listitem")).toHaveCount(1);
  await findPairs();
  await linkWire();
  await mutate(button(wire, "Unlink"), "DELETE", "/wire-out");
  await page.reload();
  await checkPair("wire-out", "wire-in", "11", 12840, null);
  await expect(results.getByRole("listitem")).toHaveCount(1);
  await button(page, "Suggestions").click();
  await expect(results).toContainText("No suggestions to review");
  await findPairs();
  await button(page, "All").click();
  await results.getByRole("button", { name: /Checking.*Card payment/ }).click();
  await expect(details).toContainText("Visa payment");
  await expect(
    editor.getByRole("combobox", { name: "Type", exact: true }),
  ).toBeDisabled();
  await editor
    .getByRole("textbox", { name: "Notes", exact: true })
    .fill("Note survives unlink");
  page.once("dialog", (dialog) => dialog.dismiss());
  await button(details, "Change match").click();
  await expect(details).toContainText("Visa payment");
  expect((await read("transactions/visa")).transfer_id).toBe(
    chosen.transfer_id,
  );
  page.once("dialog", (dialog) => dialog.accept());
  await button(details, "Change match").click();
  await expect(search).toBeVisible();
  await expect(button(editor, "Category")).toHaveText("Office");
  await expect(
    editor.getByRole("combobox", { name: "Type", exact: true }),
  ).toHaveValue("expense");
  await expect(
    editor.getByRole("textbox", { name: "Notes", exact: true }),
  ).toHaveValue("Note survives unlink");
  await button(editor, "Save transaction").click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByText("No transfer matches")).toBeVisible();
  // Find also searches dismissed and distant matches. Switch between distinct
  // pairs to verify filtering as the user types, without submitting the form.
  await findPairs();
  const late = row(results, "Late credit");
  await expect(late).toContainText("Card payment");
  await pairSearch.fill("Reserve withdrawal");
  await expect(late).toHaveCount(0);
  await expect(wire).toContainText("Wire settlement");
  await pairSearch.fill("Late credit");
  await expect(late).toContainText("Card payment");
  await expect(wire).toHaveCount(0);
  await pairSearch.fill("128.40");
  await expect(wire).toContainText("Wire settlement");
  await expect(results.getByRole("listitem")).toHaveCount(1);
  await button(page, "Back to transactions").click();
  await expect(page).toHaveURL(origin + "/transactions?account=bank");
  await page.setViewportSize({ width: 390, height: 844 });
  await button(register, "Card payment").click();
  await editor
    .getByRole("combobox", { name: "Type", exact: true })
    .selectOption("transfer");
  await expect(
    details.getByRole("heading", { name: "Matching transaction" }),
  ).toBeVisible();
  await button(details, "Link the other side").click();
  await search.fill("Late credit");
  await search.press("Enter");
  await expect(details.getByRole("listitem")).toHaveCount(1);
  await confirmCandidate("Late credit");
  await expect(
    editor.getByRole("textbox", { name: "Notes", exact: true }),
  ).toHaveValue("Note survives unlink");
  expect(await editor.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await button(editor, "Close dialog").click();
  await expect(editor).toHaveCount(0);
  await button(page, "Transfer matches").click();
  await button(page, "Linked").click();
  await expect(row(results, "Late credit")).toContainText("Card payment");
  // The finder and its action must remain reachable on a phone from Linked.
  await findPairs();
  await expect(button(wire, "Link transfer")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await linkWire();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await results.getByRole("button", { name: /Visa.*Late credit/ }).click();
  await expect(details).toContainText("Card payment");
  await button(editor, "Unlink transfer").click();
  await expect(
    editor.getByRole("combobox", { name: "Type", exact: true }),
  ).toHaveValue("income");
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(origin + "/transactions");
  // One selected row opens the manual search directly in transaction details.
  await register.getByRole("checkbox", { name: "Select Card payment" }).check();
  await button(page, "Find a match").click();
  await expect(search).toBeVisible();
  await expect(row(details, "Late credit")).toBeVisible();
  await button(editor, "Close dialog").click();
  await expect(editor).toHaveCount(0);
  // The two-row shortcut can explicitly relink a previously dismissed pair.
  await register.getByRole("checkbox", { name: "Select Card payment" }).check();
  await register.getByRole("checkbox", { name: "Select Amex payment" }).check();
  await button(page, "Link transfer").click();
  await expect(
    button(register, "Linked transfer for Card payment"),
  ).toBeVisible();
  await expect(
    button(register, "Linked transfer for Amex payment"),
  ).toBeVisible();
  // A hidden account should not leave the remaining transaction uneditable.
  await db.exec("UPDATE accounts SET archived=1 WHERE id='other'");
  await page.reload();
  await button(register, "Card payment").click();
  await expect(details).toContainText("The other transaction is unavailable.");
  await button(editor, "Unlink transfer").click();
  await expect(button(editor, "Category")).toHaveText("Office");
  await button(editor, "Close dialog").click();
  // Add opens a real picker before the amount or description exists. A closer
  // automatic match must not take precedence over an explicit selection.
  await db.exec(
    "INSERT INTO transactions(id,account_id,posted,amount,description,type,category_id,merchant) VALUES('manual-credit','card','2026-09-15',9324,'Card account credit','income','sales','Card services'),('auto-rival','card','2026-09-02',9324,'Nearby credit','income',NULL,'')",
  );
  const create = page.getByRole("dialog", { name: "Add a transaction" });
  const draft = create.getByRole("region", { name: "Transfer" });
  const draftSearch = draft.getByRole("searchbox");
  await page.goto(origin + "/transactions?new=1");
  await expect(button(create, "Account")).toContainText("Checking");
  await create.getByLabel("Date", { exact: true }).fill("2026-09-02");
  await create
    .getByRole("combobox", { name: "Type", exact: true })
    .selectOption("transfer");
  await expect(
    draft.getByRole("heading", { name: "Matching transaction" }),
  ).toBeVisible();
  await expect(button(draft, "Link the other side")).toBeEnabled();
  await capture("add");
  await create.getByLabel("Pending").check();
  await expect(button(draft, "Link the other side")).toBeDisabled();
  await expect(draft).toContainText("once it posts");
  await create.getByLabel("Pending").uncheck();
  await button(draft, "Link the other side").click();
  await expect(
    draft.getByRole("heading", { name: "Find matching transaction" }),
  ).toBeVisible();
  await draftSearch.fill("Card services");
  const target = row(draft, "Card account credit");
  await expect(target).toContainText("Sales");
  await expect(target).toContainText("Visa");
  await expect(target).toContainText("Card services");
  await expect(draft.getByRole("listitem")).toHaveCount(1);
  await capture("add-picker");
  await button(target, "Select").click();
  await expect(create.getByLabel(/^Amount/)).toHaveValue("-93.24");
  await expect(button(draft, "Save and link")).toBeDisabled();
  await create.getByLabel("Description").fill("Manual payment");
  await create.getByLabel("Description").press("Enter");
  await expect(button(draft, "Save and link")).toBeEnabled();
  expect(creates).toHaveLength(0);
  await button(draft, "Save and link").click();
  await expect(button(details, "Unlink transfer")).toBeVisible();
  await expect(details).toContainText("Card account credit");
  expect(creates).toHaveLength(1);
  expect(creates[0]).toMatchObject({
    type: "transfer",
    amount: -9324,
    match: { id: "manual-credit", revision: expect.any(Number) },
  });
  expect((await read("transactions/auto-rival")).transfer_id).toBeNull();
  await expect(editor.getByLabel("Description")).toHaveValue("Manual payment");
  await expect(page).not.toHaveURL(/new=1/);
  expect(
    (
      await db
        .prepare(
          "SELECT COUNT(*) AS count FROM transactions WHERE description='Manual payment'",
        )
        .first()
    ).count,
  ).toBe(1);
  // Keep the automatic rival out of the next scan after undo.
  await db.exec("UPDATE transactions SET pending=1 WHERE id='auto-rival'");
  await button(details, "Unlink transfer").click();
  await expect(button(details, "Unlink transfer")).toHaveCount(0);
  await button(editor, "Close dialog").click();
  // Embedded editors have no ledger navigation callback. With a new date,
  // Save and find must reopen the picker here without another insertion.
  await page.goto(origin + "/transactions?transfers=find");
  await results
    .getByRole("button", { name: /Checking.*Manual payment/ })
    .first()
    .click();
  await editor.getByLabel("Date", { exact: true }).fill("2026-09-07");
  await expect(button(details, "Link the other side")).toBeEnabled();
  await button(editor, "Save and find a match").click();
  await expect(row(details, "Card account credit")).toBeVisible();
  await expect(editor.getByLabel("Date", { exact: true })).toHaveValue(
    "2026-09-07",
  );
  expect(creates).toHaveLength(1);
  await button(editor, "Close dialog").click();
  // A saved zero-amount transfer can also choose a match and fill the amount.
  // It must update this row rather than create a replacement.
  await db.exec(
    "INSERT INTO transactions(id,account_id,posted,amount,description,type) VALUES('empty-leg','bank','2026-08-01',0,'Empty transfer','transfer'),('credit-leg','card','2026-08-23',2045,'Small card credit','income')",
  );
  await page.goto(origin + "/transactions?edit=empty-leg");
  await button(details, "Link the other side").click();
  await search.fill("Small card credit");
  await button(row(details, "Small card credit"), "Select").click();
  await expect(editor.getByLabel(/^Amount/)).toHaveValue("-20.45");
  await button(details, "Save and link").click();
  await expect(button(details, "Unlink transfer")).toBeVisible();
  const edited = await read("transactions/empty-leg");
  expect(edited.amount).toBe(-2045);
  expect(edited.transfer_id).toEqual(expect.any(String));
  expect((await read("transactions/credit-leg")).transfer_id).toBe(
    edited.transfer_id,
  );
  expect(creates).toHaveLength(1);
  await button(editor, "Close dialog").click();
  // Start with a saved transfer that has no link. Near dates are ambiguous.
  // The intended credit is outside the automatic window.
  await db.exec(
    `
    INSERT INTO accounts(id,name,kind) VALUES('reserve-card','Reserve card','credit');
    INSERT INTO transactions(id,account_id,posted,amount,description,type,category_id) VALUES
    ('saved','bank','2026-07-01',-41023,'Saved card payment','transfer',NULL),
    ('near','card','2026-07-02',41023,'First credit','income',NULL),
    ('rival','reserve-card','2026-07-04',41023,'Second credit','income',NULL),
    ('chosen','card','2026-07-25',41023,'Actual card credit','income','sales'),
    ('extra','card','2026-09-24',1987,'New credit','income','sales');
    `.replaceAll("\n", " "),
  );
  await page.goto(origin + "/transactions");
  // A transfer category selected on an existing expense should immediately
  // offer pairing. Undo restores the category last saved before the link.
  await button(register, "Unmatched debit").click();
  await button(editor, "Category").click();
  await editor.getByRole("option", { name: /Card repayment/ }).click();
  await expect(
    editor.getByRole("combobox", { name: "Type", exact: true }),
  ).toHaveValue("transfer");
  await editor.getByLabel(/^Amount/).fill("19.87");
  await expect(button(details, "Link the other side")).toBeDisabled();
  await expect(details).toContainText("Save the change in payment direction");
  await editor.getByLabel(/^Amount/).fill("-19.87");
  await button(details, "Link the other side").click();
  await confirmCandidate("New credit");
  await expect(button(editor, "Category")).toHaveText("Linked transfer");
  await button(editor, "Close dialog").click();
  await expect(editor).toHaveCount(0);
  await page.reload();
  await button(register, "Unmatched debit").click();
  await expect(details).toContainText("New credit");
  await button(details, "Unlink transfer").click();
  await expect(button(editor, "Category")).toHaveText("Office");
  await button(editor, "Close dialog").click();
  const savedAction = "Link matching transaction for Saved card payment";
  async function checkSaved(id) {
    const [debit, credit, report] = await Promise.all([
      read("transactions/saved"),
      read("transactions/chosen"),
      read("report?from=2026-07-01&to=2026-07-31"),
    ]);
    expect(debit).toMatchObject({
      transfer_id: id,
      amount: -41023,
      type: "transfer",
      account_id: "bank",
      posted: "2026-07-01",
    });
    expect(credit).toMatchObject({
      transfer_id: id,
      amount: 41023,
      account_id: "card",
      posted: "2026-07-25",
      type: id ? "transfer" : "income",
      category_id: id ? null : "sales",
    });
    expect(report.groups.USD).toMatchObject({
      expenses: 0,
      income: (id ? 2 : 3) * 41023,
    });
  }
  for (const width of [1200, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await button(register, "Saved card payment").click();
    await expect(
      editor.getByRole("combobox", { name: "Type", exact: true }),
    ).toHaveValue("transfer");
    await expect(row(details, "First credit")).toBeVisible();
    await expect(details.getByText("OR", { exact: true })).toBeVisible();
    await capture("actions");
    await button(details, "Link the other side").click();
    await expect(search).toBeVisible();
    await expect(details.getByRole("listitem")).toHaveCount(3);
    await expect(details.getByRole("listitem").first()).toContainText(
      "First credit",
    );
    await capture("picker");
    const account = details.getByRole("combobox", { name: "Matching account" });
    await expect(account.getByRole("option", { name: "Checking" })).toHaveCount(
      1,
    );
    await account.selectOption("reserve-card");
    await expect(details.getByRole("listitem")).toHaveCount(1);
    await expect(row(details, "Second credit")).toBeVisible();
    await account.selectOption("card");
    await expect(details.getByRole("listitem")).toHaveCount(2);
    await expect(row(details, "Second credit")).toHaveCount(0);
    await account.selectOption("");
    await expect(details.getByRole("listitem")).toHaveCount(3);
    await filterCandidates("No such account", 0);
    await expect(button(details, "Confirm link")).toHaveCount(0);
    await filterCandidates("Visa", 2);
    await filterCandidates("$410.23", 3);
    await expect(row(details, "Actual card credit")).toBeVisible();
    await filterCandidates("2026-07-25", 1);
    await button(row(details, "Actual card credit"), "Select").click();
    await expect(details).toContainText("Actual card credit");
    await expect(button(details, "Confirm link")).toBeVisible();
    await capture("selected");
    await checkSaved(null);
    await button(details, "Back to matches").click();
    await expect(search).toHaveValue("2026-07-25");
    if (width === 1200) {
      // Simulate a second editor changing the chosen credit before confirmation.
      await button(row(details, "Actual card credit"), "Select").click();
      const revision = (await read("transactions/chosen")).revision;
      await page.evaluate(async (revision) => {
        const response = await fetch("/api/transactions/chosen", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            revision,
            edit: { field: "notes", value: "Reviewed elsewhere" },
          }),
        });
        if (!response.ok) throw new Error(await response.text());
      }, revision);
      await mutate(button(details, "Confirm link"), "POST", "", 409);
      await expect(details.getByRole("alert")).toBeVisible();
      await expect(search).toHaveValue("2026-07-25");
      await checkSaved(null);
    }
    const linked = await confirmCandidate("Actual card credit");
    await expect(details).toContainText("Actual card credit");
    await capture("linked");
    expect(
      await editor.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.reload();
    await checkSaved(linked);
    expect((await read("transactions/chosen")).notes).toBe(
      "Reviewed elsewhere",
    );
    await button(register, "Actual card credit").click();
    await expect(details).toContainText("Saved card payment");
    await mutate(button(details, "Unlink transfer"), "DELETE", "/chosen");
    await page.reload();
    await expect(button(register, savedAction)).toBeVisible();
    await checkSaved(null);
  }
  // Phone users can search without a destination or amount and cancel before saving.
  await page.goto(origin + "/transactions?new=1");
  await create
    .getByRole("combobox", { name: "Type", exact: true })
    .selectOption("transfer");
  await expect(button(draft, "Link the other side")).toBeInViewport();
  await capture("add");
  await button(draft, "Link the other side").click();
  await draftSearch.fill("Card services");
  await expect(target).toBeVisible();
  await capture("add-picker");
  await button(target, "Select").click();
  await expect(create.getByLabel(/^Amount/)).toHaveValue("-93.24");
  await button(draft, "Back to matches").click();
  await expect(draftSearch).toHaveValue("Card services");
  expect(await create.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  page.once("dialog", (dialog) => dialog.accept());
  await button(create, "Close dialog").click();
  await expect(create).toHaveCount(0);
  expect(creates).toHaveLength(1);
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(origin + "/transactions?type=transfer");
  const manualAction = "Link matching transaction for Manual payment";
  await button(register, manualAction).click();
  await expect(row(details, "Card account credit")).toBeVisible();
  await button(editor, "Close dialog").click();
  await button(page, "Spreadsheet").click();
  await button(page.getByRole("grid"), manualAction).click();
  await expect(row(details, "Card account credit")).toBeVisible();
  await page.goto(origin + "/transactions");
  await db.exec(
    `INSERT INTO transactions(id,account_id,posted,amount,description,type,category_id) VALUES
    ('bill','bank','2026-12-24',-9000,'Dinner bill','expense','office'),
    ('friend-a','bank','2026-12-24',3000,'Venmo Alex','income',NULL),
    ('friend-b','card','2026-12-24',3500,'Venmo Ben','income',NULL);`.replaceAll(
      "\n",
      " ",
    ),
  );
  await page.reload();
  await button(page, "List").click();
  await button(register, "Dinner bill").click();
  await expect(page.locator("dialog:modal.transaction-editor")).toBeVisible();
  await capture("bill");
  await button(details, "Split and link").click();
  const picker = page.getByRole("dialog", { name: "Split and link transfer" });
  await picker.getByLabel("Include Venmo Alex").check();
  await picker.getByRole("searchbox").fill("Venmo Ben");
  await picker.getByLabel("Include Venmo Ben").check();
  await picker.getByLabel("Amount to link for Venmo Ben").fill("30");
  const confirmGroup = button(picker, "Save and link $60.00");
  await expect(confirmGroup).toBeDisabled();
  await picker.getByLabel("Keep $30.00 as an expense").check();
  await expect(confirmGroup).toBeEnabled();
  await capture("allocation");
  await page.setViewportSize({ width: 390, height: 820 });
  await capture("allocation");
  expect(await picker.evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(
    true,
  );
  await confirmGroup.click();
  await expect(picker).toHaveCount(0);
  await button(register, "Split transfer for Dinner bill").click();
  await expect(details).toContainText("3 linked transactions");
  await expect(details).toContainText("Venmo Ben");
  await capture("group");
  await button(editor, "Close dialog").click();
  await button(register, "Venmo Alex").click();
  page.once("dialog", (d) => d.accept());
  await button(details, "Unlink all").click();
  await expect(button(details, "Split and link")).toBeVisible();
  await button(editor, "Close dialog").click();
  expect(await read("transactions/bill")).toMatchObject({
    type: "expense",
    category_id: "office",
    splits: [],
  });
  await page.setViewportSize({ width: 1200, height: 900 });
  for (const desc of ["Dinner bill", "Venmo Alex", "Venmo Ben"])
    await register.getByLabel("Select " + desc).check();
  await button(page, "Split and link").click();
  await expect(picker).toContainText("Selected (2)");
  await button(picker, "Back").click();
  await button(editor, "Close dialog").click();
  // Same-account matches work from either the picker or a two-row selection.
  await db.exec(
    `INSERT INTO transactions(id,account_id,posted,amount,description,type) VALUES
    ('dividend','bank','2026-12-25',64,'Dividend paid','income'),
    ('reinvestment','bank','2026-12-25',-64,'Dividend reinvested','expense');`.replaceAll(
      "\n",
      " ",
    ),
  );
  await page.reload();
  await button(register, "Dividend paid").click();
  await button(details, "Link the other side").click();
  await details
    .getByRole("combobox", { name: "Matching account" })
    .selectOption("bank");
  await confirmCandidate("Dividend reinvested");
  await mutate(button(details, "Unlink transfer"), "DELETE", "/dividend");
  await expect(button(details, "Link the other side")).toBeVisible();
  await button(editor, "Close dialog").click();
  for (const desc of ["Dividend paid", "Dividend reinvested"])
    await register.getByLabel("Select " + desc).check();
  await button(page, "Link transfer").click();
  await expect(
    button(register, "Linked transfer for Dividend paid"),
  ).toBeVisible();
  await expect(
    button(register, "Linked transfer for Dividend reinvested"),
  ).toBeVisible();
  expect(errors).toEqual([]);
  console.log("Transfer UI checks passed.");
} finally {
  await browser?.close();
  await mf.dispose();
}
