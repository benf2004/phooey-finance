// Called by the existing isolated Invoicer browser fixture with PHOOEY_PROMO_SHOTS=1.
// The extra page shares its local API mocks. No production or user records are used.
import { fileURLToPath } from "node:url";
import { expect } from "@playwright/test";

export async function captureInvoicer(editor, origin, draft, settings) {
  const customers = [
    ["Cedar & Co.", "Salem, OR", "cedar"],
    ["Fieldwork Studio", "Seattle, WA", "fieldwork"],
    ["Juniper Books", "Bend, OR", "juniper"],
    ["Maple Press", "Vancouver, WA", "maple"],
    ["River Coffee", "Eugene, OR", "river"],
    ["Tern Design", "Portland, OR", "tern"],
  ].map(([name, address, email], index) => ({
    id: "customer-" + index,
    revision: 1,
    party: { name, address, email: "accounts@" + email + ".example" },
  }));
  // The list is a December 15 snapshot. Cedar & Co. matches the public editor.
  const invoices = [
    [2, "draft", 20, 750],
    [1, "issued", 18, 2400],
    [5, "paid", 17, 1850],
    [0, "issued", 12, 1250],
    [4, "paid", 9, 645],
    [3, "issued", 7, 960],
  ].map(([client, status, day, dollars], index) => {
    const number = status === "draft" ? "" : "INV-00" + (27 - index);
    const total = dollars * 100;
    const amountPaid = status === "paid" ? total : client === 0 ? 40000 : 0;
    const date = String(day).padStart(2, "0");
    return {
      ...draft,
      id: "invoice-" + index,
      status,
      number,
      overdue: status === "issued" && day < 15,
      document: {
        ...draft.document,
        invoiceNumber: number,
        billTo: customers[client].party,
        date: "2026-11-" + date,
        dueDate: "2026-12-" + date,
        amountPaid: String(amountPaid / 100),
      },
      totals: { total, amountPaid, balanceDue: total - amountPaid },
    };
  });
  const presets = [
    ["Letterhead", "classic", "#4b2948", "sans", "letter"],
    ["Modern", "modern", "#087d77", "serif", "letter"],
    ["International", "modern", "#3155bd", "mono", "a4"],
    ["Print studio", "modern", "#b5452b", "sans", "letter"],
    ["Consulting", "classic", "#243850", "mono", "letter"],
    ["Publishing", "classic", "#8558ad", "serif", "a4"],
  ].map(([name, template, accentColor, font, paper], index) => ({
    id: "preset-" + index,
    name,
    revision: 1,
    branding: { ...settings.branding, template, accentColor, font, paper },
  }));

  const page = await editor.context().newPage();
  for (const [path, items] of Object.entries({ invoices, customers, presets }))
    await page.route(origin + "/api/v1/" + path + "**", (route) =>
      route.fulfill({ json: { items, total: items.length } }),
    );
  await page.route(origin + "/api/v1/settings", (route) =>
    route.fulfill({
      json: {
        settings: { ...settings, defaultPresetId: presets[0].id },
        revision: 1,
      },
    }),
  );
  const desktop = editor.viewportSize();
  try {
    for (const width of [1440, 390]) {
      const size = { width, height: width === 390 ? 796 : 900 };
      const capture = async (tab, name) => {
        await tab.evaluate(() => document.fonts.ready);
        await expect
          .poll(() => tab.evaluate(() => document.documentElement.scrollWidth))
          .toBeLessThanOrEqual(width);
        const file = name + (width === 390 ? "-mobile" : "") + ".png";
        await tab.screenshot({
          path: fileURLToPath(
            new URL("../apps/finance/public/business/assets/" + file, import.meta.url),
          ),
          animations: "disabled",
        });
      };
      await editor.setViewportSize(size);
      await capture(editor, "invoice-editor");
      await page.setViewportSize(size);
      for (const [path, key, ready] of [
        ["/", "invoices", ".invoice-rows"],
        ["/customers", "customers", ".customer-card"],
        ["/presets", "branding", ".preset-card"],
      ]) {
        await page.goto(origin + path);
        await page.locator(ready).first().waitFor({ timeout: 7000 });
        await capture(page, "invoicer-" + key);
      }
    }
  } finally {
    await page.close();
    await editor.setViewportSize(desktop);
  }
}
