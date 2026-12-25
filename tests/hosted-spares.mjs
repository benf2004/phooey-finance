// Exercise the real scheduler, generated routing, SQL and key isolation with
// synthetic files and in-memory databases. No network or provider credentials.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { countSql, replenish, targets } from "../scripts/hosted-spares.mjs";
import { fingerprint } from "../scripts/product-groups.mjs";
import { testScheduler } from "./cloud-capacity.mjs";
import { additions } from "../scripts/spare-resources.mjs";
import {
  capacityDirectory,
  prepareProducts,
} from "../scripts/release-products.mjs";
const dir = fs.mkdtempSync(join(tmpdir(), "spare-check-"));
const pool = join(dir, "spare-pool");
fs.mkdirSync(pool);
const save = (file, value) =>
  fs.writeFileSync(join(dir, file), JSON.stringify(value));
const read = (file) => JSON.parse(fs.readFileSync(file));
const db = () => new DatabaseSync(":memory:");
const control = db();
const migrate = (d, folder) => {
  for (const name of fs
    .readdirSync(folder)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    d.exec(fs.readFileSync(join(folder, name), "utf8"));
};
const stores = new Map(),
  markers = new Map();
const sha = "a".repeat(40);
const manifest = {
  appOrigin: "https://app.example.test",
  portalOrigin: "https://portal.example.test",
  budgetOrigin: "https://budget.example.test",
  invoicerOrigin: "https://invoice.example.test",
  budgetSourceUrl: "https://github.com/benf2004/phooey-finance/tree/" + sha,
  controlDatabaseId: randomUUID(),
  slots: [],
};
const inventory = [
  { uuid: manifest.controlDatabaseId, name: "phooey-hosted-control" },
];
const versions = Object.fromEntries(
  ["portal", ...targets].map((name) => [name, randomUUID()]),
);
const results = (rows) => JSON.stringify([{ results: rows }]);
let changes = 0;
const run = async (...args) => {
  const cmd = args.slice(0, 2).join(" ");
  const option = (k) => args[args.indexOf(k) + 1];
  const config = args.includes("--config") ? read(option("--config")) : null;
  if (cmd === "d1 list") return JSON.stringify(inventory);
  if (cmd === "d1 create") {
    inventory.push({ name: args[2], uuid: randomUUID() });
    changes++;
    return "";
  }
  if (cmd === "d1 migrations") {
    const block = config.d1_databases.find((b) => b.binding === args[3]);
    const d = db();
    stores.set(block.database_id, d);
    migrate(d, block.migrations_dir);
    return "";
  }
  if (cmd === "d1 execute") {
    const sql = option("--command");
    if (args[2] === "CONTROL") {
      if (sql.startsWith("SELECT")) return results(control.prepare(sql).all());
      control.exec(sql);
      return results([]);
    }
    const d = stores.get(
      config.d1_databases.find((b) => b.binding === args[2]).database_id,
    );
    const index = sql.lastIndexOf("SELECT ");
    d.exec(sql.slice(0, index));
    return results(d.prepare(sql.slice(index)).all());
  }
  if (cmd === "r2 bucket" || cmd === "queues list" || cmd === "queues create")
    return "";
  if (cmd === "r2 object") {
    if (args[2] === "put")
      markers.set(args[3], fs.readFileSync(option("--file"), "utf8"));
    return markers.get(args[3]);
  }
  if (cmd === "queues info")
    return "Number of Consumers: 1\nConsumers: worker:phooey-group-finance-spares";
  const key = option("--config")
    .split("/")
    .pop()
    .replace(/\.json$/, "");
  if (cmd === "versions view") {
    const bindings = [
      ...config.d1_databases.map((b) => ({
        name: b.binding,
        id: b.database_id,
      })),
      ...(config.services ?? []).map((b) => ({
        name: b.binding,
        service: b.service,
      })),
      ...(config.r2_buckets ?? []).map((b) => ({
        name: b.binding,
        bucket_name: b.bucket_name,
      })),
      { name: "BUDGET_SECRET", type: "secret_text" },
      { name: "MEMBERS", json: config.vars.MEMBERS },
    ];
    for (const id of Object.keys(config.vars.MEMBERS ?? {}))
      for (const prefix of ["INVOICE_KEY_", "ENCRYPTION_KEY_"])
        bindings.push({ name: prefix + id, type: "secret_text" });
    return JSON.stringify({ resources: { bindings } });
  }
  if (cmd === "deployments status")
    return JSON.stringify({
      versions: [{ percentage: 100, version_id: versions[key] }],
    });
  if (args[0] === "deploy") {
    assert(targets.includes(key));
    if (args.includes("--dry-run")) return "";
    assert.equal(control.prepare(countSql).get().free, changes === 9 ? 1 : 4);
    assert.equal(markers.size, changes / 3);
    if (key !== "budget")
      assert(Object.keys(read(option("--secrets-file"))).length >= 4);
    return (versions[key] = randomUUID());
  }
  throw Error("Unexpected command " + cmd);
};
try {
  migrate(control, "apps/account/hosted/migrations");
  const id = "spare001",
    finance = randomBytes(32).toString("base64"),
    invoice = randomBytes(32).toString("hex");
  save(id + "-finance-secret.json", { ENCRYPTION_KEY: finance });
  save(id + "-invoice-secret.json", { ADMIN_KEY: invoice });
  manifest.slots.push({
    id,
    databaseId: randomUUID(),
    budgetDatabaseId: randomUUID(),
    invoiceDatabaseId: randomUUID(),
    shared: {
      group: "spares",
      mode: "shared",
      generation: 1,
      financeKeyHash: fingerprint(finance),
      invoiceKeyHash: fingerprint(invoice),
    },
  });
  control.exec(
    "INSERT INTO workspaces(id,origin) VALUES('spare001','@spare001'); INSERT INTO budget_households(id,binding,state) VALUES('spare001','BUDGET_DB_spare001','ready')",
  );
  save("resources.json", manifest);
  save("spare-pool/active.json", {
    manifestHash: fingerprint(JSON.stringify(manifest)),
    sha,
    control: manifest.controlDatabaseId,
    versions,
  });
  await replenish("--check", dir, run);
  assert.equal(changes, 0);
  const live = versions.portal;
  versions.portal = randomUUID();
  await assert.rejects(replenish("--refill", dir, run), /Deployment changed/);
  versions.portal = live;
  save(id + "-invoice-secret.json", { ADMIN_KEY: "invalid" });
  await assert.rejects(
    replenish("--refill", dir, run),
    /Restore verified keys/,
  );
  assert.equal(changes, 0);
  save(id + "-invoice-secret.json", { ADMIN_KEY: invoice });
  await replenish("--refill", dir, run);
  assert.equal(changes, 9);
  const release = join(dir, "release");
  fs.mkdirSync(release);
  assert.equal(await capacityDirectory(release), release);
  fs.symlinkSync(dir, join(release, "capacity-state"), "dir");
  fs.symlinkSync(
    "capacity-state/resources.json",
    join(release, "resources.json"),
  );
  assert.equal(await capacityDirectory(release), fs.realpathSync(dir));
  await assert.rejects(replenish("--refill", release, run), /linked manifest/);
  const completed = fs
    .readdirSync(pool)
    .map((name) => join(pool, name))
    .find((path) => fs.existsSync(join(path, "completed.json")));
  for (const name of fs.readdirSync(completed)) {
    if (
      name.endsWith(".marker") ||
      (name.startsWith("product.") && !name.endsWith(".keys.json"))
    )
      fs.copyFileSync(join(completed, name), join(release, name));
  }
  // Model a subsequent release. Keys for newly provisioned slots live
  // exclusively in the runner state, separate from generated configurations.
  control.exec(fs.readFileSync(join(completed, "spare001.drain.sql"), "utf8"));
  control.exec(
    fs.readFileSync(join(completed, "spare001.activate.sql"), "utf8"),
  );
  const prepared = await prepareProducts({
    m: read(join(release, "resources.json")),
    dir: release,
    read,
    writePrivate: (file, values) =>
      assert.deepEqual(
        values,
        read(join(completed, file.slice(release.length + 1))),
      ),
    wrangler(args) {
      if (args[0] === "r2")
        return fs.readFileSync(
          join(release, args[3].split("-")[2] + ".marker"),
          "utf8",
        );
      return results(control.prepare(args.at(-2)).all());
    },
  });
  assert.equal(prepared.slots.length, 4);
  assert.equal(control.prepare(countSql).get().free, 4);
  assert.equal(read(join(dir, "resources.json")).slots.length, 4);
  await replenish("--refill", dir, run);
  assert.equal(changes, 9);
  const full = Array(12).fill(manifest.slots[0]);
  assert.throws(() => additions(full, 1), /limit/);
  assert.equal(additions(full.slice(0, 11), 0).length, 1);
  fs.mkdirSync(join(pool, "lock"));
  await assert.rejects(replenish("--refill", dir, run), /EEXIST/);
  fs.rmdirSync(join(pool, "lock"));
  const interrupt = async (...args) => {
    if (args[0] === "d1" && args[1] === "create")
      throw Error("Interrupted create");
    if (args.includes(countSql)) return results([{ total: 4, free: 1 }]);
    return run(...args);
  };
  const broken = join(dir, "interrupted");
  fs.mkdirSync(join(broken, "spare-pool"), { recursive: true });
  for (const file of [
    "resources.json",
    "spare-pool/active.json",
    ...fs.readdirSync(dir).filter((name) => name.endsWith("-secret.json")),
  ])
    fs.copyFileSync(join(dir, file), join(broken, file));
  await assert.rejects(
    replenish("--refill", broken, interrupt),
    /Interrupted create/,
  );
  await assert.rejects(replenish("--refill", broken, run), /Unfinished/);
  await replenish("--stage", dir, run);
  const staged = read(join(dir, "resources.json"));
  assert.equal(staged.cloudReserve.length, 8);
  assert.equal(staged.slots.length, 12);
  assert.equal(control.prepare(countSql).get().free, 4);
  assert.equal(
    control
      .prepare("SELECT count(*) n FROM product_routes WHERE state='draining'")
      .get().n,
    16,
  );
  await replenish("--check", dir, run);
  for (const mode of ["--stage", "--refill"])
    await assert.rejects(replenish(mode, dir, run), /Cloudflare manages/);
  assert.equal(changes, 33);
  const stagedRun = fs
    .readdirSync(pool)
    .map((name) => join(pool, name))
    .find(
      (path) =>
        path !== completed && fs.existsSync(join(path, "completed.json")),
    );
  await testScheduler(staged, read(join(pool, "active.json")), stagedRun);
  console.log(
    "Verified refill, deployment drift, bounded growth, binding checks, replay and failure lock.",
  );
} finally {
  control.close();
  for (const d of stores.values()) d.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
