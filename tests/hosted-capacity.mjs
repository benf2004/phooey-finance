// Exercise the production generator, including migration descriptors, without
// reading a launch manifest or connecting to Cloudflare.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID, randomBytes } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const slots = Array.from({ length: 5000 }, (_, i) => ({
  id: "customer-" + i,
  databaseId: randomUUID(),
  invoiceDatabaseId: randomUUID(),
  budgetDatabaseId: randomUUID(),
  shared: {
    mode: "shared",
    generation: 1,
    group: "pool-" + Math.floor(i / 24),
    financeKeyHash: randomBytes(32).toString("hex"),
    invoiceKeyHash: randomBytes(32).toString("hex"),
  },
}));
const dir = mkdtempSync(join(tmpdir(), "phooey-capacity-"));
const db = new DatabaseSync(":memory:");
try {
  const fixture = join(dir, "fixture.json");
  writeFileSync(
    fixture,
    JSON.stringify({
      appOrigin: "https://app.example.test",
      portalOrigin: "https://portal.example.test",
      budgetOrigin: "https://budget.example.test",
      invoicerOrigin: "https://invoice.example.test",
      controlDatabaseId: randomUUID(),
      slots,
    }),
  );
  execFileSync(
    process.execPath,
    ["scripts/configure-hosted.mjs", fixture, dir],
    { stdio: "pipe" },
  );
  const read = (file) => readFileSync(join(dir, file), "utf8");
  const config = (file) => JSON.parse(read(file + ".json"));
  const portal = config("portal"),
    plan = config("product.manifest");
  assert.equal(plan.aliases.length, 0);
  assert.equal(plan.slots.length, slots.length);
  const groups = Math.ceil(slots.length / 24);
  assert.equal(plan.finance.length, groups);
  assert.equal(plan.invoicer.length, groups);
  assert.equal(
    portal.services.filter((s) => s.binding.startsWith("FINANCE_GROUP_"))
      .length,
    groups,
  );
  assert.ok(!JSON.stringify(portal).includes("customer-"));
  assert.ok(!Object.hasOwn(portal.vars, "FINANCE_GROUPS"));
  assert.equal(portal.routes.length, 4);
  const budget = config("budget");
  assert.equal(budget.d1_databases.length, slots.length + 1);
  assert.deepEqual(budget.triggers.crons, ["* * * * *"]);
  for (const product of ["finance", "invoicer"]) {
    const ids = new Set();
    for (const file of plan[product]) {
      const c = config(file);
      assert.ok(!c.routes && !c.workers_dev && !c.preview_urls);
      assert.ok(Object.keys(c.vars.MEMBERS).length <= 24);
      for (const id of Object.keys(c.vars.MEMBERS)) ids.add(id);
    }
    assert.equal(ids.size, slots.length);
  }
  const migrations = "apps/account/hosted/migrations";
  for (const f of readdirSync(migrations)
    .filter((f) => f.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(join(migrations, f), "utf8"));
  db.exec(read("register.sql"));
  db.exec("BEGIN");
  for (const slot of slots) {
    db.exec(read(slot.id + ".drain.sql"));
    db.exec(read(slot.id + ".activate.sql"));
  }
  db.exec("COMMIT");
  assert.equal(
    db.prepare("SELECT count(*) n FROM routable_workspaces").get().n,
    slots.length,
  );
  assert.equal(
    db
      .prepare("SELECT count(*) n FROM product_routes WHERE state='shared'")
      .get().n,
    slots.length * 2,
  );
  assert.equal(
    db.prepare("SELECT count(*) n FROM workspaces WHERE origin='@'||id").get()
      .n,
    slots.length,
  );
  console.log(
    "Verified 5,000 CONTROL assignments, " +
      groups +
      " Finance/Invoicer pairs, " +
      budget.d1_databases.length +
      " Budget D1 descriptors, zero customer hostnames and no gateway customer map.",
  );
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
