// Run the web applications against disposable, in-memory sample databases.
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { randomBytes, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build as bundle } from "esbuild";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { productFooter } from "../apps/account/src/marketing/footer.ts";
import { productPage } from "../apps/account/src/marketing/pages.ts";
import { invoiceDemo } from "./invoice-demo.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.PHOOEY_PREVIEW_PORT || 5174);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error("Choose a preview port between 1024 and 65535.");
const output = resolve(
  root,
  ".private/demo-preview" + (port === 5174 ? "" : "-" + port),
);
const assets = resolve(output, "client");
const origin = `http://127.0.0.1:${port}`;
await mkdir(output, { recursive: true });
// Explicit configs avoid Cloudflare, .dev.vars, and the normal build outputs.
await build({
  root,
  publicDir: resolve(root, "apps/finance/public"),
  configFile: false,
  envDir: false,
  plugins: [invoiceDemo(), react()],
  logLevel: "warn",
  build: { outDir: assets, emptyOutDir: true },
});
await build({
  root: resolve(root, "apps/invoicer"),
  configFile: false,
  envDir: false,
  plugins: [react()],
  base: "/invoicer/",
  logLevel: "warn",
  build: { outDir: resolve(assets, "invoicer"), emptyOutDir: true },
});
await copyFile(
  resolve(root, "apps/invoicer/LICENSE"),
  resolve(assets, "invoicer/LICENSE.txt"),
);
await build({
  root: resolve(root, "apps/budget"),
  configFile: false,
  envDir: false,
  plugins: [react()],
  base: "/budget/",
  resolve: { dedupe: ["react", "react-dom", "zod"] },
  logLevel: "warn",
  build: { outDir: resolve(assets, "budget"), emptyOutDir: true },
});
await copyFile(resolve(root, "LICENSE"), resolve(assets, "budget/LICENSE.txt"));
await bundle({
  entryPoints: [resolve(root, "packages/suite/worker.ts")],
  outfile: resolve(output, "worker.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  banner: {
    js: "import { createRequire as demoRequire } from 'node:module'; const require = demoRequire(import.meta.url);",
  },
  logLevel: "warning",
});
const { default: worker } = await import(
  pathToFileURL(resolve(output, "worker.mjs"))
);

const databases = [];
async function database(directory) {
  const raw = new DatabaseSync(":memory:");
  databases.push(raw);
  raw.exec("PRAGMA foreign_keys=ON");
  for (const file of (await readdir(resolve(root, directory)))
    .filter((f) => f.endsWith(".sql"))
    .sort())
    raw.exec(await readFile(resolve(root, directory, file), "utf8"));
  return {
    prepare(sql) {
      const stmt = raw.prepare(sql);
      const bound = (...args) => ({
        bind: (...next) => bound(...next),
        first: async (column) => {
          const row = stmt.get(...args);
          return column ? (row?.[column] ?? null) : (row ?? null);
        },
        all: async () => ({
          results: stmt.all(...args),
          success: true,
          meta: {
            changes: Number(raw.prepare("SELECT changes() AS n").get().n),
          },
        }),
        run: async () => {
          const result = stmt.run(...args);
          return {
            success: true,
            meta: {
              changes: Number(result.changes),
              last_row_id: Number(result.lastInsertRowid),
            },
          };
        },
      });
      return bound();
    },
    async batch(statements) {
      raw.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.all());
        raw.exec("COMMIT");
        return results;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".png": "image/png",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
};
// The preview shares a host, so scope marketing links to each product's root.
const previewLinks = { finance: "", budget: "/budget", invoicer: "/invoicer" };
function localMarketing(html, productRoot) {
  const product = productRoot.split("/")[2] || "finance";
  return html
    .replace(/\{\{footer\}\}|<footer data-directory="(?:finance|invoicer)">[\s\S]*?<\/footer>/,
      () => productFooter(product, previewLinks))
    .replace(/href="\/(?=features\/|compare\/|pricing\/|demo\/|#faq"|")/g, `href="${productRoot}`)
    .replaceAll('href="/budget/auth/login', 'href="/budget/#demo/budget')
    .replaceAll('href="/invoicer/auth/login"', 'href="/invoicer/"');
}

async function asset(request) {
  const pathname = decodeURIComponent(new URL(request.url).pathname);
  let file = resolve(assets, "." + pathname);
  if (file !== assets && !file.startsWith(assets + "/"))
    return new Response("Not found", { status: 404 });
  try {
    if ((await stat(file)).isDirectory()) file = resolve(file, "index.html");
  } catch {
    if (extname(pathname)) return new Response("Not found", { status: 404 });
    file = resolve(
      assets,
      pathname.startsWith("/invoicer/") ? "invoicer/index.html" : "index.html",
    );
  }
  try {
    let bytes = await readFile(file);
    const productRoot = pathname.startsWith("/business/budget/")
      ? "/business/budget/"
      : pathname.startsWith("/business/invoicer/")
        ? "/business/invoicer/"
        : "/business/";
    if (productRoot === "/business/budget/" && extname(file) === ".html")
      bytes = Buffer.from(
        bytes
          .toString()
          .replaceAll("{{budget}}/auth/login", "/budget/#demo/budget")
          .replaceAll("{{budget}}", "/budget")
          .replaceAll("{{portal}}", "")
          .replaceAll("{{invoicer}}", "/business/invoicer")
          .replaceAll("{{marketing}}/business/", "/business/")
          .replaceAll("{{marketing}}/", "/business/")
          .replaceAll("{{source}}", env.SOURCE_URL),
      );
    else if (pathname.startsWith("/business/") && extname(file) === ".html")
      bytes = Buffer.from(
        bytes
          .toString()
          .replace(
            /<nav class="products"[^>]*>/,
            '$&<a href="/business/budget/">Budget</a>',
          ),
      );
    if (pathname.startsWith("/business/") && extname(file) === ".html")
      bytes = Buffer.from(localMarketing(bytes.toString(), productRoot));
    if (extname(file) === ".html")
      bytes = Buffer.from(
        bytes
          .toString()
          .replaceAll('href="/pricing/"', `href="${productRoot}pricing/"`)
          .replaceAll("https://getfinance.phooey.foo/pricing/", "/business/pricing/")
          .replaceAll("https://getbudget.phooey.foo/", "/business/budget/")
          .replaceAll("https://getinvoicer.phooey.foo/", "/business/invoicer/")
          .replaceAll("https://getfinance.phooey.foo/business/", "/business/")
          .replaceAll("https://getfinance.phooey.foo/", "/business/")
          .replaceAll("https://invoicer.phooey.foo/auth/login", "/invoicer/")
          .replaceAll("https://invoicer.phooey.foo/", "/invoicer/")
          .replaceAll("https://finance.phooey.foo/", "/"),
      );
    return new Response(bytes, {
      headers: {
        "Content-Type": mime[extname(file)] || "application/octet-stream",
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
const env = {
  DB: await database("apps/finance/migrations"),
  INVOICER_DB: await database("apps/invoicer/migrations"),
  ADMIN_KEY: randomBytes(32).toString("hex"),
  ADMIN_USERNAME: "Demo workspace",
  ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  SOURCE_URL: "https://github.com/benf2004/phooey-finance",
  budgetUrl: "/budget/#demo/budget",
  ASSETS: { fetch: asset },
};
const ctx = {
  waitUntil(promise) {
    promise.catch(console.error);
  },
  passThroughOnException() {},
};
const login = await worker.fetch(
  new Request(origin + "/api/login", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ password: env.ADMIN_KEY }),
  }),
  env,
  ctx,
);
if (!login.ok) throw new Error("Could not initialize the demo session.");
const cookie = login.headers.get("Set-Cookie").split(";")[0];
async function request(path, method = "GET", value) {
  return worker.fetch(
    new Request(origin + path, {
      method,
      headers: {
        Origin: origin,
        Cookie: cookie,
        "Content-Type": "application/json",
      },
      ...(value === undefined ? {} : { body: JSON.stringify(value) }),
    }),
    env,
    ctx,
  );
}
async function json(path, method, value) {
  const response = await request(path, method, value);
  const data = await response.json();
  if (!response.ok) throw new Error(`${path}: ${JSON.stringify(data)}`);
  return data;
}
await env.DB.prepare(
  "INSERT INTO settings(key,value) VALUES('demo','true')",
).run();
await json("/api/settings/profile", "POST", {
  displayName: "Northline Studio · Demo",
});
const categories = {};
for (const [key, name, type] of [
  ["income", "Client services", "income"],
  ["software", "Software", "expense"],
  ["office", "Office supplies", "expense"],
  ["travel", "Travel", "expense"],
]) {
  categories[key] = await json("/api/categories", "POST", {
    name,
    type,
    tax_treatment: type === "income" ? "business_income" : "business_expense",
    color: type === "income" ? "#337347" : "#755271",
  });
}
const accounts = [];
for (const [name, kind, balance] of [
  ["Business checking", "checking", 1842500],
  ["Tax savings", "savings", 675000],
  ["Business card", "credit", -82450],
])
  accounts.push(
    await json("/api/accounts", "POST", {
      name,
      kind,
      balance,
      currency: "USD",
      institution: "Fictional Bank",
    }),
  );
const now = new Date();
const year = now.getUTCFullYear();
const iso = (date) => date.toISOString().slice(0, 10);
const relativeDate = (days) =>
  iso(new Date(Date.UTC(year, now.getUTCMonth(), now.getUTCDate() + days)));
const suppliers = {
  "Design software": "Design software",
  "Studio supplies": "Paper & Ink",
  "Workshop travel": "City Rail",
};
for (const [name, category, alias] of [
  ["Paper & Ink", "office", "PAPER AND INK"],
  ["City Rail", "travel", "CITYRAIL TICKETS"],
]) {
  await json("/api/payees", "POST", {
    id: randomUUID(),
    revision: 0,
    value: {
      name,
      category_id: categories[category].id,
      aliases: [alias],
      tags: ["Business"],
      domain: "",
    },
  });
}
for (let month = 0; month <= now.getUTCMonth(); month++) {
  for (const [day, description, category, amount, account] of [
    [2, "Cedar & Co. · design retainer", "income", 325000 + month * 12000, 0],
    [5, "Design software", "software", -5900, 2],
    [9, "Studio supplies", "office", -12850 - month * 300, 0],
    [14, "Workshop travel", "travel", -24500, 2],
    [20, "Tern Design · project payment", "income", 180000 + month * 7500, 0],
  ]) {
    const posted = iso(new Date(Date.UTC(year, month, day)));
    if (posted > iso(now)) continue;
    await json("/api/transactions", "POST", {
      account_id: accounts[account].id,
      posted,
      description,
      merchant: suppliers[description] || description.split(" · ")[0],
      notes: description.split(" · ")[1] || "",
      category_id: categories[category].id,
      amount,
      type: amount > 0 ? "income" : "expense",
      tags: ["Business"],
      reviewed: month !== now.getUTCMonth() || amount > 0,
    });
  }
}
const business = {
  name: "Northline Studio (Demo)",
  email: "hello@example.test",
  address: "123 Example Street\nSample City, UT 84000",
  phone: "",
  taxId: "",
};
const settings = await json("/invoicer/api/v1/settings");
await json("/invoicer/api/v1/settings", "PUT", {
  revision: settings.revision,
  settings: {
    ...settings.settings,
    business,
    numberPrefix: "DEMO-",
    branding: { ...settings.settings.branding, accentColor: "#4b2948" },
  },
});
await json("/invoicer/api/v1/presets", "POST", {
  name: "Studio standard",
  branding: { ...settings.settings.branding, accentColor: "#4b2948" },
});
const sampleInvoices = [];
for (const [index, name] of [
  "Cedar & Co.",
  "Tern Design",
  "Fieldwork Studio",
  "Juniper Books",
].entries()) {
  const party = { ...business, name, email: `client${index + 1}@example.test` };
  const customer = await json("/invoicer/api/v1/customers", "POST", { party });
  const invoice = await json("/invoicer/api/v1/invoices", "POST", {
    customerId: customer.id,
    date: relativeDate(-20 - index * 10),
    dueDate: relativeDate(index === 2 ? -5 : 14),
    items: [
      {
        description: "Design services",
        quantity: String(8 + index * 2),
        rate: "125",
      },
      { description: "Project consultation", quantity: "2", rate: "100" },
    ],
    status: index === 3 ? "draft" : "issued",
    notes: "Sample invoice for the local preview.",
    terms: "Payment due within 30 days.",
  });
  sampleInvoices.push(invoice);
  if (index === 1)
    await json(`/invoicer/api/v1/invoices/${invoice.id}/payment`, "POST", {
      revision: invoice.revision,
      amountPaid: (invoice.totals.total / 100).toFixed(2),
    });
}
const hub = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Phooey local preview</title><link rel="stylesheet" href="/business/brand.css"><main><h1>Phooey local preview</h1><p>Fictional data in all three apps. Edit transactions, create invoices, and download sample PDFs. Restart the preview to reset everything.</p><ul><li><a href="/budget/#demo/budget">Budget dashboard</a></li><li><a href="/">Finance dashboard</a></li><li><a href="/invoicer/">Invoicer dashboard</a></li><li><a href="/business/budget/">Budget public page</a></li><li><a href="/business/">Finance public pages</a></li><li><a href="/business/invoicer/">Invoicer public page</a></li><li><a href="/business/invoicer/demo/">Invoicer demo</a></li><li><a href="/business/pricing/">Pricing</a></li></ul><p>Bank connections, uploads, imports, and background jobs are unavailable in this design preview.</p></main></html>`;
async function handle(request) {
  const url = new URL(request.url);
  if (
    url.origin !== origin ||
    (request.headers.has("Origin") && request.headers.get("Origin") !== origin)
  )
    return new Response("Use the local preview address.", { status: 403 });
  const resource = /^(\/business\/(?:(budget|invoicer)\/)?)(features|compare)(?:\/|$)/.exec(url.pathname);
  if (resource) {
    const [, root, product = "finance"] = resource;
    const page = productPage(product, url.pathname.slice(root.length - 1), origin + root.slice(0, -1), previewLinks);
    if (!page) return new Response("Not found", { status: 404 });
    return new Response(localMarketing(page, root), {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  if (url.pathname === "/budget" || url.pathname === "/budget/auth/login")
    return Response.redirect(origin + "/budget/#demo/budget");
  if (url.pathname.startsWith("/budget/"))
    return url.pathname.startsWith("/budget/api/")
      ? new Response(null, { status: 404 })
      : asset(request);
  if (/^\/business\/invoicer(?:\/demo)?$/.test(url.pathname))
    return Response.redirect(origin + url.pathname + "/", 301);
  if (url.pathname === "/business/assets/northline-0024.pdf")
    return Response.redirect(origin + "/business/invoicer/demo/", 301);
  if (url.pathname === "/preview" || url.pathname.startsWith("/cloud/"))
    return new Response(hub, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  if (
    request.method !== "GET" &&
    request.method !== "HEAD" &&
    /^\/api\/(sync|import|restore|jobs|settings\/reset|transactions\/[^/]+\/attachments)(\/|$)/.test(
      url.pathname,
    )
  )
    return Response.json(
      { error: "This service is unavailable in the local design preview." },
      { status: 400 },
    );
  if (/^\/api\/export/.test(url.pathname))
    return Response.json(
      { error: "Background exports are unavailable in this preview." },
      { status: 400 },
    );
  const headers = new Headers(request.headers);
  headers.set("Cookie", cookie);
  return worker.fetch(new Request(request, { headers }), env, ctx);
}
// Smoke-check real routes and PDF rendering without opening a network port.
for (const path of [
  "/api/session",
  "/api/transactions",
  `/api/report?from=${year}-01-01&to=${year}-12-31`,
  "/invoicer/api/v1/invoices",
  "/invoicer/api/v1/customers",
  `/invoicer/api/v1/invoices/${sampleInvoices[0].id}/pdf`,
  "/business/",
  "/business/budget/",
  "/business/budget/pricing/",
  "/business/budget/features/",
  "/business/compare/tiller/",
  "/business/invoicer/features/track-payments/",
  "/business/invoicer/pricing/",
  "/business/pricing/",
  "/budget/",
  "/business/invoicer/",
  "/business/invoicer/demo/",
  "/business/assets/invoice-demo/editor.js",
  "/business/assets/invoice-demo/editor.css",
  "/invoicer/",
  "/invoicer/api/v1/docs",
  "/invoicer/LICENSE.txt",
]) {
  const response = await handle(new Request(origin + path));
  if (!response.ok)
    throw new Error(
      `Preview check failed: ${path} (${response.status}) ${await response.text()}`,
    );
}
console.log("Sample data and preview checks passed.");
if (process.argv.includes("--check")) {
  for (const db of databases) db.close();
} else {
  const server = createServer(async (req, res) => {
    try {
      if (req.headers.host !== `127.0.0.1:${port}`) {
        res.writeHead(403).end("Use the local preview address.");
        return;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 2_000_000) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      const response = await handle(
        new Request(new URL(req.url, origin), {
          method: req.method,
          headers: req.headers,
          ...(body.length ? { body } : {}),
        }),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      console.error(error);
      res.writeHead(500).end("Preview request failed.");
    }
  });
  server.on("error", (error) => {
    console.error(`Could not start the local preview: ${error.message}`);
    for (const db of databases) db.close();
    process.exitCode = 1;
  });
  server.listen(port, "127.0.0.1", () =>
    console.log(
      `\nPreview: ${origin}/preview\nFinance: ${origin}/\nInvoicer: ${origin}/invoicer/\n\nPress Ctrl+C to stop. All sample edits are discarded on restart.`,
    ),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => {
      server.close(() => {
        for (const db of databases) db.close();
        process.exit(0);
      });
    });
}
