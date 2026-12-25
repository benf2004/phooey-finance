// Run with Node 24 from invoicer/ after a root build.
// Route the actual public assets on both the marketing domain and local preview path.
import { chromium, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const assets = process.env.PUBLIC_ASSETS || "../../dist/client";
const browser = await chromium.launch(
  existsSync(chromium.executablePath()) ? {} : { channel: "chrome" },
);
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      colorScheme: width === 390 ? "dark" : "light",
      hasTouch: width === 390,
      reducedMotion: "reduce",
    });
    const origin = "https://promo.test";
    const base = origin + (width === 390 ? "/business/invoicer/" : "/");
    const demo = base + "demo/";
    const errors = [];
    const requests = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.url().startsWith("blob:")) return route.continue();
      if (
        url.origin !== origin ||
        req.method() !== "GET" ||
        !(
          url.pathname === "/" ||
          url.href === demo ||
          /^\/business\/(assets|fonts|invoicer)\//.test(url.pathname)
        )
      ) {
        errors.push(req.method() + " " + url.href);
        return route.abort();
      }
      requests.push(url.pathname);
      const file =
        url.href === demo
          ? "/business/invoicer/demo/index.html"
          : url.pathname === "/" || url.pathname === "/business/invoicer/"
            ? "/business/invoicer/index.html"
            : url.pathname;
      await route.fulfill({ path: assets + file });
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const field = (name) => page.getByLabel(name, { exact: true });
    async function checkWidth() {
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBe(0);
    }
    async function shot(name) {
      if (process.env.INVOICER_SNAPSHOTS)
        await page.screenshot({
          path:
            process.env.INVOICER_SNAPSHOTS +
            "/public-" +
            width +
            "-" +
            name +
            ".png",
        });
    }
    await page.goto(base);
    await page.evaluate(() => document.fonts.ready);
    await shot("hero");
    await expect(page.locator("#invoice-demo")).toHaveCount(0);
    expect(requests.some((path) => path.includes("/invoice-demo/"))).toBe(
      false,
    );
    const cta = page.locator('.launch a[href="demo/"]');
    await expect(cta).toHaveAccessibleName("Try the demo");
    if (width === 390) await cta.tap();
    else await cta.press("Enter");
    await expect(page).toHaveURL(demo);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Invoice demo",
    );
    await expect(page.locator(".gallery, .launch")).toHaveCount(0);
    await expect(field("Item 1 quantity")).toHaveValue("8");
    await field("Item 1 quantity").fill("12");
    await page.goBack();
    await expect(page).toHaveURL(base);
    await page.goForward();
    await expect(page).toHaveURL(demo);
    await expect(field("Item 1 quantity")).toHaveValue("8");
    await expect(page.getByRole("link", { name: "Phooey home" })).toHaveAttribute(
      "href",
      "https://phooey.foo/",
    );
    await expect(page.getByRole("link", { name: "invoicer", exact: true })).toHaveAttribute("href", "../");
    await page.getByRole("link", { name: "Back to Phooey Invoicer" }).click();
    await expect(page).toHaveURL(base);
    await page.locator('label[for="view-editor"]').click();
    await page.locator('.gallery .screen[href="demo/"]').click();
    await expect(page).toHaveURL(demo);
    await page.goto(base + "#editor");
    await expect(page).toHaveURL(demo);
    await page.reload();
    await expect(field("Item 1 quantity")).toHaveValue("8");
    await expect(page.locator(".demo-total")).toContainText("$850.00");
    await expect(button("Choose customer")).toHaveCount(0);
    await expect(button("Save draft")).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await shot("editor");
    await checkWidth();
    await field("Item 1 quantity").fill("10");
    await expect(page.locator(".demo-total")).toContainText("$1,100.00");
    await field("Upload logo").setInputFiles({
      name: "logo.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        await page.evaluate(() => {
          const canvas = document.createElement("canvas");
          canvas.width = 190;
          canvas.height = 70;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#4b2948";
          ctx.font = "bold 30px sans-serif";
          ctx.fillText("Northline", 10, 45);
          return canvas.toDataURL().split(",")[1];
        }),
        "base64",
      ),
    });
    await expect(page.getByAltText("Invoice logo")).toBeVisible();
    expect(
      requests.some((url) => url.endsWith(".ttf") || /\/pdf[-.]/.test(url)),
    ).toBe(false);
    await button("Preview PDF").click();
    const pages = page.locator(".pdf-page");
    await expect(pages.first()).toContainText("$1,100.00", { timeout: 15000 });
    await expect(pages.first()).toContainText("DEMO");
    await checkWidth();
    await shot("pdf");
    if (process.env.INVOICER_SNAPSHOTS) {
      await page.setViewportSize({ width, height: 1250 });
      await pages.first().screenshot({
        path:
          process.env.INVOICER_SNAPSHOTS + "/public-" + width + "-sheet.png",
      });
      await page.setViewportSize({ width, height: 900 });
    }
    async function comparePdf(multiple = false) {
      const download = page.waitForEvent("download");
      await button("Download PDF").click();
      const file = await download;
      if (process.env.INVOICER_SNAPSHOTS && width === 1440)
        await file.saveAs(
          process.env.INVOICER_SNAPSHOTS +
            (multiple ? "/demo-a4.pdf" : "/demo-letter.pdf"),
        );
      const bytes = await readFile(await file.path());
      const task = getDocument({
        data: Uint8Array.from(bytes),
        useSystemFonts: true,
      });
      const pdf = await task.promise;
      if (multiple) expect(pdf.numPages).toBeGreaterThan(1);
      for (let i = 1; i <= pdf.numPages; i++) {
        const pdfPage = await pdf.getPage(i);
        const content = await pdfPage.getTextContent();
        const text = content.items.map((item) => item.str || "").join(" ");
        const mark = content.items.find((item) => item.str === "DEMO");
        expect(mark).toBeDefined();
        const sheet = pdfPage.getViewport({ scale: 1 });
        // A small stamp in the center should fail this check.
        expect(mark.width).toBeGreaterThan(sheet.width);
        expect(mark.transform[1]).toBeCloseTo(mark.transform[0]);
        await expect(pages.nth(i - 1)).toHaveText(text);
      }
      await expect(pages).toHaveCount(pdf.numPages);
      await task.destroy();
    }
    await comparePdf();
    await button("Edit invoice").click();
    await field("Item 1 quantity").fill("-4");
    await expect(button("Download PDF")).toBeDisabled();
    await expect(button("Preview PDF")).toBeDisabled();
    await field("Item 1 quantity").fill("10");
    await button("Discount").click();
    await page
      .getByRole("textbox", { name: "Discount", exact: true })
      .fill("10");
    await expect(page.locator(".demo-total")).toContainText("$950.00");
    await button("Currency").click();
    await field("Search currency").fill("euro");
    await page.keyboard.press("Enter");
    await expect(button("Currency")).toHaveText("EUR");
    await page.getByText("Branding & format", { exact: true }).click();
    await button("Modern").click();
    await page.getByRole("combobox", { name: "Paper size" }).selectOption("a4");
    await checkWidth();
    await page
      .getByRole("textbox", { name: "Notes", exact: true })
      .fill("Thank you for the opportunity to work together. ".repeat(125));
    await button("Preview PDF").click();
    await expect(pages.first()).toContainText("950.00", { timeout: 15000 });
    await comparePdf(true);
    await button("Reset").click();
    await expect(field("Item 1 quantity")).toHaveValue("8");
    await expect(page.getByAltText("Invoice logo")).toHaveCount(0);
    await expect(page.locator(".demo-total")).toContainText("$850.00");
    await page.setViewportSize({ width: 320, height: 800 });
    await checkWidth();
    await shot("narrow");
    expect(errors).toEqual([]);
    await page.close();
  }
  console.log("Public invoice editor checks passed.");
} finally {
  await browser.close();
}
