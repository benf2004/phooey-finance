// Run from the repository root with Node 24. All browser requests resolve to local files.
import { productFooter } from "../apps/account/src/marketing/footer.ts";
import { chromium, webkit, expect } from "@playwright/test";
import { strict as assert } from "node:assert";
import { readFile, mkdir } from "node:fs/promises";

const pages = [
  ["budget", "budget/", "Track your spending. See what’s left."],
  ["invoicer", "invoicer/", "Create invoices. Track payments."],
  ["finance", "", "See your profit. Plan for taxes."],
  ["pricing", "pricing/", "$15"],
  ["budget-pricing", "budget/pricing/", "$10"],
  ["invoicer-pricing", "invoicer/pricing/", "$15"],
];
const origins = {
  budget: "https://budget.test",
  docs: "https://docs.phooey.foo",
  portal: "https://finance.test",
  marketing: "https://getfinance.test",
  invoicer: "https://getinvoicer.test",
  source: "https://github.com/benf2004/phooey-finance",
};
const previews = {
  budget: ["budget", "plan", "transactions", "reports", "wealth"].map((key) => [
    key,
    origins.budget + "/#demo/" + key,
  ]),
  finance: [
    ["overview", "/dashboard-preview"],
    ["transactions", "/dashboard-preview?view=transactions"],
    ["payees", "/dashboard-preview?view=payees"],
    ["tax", "/dashboard-preview?view=taxes"],
  ],
  invoicer: [
    ["invoices", "/business/assets/invoicer-invoices.png"],
    ["editor", "demo/"],
    ["customers", "/business/assets/invoicer-customers.png"],
    ["branding", "/business/assets/invoicer-branding.png"],
  ],
};
const examples = {
  budget: [
    ["savings", "Monthly contribution"],
    ["scheduled", "Car insurance"],
    ["limits", "Rollover"],
  ],
  finance: [
    ["category", "Paper & Ink"],
    ["split", "Software"],
    ["totals", "$62,576"],
  ],
  invoicer: [
    ["issue", "INV-0024"],
    ["payments", "$850"],
    ["draft", "Juniper Books"],
  ],
};
const out = "test-results/promotions";
await mkdir(out, { recursive: true });
const browser = process.env.BUDGET_WEBKIT
  ? await webkit.launch({ executablePath: process.env.BUDGET_WEBKIT_PATH })
  : await chromium.launch({ channel: "chrome" });
try {
  for (const [name, directory, summary] of pages) {
    const html = (
      await readFile("apps/finance/public/business/" + directory + "index.html", "utf8")
    ).replace("{{footer}}", () => productFooter("budget", { finance: origins.marketing, budget: origins.budget, source: origins.source }))
      .replace(/<footer data-directory="(finance|invoicer)">[\s\S]*?<\/footer>/, (_, product) =>
        productFooter(product, { finance: origins.marketing }))
      .replace(/\{\{(\w+)\}\}/g, (_, key) => origins[key]);
    const page = await browser.newPage({
      reducedMotion: "reduce",
      javaScriptEnabled: name === "invoicer",
    });
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== "https://promo.test") return route.abort();
      if (url.pathname === "/")
        return route.fulfill({ contentType: "text/html", body: html });
      if (!url.pathname.startsWith("/business/")) return route.abort();
      return route.fulfill({ path: "apps/finance/public" + url.pathname });
    });
    await page.goto("https://promo.test/");
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator("h1")).toHaveCount(1);
    assert.doesNotMatch(
      html,
      /self[ -]host|host it myself|host the apps|own Cloudflare account/i,
    );
    await expect(page.locator(".pricing-intro, .intro")).toContainText("30 days");
    assert.doesNotMatch(html, /14[- ]days?/i);
    const pricing = name.endsWith("pricing");
    const productName = name === "pricing" ? "finance" : name.replace("-pricing", "");
    for (const selector of [pricing ? ".wordmark" : ".identity", ".signature"]) {
      const brand = page.locator(selector);
      await expect(brand.getByRole("link", { name: "Phooey home" })).toHaveAttribute("href", "https://phooey.foo/");
      await expect(brand.getByRole("link", { name: productName, exact: true })).toHaveAttribute("href", "/");
    }
    const footerLogo = page.locator("footer .signature img");
    await expect(footerLogo).toHaveAttribute("alt", "phooey!");
    await expect(footerLogo).toBeVisible();
    await footerLogo.evaluate((img) => img.decode());
    const syncPrice = page.locator("#pricing .sync-price");
    if (pricing) {
      await expect(page.getByText("Check bank coverage")).toHaveAttribute("href", "https://beta-bridge.simplefin.org/search-institutions");
    } else if (name === "invoicer") {
      await expect(syncPrice).toHaveCount(0);
    } else {
      await expect(syncPrice).toHaveText("SimpleFIN bank sync +$1.50/month (billed separately)");
      const product = name.startsWith("budget") ? "budget" : "finance";
      const mcp = page.locator("#pricing .mcp-sync");
      await expect(mcp).toHaveText("Sync transactions free via our MCP server.");
      await expect(mcp.locator("a")).toHaveAttribute("href", origins.docs + "/" + product + "/mcp/");
      await expect(syncPrice.locator("a, button")).toHaveCount(0);
    }
    const featured = pricing ? ".plan:first-child .rate b" : "h1";
    await expect(page.locator(featured)).toHaveText(summary);
    if (name === "budget") {
      await expect(page.locator("#pricing .price")).toHaveText("$10 a year");
      assert.doesNotMatch(html, /\$19|all three apps|Add Budget/);
    }
    if (name === "finance") {
      const add = page.getByRole("link", { name: "Add Budget for $4/year" });
      await expect(add).toHaveAttribute("href", "/cloud/signup?next=%2Fcloud%2Faccount%3Fplan%3Dbundle");
    }
    if (name === "finance" || name === "invoicer")
      await expect(page.locator("#pricing .price")).toHaveText("$15 a year");
    if (name === "invoicer") {
      await expect(page.locator("#pricing h2")).toHaveText("Included with Finance");
      await expect(page.locator("#pricing .button")).toHaveAttribute("href", "https://getfinance.phooey.foo/pricing/");
      assert.doesNotMatch(html, /cloud\/signup/);
    }
    if (pricing) {
      const base = productName === "budget" ? "budget" : "finance";
      const plans = page.locator(".plan");
      await expect(plans).toHaveCount(2);
      await expect(plans.first()).toHaveAttribute("data-plan", base);
      await expect(plans.last()).toHaveAttribute("data-plan", "bundle");
      await expect(plans.last().locator("h2")).toHaveText("Budget + Finance + Invoicer");
      await expect(plans.last().locator(".rate b")).toHaveText("$19");
      await expect(plans.last()).toContainText("Save $6/year");
      await expect(plans.first().getByText("MCP")).toHaveAttribute("href", origins.docs + "/" + base + "/mcp/");
      for (const plan of [plans.first(), plans.last()]) {
        const sync = plan.getByRole("listitem").filter({ hasText: "Automatic bank sync via SimpleFIN" });
        await expect(sync).toBeVisible();
        await expect(sync).toContainText("+$1.50/month (billed separately)");
        await expect(sync.getByRole("link")).toHaveAttribute("href", "https://beta-bridge.simplefin.org/");
        await expect(plan.locator(".plan-action")).toBeVisible();
      }
      for (const product of ["Budget", "Finance", "Invoicer"])
        if (product.toLowerCase() !== productName)
          await expect(plans.last().getByRole("link", { name: product, exact: true })).toBeVisible();
    } else {
      await expect(page.locator('header a[href="/pricing/"]')).toHaveText("Pricing");
      await expect(page.locator('#pricing a[href="/pricing/"]')).toBeVisible();
      const screen = page.locator(".screen img:visible");
      await expect(screen).toHaveAttribute("alt", /.+/);
      await screen.evaluate(async (img) => {
        img.loading = "eager";
        await img.decode();
      });
    }
    const checkWidth = async (width) => {
      const extra = await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      );
      assert.equal(extra, 0, name + " overflow at " + width);
    };
    for (const width of [1440, 1280, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({
        colorScheme: width === 1280 || width === 390 ? "dark" : "light",
      });
      await checkWidth(width);
      if (!pricing && name !== "invoicer") await expect(syncPrice).toBeVisible();
      if (pricing) {
        const [first, second] = await page.locator(".plan").evaluateAll(
          (plans) => plans.map((plan) => plan.getBoundingClientRect().top),
        );
        assert.equal(first === second, width >= 768, name + " layout at " + width);
      }
      // Leave room for Chrome's toolbar so the whole page fits in one frame.
      // Otherwise Chrome can repeat tiles when stitching tall screenshots.
      const height = await page.evaluate(
        () => document.documentElement.scrollHeight,
      );
      await page.setViewportSize({ width, height: height + 120 });
      await page.screenshot({
        path: out + "/" + name + "-" + width + ".png",
        clip: { x: 0, y: 0, width, height },
      });
      await page.setViewportSize({ width, height: 900 });
      if (previews[name]) {
        const menu = page.locator(".switcher summary");
        await menu.press("Enter");
        await expect(page.locator(".products")).toBeVisible();
        await checkWidth(width);
        await menu.press("Space");

        // The gallery and examples use native keyboard navigation, even
        // on the Budget and Finance promo hosts where scripts are disabled.
        const screens = previews[name];
        const current = page.locator(".gallery .preview:visible");
        const first = page.locator('label[for="view-' + screens[0][0] + '"]');
        await first.click();
        const active = page.locator('input[name="preview"]:checked');
        for (const [index, [key, href]] of screens.entries()) {
          if (index) await active.press("ArrowRight");
          await expect(active).toHaveValue(key);
          await expect(current.locator(".screen")).toHaveAttribute(
            "href",
            href,
          );
          if (href.endsWith(".png"))
            await expect(current.locator(".screen")).toHaveAttribute(
              "target",
              "_blank",
            );
          const img = current.locator("img");
          await expect(img).toHaveAttribute("alt", /.+/);
          const size = await img.evaluate(async (element) => {
            element.loading = "eager";
            await element.decode();
            return element.naturalWidth;
          });
          assert.equal(size, width <= 610 ? 390 : 1440);
          await checkWidth(width);
        }
        await active.press("ArrowLeft");
        await expect(active).toHaveValue(screens.at(-2)[0]);
        await first.click();
        await expect(active).toHaveValue(screens[0][0]);
        const planning = page.locator(".planning");
        const planningHeight = await planning.evaluate((el) => el.offsetHeight);
        const sample = page.locator(".sample:visible");
        for (const [tool, text] of examples[name]) {
          await page
            .locator(".tool-list label")
            .filter({ has: page.locator('input[value="' + tool + '"]') })
            .click();
          await expect(sample).toContainText(text);
          assert.equal(
            await planning.evaluate((el) => el.offsetHeight),
            planningHeight,
            name + " example panel moves following sections at " + width,
          );
          await checkWidth(width);
        }
      }
      if (name === "budget") {
        await page.locator('label[for="original"]').click();
        await expect(page.locator(".purchase .before").first()).toHaveText(
          "Market House Downtown",
        );
        await expect(page.locator(".purchase .after").first()).toBeHidden();
        await checkWidth(width);
        await page.locator("#original").press("ArrowRight");
        await expect(page.locator(".purchase .after").first()).toBeVisible();
        await expect(page.locator(".purchase .after").first()).toContainText(
          "Groceries",
        );
      }
      if (name === "finance") {
        const cards = page.locator(".period-cards");
        const table = page.locator(".period-table");
        await expect(cards).toBeVisible();
        await expect(table).toBeHidden();
        await page.locator('label[for="table"]').click();
        await expect(cards).toBeHidden();
        await expect(table).toBeVisible();
        await expect(table.locator("tbody tr")).toHaveCount(4);
        await checkWidth(width);
        await page.locator("#table").press("ArrowLeft");
        await expect(cards).toBeVisible();
        await expect(table).toBeHidden();
      }
      if (name === "pricing")
        await expect(page.locator('a[href$="/demo/"]')).toHaveCount(1);
      const faq = page.locator("#faq details").first();
      await faq.locator("summary").click();
      await expect(faq.locator("p")).toBeVisible();
      await checkWidth(width);
      await faq.locator("summary").click();
      await page.evaluate(() => window.scrollTo(0, 0));
    }
    await page.close();
  }
} finally {
  await browser.close();
}
