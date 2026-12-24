// Run after npm --prefix apps/budget run build. Synthetic demo, no network.
import { chromium } from "@playwright/test";
import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 920 },
    acceptDownloads: true,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://budget.test") return route.abort();
    return route.fulfill({
      path:
        "budget/dist" + (url.pathname === "/" ? "/index.html" : url.pathname),
    });
  });
  page.setDefaultTimeout(5000);
  await page.goto("https://budget.test/#demo/settings");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Data").click();
  async function download(name) {
    const promise = page.waitForEvent("download");
    await button(name).click();
    const d = await promise;
    return {
      name: d.suggestedFilename(),
      mimeType: "application/octet-stream",
      buffer: await readFile(await d.path()),
    };
  }
  const backup = await download("Download backup");
  const json = JSON.parse(backup.buffer.toString());
  assert.equal(json.version, 2);
  const collections = [
    "budgets",
    "envelopes",
    "allocations",
    "reviews",
    "funding",
  ];
  for (const key of collections) assert(Array.isArray(json.data[key]));
  // Add foreign-currency accounts through the same preview and guarded restore
  // used by the demo. Reimporting their Excel rows should detect exact matches.
  const date = json.data.settings.schedule.anchor;
  for (const [currency, precision, amount] of [
    ["JPY", 0, -1100],
    ["BHD", 3, -5977],
  ]) {
    json.data.accounts.push({
      id: currency,
      name: currency,
      kind: "cash",
      currency,
      precision,
      date,
      balance: 15000,
    });
    json.data.transactions.unshift({
      id: "mixed-" + currency,
      accountId: currency,
      payee: "Sample " + currency,
      date,
      amount,
      type: "expense",
    });
  }
  backup.buffer = Buffer.from(JSON.stringify(json));
  await page.getByLabel("Restore from a file").setInputFiles(backup);
  await page.getByText(/4 new · 0 changed · 0 removed/).waitFor();
  await page.getByLabel("Type RESTORE to confirm").fill("RESTORE");
  await button("Restore backup").click();
  await button("Restore backup").waitFor({ state: "hidden" });
  const fresh = JSON.parse(
    (await download("Download backup")).buffer.toString(),
  );
  assert.equal(fresh.version, 2);
  for (const key of collections)
    assert.deepEqual(fresh.data[key], json.data[key]);
  const find = (code) =>
    fresh.data.transactions.find((t) => t.accountId === code)?.amount;
  assert.equal(find("JPY"), -1100);
  assert.equal(find("BHD"), -5977);
  const xlsx = await download("Excel");
  await button("Import file").click();
  await button("Try a sample file").click();
  await page.getByLabel("Statement", { exact: true }).setInputFiles(xlsx);
  await button("Preview transactions").click();
  await page.getByText("Already imported", { exact: true }).first().waitFor();
  const summary = await page
    .getByText(/of \d+ selected/)
    .first()
    .textContent();
  assert.match(summary, /^0 of \d+ selected/);
  assert.equal(await page.getByText(/0 invalid/).count(), 1);
  const seen = new Set();
  for (let i = 0; i < Math.ceil(fresh.data.transactions.length / 25); i++) {
    const table = page.getByRole("table", { name: "File preview" });
    for (const code of ["JPY", "BHD"]) {
      const entry = table
        .getByRole("row")
        .filter({ hasText: "Sample " + code });
      if (await entry.count()) {
        await entry.getByText("Already imported", { exact: true }).waitFor();
        seen.add(code);
      }
    }
    if (seen.size === 2 || !(await button("Next").isEnabled())) break;
    await button("Next").click();
  }
  assert.deepEqual(seen, new Set(["JPY", "BHD"]));
  await button("Close").click();
  await page.getByLabel("Restore from a file").setInputFiles(backup);
  await page.getByText(/0 new · 0 changed · 0 removed/).waitFor();
  await button("Cancel").last().click();
  // A genuine v1 file with no planning collections should merge into a v2
  // household without removing its envelope history or changing its names.
  const legacy = {
    format: json.format,
    version: 1,
    data: {
      settings: { ...json.data.settings },
      accounts: json.data.accounts.filter((a) => a.id === "JPY"),
      transactions: [
        {
          id: "legacy-row",
          accountId: "JPY",
          date,
          amount: -5,
          payee: "Legacy",
          type: "expense",
        },
      ],
      categories: [],
      targets: [],
      overrides: [],
      rules: [],
      bills: [],
      observations: [],
    },
  };
  delete legacy.data.settings.activated;
  await page
    .getByLabel("Restore from a file")
    .setInputFiles({ ...backup, buffer: Buffer.from(JSON.stringify(legacy)) });
  await page.getByText(/1 new · 0 changed · 0 removed/).waitFor();
  await page.getByLabel("Type RESTORE to confirm").fill("RESTORE");
  await button("Restore backup").click();
  await button("Restore backup").waitFor({ state: "hidden" });
  const restored = JSON.parse(
    (await download("Download backup")).buffer.toString(),
  );
  assert(restored.data.transactions.some((t) => t.id === "legacy-row"));
  for (const key of collections)
    assert.deepEqual(restored.data[key], fresh.data[key]);
  assert.deepEqual(errors, []);
  console.log("Budget demo v1 merge, v2 JSON and XLSX round trips passed.");
} finally {
  await browser.close();
}
