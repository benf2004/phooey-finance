import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { capacityConfig } from "../scripts/configure-capacity.mjs";
import { countSql } from "../scripts/hosted-spares.mjs";

export async function testScheduler(manifest, guard, files) {
  assert.throws(
    () => capacityConfig({ ...manifest, cloudReserve: ["spare001"] }, guard),
    /Manifest drift/,
  );
  const c = capacityConfig(manifest, guard);
  assert(!c.workers_dev && !c.preview_urls && !c.routes);
  assert.deepEqual(
    c.d1_databases.map((db) => db.binding),
    ["CONTROL"],
  );
  assert.equal(c.vars.RESERVE.length, 8);
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      workers: [
        {
          name: c.name,
          modules: true,
          script: stripTypeScriptTypes(readFileSync(c.main, "utf8")),
          compatibilityDate: c.compatibility_date,
          bindings: c.vars,
          d1Databases: { CONTROL: guard.control },
          outboundService: () => new Response(null, { status: 403 }),
        },
      ],
    }),
  );
  try {
    const db = await mf.getD1Database("CONTROL", c.name);
    const w = await mf.getWorker(c.name);
    const tick = async () => {
      const result = await w.scheduled({ cron: c.triggers.crons[0] });
      assert.equal(result.outcome, "ok");
    };
    const sql = (str) =>
      db.exec(str.replace(/^\s*--.*$/gm, "").replaceAll("\n", " "));
    const migrations = "apps/account/hosted/migrations";
    for (const f of readdirSync(migrations)
      .filter((f) => f.endsWith(".sql"))
      .sort())
      await sql(readFileSync(join(migrations, f), "utf8"));
    for (const { id } of manifest.slots) {
      await sql(readFileSync(join(files, id + ".drain.sql"), "utf8"));
      if (!manifest.cloudReserve.includes(id))
        await sql(readFileSync(join(files, id + ".activate.sql"), "utf8"));
    }
    await sql(readFileSync(join(files, "register.sql"), "utf8"));
    const free = () => db.prepare(countSql).first("free");
    const take = async (n) => {
      const id = "spare" + String(n).padStart(3, "0");
      await sql(`INSERT INTO customers(id,subject,email) VALUES('${id}','${id}','${id}@example.test');
        UPDATE workspaces SET owner='${id}' WHERE id='${id}';`);
    };
    await tick();
    assert.equal(await free(), 4);
    await take(1);
    await take(2);
    await tick();
    assert.equal(await free(), 2);
    await take(3);
    // Exclude an unusable household and a slot undergoing retirement.
    await sql(
      "UPDATE budget_households SET state='retired' WHERE id='spare005'; UPDATE product_routes SET state='quarantined' WHERE workspace='spare006';",
    );
    await Promise.all([tick(), tick()]);
    assert.equal(await free(), 4);
    for (const {
      id,
      ledger,
      invoices,
      financeHash,
      invoiceHash,
    } of c.vars.RESERVE.slice(2, 5)) {
      const { results } = await db
        .prepare(
          "SELECT resource,fingerprint,state,generation FROM product_routes WHERE workspace=? ORDER BY product",
        )
        .bind(id)
        .all();
      assert.deepEqual(
        results.map((r) => [r.resource, r.fingerprint, r.state, r.generation]),
        [
          [ledger, financeHash, "shared", 1],
          [invoices, invoiceHash, "shared", 1],
        ],
      );
    }
    for (const i of [4, 7, 8, 9]) await take(i);
    await tick();
    assert.equal(await free(), 3);
    for (const i of [10, 11, 12]) await take(i);
    await tick();
    assert.equal(await free(), 0);
    assert.equal(
      await db.prepare("SELECT count(*) n FROM workspaces").first("n"),
      12,
    );
    console.log(
      "Verified Cloudflare cron with concurrent invocations, reserve exhaustion, ownership and quarantine guards.",
    );
  } finally {
    await mf.dispose();
  }
}
