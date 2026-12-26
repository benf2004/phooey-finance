// Run after npm run build. The Worker, D1 database and sign-in are disposable.
import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";

const origin = "http://127.0.0.1";
const key = randomBytes(32).toString("hex");
const worker = await build({
  entryPoints: ["src/worker.ts"],
  bundle: true,
  write: false,
  platform: "browser",
  format: "esm",
  external: ["node:*", "cloudflare:*"],
});
const mf = new Miniflare(
  convertV4MiniflareOptions({
    modules: true,
    script: worker.outputFiles[0].text,
    compatibilityDate: "2026-11-12",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: { DB: "budget-test" },
    r2Buckets: ["FILES"],
    queueProducers: { JOBS: "jobs" },
    outboundService: () =>
      new Response("External requests disabled", { status: 403 }),
    bindings: {
      ADMIN_KEY: key,
      BUDGET_SECRET: randomBytes(32).toString("hex"),
    },
  }),
);
let browser;
try {
  const db = await mf.getD1Database("DB");
  for (const f of (await readdir("migrations")).sort()) {
    const sql = await readFile("migrations/" + f, "utf8");
    await db.exec(sql.replace(/^--.*$/gm, "").replaceAll("\n", " "));
  }
  let cookie = "";
  async function call(path, body) {
    const res = await mf.dispatchFetch(origin + "/api/" + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Origin: origin, cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    expect(res.status, JSON.stringify(data.error)).toBe(200);
    if (path === "login") cookie = res.headers.get("Set-Cookie").split(";")[0];
    return data;
  }
  await call("login", { key });
  const base = "households/local/";
  const tx = (
    id,
    payee,
    amount,
    day,
    accountId = amount < 0 ? "checking" : "card",
  ) => ({
    kind: "transaction",
    value: {
      id,
      payee,
      amount,
      date: "2026-05-" + day,
      accountId,
      type: amount < 0 ? "expense" : "income",
      categoryId: amount < 0 ? "food" : undefined,
    },
  });
  await call(base + "actions", {
    revision: 0,
    requestKey: randomUUID(),
    action: [
      ...["checking", "card", "other"].map((id, i) => ({
        kind: "account",
        value: {
          id,
          name: ["Checking", "Visa", "Reserve"][i],
          kind: i === 1 ? "credit" : "cash",
          balance: i === 1 ? -90000 : 120000,
          currency: "USD",
          date: "2026-05-01",
        },
      })),
      { kind: "category", value: { id: "food", name: "Groceries" } },
      {
        kind: "target",
        value: {
          categoryId: "food",
          from: "2026-05-01",
          amount: 50000,
          rollover: true,
        },
      },
      tx("out", "Sent wire", -22000, "03"),
      tx("incoming", "Wire received", 22000, "23"),
      tx("auto", "Autopay debit", -30000, "05"),
      tx("auto-credit", "Autopay credit", 30000, "07"),
      tx("amb", "Card payment", -3500, "09"),
      tx("amb-credit", "Visa payment", 3500, "11"),
      tx("amb-other", "Reserve payment", 3500, "10", "other"),
      tx("alone", "Corner store", -4100, "12"),
      tx("classified", "Online payment", -6400, "04"),
      tx("offset", "Payment received", 6400, "22"),
    ],
  });
  const records = () => call(base + "data");
  const report = () => call(base + "reports?date=2026-05-28");
  browser = await chromium.launch(
    existsSync(chromium.executablePath()) ? {} : { channel: "chrome" },
  );
  const page = await browser.newPage({
    viewport: { width: 1250, height: 900 },
    serviceWorkers: "block",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith("/api/"))
      return route.fulfill({
        path: "dist" + (url.pathname === "/" ? "/index.html" : url.pathname),
      });
    const res = await mf.dispatchFetch(url.href, {
      method: req.method(),
      headers: await req.allHeaders(),
      body: req.postData() ?? undefined,
    });
    const body = await res.text();
    if (!res.ok && !(url.pathname === "/api/session" && res.status === 401))
      errors.push(req.method() + " " + url.pathname + " " + body);
    const sessionCookie = res.headers.get("Set-Cookie");
    return route.fulfill({
      status: res.status,
      ...(sessionCookie ? { headers: { "Set-Cookie": sessionCookie } } : {}),
      contentType: "application/json",
      body,
    });
  });
  const button = (name, scope = page) =>
    scope.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  await page.goto(origin + "/#transactions");
  await page.getByLabel("Access key", { exact: true }).fill(key);
  await button("Sign in").click();
  const pick = dialog.getByRole("searchbox", {
    name: "Matching transaction",
    exact: true,
  });
  const candidate = (text) =>
    dialog.locator(".transfer-results button").filter({ hasText: text });
  const open = async (name) => button(name).click();
  const end = async (name) => {
    await button(name, dialog).click();
    await expect(dialog).toHaveCount(0);
  };
  const start = async (name) => {
    await open(name);
    await button("Link the other side", dialog).click();
  };
  const checkWidth = async () => {
    expect(
      await page.evaluate(() =>
        Math.max(
          document.documentElement.scrollWidth - innerWidth,
          ...[...document.querySelectorAll("dialog[open]")].map(
            (d) => d.scrollWidth - d.clientWidth,
          ),
        ),
      ),
    ).toBeLessThan(2);
  };
  const shot = async (name) => {
    if (!process.env.SAVE_SHOTS) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path:
        ".private/transfer-check/" +
        page.viewportSize().width +
        "-" +
        name +
        ".png",
    });
  };
  const before = await report();
  async function totals(income, expenses) {
    const current = await report();
    expect(current.balances).toEqual(before.balances);
    expect(current.report).toMatchObject({ income, expenses });
    expect(current.rows.find((r) => r.categoryId === "food").spent).toBe(
      expenses,
    );
  }
  await totals(35400, 36000);
  await open("Sent wire");
  await button("Split and link", dialog).click();
  await dialog.getByLabel("Link Visa payment", { exact: true }).check();
  await dialog.getByLabel("Search transactions to link").fill("Reserve");
  await dialog.getByLabel("Link Reserve payment", { exact: true }).check();
  await dialog.getByLabel("Amount to link for Reserve payment").fill("40");
  await expect(button("Link $75.00", dialog)).toBeDisabled();
  await dialog.getByLabel("Amount to link for Reserve payment").fill("30");
  await expect(button("Link $65.00", dialog)).toBeDisabled();
  await dialog.getByLabel("Keep $155.00 as an expense").check();
  await shot("split");
  await page.setViewportSize({ width: 375, height: 760 });
  await checkWidth();
  await shot("split");
  await end("Link $65.00");
  await totals(28900, 29500);
  await page.reload();
  await open("Reserve payment");
  await expect(dialog).toContainText("Sent wire");
  await expect(dialog).toContainText("Visa payment");
  await checkWidth();
  await button("Unlink all", dialog).click();
  await end("Unlink all");
  await page.setViewportSize({ width: 1250, height: 900 });
  await totals(35400, 36000);
  await open("Autopay credit");
  await expect(dialog).toContainText("Linked automatically");
  await expect(dialog).toContainText("Autopay debit");
  await end("Close dialog");
  // An empty match list must not change the original entry.
  await start("Corner store");
  await expect(dialog).toContainText("No matching transactions");
  await expect(button("Link transfer", dialog)).toBeDisabled();
  await button("Cancel", dialog).click();
  await end("Close dialog");
  // A different activity on the same household invalidates a pending choice.
  await start("Sent wire");
  await expect(button("Link transfer", dialog)).toBeDisabled();
  await pick.fill("nothing here");
  await expect(page.getByText("No matches", { exact: true })).toBeVisible();
  await pick.fill("Visa 220.00 2026-05-23 received");
  await candidate("Wire received").click();
  await call(base + "actions", {
    requestKey: randomUUID(),
    revision: (await records()).revision,
    action: { kind: "category", value: { id: "travel", name: "Travel" } },
  });
  await button("Link transfer", dialog).click();
  await expect(dialog.getByRole("alert").first()).toContainText(/changed/);
  expect(errors.splice(0, 1)[0]).toContain("budget changed");
  await page.reload();
  await start("Sent wire");
  await pick.click();
  await candidate("Wire received").click();
  await end("Link transfer");
  await page.reload();
  await open("Wire received");
  await expect(dialog).toContainText("Linked manually");
  await expect(dialog).toContainText("Checking");
  await expect(dialog).toContainText("Sent wire");
  await end("Close dialog");
  await totals(13400, 14000);
  await button("Undo").click();
  await expect(button("Redo")).toBeEnabled();
  await page.reload();
  await button("Sent wire").waitFor();
  await totals(35400, 36000);
  expect(
    (await records()).transactions.find((t) => t.id === "out"),
  ).toMatchObject({ type: "expense", categoryId: "food" });
  // The nearest of two ambiguous credits comes first. Changing partners
  // restores the old entry and creates exactly one new pair.
  await open("Card payment");
  await shot("details");
  await button("Link the other side", dialog).click();
  await pick.click();
  await expect(
    dialog.locator(".transfer-results button").first(),
  ).toContainText("Reserve payment");
  await shot("picker");
  await candidate("Visa payment").click();
  await shot("confirm");
  await end("Link transfer");
  await open("Card payment");
  await shot("linked");
  await button("Change match", dialog).click();
  await pick.click();
  await candidate("Reserve payment").click();
  await end("Change match");
  await page.reload();
  await open("Reserve payment");
  await expect(dialog).toContainText("Card payment");
  expect(
    (await records()).transactions.find((t) => t.id === "amb-credit").type,
  ).toBe("income");
  await totals(31900, 32500);
  await button("Unlink transfer", dialog).click();
  await end("Unlink transfer");
  await totals(35400, 36000);
  // Mark a single leg as Transfer, save and reload. Pair it on a phone.
  await page.setViewportSize({ width: 390, height: 844 });
  await open("Online payment");
  await button("Transfer", dialog).click();
  await expect(button("Link the other side", dialog)).toBeEnabled();
  await end("Save transaction");
  await page.reload();
  await open("Online payment");
  await shot("details");
  await button("Link the other side", dialog).click();
  await pick.fill("64.00");
  await candidate("Payment received").waitFor();
  await shot("picker");
  await candidate("Payment received").click();
  await shot("confirm");
  await checkWidth();
  await end("Link transfer");
  await page.reload();
  await open("Payment received");
  await expect(dialog).toContainText("Online payment");
  await expect(dialog).toContainText("Linked manually");
  await shot("linked");
  await checkWidth();
  await totals(29000, 29600);
  await button("Unlink transfer", dialog).click();
  await end("Unlink transfer");
  await page.reload();
  await open("Online payment");
  await expect(button("Transfer", dialog)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(button("Link the other side", dialog)).toBeEnabled();
  const current = await records();
  expect(
    current.transactions.find((t) => t.id === "classified").transferId,
  ).toBeUndefined();
  expect(current.transactions.find((t) => t.id === "offset").type).toBe(
    "income",
  );
  await totals(35400, 29600);
  await end("Close dialog");
  await page.setViewportSize({ width: 1250, height: 900 });
  for (const view of ["Spreadsheet", "List"]) {
    await button(view).click();
    await open("Link transfer for Online payment");
    await expect(button("Link the other side", dialog)).toBeEnabled();
    await expect(
      dialog.getByRole("combobox", { name: "To account" }),
    ).toBeVisible();
    await end("Close dialog");
  }
  // The older two-select review also respects eligibility and all dates.
  await button("Transaction tools").click();
  await button("Review matches").click();
  await page
    .getByRole("combobox", { name: "Outgoing" })
    .selectOption("classified");
  const incoming = page.getByRole("combobox", { name: "Incoming" });
  await expect(incoming.locator("option")).toHaveCount(2);
  await incoming.selectOption("offset");
  await button("Review transfer").click();
  await end("Link transfer");
  await totals(29000, 29600);
  // Check the actual Transfer form with no amount or destination. Choosing
  // two existing entries must never create a third one.
  const link = button("Link the other side", dialog);
  const count = current.transactions.length;
  const addTransfer = async () => {
    await button("Add transaction").first().click();
    await button("Transfer", dialog).click();
    await expect(
      dialog.getByRole("combobox", { name: "To account" }),
    ).toBeVisible();
    await expect(link).toBeEnabled();
    await checkWidth();
    await shot("add");
  };
  for (const width of [1250, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await addTransfer();
    await link.click();
    await expect(pick).toBeVisible();
    await shot("blank-search");
    await pick.fill("Visa 220");
    await expect(candidate("Wire received")).toBeVisible();
    await checkWidth();
    await button("Cancel", dialog).click();
    await end("Close dialog");
  }
  expect((await records()).transactions).toHaveLength(count);
  await addTransfer();
  await link.click();
  await dialog
    .getByRole("combobox", { name: "From transaction" })
    .fill("Sent wire");
  await dialog.getByRole("option").filter({ hasText: "Sent wire" }).click();
  await candidate("Wire received").click();
  await end("Link transfer");
  await page.reload();
  await open("Linked transfer for Wire received");
  await expect(dialog).toContainText("Sent wire");
  expect((await records()).transactions).toHaveLength(count);
  await button("Unlink transfer", dialog).click();
  await end("Unlink transfer");
  await totals(29000, 29600);
  // An explicit amount filters deposits. A blank amount can instead use
  // the selected deposit, adding only the missing withdrawal.
  await addTransfer();
  const input = dialog.getByLabel("Amount (USD)", { exact: true });
  await input.fill("17.13");
  await link.click();
  await expect(dialog).toContainText("No matching transactions");
  await expect(button("Add and link", dialog)).toBeDisabled();
  await button("Cancel", dialog).click();
  await input.fill("");
  await link.click();
  await candidate("Wire received").click();
  await expect(dialog).toContainText("-$220.00");
  await end("Add and link");
  await page.reload();
  await open("Wire received");
  await expect(dialog).toContainText("To Visa");
  await end("Close dialog");
  const added = (await records()).transactions;
  expect(added).toHaveLength(count + 1);
  const pair = added.find((t) => t.id === "incoming").transferId;
  expect(pair).toBeTruthy();
  expect(added.filter((t) => t.transferId === pair)).toHaveLength(2);
  expect(
    added.find((t) => t.transferId === pair && t.id !== "incoming"),
  ).toMatchObject({ amount: -22000, accountId: "checking" });
  // Create a standard pair from the two account fields, then unlink it
  // from its actual details panel. Both original records must remain.
  await addTransfer();
  await input.fill("73");
  await dialog.getByRole("combobox", { name: "To account" }).fill("Reserve");
  await dialog.getByRole("option").filter({ hasText: "Reserve" }).click();
  await end("Add transaction");
  await page.reload();
  await open("To Reserve");
  await expect(dialog).toContainText("From Checking");
  await expect(button("Change match", dialog)).toBeEnabled();
  await button("Unlink transfer", dialog).click();
  await end("Unlink transfer");
  await page.reload();
  await open("To Reserve");
  await expect(link).toBeEnabled();
  await link.click();
  await candidate("From Checking").click();
  await end("Link transfer");
  await page.reload();
  await open("From Checking");
  await expect(dialog).toContainText("To Reserve");
  await end("Close dialog");
  expect((await records()).transactions).toHaveLength(count + 3);
  // An existing expense changed to Transfer can also add just the missing
  // deposit, even while saving an unrelated note edit. Unlink must restore its
  // real classification and keep both rows and the edited metadata.
  await open("Corner store");
  await button("Transfer", dialog).click();
  await dialog.getByLabel("Note", { exact: true }).fill("Transfer memo");
  await dialog.getByRole("combobox", { name: "To account" }).fill("Reserve");
  await dialog.getByRole("option").filter({ hasText: "Reserve" }).click();
  await end("Add and link");
  const paired = (await records()).transactions.find((t) => t.id === "alone");
  expect(paired).toMatchObject({
    type: "transfer",
    amount: -4100,
    note: "Transfer memo",
    transferOrigin: { type: "expense", categoryId: "food" },
  });
  expect(paired.transferId).toBeTruthy();
  await page.reload();
  await open("Corner store");
  await expect(dialog).toContainText("From Checking");
  await expect(dialog).toContainText("Transfer memo");
  await button("Unlink transfer", dialog).click();
  await end("Unlink transfer");
  const restored = await records();
  expect(restored.transactions).toHaveLength(count + 4);
  expect(restored.transactions.find((t) => t.id === "alone")).toMatchObject({
    type: "expense",
    categoryId: "food",
    amount: -4100,
    note: "Transfer memo",
  });
  expect(
    restored.transactions.find((t) => t.id === "alone").transferId,
  ).toBeUndefined();
  await call(base + "actions", {
    requestKey: randomUUID(),
    revision: restored.revision,
    action: {
      kind: "transaction",
      value: {
        id: "pending-transfer",
        payee: "Waiting for bank",
        date: "2026-05-18",
        type: "transfer",
        accountId: "checking",
        amount: -8100,
        pending: true,
      },
    },
  });
  await page.reload();
  await open("Waiting for bank");
  await expect(link).toBeVisible();
  await expect(link).toBeDisabled();
  await expect(dialog).toContainText("once it posts");
  await end("Close dialog");
  // Link a posted dividend and its reinvestment in the same account.
  await call(base + "actions", {
    requestKey: randomUUID(),
    revision: (await records()).revision,
    action: [
      tx("dividend", "Dividend paid", 64, "19", "other"),
      tx("reinvest", "Dividend reinvested", -64, "19", "other"),
    ],
  });
  await page.reload();
  await start("Dividend paid");
  await candidate("Dividend reinvested").click();
  await end("Link transfer");
  await page.reload();
  await open("Dividend reinvested");
  await expect(dialog).toContainText("Linked manually");
  await expect(dialog).toContainText("Dividend paid");
  await button("Unlink transfer", dialog).click();
  await end("Unlink transfer");
  await open("Dividend paid");
  await expect(link).toBeEnabled();
  await end("Close dialog");
  expect(errors).toEqual([]);
  console.log("Budget transfer browser checks passed.");
} finally {
  await browser?.close();
  await mf.dispose();
}
