import { readFile } from "node:fs/promises";
// Exercise the actual Worker runtime and all of its local bindings. No Cloudflare
// account, provider token, production config or attachment to a real D1 is needed.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

async function freePort() {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const { port } = listener.address();
  listener.close();
  await once(listener, "close");
  return port;
}

const root = fileURLToPath(new URL("../", import.meta.url));
const port = await freePort();
const origin = "http://127.0.0.1:" + port;
const workspace = await mkdtemp(join(tmpdir(), "budget-integration-"));
const config = join(workspace, "wrangler.json");
const persist = join(workspace, "data");
const bundled = process.argv.includes("--suite");
const mount = bundled ? "/budget" : "";
const admin = randomBytes(32).toString("hex");
const secret = randomBytes(32).toString("hex");
function wrangler(...args) {
  const child = spawn(
    process.execPath,
    [
      join(root, "node_modules/wrangler/bin/wrangler.js"),
      ...args,
      "--local",
      "--config",
      config,
      "--persist-to",
      persist,
    ],
    {
      cwd: workspace,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: workspace,
        TMPDIR: workspace,
        WRANGLER_SEND_METRICS: "false",
        WRANGLER_LOG_PATH: join(workspace, "logs"),
        NO_COLOR: "1",
        CI: "true",
      },
    },
  );
  let output = "";
  for (const stream of [child.stderr, child.stdout])
    stream.on("data", (buf) => {
      output += buf;
    });
  const logs = () =>
    output.replaceAll(admin, "[redacted]").replaceAll(secret, "[redacted]");
  const done = once(child, "close").then(([code]) => {
    if (code !== 0) throw Error("Wrangler stopped (" + code + "). " + logs());
  });
  return { child, done, logs };
}
async function api(
  path,
  cookie = "",
  data,
  status = 200,
  method = data === undefined ? "GET" : "POST",
  source = origin,
) {
  const response = await fetch(origin + mount + "/api" + path, {
    method,
    headers: {
      Origin: source,
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(
    response.status,
    status,
    method +
      " " +
      path +
      " returned " +
      response.status +
      " instead of " +
      status,
  );
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  const value = await response.json();
  return { cookie: response.headers.get("set-cookie")?.split(";")[0], value };
}

let worker;
try {
  await writeFile(
    join(workspace, ".dev.vars"),
    "ADMIN_KEY=" + admin + "\nBUDGET_SECRET=" + secret + "\n",
    { mode: 0o600 },
  );
  await writeFile(
    config,
    JSON.stringify({
      name: "budget-local-integration",
      main: join(root, "src/worker.ts"),
      compatibility_date: "2026-11-12",
      compatibility_flags: ["nodejs_compat"],
      assets: {
        directory: join(root, "dist"),
        binding: "ASSETS",
        not_found_handling: "single-page-application",
        run_worker_first: ["/api/*", "/mcp", "/.well-known/*", "/oauth/*"],
      },
      d1_databases: [
        {
          binding: "DB",
          database_name: "budget-test",
          database_id: randomUUID(),
          migrations_dir: join(root, "migrations"),
        },
      ],
      r2_buckets: [{ binding: "FILES", bucket_name: "budget-test-files" }],
      queues: {
        producers: [{ binding: "JOBS", queue: "budget-test-jobs" }],
        consumers: [
          {
            queue: "budget-test-jobs",
            max_batch_size: 1,
            max_batch_timeout: 1,
          },
        ],
      },
    }),
  );
  if (bundled) {
    const suite = JSON.parse(
      await readFile(join(root, "../../wrangler.suite.jsonc"), "utf8"),
    );
    suite.main = join(root, "../..", suite.main);
    suite.assets.directory = join(root, "../..", suite.assets.directory);
    for (const db of suite.d1_databases) {
      db.database_id = randomUUID();
      db.migrations_dir = join(root, "../..", db.migrations_dir);
    }
    for (const q of suite.queues.consumers) q.max_batch_timeout = 1;
    await writeFile(config, JSON.stringify(suite));
    await wrangler("d1", "migrations", "apply", "INVOICER_DB").done;
    await wrangler("d1", "migrations", "apply", "BUDGET_DB").done;
  }
  await wrangler("d1", "migrations", "apply", "DB").done;
  worker = wrangler(
    "dev",
    "--ip",
    "127.0.0.1",
    "--port",
    String(port),
    "--inspector-port",
    "0",
  );
  worker.done.catch(() => {});
  for (let i = 0; i < 120; i++) {
    try {
      if (
        (
          await fetch(origin + mount + "/api/bootstrap", {
            signal: AbortSignal.timeout(1000),
          })
        ).ok
      )
        break;
    } catch {}
    if (worker.child.exitCode !== null || i === 119)
      throw Error("Local Worker failed to start. " + worker.logs());
    await wait(200);
  }
  const page = await fetch(origin + mount + "/");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /phooey! budget/i);
  if (bundled) {
    assert.doesNotMatch(
      await (await fetch(origin + "/")).text(),
      /<title>phooey! budget/i,
    );
    assert.match(
      await (await fetch(origin + "/budget/settings")).text(),
      /phooey! budget/i,
    );
  }
  await api("/session", "", undefined, 401);
  await api("/login", "", { key: admin }, 403, "POST", "https://other.example");
  const owner = (await api("/login", "", { key: admin })).cookie;
  assert(owner);
  const base = "/households/local";
  const date = "2026-05-05";
  const purchase = {
    revision: 0,
    requestKey: randomUUID(),
    action: [
      {
        kind: "account",
        value: {
          id: "checking",
          name: "Checking",
          currency: "USD",
          balance: 50000,
          kind: "cash",
          date: "2026-05-01",
        },
      },
      { kind: "category", value: { id: "food", name: "Groceries" } },
      {
        kind: "target",
        value: {
          categoryId: "food",
          from: "2026-05-01",
          amount: 20000,
          rollover: true,
        },
      },
      {
        kind: "transaction",
        value: {
          id: "first",
          payee: "Farmers market",
          type: "expense",
          categoryId: "food",
          accountId: "checking",
          date,
          amount: -4250,
        },
      },
    ],
  };
  await api(base + "/actions", owner, purchase);
  const again = await api(base + "/actions", owner, purchase);
  assert.equal(again.value.transactions.length, 1);
  await api(
    base + "/actions",
    owner,
    { ...purchase, requestKey: randomUUID() },
    409,
  );
  const report = base + "/reports?date=" + date;
  const { value: result } = await api(report, owner);
  assert.equal(result.remaining, 15750);
  assert.equal(result.rows.find((c) => c.categoryId === "food").spent, 4250);
  await api("/households/another/data", owner, undefined, 404);
  console.log(
    "Budget Worker · owner session, household isolation, purchase, replay and revision checks passed.",
  );

  const {
    value: { url },
  } = await api(base + "/invitations", owner, { role: "viewer" });
  const invite = {
    name: "Viewer",
    token: new URLSearchParams(new URL(url).hash.slice(1)).get("invite"),
  };
  const { cookie: guest } = await api("/accept", "", invite);
  assert(guest);
  await api("/accept", "", invite, 403);
  assert.equal((await api(report, guest)).value.remaining, 15750);
  await api(base + "/actions", guest, purchase, 403);
  await api(base + "/export", guest, undefined, 403);
  const viewer = (await api("/session", guest)).value.userId;
  await api(
    base + "/members/" + viewer,
    owner,
    { role: "editor" },
    200,
    "PATCH",
  );
  await api(base + "/connection", guest, { token: "invalid" }, 403);
  const csv = {
    accountId: "checking",
    text:
      "Date,Payee,Amount,Category\n" +
      Array.from(
        { length: 75 },
        (_, i) => date + ",Shop " + i + ",-1.00,Groceries",
      ).join("\n"),
  };
  assert.equal(
    (await api(base + "/imports/preview", guest, csv)).value.rows.length,
    75,
  );
  const queued = await api(base + "/imports", guest, csv, 202);
  for (let i = 0; i < 100; i++) {
    const job = (await api(base + "/jobs", guest)).value.jobs.find(
      (j) => j.id === queued.value.jobId,
    );
    assert(job);
    if (job.status === "complete") {
      assert.equal(job.processed, 75);
      break;
    }
    if (i === 99 || ["paused", "cancelled", "failed"].includes(job.status))
      throw Error(
        "Local import did not complete. Status " +
          job.status +
          ". " +
          worker.logs(),
      );
    await wait(200);
  }
  assert.equal(
    (await api(base + "/imports", guest, csv, 202)).value.jobId,
    queued.value.jobId,
  );
  assert.equal(
    (await api(base + "/data", owner)).value.transactions.length,
    76,
  );
  assert.equal((await api(report, owner)).value.remaining, 8250);
  console.log(
    "Budget Worker · guest invitation, role checks, R2 staging and 75-row queue replay passed.",
  );
  const { testMCP } = await import("./test-mcp.mjs");
  await testMCP({ api, base, origin, mount, owner, guest, viewer });
  await api(base + "/imports", guest, csv, 403);
  await api(base + "/members/" + viewer, owner, {}, 200, "DELETE");
  await api(base + "/data", guest, undefined, 401);
  if (process.argv.includes("--browser")) {
    const { testBudgetBrowser } =
      await import("../../../scripts/test-budget-browser.mjs");
    await testBudgetBrowser(origin + mount, admin);
  }
  const { value: before } = await api(base + "/data", owner);
  await api(
    base + "/clear",
    owner,
    { revision: before.revision, name: "wrong" },
    409,
  );
  await api(base + "/clear", owner, {
    revision: before.revision,
    name: before.settings.name,
  });
  const { value: after } = await api(base + "/data", owner);
  assert.equal(after.transactions.length, 0);
  assert.equal(after.accounts.length, 0);
  assert.equal(after.categories.length, before.categories.length);
  assert.equal(after.settings.name, before.settings.name);
  await api("/logout", owner, {});
  await api(base + "/data", owner, undefined, 401);
  console.log(
    "Budget Worker · demotion, session revocation and logout passed.",
  );
} finally {
  if (worker) {
    worker.child.kill("SIGTERM");
    await worker.done.catch(() => {});
  }
  await rm(workspace, { recursive: true, force: true });
}
