// Only generated test manifests, local bindings and dry runs. Never read launch files.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { prepareProducts } from "../scripts/release-products.mjs";
import { fingerprint, groupSecrets } from "../scripts/product-groups.mjs";

const dir = mkdtempSync(join(tmpdir(), "phooey-local-"));
const read = (name) => readFileSync(join(dir, name), "utf8");
const config = (name) => JSON.parse(read(name + ".json"));
const keys = new Map();
const appOrigin = "https://finance.example.test",
  invoicerOrigin = "https://invoice.example.test";
const slots = ["west", "east", "canary", "fresh"].map((id) => {
  const finance = randomBytes(32).toString("base64"),
    invoice = randomBytes(32).toString("hex");
  const shared = {
    group: "test",
    mode: id === "canary" ? "invoice" : "shared",
    generation: 1,
    financeKeyHash: fingerprint(finance),
    invoiceKeyHash: fingerprint(invoice),
  };
  keys.set(id, { finance, invoice, shared });
  return {
    id,
    origin:
      id === "fresh"
        ? undefined
        : id === "west"
          ? "https://phooey-hosted-west.example.workers.dev"
          : "https://" + id + ".example.test",
    databaseId: randomUUID(),
    invoiceDatabaseId: randomUUID(),
    budgetDatabaseId: randomUUID(),
    shared,
  };
});
const manifest = {
  appOrigin,
  invoicerOrigin,
  portalOrigin: "https://portal.example.test",
  budgetPromoOrigin: "https://getbudget.example.test",
  invoicerMarketingOrigin: "https://getinvoicer.example.test",
  stripePrice: "price_suite",
  stripeBudgetPrice: "price_budget",
  stripeFinancePrice: "price_finance",
  budgetOrigin: "https://budget.example.test",
  controlDatabaseId: randomUUID(),
  slots,
};
function bundle(file, product) {
  const c = config(file),
    out = join(dir, "dist-" + file);
  const run = (...args) =>
    execFileSync(
      "node_modules/.bin/wrangler",
      [...args, "--config", join(dir, file + ".json")],
      {
        stdio: "inherit",
        env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      },
    );
  run("deploy", "--dry-run", "--outdir", out);
  run("types", join(dir, file + ".d.ts"), "--include-runtime", "false");
  const map = (items = [], name) =>
    Object.fromEntries(items.map((b) => [b.binding, b[name]]));
  return {
    name: c.name,
    modulesRoot: out,
    scriptPath: join(
      out,
      readdirSync(out).find((n) => n.endsWith(".js")),
    ),
    modules: true,
    compatibilityDate: c.compatibility_date,
    compatibilityFlags: c.compatibility_flags,
    bindings: {
      ...c.vars,
      ...(file === "budget"
        ? { BUDGET_SECRET: randomBytes(32).toString("hex") }
        : {}),
      ...(product ? groupSecrets(product, c, keys) : {}),
    },
    d1Databases: map(c.d1_databases, "database_id"),
    r2Buckets: map(c.r2_buckets, "bucket_name"),
    queueProducers: map(c.queues?.producers, "queue"),
    queueConsumers: Object.fromEntries(
      (c.queues?.consumers ?? []).map((b) => [
        b.queue,
        {
          maxBatchSize: b.max_batch_size,
          maxRetries: b.max_retries,
          maxBatchTimeout: 1,
        },
      ]),
    ),
    serviceBindings: {
      ...map(c.services, "service"),
      ...(c.assets
        ? {
            ASSETS: (req) => {
              const path = new URL(req.url).pathname;
              if (file === "portal" && /^\/business\/(?:budget\/|invoicer\/)?(?:pricing\/)?$/.test(path))
                return new Response(readFileSync(join(c.assets.directory, path, "index.html")), {
                  headers: { "content-type": "text/html; charset=utf-8" },
                });
              if (/^\/fonts\/[\w.-]+$/.test(path))
                return new Response(
                  readFileSync(join(c.assets.directory, path)),
                  { headers: { "content-type": "font/ttf" } },
                );
              return new Response("static");
            },
          }
        : {}),
    },
    outboundService: () => new Response(null, { status: 403 }),
  };
}
const execute = (db, sql) =>
  db.exec(sql.replace(/^\s*--.*$/gm, "").replaceAll("\n", " "));
async function database(binding, worker, path) {
  const db = await mf.getD1Database(binding, worker);
  for (const file of readdirSync(path)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    await execute(db, readFileSync(join(path, file), "utf8"));
  return db;
}
let mf;
try {
  const path = join(dir, "fixture.json");
  writeFileSync(path, JSON.stringify(manifest));
  execFileSync(process.execPath, ["scripts/configure-hosted.mjs", path, dir], {
    stdio: "inherit",
  });
  const plan = config("product.manifest");
  assert.equal(
    config("portal").services.filter((s) =>
      s.binding.startsWith("FINANCE_GROUP_"),
    ).length,
    1,
  );
  const workers = [
    bundle("portal"),
    bundle("budget"),
    ...plan.invoicer.map((file) => bundle(file, "invoicer")),
    ...plan.finance.map((file) => bundle(file, "finance")),
    ...plan.aliases.map((file) => bundle(file)),
  ];
  mf = new Miniflare(convertV4MiniflareOptions({ cf: false, workers }));
  assert.equal(config("portal").vars.STRIPE_PRICE, "price_suite");
  assert.equal(config("portal").vars.STRIPE_BUDGET_PRICE, "price_budget");
  assert.equal(config("portal").vars.STRIPE_FINANCE_PRICE, "price_finance");
  for (const [host, name, amount] of [
    [manifest.budgetPromoOrigin, "Budget", 10],
    [manifest.invoicerMarketingOrigin, "Invoicer", 15],
    [manifest.portalOrigin, "Finance", 15],
  ]) {
    const home = await (await mf.dispatchFetch(host + "/")).text();
    assert.ok(home.includes('href="/pricing/"'), name + " pricing link");
    const response = await mf.dispatchFetch(host + "/pricing/");
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes("<title>" + name + " pricing"), name + " pricing page");
    assert.ok(html.includes("<b>$" + amount + "</b>"));
    assert.equal(html.match(/<article class="plan\b/g)?.length, 2);
    assert.ok(html.includes("<b>$19</b>"));
    assert.ok(home.includes("30 days") && html.includes("30 days"), name + " trial duration");
    assert.equal(home.includes("SimpleFIN bank sync <strong>+$1.50/month"), name !== "Invoicer");
    if (name !== "Invoicer")
      assert.ok(home.includes("https://docs.phooey.foo/" + name.toLowerCase() + "/mcp/"));
    assert.ok(html.includes("+$1.50/month") && html.includes("billed separately"));
    const base = name === "Budget" ? "budget" : "finance";
    assert.ok(html.includes("https://docs.phooey.foo/" + base + "/mcp/"));
    for (const other of [manifest.budgetPromoOrigin, manifest.invoicerMarketingOrigin, manifest.portalOrigin])
      if (other !== host) assert.ok(html.includes('href="' + other + '/"'), name + " link to " + other);
    const signup = appOrigin + "/cloud/signup?next=%2Fcloud%2Faccount%3Fplan%3D";
    const actions = [...html.matchAll(/<a\s+class="plan-action[^"]*"\s+href="([^"]+)"/g)];
    assert.deepEqual(actions.map((match) => match[1]), [
      base === "budget" ? manifest.budgetOrigin + "/auth/login?signup=1" : signup + "finance",
      signup + "bundle",
    ], name + " signup destinations");
    const resources = {
      Budget: ["/features/import-transactions/", "/compare/ynab/"],
      Finance: ["/features/quarterly-estimates/", "/compare/tiller/"],
      Invoicer: ["/features/track-payments/", "/compare/square/"],
    };
    for (const path of resources[name]) {
      for (const page of [home, html])
        assert.ok(page.includes('href="' + path + '"'), name + " footer link " + path);
      const resource = await mf.dispatchFetch(host + path);
      assert.equal(resource.status, 200);
      const content = await resource.text();
      assert.ok(content.includes('rel="canonical" href="' + host + path + '"'));
      assert.ok(content.includes('href="' + actions[0][1] + '"'), name + " resource signup");
    }
  }
  console.log("Verified Budget, Finance and Invoicer pricing pages and signup destinations in workerd.");
  const control = await database(
    "CONTROL",
    workers[0].name,
    "apps/account/hosted/migrations",
  );
  for (const { id, finance, invoicer } of plan.slots) {
    const ledger = await database(
      "DB_" + id,
      finance,
      "apps/finance/migrations",
    );
    const invoices = await database(
      "DB_" + id,
      invoicer,
      "apps/invoicer/migrations",
    );
    await execute(ledger, read(id + ".identity.sql"));
    await execute(invoices, read(id + "-invoicer.identity.sql"));
    await (
      await mf.getR2Bucket("FILES_" + id, finance)
    ).put(".phooey-workspace-v1", read(id + ".marker"));
    await ledger
      .prepare("INSERT INTO accounts(id,name) VALUES ('same',?)")
      .bind(id)
      .run();
    await invoices.prepare("UPDATE businesses SET name=?").bind(id).run();
    await execute(control, read(id + ".drain.sql"));
    await execute(control, read(id + ".activate.sql"));
    await control
      .prepare(
        "INSERT INTO customers(id,email,subject,paid_until) VALUES (?,?,?,unixepoch()+3600)",
      )
      .bind(id, id + "@example.test", id)
      .run();
    await control
      .prepare("UPDATE workspaces SET owner=? WHERE id=?")
      .bind(id, id)
      .run();
  }
  // Exercise the actual cron -> Queues -> household path with one due and
  // one future household. Their expired approvals deliberately share an ID.
  assert.deepEqual(config("budget").triggers.crons, ["* * * * *"]);
  await execute(control, read("register.sql"));
  const homes = new Map();
  for (const id of ["west", "fresh"]) {
    const db = await database(
      "BUDGET_DB_" + id,
      workers[1].name,
      "apps/budget/migrations",
    );
    await db
      .prepare("INSERT INTO budget_identity VALUES(1,?,1)")
      .bind(id)
      .run();
    await db
      .prepare(
        "INSERT INTO budget_approvals VALUES('same','grant',?,0,'fp','{}',1,NULL)",
      )
      .bind(id)
      .run();
    await control
      .prepare(
        "UPDATE budget_households SET owner=?,state='active',next_sync=? WHERE id=?",
      )
      .bind(id, id === "west" ? 0 : Math.floor(Date.now() / 1000) + 7200, id)
      .run();
    homes.set(id, db);
  }
  const scheduler = await mf.getWorker(workers[1].name);
  await scheduler.scheduled({ cron: "* * * * *" });
  const finished = () =>
    control
      .prepare(
        "SELECT 1 FROM budget_households WHERE id='west' AND schedule_token IS NULL AND next_sync>unixepoch()+3000",
      )
      .first();
  for (let attempt = 0; attempt < 100 && !(await finished()); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(await finished(), "Hourly maintenance did not complete");
  for (const [id, db] of homes)
    assert.equal(
      await db.prepare("SELECT count(*) n FROM budget_approvals").first("n"),
      id === "west" ? 0 : 1,
    );
  console.log(
    "Verified Budget cron, queue and isolated household cleanup in workerd.",
  );
  // Run the real preflight with local D1 rows and synthetic secrets. No CLI
  // calls are allowed through this adapter.
  const records = new Map();
  for (const { id } of slots) {
    records.set(
      id,
      (
        await control
          .prepare(
            "SELECT r.*,w.origin FROM product_routes r JOIN workspaces w ON r.workspace=w.id WHERE r.workspace=?",
          )
          .bind(id)
          .all()
      ).results,
    );
    writeFileSync(
      join(dir, id + "-finance-secret.json"),
      JSON.stringify({ ENCRYPTION_KEY: keys.get(id).finance }),
    );
    writeFileSync(
      join(dir, id + "-invoice-secret.json"),
      JSON.stringify({ ADMIN_KEY: keys.get(id).invoice }),
    );
  }
  const prepare = () =>
    prepareProducts({
      m: manifest,
      dir,
      read: (path) => JSON.parse(readFileSync(path, "utf8")),
      writePrivate: (path, value) => writeFileSync(path, JSON.stringify(value)),
      wrangler(args) {
        if (args[0] === "r2")
          return read(
            args[3].match(/^phooey-hosted-(.+)-files\//)[1] + ".marker",
          );
        assert.equal(args[0], "d1");
        return JSON.stringify([
          { results: records.get(args.at(-2).match(/workspace='(.+)'/)[1]) },
        ]);
      },
    });
  await prepare();
  for (const file of [...plan.finance, ...plan.invoicer]) {
    const c = config(file);
    assert.deepEqual(
      config(file + ".keys"),
      groupSecrets(
        plan.finance.includes(file) ? "finance" : "invoicer",
        c,
        keys,
      ),
    );
  }
  // A regenerated manifest cannot silently drop a customer's old address.
  const legacyOrigin = slots[0].origin;
  delete slots[0].origin;
  await assert.rejects(prepare, /Drain and verify/);
  slots[0].origin = legacyOrigin;
  records.get("west")[0].generation++;
  await assert.rejects(prepare, /Drain and verify/);
  records.get("west")[0].generation--;
  writeFileSync(
    join(dir, "west-finance-secret.json"),
    JSON.stringify({ ENCRYPTION_KEY: keys.get("east").finance }),
  );
  await assert.rejects(prepare, /Restore verified keys/);

  // The same pending job ID exists in both ledgers. Only the west queue fires.
  const target = plan.slots[0].finance;
  const west = await mf.getD1Database("DB_west", target),
    east = await mf.getD1Database("DB_east", target);
  for (const db of [west, east])
    await db
      .prepare("INSERT INTO jobs(id,kind,payload) VALUES('same','cleanup',?)")
      .bind(JSON.stringify({ cutoff: 1000 }))
      .run();
  await (
    await mf.getQueueProducer("JOBS_west", target)
  ).send({ workspace: "west", generation: 1, jobId: "same" });
  const status = (db) =>
    db.prepare("SELECT status FROM jobs WHERE id='same'").first("status");
  for (
    let attempt = 0;
    attempt < 100 && (await status(west)) !== "complete";
    attempt++
  )
    await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(await status(west), "complete");
  assert.equal(await status(east), "queued");

  const results = await Promise.all(
    slots.flatMap(({ id, origin }) =>
      [appOrigin, invoicerOrigin, origin].filter(Boolean).map(async (host) => {
        const value = randomBytes(32).toString("base64url");
        await control
          .prepare("INSERT INTO sessions VALUES(?,?,?,unixepoch()+3600)")
          .bind(
            fingerprint(value),
            id,
            host === origin ? host + "#dashboard" : host,
          )
          .run();
        const invoice = host === invoicerOrigin;
        const worker =
          host === origin
            ? id === "west"
              ? "phooey-hosted-west"
              : id === "canary"
                ? "phooey-hosted-canary"
                : workers[0].name
            : workers[0].name;
        const response = await (
          await mf.getWorker(worker)
        ).fetch(host + (invoice ? "/api/v1/businesses" : "/api/accounts"), {
          headers: {
            Cookie:
              (host === origin
                ? "__Host-phooey_dashboard="
                : "__Host-phooey_session=") + value,
            "X-Phooey-Workspace": "east",
            "X-Phooey-Operation": "closure",
          },
        });
        const body = await response.text();
        assert.equal(response.status, 200, host + " " + body);
        const data = JSON.parse(body);
        assert.equal((invoice ? data.items : data)[0].name, id);
        if (!invoice) return;
        const headers = {
          Cookie: "__Host-phooey_session=" + value,
          Origin: host,
          "Content-Type": "application/json",
          "Idempotency-Key": "same-invoice-key",
          "X-Phooey-Workspace": "east",
        };
        const create = async () => {
          const response = await mf.dispatchFetch(host + "/api/v1/invoices", {
            method: "POST",
            headers,
            body: JSON.stringify({
              business: { name: id },
              billTo: { name: "Synthetic" },
              items: [{ description: "Design", quantity: "1", rate: "120" }],
              status: "issued",
            }),
          });
          const text = await response.text();
          assert.ok(response.ok, host + " " + response.status + " " + text);
          return JSON.parse(text);
        };
        const issued = await create();
        assert.equal(issued.number, "INV-0001");
        assert.equal((await create()).id, issued.id);
        const pdf = await mf.dispatchFetch(
          host + "/api/v1/invoices/" + issued.id + "/pdf",
          { headers },
        );
        assert.equal(pdf.status, 200);
        assert.equal(
          Buffer.from(await pdf.arrayBuffer())
            .subarray(0, 5)
            .toString(),
          "%PDF-",
        );
        return issued.id;
      }),
    ),
  );
  assert.equal(new Set(results.filter(Boolean)).size, slots.length);
  console.log(
    "Verified concurrent gateway, shared pair, invoice-only canary and both legacy origin types in workerd.",
  );
} finally {
  await mf?.dispose();
  rmSync(dir, { recursive: true, force: true });
}
