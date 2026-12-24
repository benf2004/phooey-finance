// Run after npm run build: node tests/spreadsheet-ui.mjs
// Uses a disposable Worker/database and browser profile; never loads real credentials.
import { chromium, expect } from "@playwright/test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { hash } from "bcryptjs";
import { createServer } from "node:http";
import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";

const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    scriptPath: "dist/phooey_finance/index.js",
    compatibilityDate: "2026-11-12",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: { DB: "spreadsheet-ui-test" },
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
const server = createServer(async (request, response) => {
  try {
    if (request.url.startsWith("/api/")) {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const result = await mf.dispatchFetch(
        `http://${request.headers.host}${request.url}`,
        {
          method: request.method,
          headers: request.headers,
          ...(body.length ? { body } : {}),
        },
      );
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
      return;
    }
    const pathname = new URL(request.url, "http://localhost").pathname;
    const asset = pathname.startsWith("/assets/") ? pathname : "/index.html";
    const root = resolve("dist/client");
    const path = resolve(root, "." + asset);
    if (!path.startsWith(root + "/")) throw new Error("Invalid path");
    response.setHeader(
      "Content-Type",
      path.endsWith(".js")
        ? "text/javascript"
        : path.endsWith(".css")
          ? "text/css"
          : "text/html",
    );
    response.end(await readFile(path));
  } catch {
    response.writeHead(500).end("Test server error");
  }
});
try {
  const db = await mf.getD1Database("DB");
  for (const file of (await readdir("apps/finance/migrations")).sort())
    await db.exec(
      (await readFile("apps/finance/migrations/" + file, "utf8")).replaceAll("\n", " "),
    );
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch(
    existsSync(chromium.executablePath())
      ? {}
      : {
          executablePath:
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        },
  );
  const page = await browser.newPage({
    viewport: { width: 1440, height: 960 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url + "/transactions");
  await page.getByLabel("Username").fill("test-admin");
  await page
    .getByLabel("Password", { exact: true })
    .fill("test-only original password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Transactions", exact: true }),
  ).toBeVisible();
  async function post(path, data) {
    const response = await page.request.post(url + "/api" + path, {
      headers: { Origin: url },
      data,
    });
    expect(response.ok()).toBeTruthy();
    return response.json();
  }
  const account = await post("/accounts", { name: "Studio checking" });
  const category = await post("/categories", {
    name: "Office supplies",
    type: "expense",
    color: "#28634a",
  });
  const transactions = [];
  for (let i = 0; i < 24; i++)
    transactions.push(
      await post("/transactions", {
        account_id: account.id,
        description:
          i === 0
            ? "Monthly software subscription for the design team and client collaboration workspace"
            : [
                "Coffee with client",
                "Print shop",
                "Project payment",
                "Cloud hosting",
              ][i % 4],
        merchant: ["Studio supply", "Coffee shop", "Printworks", "Acme client"][
          i % 4
        ],
        notes:
          i === 0
            ? "Annual plan\nIncludes five team members and priority support"
            : "",
        amount: -(12345 + i * 100),
        type: "expense",
        posted: `2026-11-${String(22 - Math.floor(i / 2)).padStart(2, "0")}`,
      }),
    );
  await page.reload();
  await page.getByRole("button", { name: "Spreadsheet", exact: true }).click();
  const sheet = page.getByRole("grid", { name: "Transactions spreadsheet" });
  await expect(sheet).toBeVisible();
  const cell = (title, row = 1) =>
    sheet.getByRole("gridcell", { name: new RegExp(`^${title}, row ${row}:`) });
  let writes = 0;
  page.on("request", (request) => {
    if (
      /\/api\/transactions\/[^/]+$/.test(request.url()) &&
      ["PATCH", "PUT"].includes(request.method())
    )
      writes++;
  });
  await cell("Description").click();
  await expect(
    page.getByRole("textbox", { name: "Description", exact: true }),
  ).toHaveCount(0);
  await cell("Description").dblclick();
  await expect(
    page.getByRole("textbox", { name: "Description", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save cell" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancel edit" })).toHaveCount(
    0,
  );
  await page
    .getByRole("textbox", { name: "Description", exact: true })
    .fill("Updated software subscription");
  await cell("Merchant", 2).click();
  await expect(
    page.locator(
      ".sheet-inline-input, .sheet-dropdown-menu, .sheet-tags-editor",
    ),
  ).toHaveCount(0);
  await expect(cell("Description")).toContainText(
    "Updated software subscription",
  );
  expect(writes).toBe(1);
  await cell("Description").press("F2");
  await page
    .getByRole("textbox", { name: "Description", exact: true })
    .fill("Discard this edit");
  await page
    .getByRole("textbox", { name: "Description", exact: true })
    .press("Escape");
  await expect(cell("Description")).toContainText(
    "Updated software subscription",
  );
  expect(writes).toBe(1);
  await cell("Description").press("Enter");
  await page
    .getByRole("textbox", { name: "Description", exact: true })
    .press("Tab");
  await expect(cell("Tags")).toBeFocused();
  expect(writes).toBe(1);
  await cell("Tags").press("ArrowRight");
  await expect(cell("Account")).toBeFocused();
  await cell("Account").press("Enter");
  await expect(
    page.locator(
      ".sheet-inline-input, .sheet-dropdown-menu, .sheet-tags-editor",
    ),
  ).toHaveCount(0);
  await expect(cell("Account")).toHaveAttribute("aria-readonly", "true");

  // A multiline edit expands without changing the table's column widths.
  const initialWidth = (await cell("Notes").boundingBox()).width;
  await cell("Notes").dblclick();
  await page
    .getByRole("textbox", { name: "Notes", exact: true })
    .fill(
      "Long note for the team about this purchase, including its purpose and the supporting receipt.",
    );
  await page.getByRole("textbox", { name: "Notes", exact: true }).press("End");
  await page
    .getByRole("textbox", { name: "Notes", exact: true })
    .press("Shift+Enter");
  await page
    .getByRole("textbox", { name: "Notes", exact: true })
    .pressSequentially("Second line kept intact.");
  await page.screenshot({ path: "/tmp/phooey-spreadsheet-editor.png" });
  await page.getByRole("textbox", { name: "Notes", exact: true }).press("Tab");
  await expect(cell("Receipts")).toBeFocused();
  await cell("Receipts").press("Tab");
  await expect(cell("Review")).toBeFocused();
  await expect(cell("Notes")).toContainText("Second line kept intact.");
  expect((await cell("Notes").boundingBox()).width).toBe(initialWidth);
  const clippedHeight = (await cell("Notes").boundingBox()).height;
  await page.getByRole("button", { name: "Wrap text", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Wrap text", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  expect((await cell("Notes").boundingBox()).height).toBeGreaterThan(
    clippedHeight,
  );

  // Enter edits the pill list without saving. Tab and outside clicks commit once.
  await cell("Tags").dblclick();
  const tagInput = page.getByRole("combobox", {
    name: "Add a tag",
    exact: true,
  });
  const removeTag = (name) =>
    page.getByRole("button", { name: "Remove tag " + name, exact: true });
  const beforeTags = writes;
  await expect(removeTag("Business")).toBeVisible();
  await tagInput.fill("Temporary");
  await tagInput.press("Enter");
  await expect(tagInput).toBeFocused();
  await expect(tagInput).toHaveValue("");
  await tagInput.fill("temporary");
  await tagInput.press("Enter");
  await expect(
    page.getByRole("button", { name: /^Remove tag temporary$/i }),
  ).toHaveCount(1);
  await removeTag("Temporary").click();
  await expect(removeTag("Temporary")).toHaveCount(0);
  await expect(tagInput).toBeFocused();
  expect(writes).toBe(beforeTags);
  await tagInput.fill("Design");
  await tagInput.press("Tab");
  await expect(cell("Tags")).toContainText("Design");
  await expect(cell("Account")).toBeFocused();
  expect(writes).toBe(beforeTags + 1);
  await cell("Tags").dblclick();
  await tagInput.fill("Client");
  await cell("Description", 2).click();
  await expect(cell("Tags")).toContainText("Client");
  expect(writes).toBe(beforeTags + 2);
  // Keep excess names for correction instead of silently saving a partial list.
  await cell("Tags").dblclick();
  await tagInput.fill(Array.from({ length: 20 }, (_, i) => i).join(","));
  await tagInput.press("Tab");
  await expect(tagInput).toBeFocused();
  await expect(tagInput).toHaveValue("17, 18, 19");
  await expect(page.getByText("Up to 20 tags.")).toBeVisible();
  await tagInput.press("Escape");
  await tagInput.press("Escape");
  await expect(cell("Tags")).toBeFocused();
  expect(writes).toBe(beforeTags + 2);

  await cell("Category").getByRole("button").click();
  await page
    .getByRole("listbox", { name: "Category", exact: true })
    .getByRole("option", { name: "Office supplies", exact: true })
    .click();
  await expect(cell("Category")).toContainText("Office supplies");
  // Invalid values remain in the editor; correcting them can be retried without losing the draft.
  await cell("Amount").dblclick();
  await page
    .getByRole("textbox", { name: "Amount", exact: true })
    .fill("invalid");
  await page
    .getByRole("textbox", { name: "Amount", exact: true })
    .press("Enter");
  await expect(page.getByRole("alert")).toContainText(
    "Your edit is kept in the cell",
  );
  await expect(
    page.getByRole("textbox", { name: "Amount", exact: true }),
  ).toHaveValue("invalid");
  await page
    .getByRole("textbox", { name: "Amount", exact: true })
    .fill("-135.25");
  await page
    .getByRole("textbox", { name: "Amount", exact: true })
    .press("Enter");
  await expect(
    page.locator(
      ".sheet-inline-input, .sheet-dropdown-menu, .sheet-tags-editor",
    ),
  ).toHaveCount(0);
  await expect(cell("Amount")).toContainText("135.25");

  // A failed request keeps the draft and allows retry; rapid blur/Tab submits once.
  let reject = true;
  await page.route("**/api/transactions/*", async (route) => {
    if (route.request().method() === "PATCH" && reject) {
      reject = false;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "Temporary connection issue" }),
      });
    } else await route.continue();
  });
  await cell("Merchant").dblclick();
  await page
    .getByRole("textbox", { name: "Merchant", exact: true })
    .fill("New merchant");
  await page
    .getByRole("textbox", { name: "Merchant", exact: true })
    .press("Tab");
  await expect(page.getByRole("alert")).toContainText(
    "Temporary connection issue",
  );
  await expect(
    page.getByRole("textbox", { name: "Merchant", exact: true }),
  ).toHaveValue("New merchant");
  await page
    .getByRole("textbox", { name: "Merchant", exact: true })
    .press("Tab");
  await expect(cell("Merchant")).toContainText("New merchant");
  await page.unroute("**/api/transactions/*");
  await page.reload();
  await expect(cell("Merchant")).toContainText("New merchant");
  await expect(cell("Tags")).toContainText("Design");
  await expect(cell("Tags")).toContainText("Client");
  await expect(cell("Notes")).toContainText("Second line kept intact.");
  await expect(
    page.getByRole("button", { name: "Wrap text", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await cell("Description").click();
  await page.screenshot({ path: "/tmp/phooey-spreadsheet-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await cell("Notes").dblclick();
  const editorBounds = await page
    .getByRole("textbox", { name: "Notes", exact: true })
    .boundingBox();
  expect(editorBounds.x).toBeGreaterThanOrEqual(0);
  expect(editorBounds.x + editorBounds.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "/tmp/phooey-spreadsheet-mobile.png" });
  await page
    .getByRole("textbox", { name: "Notes", exact: true })
    .press("Escape");
  await cell("Tags").dblclick();
  const longTag = "LongMobileTag".repeat(3);
  await tagInput.fill(longTag);
  await tagInput.press("Enter");
  const removeLong = removeTag(longTag);
  await expect(removeLong).toBeInViewport();
  await expect(tagInput).toBeInViewport();
  await page.screenshot({ path: "/tmp/phooey-tags-mobile.png" });
  await removeLong.click();
  await tagInput.press("Tab");
  await expect(cell("Account")).toBeFocused();
  await page.setViewportSize({ width: 1440, height: 960 });
  // Date cells retain inline typing alongside a Sheets-style calendar.
  await cell("Date").dblclick();
  const calendar = page.getByRole("dialog", {
    name: "Choose date",
    exact: true,
  });
  await expect(calendar).toBeVisible();
  await calendar
    .getByRole("button", { name: "Previous month", exact: true })
    .click();
  await expect(calendar).toContainText("October 2026");
  await calendar
    .getByRole("button", { name: "October 15, 2026", exact: true })
    .click();
  await expect(calendar).toHaveCount(0);
  await page.reload();
  const movedDate = sheet.getByRole("gridcell", {
    name: /^Date, row \d+: 2026-10-15$/,
  });
  await expect(movedDate).toBeVisible();
  await movedDate.dblclick();
  await page
    .getByRole("textbox", { name: "Date", exact: true })
    .fill("2/30/2026");
  await page.getByRole("textbox", { name: "Date", exact: true }).press("Tab");
  await expect(
    page.getByRole("textbox", { name: "Date", exact: true }),
  ).toHaveAttribute("aria-invalid", "true");
  await page
    .getByRole("textbox", { name: "Date", exact: true })
    .fill("11/22/2026");
  await page.getByRole("textbox", { name: "Date", exact: true }).press("Enter");
  await expect(calendar).toHaveCount(0);
  // A partial draft must not create a server record; completing it creates one.
  let creates = 0;
  page.on("request", (request) => {
    if (
      request.url().endsWith("/api/transactions") &&
      request.method() === "POST"
    )
      creates++;
  });
  await page.getByRole("button", { name: "Add row", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Description", exact: true })
    .fill("Created inside spreadsheet");
  await page
    .getByRole("textbox", { name: "Description", exact: true })
    .press("Tab");
  expect(creates).toBe(0);
  await page.getByRole("button", { name: "Add row", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Amount", exact: true })
    .fill("-42.50");
  await page.getByRole("textbox", { name: "Amount", exact: true }).press("Tab");
  await expect(
    page.getByRole("textbox", { name: "Amount", exact: true }),
  ).toHaveCount(0);
  await expect.poll(() => creates).toBe(1);
  await page.reload();
  const createdDescription = sheet.getByRole("gridcell", {
    name: /^Description, row \d+: Created inside spreadsheet$/,
  });
  await expect(createdDescription).toBeVisible();
  await createdDescription.dblclick();
  await page
    .getByRole("textbox", { name: "Description", exact: true })
    .fill("New row edited successfully");
  await page
    .getByRole("textbox", { name: "Description", exact: true })
    .press("Tab");
  await page.reload();
  await expect(
    sheet.getByRole("gridcell", {
      name: /^Description, row \d+: New row edited successfully$/,
    }),
  ).toBeVisible();
  // Pills are read-only in the register. Editing one does not submit the form.
  await page.getByRole("button", { name: "List", exact: true }).click();
  const changedRow = page.getByRole("row").filter({
    has: page.getByRole("checkbox", {
      name: "Select Updated software subscription",
      exact: true,
    }),
  });
  const registerTags = changedRow.locator("td.tags");
  await expect(registerTags).toHaveAttribute(
    "title",
    "Business, Design, Client",
  );
  await expect(registerTags.locator(".tag-pill")).toHaveText("Business");
  await expect(registerTags.locator(".tag-count")).toHaveText("+2");
  await expect(registerTags.getByRole("button")).toHaveCount(0);
  await registerTags.click();
  await removeTag("Design").click();
  await tagInput.fill("Studio");
  await tagInput.press("Enter");
  await expect(removeTag("Studio")).toBeVisible();
  await expect(removeTag("Client")).toBeVisible();
  await page.getByRole("button", { name: "Save transaction" }).click();
  await expect(registerTags).toHaveAttribute(
    "title",
    "Business, Client, Studio",
  );
  await page.reload();
  await expect(registerTags).toHaveAttribute(
    "title",
    "Business, Client, Studio",
  );

  // Preserve imported names with commas alongside selected and newly typed tags.
  await post("/payees", {
    id: crypto.randomUUID(),
    revision: 0,
    value: {
      name: "Studio Paper",
      tags: ["Agency, West"],
      category_id: null,
      aliases: [],
      domain: "",
    },
  });
  await page.goto(url + "/payees");
  const payee = page.getByRole("button", { name: /Studio Paper/ });
  await payee.click();
  await expect(removeTag("Agency, West")).toBeVisible();
  const defaults = page.getByRole("combobox", { name: "Default tags" });
  await defaults.fill("Stu");
  await page.getByRole("option", { name: "Studio", exact: true }).click();
  await defaults.fill("Supplies");
  await defaults.press("Enter");
  await expect(removeTag("Supplies")).toBeVisible();
  await page.getByRole("button", { name: "Save payee" }).click();
  await expect(payee.locator(".tag-pill")).toHaveText([
    "Agency, West",
    "Studio",
    "Supplies",
  ]);
  await payee.click();
  await removeTag("Studio").click();
  await page.getByRole("button", { name: "Save payee" }).click();
  await expect(payee.locator(".tag-pill")).toHaveText([
    "Agency, West",
    "Supplies",
  ]);
  await page.reload();
  await expect(payee.locator(".tag-pill")).toHaveText([
    "Agency, West",
    "Supplies",
  ]);

  await page.goto(url + "/accounts");
  await page.getByRole("button", { name: "Spreadsheet", exact: true }).click();
  const accountCell = page.getByRole("gridcell", { name: /^Account, row 1:/ });
  await accountCell.dblclick();
  await page
    .getByRole("textbox", { name: "Account", exact: true })
    .fill("Studio operating");
  await page
    .getByRole("textbox", { name: "Account", exact: true })
    .press("Tab");
  await expect(accountCell).toContainText("Studio operating");
  await page.getByRole("button", { name: "Add row", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Account", exact: true })
    .fill("Petty cash from spreadsheet");
  await page
    .getByRole("textbox", { name: "Account", exact: true })
    .press("Tab");
  await page.reload();
  await expect(
    page.getByRole("gridcell", {
      name: /^Account, row \d+: Petty cash from spreadsheet$/,
    }),
  ).toBeVisible();
  expect(errors).toEqual([]);
  console.log(
    "Spreadsheet UI checks passed: selection, double-click, autosave, keyboard, multiline, wrapping, tags, dropdowns, read-only cells, validation, retry, persistence, mobile, and accounts.",
  );
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
  await mf.dispose();
}
