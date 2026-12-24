// Run after npm run build and npm --prefix apps/budget run build:hosted.
// Only the identity provider is mocked. Use real browser redirects, host-only
// cookies, a one-use PKCE exchange, both Workers and disposable D1 databases.
import { chromium, expect } from "@playwright/test";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:net";

const host = "127.0.0.1";
const server = createServer();
await new Promise((resolve) => server.listen(0, host, resolve));
const { port } = server.address();
await new Promise((resolve) => server.close(resolve));
const budget = "https://budget.example.test:" + port;
const promo = "https://getbudget.example.test:" + port;
const portal = "https://finance.example.test:" + port;
const callback = portal + "/cloud/callback";
const client = "budget-test";
const codes = new Map();
const tokens = new Set();
const states = new Map();
const html = (body) =>
  new Response(body, { headers: { "Content-Type": "text/html" } });
const failed = () => new Response("Invalid mock sign-in", { status: 400 });
async function identity(req) {
  const url = new URL(req.url);
  const params = url.searchParams;
  if (url.pathname === "/oauth2/v1/authorize") {
    if (
      params.get("client_id") !== client ||
      params.get("redirect_uri") !== callback ||
      params.get("code_challenge_method") !== "S256" ||
      !params.get("state") ||
      !params.get("code_challenge")
    )
      return failed();
    states.set(params.get("state"), params.get("code_challenge"));
    return Response.redirect(
      portal + "/identity/v1/view/authorize" + url.search,
    );
  }
  if (url.pathname === "/identity/v1/view/authorize") {
    return html(`<button>Continue with Google</button>
    <script>document.querySelector("button").onclick=async()=>{
      const state=new URLSearchParams(location.search).get("state")
      const res=await fetch('/identity/v1/authorize-google',{method:'POST',body:state})
      const {code}=await res.json()
      location.assign('/cloud/callback?'+new URLSearchParams({code,state}))
    }</script>`);
  }
  if (url.pathname === "/identity/v1/authorize-google") {
    const state = await req.text();
    if (!states.has(state)) return failed();
    const code = randomUUID();
    codes.set(code, states.get(state));
    states.delete(state);
    return Response.json({ code });
  }
  if (url.pathname === "/oauth2/v1/token") {
    const form = new URLSearchParams(await req.text());
    const code = form.get("code");
    const digest = createHash("sha256")
      .update(form.get("code_verifier") || "")
      .digest("base64url");
    if (
      form.get("client_id") !== client ||
      form.get("redirect_uri") !== callback ||
      codes.get(code) !== digest
    )
      return failed();
    codes.delete(code);
    const token = randomUUID();
    tokens.add("Bearer " + token);
    return Response.json({ access_token: token });
  }
  if (
    url.pathname === "/oauth2/v1/userinfo" &&
    tokens.delete(req.headers.get("authorization"))
  )
    return Response.json({
      authId: "mock",
      email: "member@example.test",
      emailVerified: true,
      socialAccountType: "Google",
      socialAccountId: "member",
    });
  return failed();
}
const common = {
  modules: true,
  compatibilityDate: "2026-11-12",
  compatibilityFlags: ["nodejs_compat"],
  outboundService: () => new Response("No external requests", { status: 403 }),
};
const origins = { BUDGET_ORIGIN: budget, BUDGET_PROMO_ORIGIN: promo };
const worker = await build({
  entryPoints: ["apps/budget/src/worker.ts"],
  bundle: true,
  write: false,
  platform: "browser",
  format: "esm",
  external: ["node:*", "cloudflare:*"],
});
function assets(directory) {
  return {
    directory,
    binding: "ASSETS",
    run_worker_first: true,
    routerConfig: { has_user_worker: true },
    assetConfig: { not_found_handling: "single-page-application" },
  };
}
const mf = new Miniflare(
  convertV4MiniflareOptions({
    host,
    port,
    https: true,
    cf: false,
    workers: [
      {
        ...common,
        name: "portal",
        scriptPath: "dist/hosted/worker.js",
        bindings: {
          ...origins,
          APP_ORIGIN: portal,
          PORTAL_ORIGIN: "https://getfinance.example.test:" + port,
          CANONICAL_APP: "true",
          MELODY_CLIENT: client,
        },
        d1Databases: { CONTROL: "control" },
        serviceBindings: { BUDGET: "budget", MELODY: identity },
        assets: assets("dist/client"),
      },
      {
        ...common,
        name: "budget",
        script: worker.outputFiles[0].text,
        bindings: { ...origins, PORTAL: portal, BUDGET_SECRET: randomUUID() },
        d1Databases: { CONTROL: "control", BUDGET_DB_one: "budget" },
        r2Buckets: ["FILES"],
        queueProducers: { JOBS: "jobs" },
        assets: assets("apps/budget/dist-hosted"),
      },
    ],
  }),
);
async function migrate(db, dir) {
  for (const f of (await readdir(dir))
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    await db.exec(
      (await readFile(dir + "/" + f, "utf8"))
        .replace(/^\s*--.*$/gm, "")
        .replaceAll("\n", " "),
    );
  }
}
let browser;
try {
  const control = await mf.getD1Database("CONTROL", "portal");
  const db = await mf.getD1Database("BUDGET_DB_one", "budget");
  await migrate(control, "apps/account/hosted/migrations");
  await migrate(db, "apps/budget/migrations");
  await control.exec(
    `INSERT INTO customers(id,email,subject,paid_until) VALUES('member','member@example.test','https://accounts.google.com|member',unixepoch()+3600);
 INSERT INTO workspaces VALUES ('one','https://workspace.example.test','member');
 INSERT INTO budget_households(id,binding,state) VALUES ('one','BUDGET_DB_one','ready');`.replaceAll(
      "\n",
      " ",
    ),
  );
  await db.exec("INSERT INTO budget_identity VALUES(1,'one',1)");
  browser = await chromium.launch({
    ...(!existsSync(chromium.executablePath()) ? { channel: "chrome" } : {}),
    args: [
      "--host-resolver-rules=MAP *.example.test 127.0.0.1",
      "--no-proxy-server",
    ],
  });
  for (const width of [1200, 390]) {
    for (const [start, click, expected] of [
      [promo + "/", "Sign in", "budget"],
      [budget + "/#transactions", "Continue with phooey!", "transactions"],
      [promo + "/", "Try for free", "budget"],
      [budget + "/#connections", "Continue with phooey!", "connections"],
      [budget + "/auth/login?next=reports", null, "reports"],
      [budget + "/auth/login?next=%2F%2Fevil.test", null, "budget"],
    ]) {
      const context = await browser.newContext({
        ignoreHTTPSErrors: true,
        serviceWorkers: "block",
        viewport: { width, height: 844 },
        isMobile: width === 390,
        hasTouch: width === 390,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const trace = [];
      await context.route("**/*", (route) =>
        [promo, budget, portal].includes(new URL(route.request().url()).origin)
          ? route.continue()
          : route.abort(),
      );
      page.on("response", (r) => {
        if (r.request().isNavigationRequest()) {
          const u = new URL(r.url());
          trace.push(u.hostname + u.pathname + " " + r.status());
        }
      });
      try {
        await page.goto(start);
        if (click) await page.getByText(click, { exact: true }).first().click();
        const google = page.getByRole("button", {
          name: "Continue with Google",
        });
        await expect(google).toBeVisible();
        const auth = new URL(page.url());
        expect(auth.searchParams.get("step")).toBe(
          click === "Try for free" ? "sign_up" : null,
        );
        const session = page.waitForResponse(
          (r) => r.url() === budget + "/api/session" && r.status() === 200,
        );
        await google.click();
        const result = await session;
        expect((await result.json()).userId).toBe("member");
        console.log(
          width,
          click || "direct",
          expected,
          new URL(page.url()).hash,
        );
        await expect(page).toHaveURL(budget + "/#" + expected);
        await expect(page.locator("main").first()).toBeVisible();
        const refreshed = page.waitForResponse(
          (r) => r.url() === budget + "/api/session" && r.status() === 200,
        );
        await page.reload();
        expect((await (await refreshed).json()).userId).toBe("member");
        await expect(page.locator("main").first()).toBeVisible();
        await expect(page).toHaveURL(budget + "/#" + expected);
        const cookies = await context.cookies(budget);
        expect(
          cookies.some(
            (c) => c.name === "__Host-phooey_session" && c.httpOnly && c.secure,
          ),
        ).toBe(true);
        expect(
          cookies.some((c) => c.name === "__Host-phooey_budget_enter"),
        ).toBe(false);
      } catch (error) {
        console.error(
          trace.join(" -> "),
          new URL(page.url()).pathname,
          new URL(page.url()).hash,
        );
        throw error;
      } finally {
        await context.close();
      }
    }
  }
  console.log("Budget Google return checks passed.");
} finally {
  await browser?.close();
  await mf.dispose();
}
