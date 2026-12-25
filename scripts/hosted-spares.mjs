// Operator-side job for one pinned release. No Cloudflare credentials are
// available to signups. A failed refill retains its private journal for review.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import fs from "node:fs";
import { fingerprint, groupSecrets } from "./product-groups.mjs";
import { additions, provision, initialize } from "./spare-resources.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
export const targets = [
  "product.phooey-group-invoicer-spares",
  "product.phooey-group-finance-spares",
  "budget",
];
export const countSql = `SELECT count(*) AS total, count(*) FILTER(WHERE w.owner IS NULL AND
 h.state='ready' AND h.owner IS NULL AND h.binding='BUDGET_DB_' || replace(w.id,'-','_')
 AND w.id IN (SELECT workspace FROM routable_workspaces)) AS free
 FROM workspaces w LEFT JOIN budget_households h ON h.id=w.id`;

export function verifyPool(manifest, guard, counts, mode) {
  assert.equal(
    fingerprint(JSON.stringify(manifest)),
    guard.manifestHash,
    "Manifest changed since release",
  );
  assert.equal(manifest.controlDatabaseId, guard.control, "CONTROL changed");
  assert.equal(
    manifest.budgetSourceUrl,
    "https://github.com/benf2004/phooey-finance/tree/" + guard.sha,
  );
  assert.match(guard.sha, /^[0-9a-f]{40}$/);
  assert.equal(
    counts.total,
    manifest.slots.length,
    "Unexpected workspace inventory",
  );
  const managed = manifest.slots.filter((s) => s.shared);
  assert(
    managed.length &&
      managed.every(
        (s) =>
          s.shared.group === "spares" &&
          s.shared.mode === "shared" &&
          s.shared.generation === 1 &&
          !s.origin &&
          /^spare\d{3}$/.test(s.id),
      ),
    "Unexpected route configuration",
  );
  if (manifest.cloudReserve) {
    assert.equal(mode, "--check", "Cloudflare manages this reserve");
    return [];
  }
  return additions(manifest.slots, counts.free, mode === "--stage");
}

export function verifyBindings(config, bindings) {
  const live = new Map(bindings.map((b) => [b.name, b]));
  for (const d of config.d1_databases)
    assert.equal(
      live.get(d.binding)?.id,
      d.database_id,
      "D1 mismatch: " + d.binding,
    );
  for (const b of config.r2_buckets ?? [])
    assert.equal(
      live.get(b.binding)?.bucket_name,
      b.bucket_name,
      "Bucket mismatch: " + b.binding,
    );
  for (const service of config.services ?? [])
    assert.equal(
      live.get(service.binding)?.service,
      service.service,
      "Service mismatch: " + service.binding,
    );
  if (config.vars.MEMBERS) {
    assert.deepEqual(live.get("MEMBERS")?.json, config.vars.MEMBERS);
    for (const id of Object.keys(config.vars.MEMBERS)) {
      assert.equal(live.get("INVOICE_KEY_" + id)?.type, "secret_text");
      if (config.r2_buckets)
        assert.equal(live.get("ENCRYPTION_KEY_" + id)?.type, "secret_text");
    }
  } else if (config.name === "phooey-hosted-budget")
    assert.equal(live.get("BUDGET_SECRET")?.type, "secret_text");
}

export async function replenish(mode, dir, simulate) {
  assert(
    ["--check", "--refill", "--stage"].includes(mode) &&
      dir &&
      resolve(dir) === dir,
    "Use --check, --stage or --refill with an absolute private launch directory",
  );
  process.umask(0o077);
  process.chdir(root);
  process.env.WRANGLER_SEND_METRICS = "false";
  assert(
    fs.lstatSync(join(dir, "resources.json")).isFile(),
    "Use the private state directory directly, not a linked manifest",
  );
  const state = join(dir, "spare-pool");
  const file = (n) => join(state, n),
    data = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
  const write = (p, v) =>
    fs.writeFileSync(p, JSON.stringify(v, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  const replace = (p, v) => {
    write(p + ".next", v);
    fs.renameSync(p + ".next", p);
  };
  const lock = file("lock");
  fs.mkdirSync(lock);
  try {
    assert(
      !fs.existsSync(file("pending.json")),
      "Unfinished capacity change: inspect pending.json before retrying",
    );
    const guard = data(file("active.json")),
      manifest = data(join(dir, "resources.json"));
    const work = fs.mkdtempSync(file("run-"));
    const config = (n) => join(work, n + ".json"),
      readText = (n) => fs.readFileSync(join(work, n), "utf8");
    const generate = (m) => {
      replace(config("candidate"), m);
      execFileSync(
        process.execPath,
        ["scripts/configure-hosted.mjs", config("candidate"), work],
        { stdio: "ignore" },
      );
    };
    const run =
      simulate ??
      (async (...args) => {
        if (!args.includes("--config")) args.push("--config", config("portal"));
        const proc = promisify(execFile)(
          join(root, "node_modules/.bin/wrangler"),
          args,
          { timeout: 360000, maxBuffer: 8e6 },
        );
        proc.child.stdin.end();
        try {
          return (await proc).stdout;
        } catch (e) {
          // Deployment output contains configuration. Keep diagnostics private.
          fs.appendFileSync(
            join(work, "error.log"),
            (e.stdout || "") + "\n" + (e.stderr || ""),
          );
          throw Error(
            "Wrangler " +
              args.slice(0, 2).join(" ") +
              " failed. Inspect " +
              work,
          );
        }
      });
    const query = async (sql) =>
      JSON.parse(
        await run(
          "d1",
          "execute",
          "CONTROL",
          "--remote",
          "--command",
          sql,
          "--json",
        ),
      ).at(-1).results;
    const version = async (name) => {
      const v = JSON.parse(
        await run("deployments", "status", "--config", config(name), "--json"),
      ).versions;
      assert(
        v.length === 1 && v[0].percentage === 100,
        "Unexpected traffic split",
      );
      return v[0].version_id;
    };
    const inspect = async (name, versionId) => {
      const deployed = JSON.parse(
        await run(
          "versions",
          "view",
          versionId,
          "--config",
          config(name),
          "--json",
        ),
      );
      verifyBindings(data(config(name)), deployed.resources.bindings);
    };
    const checkLive = async (name) => {
      if ((await version(name)) !== guard.versions[name])
        throw Error("Deployment changed: " + name);
    };
    // Prevent stale config from even selecting a different CONTROL.
    assert.equal(
      fingerprint(JSON.stringify(manifest)),
      guard.manifestHash,
      "Manifest drift",
    );
    generate(manifest);
    const counts = (await query(countSql))[0];
    const ids = verifyPool(manifest, guard, counts, mode);
    console.log(
      new Date().toISOString(),
      "unassigned:",
      counts.free,
      "planned additions:",
      ids.length,
    );
    if (mode === "--check" || ids.length) {
      for (const name of ["portal", ...targets]) await checkLive(name);
      // Verify current keys before creating any resources. A missing backup
      // must not strand a batch or overwrite an existing customer's key.
      for (const { id, shared } of manifest.slots.filter((s) => s.shared)) {
        const finance = data(
          join(dir, id + "-finance-secret.json"),
        ).ENCRYPTION_KEY;
        const invoice = data(join(dir, id + "-invoice-secret.json")).ADMIN_KEY;
        assert(
          fingerprint(finance) === shared.financeKeyHash &&
            fingerprint(invoice) === shared.invoiceKeyHash,
          "Restore verified keys for " + id,
        );
      }
    }
    if (mode === "--check" || mode === "--stage")
      for (const name of ["portal", ...targets])
        await inspect(name, guard.versions[name]);
    if (mode === "--check" || !ids.length) {
      // Only remove this run's temporary generated configs.
      fs.rmSync(work, { recursive: true });
      return;
    }
    const inventory = JSON.parse(await run("d1", "list", "--json"));
    assert(
      inventory.some(
        (d) => d.name === "phooey-hosted-control" && d.uuid === guard.control,
      ),
    );
    const pending = file("pending.json");
    write(pending, { ids, work });
    const slots = await provision(ids, {
      run,
      save: (name, val) => write(join(dir, name), val),
      checkpoint: (journal) => replace(join(work, "provision.json"), journal),
    });
    const candidate = { ...manifest, slots: [...manifest.slots, ...slots] };
    generate(candidate);
    await initialize(slots, { run, config, readText });
    const keys = new Map();
    for (const { id, shared } of candidate.slots.filter((s) => s.shared))
      keys.set(id, {
        shared,
        finance: data(join(dir, id + "-finance-secret.json")).ENCRYPTION_KEY,
        invoice: data(join(dir, id + "-invoice-secret.json")).ADMIN_KEY,
      });
    const plan = data(config("product.manifest"));
    assert.deepEqual([...plan.invoicer, ...plan.finance], targets.slice(0, 2));
    const flags = new Map();
    for (const name of targets) {
      const c = data(config(name)),
        options = ["--config", config(name), "--keep-vars"];
      assert(!c.workers_dev && !c.preview_urls && !c.routes?.length);
      if (name !== "budget") {
        const secrets = groupSecrets(
          name === targets[0] ? "invoicer" : "finance",
          c,
          keys,
        );
        write(config(name + ".keys"), secrets);
        options.push("--secrets-file", config(name + ".keys"));
      }
      flags.set(name, options);
      await run("deploy", "--dry-run", ...options);
    }
    const registry = readText("register.sql")
      .split("\n")
      .filter((line) => ids.some((id) => line.includes("('" + id + "',")));
    assert.equal(registry.length, ids.length);
    const selected = ids.map((id) => "'" + id + "'").join(",");
    assert.equal(
      (
        await query(
          "SELECT 1 FROM workspaces WHERE id IN (" +
            selected +
            ") UNION ALL SELECT 1 FROM budget_households WHERE id IN (" +
            selected +
            ")",
        )
      ).length,
      0,
    );
    await query(
      ids
        .map((id) => readText(id + ".drain.sql"))
        .concat(registry)
        .join("\n"),
    );
    const checkManifest = () =>
      assert.equal(
        fingerprint(JSON.stringify(data(join(dir, "resources.json")))),
        guard.manifestHash,
        "Concurrent release",
      );
    for (const name of targets) {
      checkManifest();
      await checkLive("portal");
      await checkLive(name);
      const log = await run(
        "deploy",
        ...flags.get(name),
        "--message",
        "Refill Phooey workspace pool " + guard.sha,
      );
      const active = await version(name);
      assert(
        active !== guard.versions[name] && log.includes(active),
        "Version verification failed",
      );
      await inspect(name, active);
      guard.versions[name] = active;
    }
    checkManifest();
    for (const name of ["portal", ...targets]) await checkLive(name);
    for (const id of ids) {
      const info = await run("queues", "info", "phooey-hosted-" + id + "-jobs");
      assert(
        /^Number of Consumers: 1\s*$/m.test(info) &&
          /^Consumers: worker:phooey-group-finance-spares\s*$/m.test(info),
        "Missing queue consumer",
      );
    }
    // Only offer verified, still-fenced slots to the Cloudflare scheduler.
    const staging = mode === "--stage";
    if (!staging)
      await query(ids.map((id) => readText(id + ".activate.sql")).join("\n"));
    const rows = await query(
      "SELECT count(*) n FROM product_routes WHERE workspace IN (" +
        selected +
        ") AND " +
        (staging
          ? "generation=0 AND state='draining' AND target IS NULL AND resource IS NULL AND fingerprint IS NULL"
          : "generation=1 AND state='shared' AND target='phooey-group-'||product||'-spares'"),
    );
    assert.equal(rows[0].n, ids.length * 2);
    if (staging) candidate.cloudReserve = ids;
    checkManifest();
    replace(join(dir, "resources.json"), candidate);
    guard.manifestHash = fingerprint(JSON.stringify(candidate));
    replace(file("active.json"), guard);
    fs.renameSync(pending, join(work, "completed.json"));
    console.log(
      new Date().toISOString(),
      staging ? "staged:" : "activated:",
      ids.length,
    );
  } finally {
    fs.rmdirSync(lock);
  }
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  replenish(process.argv[2], process.argv[3]).catch((e) => {
    console.error(new Date().toISOString(), e.message);
    process.exitCode = 1;
  });
