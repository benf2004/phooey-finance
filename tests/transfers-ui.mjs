// Run after npm run build. Every request stays inside an isolated browser and Worker.
import { chromium, expect } from "@playwright/test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { hash } from "bcryptjs";
import { randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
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
  for (const file of (await readdir("migrations")).sort())
    await db.exec(
      (await readFile("migrations/" + file, "utf8")).replaceAll("\n", " "),
    );
  await db.exec(
    `
    INSERT INTO accounts(id,name) VALUES('bank','Checking'),('card','Visa'),('other','Amex');
    INSERT INTO categories(id,name,type) VALUES('office','Office','expense');
    INSERT INTO transactions(id,account_id,posted,amount,description,type,category_id,reviewed) VALUES
    ('withdrawal','bank','2026-12-20',-50000,'Card payment','expense','office',1),
    ('visa','card','2026-12-22',50000,'Visa payment','income',NULL,1),
    ('amex','other','2026-12-22',50000,'Amex payment','income',NULL,0),
    ('late','card','2026-12-29',50000,'Late credit','income',NULL,0);
  `.replaceAll("\n", " "),
  );
  const login = await mf.dispatchFetch(origin + "/api/login", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      username: "test-admin",
      password: "test-only original password",
    }),
  });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("Set-Cookie").split(";")[0];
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
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith("/api/")) {
      const response = await mf.dispatchFetch(url.href, {
        method: request.method(),
        headers: { ...request.headers(), origin, cookie },
        body: request.postData() ?? undefined,
      });
      const body = await response.text();
      if (!response.ok)
        console.error(request.method(), url.pathname, response.status, body);
      return route.fulfill({
        status: response.status,
        contentType: "application/json",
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
  const row = (scope, match) =>
    scope.getByRole("listitem").filter({ hasText: match });
  await page.goto(origin + "/transactions?account=bank");
  await button(page, "Transfer matches").click();
  await expect(results.getByRole("listitem")).toHaveCount(2);
  await button(row(results, "Amex payment"), "Dismiss").click();
  await expect(results.getByRole("listitem")).toHaveCount(1);
  await button(row(results, "Visa payment"), "Link").click();
  await expect(
    results.getByText("Linked manually", { exact: true }),
  ).toBeVisible();
  await results.getByRole("button", { name: /Checking.*Card payment/ }).click();
  await expect(details).toContainText("Visa payment");
  await expect(
    editor.getByRole("combobox", { name: "Type", exact: true }),
  ).toBeDisabled();
  await editor
    .getByRole("textbox", { name: "Notes", exact: true })
    .fill("Note survives unlink");
  await button(editor, "Unlink transfer").click();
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
  await button(page, "Back to transactions").click();
  await expect(page).toHaveURL(origin + "/transactions?account=bank");
  await page.setViewportSize({ width: 390, height: 844 });
  await button(register, "Card payment").click();
  await editor
    .getByRole("combobox", { name: "Type", exact: true })
    .selectOption("transfer");
  await button(editor, "Find a match").click();
  await details.getByRole("searchbox").fill("Late credit");
  await details.getByRole("searchbox").press("Enter");
  await expect(details.getByRole("listitem")).toHaveCount(1);
  await button(row(details, "Late credit"), "Link").click();
  await expect(button(editor, "Unlink transfer")).toBeVisible();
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
  // The two-row shortcut can explicitly relink a previously dismissed pair.
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto(origin + "/transactions");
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
  expect(errors).toEqual([]);
  console.log("Transfer UI checks passed.");
} finally {
  await browser?.close();
  await mf.dispose();
}
