// Synthetic households only. Run with node tests/redesign.browser.mjs.
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "@playwright/test";
import { strict as assert } from "node:assert";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { mkdir, readFile } from "node:fs/promises";
const server = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  server: { host: "127.0.0.1", watch: null, hmr: false, port: 0 },
});
let browser;
try {
  await server.listen();
  const base =
    "http://127.0.0.1:" + server.httpServer.address().port + "/#demo/";
  browser = process.env.BUDGET_WEBKIT
    ? await webkit.launch({ executablePath: process.env.BUDGET_WEBKIT_PATH })
    : await chromium.launch({ channel: "chrome" });
  const output = fileURLToPath(new URL("../test-results/", import.meta.url));
  if (process.env.SAVE_SHOTS) await mkdir(output, { recursive: true });
  for (const width of [1360, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 910 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const check = async (name) => {
      await page.evaluate(() => document.fonts.ready);
      assert.deepEqual(errors, []);
      const overflow = await page.evaluate(() =>
        Math.max(
          document.documentElement.scrollWidth - innerWidth,
          ...[...document.querySelectorAll("dialog[open]")].map(
            (d) => d.scrollWidth - d.clientWidth,
          ),
        ),
      );
      assert(overflow < 2, name + " overflowed by " + overflow);
      if (process.env.SAVE_SHOTS)
        await page.screenshot({ path: output + width + "-" + name + ".png" });
    };
    const role = (role, name, scope = page) =>
      scope.getByRole(role, { name, exact: true });
    const button = (name, scope) => role("button", name, scope);
    const dialog = page.getByRole("dialog");
    const combo = (name) => role("combobox", name, dialog);
    const close = async () => {
      await button("Close dialog", dialog).click();
      await dialog.waitFor({ state: "hidden" });
    };
    if (width === 390)
      await page.addInitScript(() =>
        localStorage.setItem("budget-theme:demo:demo", "dark"),
      );
    try {
      await page.goto(base + "organize");
      await button("Expand Housing").click();
      await button("Expand Repairs").click();
      await check("categories");
      await button("Add subcategory under Housing").click();
      await page.getByLabel("Subcategory name").fill("Landscaping");
      await button("Save category").click();
      await button("Rename Housing › Landscaping").click();
      await page
        .getByLabel("Rename Landscaping", { exact: true })
        .fill("Gardening");
      await button("Save category").click();
      await button("Rename Housing › Gardening")
        .and(page.locator(":focus"))
        .waitFor();
      await button("Expand Utilities").click();
      await button("Expand Housing").waitFor();
      const search = role("searchbox", "Search categories");
      await search.fill("plumbing");
      await button("Rename Housing › Repairs › Plumbing").waitFor();
      await search.clear();
      await button("Collapse Utilities").waitFor();
      await button("Payees").click();
      await role("searchbox", "Search payees").fill("juniper coffee");
      await page
        .locator(".org-payee")
        .filter({ hasText: "Juniper Café" })
        .click();
      await check("payee");
      await close();
      await role("searchbox", "Search payees").clear();
      await check("payees");
      await button("Rules").click();
      await page.getByRole("switch").first().click();
      await page
        .getByRole("switch")
        .first()
        .and(page.locator("[aria-checked=false]"))
        .waitFor();
      await check("rules");
      await button("Tags").click();
      await page.locator(".org-tag").first().waitFor();
      await check("tags");
      await page.goto(base + "wealth");
      await page.getByText("Everyday checking").first().waitFor();
      await check("wealth");
      await page
        .locator(".worth-items button")
        .filter({ hasText: "Home loan" })
        .click();
      await dialog.getByText("Original repayment schedule").click();
      await check("loan");
      await button("Record payment", dialog).click();
      await combo("Match ledger entry").fill("42.50");
      await page.getByRole("option", { name: /Market House/ }).click();
      await check("payment");
      await close();
      await button("Growth & retirement").click();
      await page.getByLabel("Annual contribution").fill("1500");
      const final = page.locator(
        ".worth-years tbody tr:last-child td:last-child",
      );
      const last = await final.innerText();
      await page.getByLabel("Annual spending in retirement").fill("40000");
      assert.equal(await final.innerText(), last);
      assert.equal(
        await page.locator(".growth-grid .worth-total strong").innerText(),
        last,
      );
      await check("growth");
      await button("Prices & rates").click();
      await page.locator("input[type=file]").setInputFiles({
        name: "prices.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(
          "Symbol,Date,Price,Currency\nBAD,2026-12-02,20,USD",
        ),
      });
      await button("Save prices").waitFor();
      assert(await button("Save prices").isDisabled());
      await check("prices");
      await page.goto(base + "settings");
      await button("Preferences").click();
      await check("preferences");
      assert.equal(await button("Connections", page.locator("main")).count(), 0);
      if (width === 390) await button("More pages").click();
      await button("Connections").click();
      await role("heading", "Assistant connections").waitFor();
      assert.equal(page.url(), base + "connections");
      assert(!/Bank sync/i.test(await page.locator("main").innerText()));
      await page.goBack();
      await role("heading", "Settings").waitFor();
      await button("Data").click();
      await button("Excel template").waitFor();
      await check("data");
      const downloaded = async (name) => {
        const result = page.waitForEvent("download");
        await button(name + " template").click();
        return readFile(await (await result).path());
      };
      const csv = await downloaded("CSV"),
        workbook = unzipSync(await downloaded("Excel"));
      const values = [
        "2026-12-09",
        "Juniper Books",
        "-24.50",
        "Groceries",
        "",
        "Savings",
        "USD",
      ];
      const fileName = "xl/worksheets/sheet1.xml";
      const sheet = strFromU8(workbook[fileName]);
      assert.equal(sheet.match(/<row /g).length, 1);
      const cells = values
        .map(
          (value, i) =>
            '<c r="' +
            String.fromCharCode(65 + i) +
            '2" t="inlineStr"><is><t>' +
            value +
            "</t></is></c>",
        )
        .join("");
      workbook[fileName] = strToU8(
        sheet.replace(
          "</sheetData>",
          '<row r="2">' + cells + "</row></sheetData>",
        ),
      );
      await button("Import file").click();
      await button("Try a sample file").click();
      const preview = async (file) => {
        await page.getByLabel("Statement", { exact: true }).setInputFiles(file);
        await button("Preview transactions").click();
        const table = role("table", "File preview");
        await table.getByText("Juniper Books", { exact: true }).waitFor();
        assert.match(await table.innerText(), /Savings.*Groceries/);
      };
      await preview({
        name: "test.xlsx",
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        buffer: Buffer.from(zipSync(workbook)),
      });
      await button("Import 1 transaction").click();
      await button("Import another file").click();
      await preview({
        name: "test.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(csv.toString().trim() + "\n" + values.join(",")),
      });
      assert(!(await role("checkbox", "Include row 2").isChecked()));
      await button("Undo import").click();
      await page
        .getByText("Sample import undone.", { exact: false })
        .first()
        .waitFor();
      await page.goto(base + "transactions");
      await page.setViewportSize({ width, height: width === 390 ? 650 : 720 });
      const books = button("North Books").first();
      await books.click();
      const tags = combo("Tags");
      await tags.fill("Books");
      await tags.press("Enter");
      await button("Remove tag Books", dialog).waitFor();
      await tags.fill("books");
      await tags.press("Enter");
      assert.equal(await dialog.locator(".tag-remove").count(), 1);
      await tags.fill("Weekend");
      await tags.press("Enter");
      await button("Remove tag Books", dialog).click();
      await dialog.locator(".entry-advanced > summary").click();
      const template = dialog.getByLabel("Template name", { exact: true });
      await template.scrollIntoViewIfNeeded();
      await check("transaction-details");
      assert(
        await template.evaluate((field) => {
          const form = field.form;
          const body = form.querySelector(".dialog-body");
          const footer = form.querySelector(".actions").getBoundingClientRect();
          return (
            field.getBoundingClientRect().bottom <= footer.top + 1 &&
            body.getBoundingClientRect().bottom <= footer.top + 1 &&
            footer.bottom <= innerHeight &&
            body.scrollWidth <= body.clientWidth + 1
          );
        }),
        "The last field must be reachable above the visible footer",
      );
      await tags.fill("Reading");
      await button("Save transaction", dialog).click();
      await dialog.waitFor({ state: "hidden" });
      await books.click();
      await button("Remove tag Weekend", dialog).waitFor();
      await button("Remove tag Reading", dialog).waitFor();
      assert.equal(await button("Remove tag Books", dialog).count(), 0);
      await close();
      await page.setViewportSize({ width, height: 910 });
      await button("Add transaction").click();
      await button("Refund", dialog).click();
      await combo("Original purchase").fill("42.50");
      const choice = page.getByRole("option", { name: /Market House/ });
      await choice.waitFor();
      await check("refund");
      await combo("Original purchase").press("Escape");
      await dialog.waitFor();
      await combo("Original purchase").fill("42.50");
      await combo("Original purchase").press("ArrowDown");
      await combo("Original purchase").press("Enter");
      assert.equal(await combo("Payee").inputValue(), "Market House");
      await button("Expense", dialog).click();
      await combo("Match scheduled item").fill("Internet 65");
      await page
        .getByRole("option", { name: /Internet/ })
        .first()
        .click();
      await combo("Match scheduled item").click();
      await page.getByRole("option", { name: "No match" }).click();
      await close();
      await page.route(/\/src\/demo\.ts(\?.*)?$/, async (route) => {
        const response = await route.fetch();
        const source = await response.text();
        await route.fulfill({
          response,
          body:
            source.replace("export function demo(", "function sample(") +
            "\nexport function demo(){const d=sample();d.transactions=Array.from({length:137},(_,i)=>({...d.transactions[0],payee:'Purchase '+String(i+1).padStart(3,'0'),id:'t'+i}));return d;}",
        });
      });
      await page.reload();
      await page.getByText("1–50 of 137").waitFor();
      await button("Next page").click();
      await page.getByText("51–100 of 137").waitFor();
      const quick = page.locator(".quick-category").first();
      await quick.click();
      await page
        .getByRole("combobox", { name: /Category for Purchase/ })
        .fill("dining");
      await role("option", "Dining out").click();
      await button("Undo").click();
      await page.getByText("51–100 of 137").waitFor();
      await role("checkbox", "Select page").check();
      await button("Next page").click();
      await page.getByText("101–137 of 137").waitFor();
      assert(!(await role("checkbox", "Select page").isChecked()));
      await button("Spreadsheet").click();
      await page.locator(".compact-sheet").waitFor();
      await check("sheet");
      const entries = page.locator(
        ".compact-sheet tbody button[aria-label^='Open Purchase']",
      );
      assert.equal(await entries.count(), 37);
      assert.equal(await entries.last().innerText(), "137");
      const payee = (await entries.last().getAttribute("aria-label")).slice(5);
      await entries.last().click();
      assert.equal(await combo("Payee").inputValue(), payee);
      await close();
      await page.getByText("101–137 of 137").waitFor();
      await page.getByLabel("Search transactions").fill("Purchase 123");
      await page.getByText("1–1 of 1").waitFor();
      console.log("Budget redesign checks passed at", width);
    } catch (e) {
      console.error(
        "Errors",
        errors,
        "Current view",
        (await page.locator("body").innerText()).slice(-1300),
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
