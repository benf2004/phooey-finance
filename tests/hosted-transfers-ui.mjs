// Run after building Finance and the hosted Worker. Set HOSTED_TRANSFER_SCREENSHOTS=1
// to capture the four transaction detail states for each viewport.
import { chromium, expect } from "@playwright/test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:net";

// Both Workers need to know the public app origin before they start.
const host = "127.0.0.1";
const listener = createServer();
await new Promise((done) => listener.listen(0, host, done));
const { port } = listener.address();
await new Promise((done) => listener.close(done));
const origin = `https://${host}:${port}`;
const worker = {
  modules: true,
  scriptPath: "dist/hosted/worker.js",
  compatibilityDate: "2026-11-12",
  compatibilityFlags: ["nodejs_compat"],
  outboundService: () =>
    new Response("External requests disabled", { status: 403 }),
  assets: {
    directory: "dist/client",
    binding: "ASSETS",
    run_worker_first: true,
    routerConfig: { has_user_worker: true },
    assetConfig: { not_found_handling: "single-page-application" },
  },
};
const bindings = {
  APP_ORIGIN: origin,
  PORTAL_ORIGIN: "https://marketing.example.test",
  CANONICAL_APP: "true",
};
const mf = new Miniflare(
  convertV4MiniflareOptions({
    host,
    port,
    https: true,
    cf: false,
    workers: [
      {
        ...worker,
        name: "portal",
        d1Databases: { CONTROL: "control" },
        serviceBindings: { WORKSPACE_SERVICE_one: "workspace" },
        // Offer the sign-in page without visiting a real identity provider.
        bindings: {
          ...bindings,
          GOOGLE_LOGIN_CLIENT: "local",
          GOOGLE_LOGIN_SECRET: "local",
        },
      },
      {
        ...worker,
        name: "workspace",
        d1Databases: { CONTROL: "control", DB: "ledger" },
        r2Buckets: ["FILES"],
        queueProducers: { JOBS: "jobs" },
        bindings: { ...bindings, WORKSPACE_ID: "one" },
      },
    ],
  }),
);
const sessionName = "__Host-phooey_session";
async function session(control, owner, audience) {
  const value = randomBytes(32).toString("base64url");
  await control
    .prepare("INSERT INTO sessions VALUES (?,?,?,unixepoch()+3600)")
    .bind(createHash("sha256").update(value).digest("hex"), owner, audience)
    .run();
  return value;
}
async function migrate(db, directory) {
  for (const file of (await readdir(directory))
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = await readFile(directory + "/" + file, "utf8");
    await db.exec(sql.replace(/^\s*--.*$/gm, "").replaceAll("\n", " "));
  }
}
const button = (scope, name) =>
  scope.getByRole("button", { name, exact: true });

async function checkTransfers(browser, control, db, width) {
  const context = await browser.newContext({
    viewport: { width, height: 844 },
    reducedMotion: "reduce",
    isMobile: width === 390,
    hasTouch: width === 390,
    ignoreHTTPSErrors: true,
    serviceWorkers: "block",
  });
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400)
      errors.push([r.request().method(), r.url(), r.status()]);
  });
  const path = "/transactions?transfers=find";
  const login = await page.goto(origin + path + "&account=checking&q=private");
  expect(login.status(), await login.text()).toBe(200);
  await expect(page).toHaveURL(
    origin + "/cloud/start?next=" + encodeURIComponent(path),
  );
  await expect(
    page.getByRole("heading", { name: /Sign in to phooey/i }),
  ).toBeVisible();
  await context.addCookies([
    {
      name: sessionName,
      value: await session(control, "owner", origin),
      url: origin + "/",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.reload();
  await expect(page).toHaveURL(origin + path);
  const results = page.getByRole("region", { name: "Transfer results" });
  await expect(results).toContainText("Visa payment received");
  await button(page, "Back to transactions").click();

  const register = page.getByRole("table", { name: "Transactions" });
  const editor = page.getByRole("dialog", { name: "Transaction details" });
  const details = editor.getByRole("region", { name: "Transfer" });
  async function capture(stage, action) {
    const target = button(details, action);
    await expect(target).toBeVisible();
    await expect(target).toBeEnabled();
    await expect(details).not.toContainText("Checking matches");
    await target.scrollIntoViewIfNeeded();
    await expect(target).toBeInViewport();
    expect(
      await editor.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    if (process.env.HOSTED_TRANSFER_SCREENSHOTS === "1") {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        animations: "disabled",
        path: `.private/hosted-transfer-screenshots/${width}-${stage}.png`,
      });
    }
  }
  async function mutate(action, method, endpoint) {
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => r.url() === origin + endpoint && r.request().method() === method,
      ),
      button(details, action).click(),
    ]);
    expect(response.status(), await response.text()).toBe(200);
    return response.json();
  }
  async function checkLedger(id) {
    const rows = await db
      .prepare(
        "SELECT id,type,amount,category_id,transfer_id FROM transactions ORDER BY id",
      )
      .all();
    expect(rows.results).toEqual([
      {
        id: "credit",
        type: id ? "transfer" : "income",
        amount: 41023,
        category_id: id ? null : "sales",
        transfer_id: id,
      },
      {
        id: "debit",
        type: "transfer",
        amount: -41023,
        category_id: null,
        transfer_id: id,
      },
    ]);
  }
  await button(register, "Visa card payment").click();
  await expect(
    editor.getByRole("combobox", { name: "Type", exact: true }),
  ).toHaveValue("transfer");
  await expect(details).toContainText("No suggestions within three days");
  await capture("details", "Link the other side");
  await button(details, "Link the other side").click();
  await expect(details).toContainText("Visa payment received");
  await capture("picker", "Select");
  await button(details, "Select").click();
  await capture("confirmation", "Confirm link");
  await checkLedger(null);
  const link = await mutate("Confirm link", "POST", "/api/transfers");
  expect(link.transfer_id).toEqual(expect.any(String));
  await expect(button(details, "Unlink transfer")).toBeVisible();
  await page.reload();
  await button(register, "Visa card payment").click();
  await expect(details).toContainText("Visa payment received");
  await capture("linked", "Unlink transfer");
  await checkLedger(link.transfer_id);
  await mutate("Unlink transfer", "DELETE", "/api/transfers/debit");
  await expect(button(details, "Link the other side")).toBeVisible();
  await checkLedger(null);
  expect(errors).toEqual([]);
  await context.close();
  // Verify the undo and reset this one synthetic dismissal for the next viewport.
  const reset = await db
    .prepare(
      "DELETE FROM transfer_dismissals WHERE first_id='credit' AND second_id='debit' RETURNING first_id",
    )
    .first();
  expect(reset?.first_id).toBe("credit");
}

let browser;
try {
  const control = await mf.getD1Database("CONTROL", "portal");
  const db = await mf.getD1Database("DB", "workspace");
  await migrate(control, "apps/account/hosted/migrations");
  await migrate(db, "apps/finance/migrations");
  await control.exec(
    `
    INSERT INTO customers (id,subject,email,paid_until) VALUES
      ('owner','local-owner','owner@example.test',unixepoch()+3600),
      ('other','local-other','other@example.test',unixepoch()+3600);
    INSERT INTO workspaces VALUES ('one','https://workspace.example.test','owner');
  `.replaceAll("\n", " "),
  );
  await db.exec(
    `
    INSERT INTO accounts(id,name,kind) VALUES ('checking','Checking','checking'),('visa','Visa','credit');
    INSERT INTO categories(id,name,type) VALUES ('sales','Sales','income');
    INSERT INTO transactions(id,account_id,posted,amount,description,type,category_id,reviewed) VALUES
      ('debit','checking','2026-12-10',-41023,'Visa card payment','transfer',NULL,1),
      ('credit','visa','2026-12-15',41023,'Visa payment received','income','sales',1);
  `.replaceAll("\n", " "),
  );
  const workspace = await mf.getWorker("workspace");
  for (const [owner, audience] of [
    ["owner", "https://budget.example.test"],
    ["other", origin],
  ]) {
    const token = await session(control, owner, audience);
    const response = await workspace.fetch(origin + "/api/transfers", {
      method: "POST",
      headers: {
        Cookie: sessionName + "=" + token,
        Origin: origin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ first: "debit", second: "credit" }),
    });
    expect(response.status).toBe(401);
  }
  browser = await chromium.launch(
    existsSync(chromium.executablePath())
      ? {}
      : {
          executablePath:
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        },
  );
  for (const width of [1200, 390])
    await checkTransfers(browser, control, db, width);
  console.log("Hosted transfer checks passed on desktop and phone.");
} finally {
  await browser?.close();
  await mf.dispose();
}
