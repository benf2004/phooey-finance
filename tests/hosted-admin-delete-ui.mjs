// Run after building the Finance client and hosted Worker. All accounts,
// sessions and fixtures are disposable; Miniflare has no outbound network.
import { chromium, expect } from "@playwright/test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:net";

const host = "127.0.0.1";
const listener = createServer();
await new Promise((done) => listener.listen(0, host, done));
const { port } = listener.address();
await new Promise((done) => listener.close(done));
const origin = `https://${host}:${port}`;
const mf = new Miniflare(
  convertV4MiniflareOptions({
    host,
    port,
    https: true,
    cf: false,
    workers: [
      {
        name: "portal",
        modules: true,
        scriptPath: "dist/hosted/worker.js",
        compatibilityDate: "2026-11-12",
        compatibilityFlags: ["nodejs_compat"],
        d1Databases: { CONTROL: "control" },
        outboundService: () =>
          new Response("External requests disabled", { status: 403 }),
        assets: {
          directory: "dist/client",
          binding: "ASSETS",
          run_worker_first: true,
          routerConfig: { has_user_worker: true },
          assetConfig: { not_found_handling: "single-page-application" },
        },
        bindings: {
          APP_ORIGIN: origin,
          PORTAL_ORIGIN: "https://example.test",
          CANONICAL_APP: "true",
        },
      },
    ],
  }),
);
let browser;
try {
  await mf.ready;
  const db = await mf.getD1Database("CONTROL");
  for (const file of (await readdir("apps/account/hosted/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = await readFile("apps/account/hosted/migrations/" + file, "utf8");
    await db.exec(sql.replace(/^\s*--.*$/gm, "").replaceAll("\n", " "));
  }
  await db.batch([
    db.prepare(
      "INSERT INTO customers(id,subject,email) VALUES('admin','admin-fixture','admin@example.test')",
    ),
    db.prepare("INSERT INTO account_admins VALUES('admin')"),
    db.prepare(
      "INSERT INTO customers(id,subject,email) VALUES('protected','protected-fixture','protected@example.test')",
    ),
    db.prepare(
      "INSERT INTO workspaces VALUES('protected-slot','https://slot.example.test','protected')",
    ),
    db.prepare(
      "INSERT INTO customers(id,subject,email) VALUES('temporary','https://accounts.google.com|synthetic','temporary@example.test')",
    ),
  ]);
  const session = randomBytes(32).toString("base64url");
  await db
    .prepare("INSERT INTO sessions VALUES(?,?,?,unixepoch()+86400)")
    .bind(createHash("sha256").update(session).digest("hex"), "admin", origin)
    .run();
  browser = await chromium.launch(
    existsSync(chromium.executablePath()) ? {} : { channel: "chrome" },
  );
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    ignoreHTTPSErrors: true,
    serviceWorkers: "block",
  });
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await context.addCookies([
    {
      name: "__Host-phooey_session",
      value: session,
      url: origin + "/",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const page = await context.newPage();
  await page.goto(origin + "/admin");
  await expect(
    page.getByRole("heading", { name: "Hosted accounts" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Administrator protected" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Assigned workspace" }).click();
  await expect(
    page.getByText("An assigned workspace may contain financial records.", {
      exact: false,
    }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Back to hosted accounts" }).click();
  await page
    .getByRole("link", { name: "Delete account temporary@example.test" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Delete account" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "No financial workspace, Budget records or billing data will be changed.",
      { exact: false },
    ),
  ).toBeVisible();
  await page
    .getByLabel("Type DELETE ACCOUNT to confirm")
    .fill("DELETE ACCOUNT");
  await page
    .getByRole("button", { name: "Delete account permanently" })
    .click();
  await expect(page).toHaveURL(origin + "/admin?deleted=1");
  await expect(page.getByRole("status")).toContainText(
    "Access is revoked immediately",
  );
  await expect
    .poll(
      async () =>
        (
          await db
            .prepare(
              "SELECT stage FROM suite_closures WHERE customer='temporary'",
            )
            .first()
        ).stage,
    )
    .toBe("complete");
  await page.reload();
  await expect(
    page.getByRole("row", { name: /temporary@example.test/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("row", { name: /protected@example.test/ }),
  ).toBeVisible();
  expect(
    await db
      .prepare("SELECT owner FROM workspaces WHERE id='protected-slot'")
      .first(),
  ).toMatchObject({ owner: "protected" });
  console.log(
    "PASS: actual hosted admin directory, guarded review, native POST, completion and protected workspace",
  );
  await context.close();
} finally {
  await browser?.close();
  await mf.dispose();
}
