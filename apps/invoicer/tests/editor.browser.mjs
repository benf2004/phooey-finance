// Run from invoicer after npm run build, using the suite's Playwright installation.
// Serve only local build assets and intercept all API requests with sample data.
import { chromium, expect } from "@playwright/test";
import { preview } from "vite";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const server = await preview({
  configFile: false,
  preview: { host: "127.0.0.1", port: 0 },
  logLevel: "error",
});
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
let browser;
try {
  browser = await chromium.launch(
    existsSync(chromium.executablePath())
      ? {}
      : {
          executablePath:
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        },
  );
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const button = (name) =>
    page.getByRole("button", { name, exact: typeof name === "string" });
  const field = (name) => page.getByLabel(name, { exact: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const settings = {
    currency: "USD",
    locale: "en-US",
    numberPrefix: "INV-",
    nextNumber: 25,
    business: {
      name: "Northline Studio",
      address: "Portland, OR",
      email: "accounts@example.com",
      phone: "",
      taxId: "",
    },
    branding: {
      template: "classic",
      accentColor: "#4b2948",
      font: "sans",
      paper: "letter",
      labels: {},
      showShipping: false,
      showNotes: true,
      showTerms: true,
    },
    defaultPresetId: null,
  };
  const emptyParty = { address: "", email: "", phone: "", taxId: "" };
  const customer = {
    id: "c1",
    party: { ...emptyParty, name: "Cedar & Co.", address: "Salem, OR" },
  };
  const saved = [];
  const apiKeys = [];
  const writes = [];
  let logo;
  let failure = false,
    expired = false,
    conflict = false,
    hold = null;
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const respond = (json, status = 200) => route.fulfill({ status, json });
    if (url.pathname === "/auth/session")
      return respond({ csrfToken: "example" });
    if (!url.pathname.startsWith("/api/v1/")) return route.continue();
    const path = url.pathname.slice("/api/v1".length);
    if (path === "/businesses")
      return respond({
        items: [
          { id: "default", name: settings.business.name },
          { id: "second", name: "Paper Mill" },
        ],
      });
    if (path === "/assets" && request.method() === "POST") {
      logo = request.postDataBuffer();
      return respond({ id: "northline" }, 201);
    }
    if (path === "/assets/northline")
      return route.fulfill({ contentType: "image/png", body: logo });
    if (path === "/settings") return respond({ settings, revision: 1 });
    if (path === "/customers" && request.method() === "GET")
      return respond({
        items: [
          customer,
          {
            id: "c2",
            party: {
              ...customer.party,
              name: "Cedar Trading",
              email: "accounts@cedar.example",
            },
          },
          { id: "c3", party: { ...customer.party, name: "Elm Studio" } },
          { id: "c4", party: { ...customer.party, name: "Fir Press" } },
          { id: "c5", party: { ...customer.party, name: "Maple House" } },
        ],
        total: 5,
      });
    if (path === "/presets")
      return respond({
        items: [
          {
            id: "test",
            name: "Letterhead",
            branding: settings.branding,
            revision: 1,
          },
        ],
        total: 1,
      });
    if (path === "/keys") {
      const business = request.headers()["x-business-id"];
      if (request.method() === "POST") {
        const { name, scope } = request.postDataJSON();
        const key = {
          id: String(apiKeys.length + 1),
          name,
          scope,
          business,
          prefix: "sample_prefix",
        };
        apiKeys.push(key);
        return respond({ ...key, key: "sample_prefix_test_secret" });
      }
      return respond({ items: apiKeys.filter((k) => k.business === business) });
    }
    if (path.startsWith("/keys/") && request.method() === "DELETE") {
      const index = apiKeys.findIndex((k) => "/keys/" + k.id === path);
      if (index < 0) return respond({}, 404);
      apiKeys.splice(index, 1);
      return respond({ ok: true });
    }
    if (path === "/invoices" && request.method() === "GET") {
      const status = url.searchParams.get("status"),
        query = url.searchParams.get("q");
      const items = saved.filter(
        (invoice) =>
          request.headers()["x-business-id"] === "default" &&
          (status === "all" ||
            status === invoice.status ||
            (status === "overdue" && invoice.overdue)) &&
          invoice.document.billTo.name
            .toLowerCase()
            .includes(query.toLowerCase()),
      );
      return respond({ items, total: items.length });
    }
    if (path.startsWith("/invoices/") && request.method() === "GET")
      return respond(saved.find((item) => path === "/invoices/" + item.id));
    const body = request.postDataJSON();
    writes.push({
      method: request.method(),
      path,
      body,
      key: request.headers()["idempotency-key"],
    });
    if (hold) await hold;
    if (expired) {
      expired = false;
      return respond(
        { error: { message: "Session expired", code: "unauthorized" } },
        401,
      );
    }
    if (failure) {
      failure = false;
      return respond(
        { error: { message: "Connection interrupted", code: "test" } },
        503,
      );
    }
    if (conflict || (saved.length && saved[0].revision !== body.revision))
      return respond(
        { error: { message: "Changed", code: "revision_conflict" } },
        409,
      );
    if (path === "/invoices/first/issue") {
      Object.assign(saved[0], {
        status: "issued",
        number: "INV-0024",
        overdue: true,
        revision: saved[0].revision + 1,
      });
      saved[0].document.invoiceNumber = "INV-0024";
      return respond(saved[0]);
    }
    if (!["/invoices", "/invoices/first"].includes(path))
      return respond({}, 404);
    const { status, revision, ...doc } = body;
    const lines = doc.items.map((item) =>
      Math.round(Number(item.quantity) * Number(item.rate) * 100),
    );
    const total = lines.reduce((a, b) => a + b, 0),
      amountPaid = Math.round(Number(doc.amountPaid) * 100);
    saved[0] = {
      id: "first",
      status: "draft",
      document: doc,
      number: "",
      revision: (revision || 0) + 1,
      archivedAt: null,
      totals: { lines, total, balanceDue: total - amountPaid, amountPaid },
    };
    return respond(saved[0], revision ? 200 : 201);
  });
  const shot = async (name) => {
    if (process.env.INVOICER_SNAPSHOTS)
      await page.screenshot({
        path: `${process.env.INVOICER_SNAPSHOTS}/${name}.png`,
      });
  };
  async function checkWidth(width) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(width);
  }
  await page.goto(origin);
  await button("New invoice").click();
  await page.setViewportSize({ width: 390, height: 660 });
  const optionsTrigger = button("Invoice options");
  await optionsTrigger.click();
  const optionsDialog = page.getByRole("dialog", { name: "Invoice options" });
  await expect(
    optionsDialog.getByRole("button", { name: "Currency" }),
  ).toHaveText("USD");
  await shot("mobile-invoice-options");
  await page.keyboard.press("Escape");
  await expect(optionsDialog).not.toBeVisible();
  await expect(optionsTrigger).toBeFocused();
  await button("Choose customer").click();
  const menu = await page
    .locator(".picker-menu")
    .evaluate((el) => el.getBoundingClientRect().toJSON());
  const navTop = await page
    .locator(".mobile-tabs")
    .evaluate((el) => el.getBoundingClientRect().top);
  const toolbarBottom = await page
    .locator(".editor-bar")
    .evaluate((el) => el.getBoundingClientRect().bottom);
  expect(menu.bottom).toBeLessThanOrEqual(navTop);
  expect(menu.top).toBeGreaterThanOrEqual(toolbarBottom);
  await shot("mobile-customer-picker");
  await page.keyboard.press("Escape");
  await expect(button("Choose customer")).toBeFocused();
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(() => document.fonts.ready);
  const customerLabel = button("Choose customer").locator("span").last();
  expect(
    await customerLabel.evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await button("Choose customer").click();
  await field("Search customers").fill("accounts@cedar");
  await expect(
    page.getByRole("option", { name: /Cedar Trading/ }),
  ).toContainText("accounts@cedar.example");
  await page.keyboard.press("Escape");
  await expect(button("Choose customer")).toBeFocused();
  await button("Choose customer").press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(field("Bill to")).toHaveValue(/Cedar/);
  await button("Currency").click();
  await field("Search currency").fill("yen");
  await page.keyboard.press("Enter");
  await expect(button("Currency")).toHaveText("JPY");
  await button("Currency").click();
  await field("Search currency").fill("USD");
  await page.keyboard.press("Enter");
  await page.getByText("Branding & format", { exact: true }).click();
  await button("Branding preset").click();
  await expect(
    page.getByRole("option", { name: "Letterhead" }).locator(".picker-swatch"),
  ).toBeVisible();
  await page.getByRole("option", { name: "Letterhead" }).click();
  await page.getByText("Branding & format", { exact: true }).click();
  // Draw a fictional client's logo in the test, then use the real image upload.
  const mark = await page.evaluate(async () => {
    await document.fonts.load('bold 62px "DM Sans"');
    const canvas = document.createElement("canvas");
    canvas.width = 490;
    canvas.height = 150;
    const c = canvas.getContext("2d");
    c.fillStyle = "#ee9672";
    c.beginPath();
    c.arc(103, 47, 27, 0, Math.PI * 2);
    c.fill();
    c.strokeStyle = "#4b2948";
    c.lineWidth = 18;
    c.lineCap = "round";
    c.lineJoin = "round";
    c.stroke(new Path2D("M15 111 L56 27 L100 111 L134 69"));
    c.fillStyle = "#4b2948";
    c.font = 'bold 67px "DM Sans"';
    c.fillText("Northline", 166, 79);
    c.font = 'bold 30px "DM Sans"';
    c.fillText("S  T  U  D  I  O", 171, 121);
    return canvas.toDataURL().split(",")[1];
  });
  await field("Upload logo").setInputFiles({
    name: "northline.png",
    mimeType: "image/png",
    buffer: Buffer.from(mark, "base64"),
  });
  await expect(page.getByAltText("Invoice logo")).toBeVisible();
  await field("Invoice date").fill("2026-11-12");
  await field("Due date").fill("2026-12-12");
  await field("Payment terms").fill("Net 30");
  await field("Item 1 description").fill("Design consultation");
  await field("Item 1 quantity").fill("8");
  await field("Item 1 rate").fill("125");
  await button("Add line item").click();
  await field("Item 2 description").fill("Print files");
  await field("Item 2 rate").fill("250");
  await field("Amount paid").fill("400");
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot("draft");
  await button("Preview PDF").click();
  await expect(page.locator(".pdf-page").first()).toBeVisible({
    timeout: 15000,
  });
  await expect(page.locator(".pdf-page").first()).toContainText("850");
  const download = page.waitForEvent("download");
  await button("Download PDF").click();
  const bytes = await readFile(await (await download).path());
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  const task = getDocument({
    data: Uint8Array.from(bytes),
    useSystemFonts: true,
  });
  const pdf = await task.promise;
  expect(pdf.numPages).toBe(await page.locator(".pdf-page").count());
  const downloaded = await (await pdf.getPage(1)).getTextContent();
  const text = downloaded.items.map((item) => item.str || "").join(" ");
  expect(text).toBe(await page.locator(".pdf-page").first().textContent());
  expect(text).toContain("Northline Studio");
  expect(text).toContain("Cedar & Co.");
  expect(text).toContain("850.00");
  expect(text).not.toMatch(/demo/i);
  await task.destroy();
  await button("Edit invoice").click();
  expect(writes).toHaveLength(0);
  await button("Save draft").click();
  const state = page.locator(".save-state");
  await expect(state).toHaveText("Saved");
  expect(writes[0].key).toBeTruthy();
  expect(writes[0].body.status).toBe("draft");
  await page.evaluate(() => window.scrollTo(0, 0));
  if (process.env.PHOOEY_PROMO_SHOTS === "1") {
    const { captureInvoicer } =
      await import("../../../tests/invoice-promo-shots.mjs");
    await captureInvoicer(page, origin, saved[0], settings);
  }

  let release;
  hold = new Promise((resolve) => {
    release = resolve;
  });
  await field("Item 1 quantity").fill("7");
  await expect.poll(() => writes.length).toBe(2);
  await field("Item 1 quantity").fill("8");
  release();
  hold = null;
  await expect.poll(() => writes.length).toBe(3);
  await expect(state).toHaveText("Saved");
  expect(
    writes.slice(1).map((w) => [w.body.revision, w.body.items[0].quantity]),
  ).toEqual([
    [1, "7"],
    [2, "8"],
  ]);
  await field("Item 1 quantity").fill("");
  await expect(button("Save draft")).toBeDisabled();
  await expect(page.locator(".inline-error")).toBeVisible();
  failure = true;
  await field("Item 1 quantity").fill("8");
  await button("Retry").click();
  await expect(state).toHaveText("Saved");
  expect(writes.at(-1).body.revision).toBe(writes.at(-2).body.revision);
  expired = true;
  await field("Item 2 description").fill("Press-ready print files");
  await expect(
    page.getByRole("dialog", { name: "Your session expired" }),
  ).toBeVisible();
  await button("Reconnect").click();
  await expect(
    page.getByRole("status").filter({ hasText: "Reconnected." }),
  ).toBeVisible();
  await button("Dismiss notification").click();
  await expect(field("Item 2 description")).toHaveValue(
    "Press-ready print files",
  );
  await button("Retry").click();
  await expect(state).toHaveText("Saved");
  expect(saved[0].document.items[1].description).toBe(
    "Press-ready print files",
  );
  conflict = true;
  await field("Item 1 description").fill("Changed locally");
  await expect(page.getByText("This invoice changed elsewhere.")).toBeVisible();
  await expect(field("Item 1 description")).toHaveValue("Changed locally");
  await expect(button("Issue invoice")).toBeDisabled();
  conflict = false;
  page.once("dialog", (dialog) => dialog.accept());
  await button("Reload").click();
  await expect(field("Item 1 description")).toHaveValue("Design consultation");
  for (const width of [320, 390, 768, 1081, 1280]) {
    await checkWidth(width);
    await shot(`editor-${width}`);
  }
  await button("Issue invoice").click();
  await button("Keep editing").click();
  expect(saved[0].status).toBe("draft");
  await page
    .getByRole("textbox", { name: "Notes", exact: true })
    .fill("Thank you!");
  await button("Issue invoice").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Issue invoice" })
    .click();
  await expect(page.getByRole("heading", { name: "INV-0024" })).toBeVisible();
  await expect(field("Item 1 rate")).toBeDisabled();
  await button("Dismiss notification").click();
  expect(writes.at(-1).path).toBe("/invoices/first/issue");
  expect(writes.at(-2).body.notes).toBe("Thank you!");
  await button("All invoices").click();
  await field("Search invoices").fill("Cedar");
  await button("Overdue").click();
  const row = button(/Preview INV-0024/);
  await row.click();
  const panel = page.getByRole("dialog", { name: "Invoice preview" });
  await expect(panel).toContainText("$850.00");
  await expect(panel).toContainText("$400.00");
  await expect(panel).toContainText("$1,250.00");
  await shot("preview");
  await page.getByRole("link", { name: "INV-0024" }).click();
  await button("All invoices").click();
  await expect(panel).toBeVisible();
  await expect(field("Search invoices")).toHaveValue("Cedar");
  await expect(button("Overdue")).toHaveAttribute("aria-pressed", "true");
  await checkWidth(390);
  await expect(page.locator(".invoice-preview:modal")).toBeVisible();
  await shot("drawer");
  await page.keyboard.press("Escape");
  await expect(panel).not.toBeVisible();
  await expect(row).toBeFocused();
  await page.emulateMedia({ colorScheme: "dark" });
  await shot("mobile-dark");
  await field("Business").selectOption("second");
  await expect(field("Search invoices")).toHaveValue("");
  await expect(row).not.toBeVisible();
  await page.getByRole("link", { name: "Customers", exact: true }).click();
  await expect(button("Edit Cedar & Co.")).toBeVisible();
  await checkWidth(320);
  await shot("customers");
  await button("Add customer").click();
  await field("Name").fill("New customer");
  failure = true;
  await button("Save customer").click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
    "Connection interrupted",
  );
  await page.keyboard.press("Escape");

  async function viaMore(name) {
    await button("More").click();
    await page
      .getByRole("dialog")
      .getByRole("link", { name, exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
    await checkWidth(320);
  }
  await viaMore("Branding presets");
  await expect(page.getByRole("heading", { name: "Letterhead" })).toBeVisible();
  await shot("presets");
  await button("New preset").click();
  await expect(field("Preset name")).toBeVisible();
  await shot("preset-modal");
  await page.keyboard.press("Escape");
  await viaMore("Business settings");
  await expect(field("Name")).toHaveValue(settings.business.name);
  await shot("settings");
  await viaMore("API & MCP");
  await expect(button("Create key")).toBeVisible();
  await expect(page.locator(".empty-keys")).toBeVisible();
  await shot("api");
  const tab = (name) => page.getByRole("tab", { name });
  await expect(tab("API keys")).toHaveAttribute("aria-selected", "true");
  await expect(
    page.getByRole("link", { name: "API reference" }),
  ).toHaveAttribute("href", "/api/v1/docs");
  await tab("API keys").press("ArrowRight");
  await expect(tab("MCP setup")).toBeFocused();
  await expect(page.locator(".mcp-endpoint code")).toHaveText(origin + "/mcp");
  await tab("MCP setup").press("ArrowRight");
  await expect(tab("Code examples")).toBeFocused();
  for (const action of ["Render PDF", "Save draft"]) {
    await button(action).click();
    for (const language of ["cURL", "JavaScript", "Python"]) {
      await button(language).click();
      const code = page.locator("pre code");
      await expect(code).toContainText("INVOICER_API_KEY");
      await expect(code).not.toContainText("sample_prefix_test_secret");
      await expect(code).toContainText(
        action === "Render PDF" ? "/api/v1/render" : "/api/v1/invoices",
      );
      if (action === "Save draft")
        await expect(code).toContainText("INVOICER_IDEMPOTENCY_KEY");
      await checkWidth(320);
    }
  }
  await shot("api-examples");
  await page.evaluate(() =>
    Object.defineProperty(navigator, "clipboard", { value: undefined }),
  );
  async function newKey(name, write = false) {
    await button("Create key").click();
    await field("Key name").fill(name);
    await expect(page.getByRole("combobox", { name: "Access" })).toHaveValue(
      "read",
    );
    if (write)
      await page
        .getByRole("combobox", { name: "Access" })
        .selectOption("write");
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Create key" })
      .click();
    await expect(page.locator(".key-reveal")).toContainText(
      "sample_prefix_test_secret",
    );
  }
  await newKey("Billing assistant", true);
  await checkWidth(320);
  await shot("api-reveal");
  await button("Copy key").click();
  await expect(page.getByRole("alert")).toContainText("Clipboard unavailable");
  await button("Dismiss notification").click();
  await button("Dismiss").click();
  await expect(page.locator(".key-list")).toContainText("Read and write");
  await expect(page.locator("body")).not.toContainText(
    "sample_prefix_test_secret",
  );
  await newKey("Lookup");
  await field("Business").selectOption("default");
  await expect(tab("API keys")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(
    "sample_prefix_test_secret",
  );
  await expect(page.locator(".empty-keys")).toBeVisible();
  await field("Business").selectOption("second");
  await expect(page.locator(".key-list")).toContainText("Read only");
  page.once("dialog", (dialog) => dialog.dismiss());
  await button("Revoke Lookup").click();
  expect(apiKeys).toHaveLength(2);
  page.once("dialog", (dialog) => dialog.accept());
  await button("Revoke Lookup").click();
  await expect(button("Revoke Lookup")).toHaveCount(0);
  expect(apiKeys).toHaveLength(1);
  await expect(page.locator('a[href*="github.com"]')).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "AGPL-3.0 license" }),
  ).toHaveAttribute("href", "/LICENSE.txt");

  await checkWidth(1440);
  await button("Collapse sidebar").click();
  await page.getByRole("link", { name: "Invoices", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "No invoices yet" }),
  ).toBeVisible();
  await button("New invoice").click();
  await field("Item 1 description").fill("Keep me");
  page.once("dialog", (dialog) => dialog.dismiss());
  await field("Business").selectOption("default");
  await expect(field("Business")).toHaveValue("second");
  await expect(field("Item 1 description")).toHaveValue("Keep me");
  page.once("dialog", (dialog) => dialog.accept());
  await field("Business").selectOption("default");
  await expect(row).toBeVisible();
  await expect(field("Search invoices")).toHaveValue("");
  await expect(button("All invoices")).toHaveAttribute("aria-pressed", "true");
  await shot("collapsed");
  for (let i = 1; i < 20; i++)
    saved.push({ ...saved[0], id: "copy" + i, number: "INV-" + (1000 + i) });
  await button("Overdue").click();
  const last = page.getByRole("link", { name: "INV-1019", exact: true });
  await last.scrollIntoViewIfNeeded();
  const position = await page.evaluate(() => window.scrollY);
  expect(position).toBeGreaterThan(0);
  await last.click();
  await expect(page.getByRole("heading", { name: "INV-1019" })).toBeVisible();
  await page.goBack();
  await expect(last).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(position);
  await expect(button("Overdue")).toHaveAttribute("aria-pressed", "true");
  expect(errors).toEqual([]);
  console.log("Invoicer browser checks passed.");
} finally {
  await browser?.close();
  await server.close();
}
