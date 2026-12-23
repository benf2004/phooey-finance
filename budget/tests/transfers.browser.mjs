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
  const pick = dialog.getByRole("combobox", {
    name: "Matching transaction",
    exact: true,
  });
  const candidate = (text) =>
    page.getByRole("option").filter({ hasText: text });
  const open = async (name) => button(name).click();
  const end = async (name) => {
    await button(name, dialog).click();
    await expect(dialog).toHaveCount(0);
  };
  const start = async (name) => {
    await open(name);
    await button("Link matching transaction", dialog).click();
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
  await button("Link matching transaction", dialog).click();
  await pick.click();
  await expect(page.getByRole("option").first()).toContainText(
    "Reserve payment",
  );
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
  await expect(button("Link matching transaction", dialog)).toBeEnabled();
  await end("Save transaction");
  await page.reload();
  await open("Online payment");
  await shot("details");
  await button("Link matching transaction", dialog).click();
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
  await expect(button("Link matching transaction", dialog)).toBeEnabled();
  const current = await records();
  expect(
    current.transactions.find((t) => t.id === "classified").transferId,
  ).toBeUndefined();
  expect(current.transactions.find((t) => t.id === "offset").type).toBe(
    "income",
  );
  await totals(35400, 29600);
  await end("Close dialog");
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
  expect(errors).toEqual([]);
  console.log("Budget transfer browser checks passed.");
} finally {
  await browser?.close();
  await mf.dispose();
}
