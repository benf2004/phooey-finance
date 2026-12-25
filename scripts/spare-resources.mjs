// Provision only brand-new resources. A journal is saved before each remote
// create so an ambiguous failure cannot cause reuse, adoption or a second batch.
import { randomBytes } from "node:crypto";
import { fingerprint } from "./product-groups.mjs";

export function additions(slots, free, stage = false) {
  if (!Number.isSafeInteger(free) || free < 0 || free > slots.length)
    throw Error("Invalid spare count");
  if (!stage && free >= 2) return [];
  // Never recycle a closed or quarantined ID. Include those in the limit.
  const used = slots.filter((s) => s.shared?.group === "spares").length;
  const count = stage ? 12 - used : Math.min(4 - free, 12 - used);
  if (count <= 0) throw Error("Spare group reached its configured limit");
  const ids = Array.from(
    { length: count },
    (_, i) => "spare" + String(used + i + 1).padStart(3, "0"),
  );
  if (slots.some((s) => ids.includes(s.id)))
    throw Error("Workspace name collision");
  return ids;
}

export async function provision(ids, { run, save, checkpoint }) {
  const inventory = async () => JSON.parse(await run("d1", "list", "--json"));
  const before = await inventory();
  const buckets = await run("r2", "bucket", "list");
  const queues = await run("queues", "list");
  for (const id of ids) {
    const prefix = "phooey-hosted-" + id + "-";
    if (
      !/^spare\d{3}$/.test(id) ||
      before.some((d) => d.name.startsWith(prefix)) ||
      buckets.includes(prefix) ||
      queues.includes(prefix)
    )
      throw Error("Refusing to adopt existing resources for " + id);
  }
  // Separate secrets per workspace. Only the fingerprints enter the manifest.
  const jobs = [];
  const slots = ids.map((id) => {
    const finance = randomBytes(32).toString("base64");
    const invoice = randomBytes(32).toString("hex");
    save(id + "-finance-secret.json", { ENCRYPTION_KEY: finance });
    save(id + "-invoice-secret.json", { ADMIN_KEY: invoice });
    const prefix = "phooey-hosted-" + id + "-";
    for (const type of ["ledger", "invoicer", "budget"])
      jobs.push(["d1", "create", prefix + type, "--no-update-config"]);
    jobs.push([
      "r2",
      "bucket",
      "create",
      prefix + "files",
      "--no-update-config",
    ]);
    jobs.push(["queues", "create", prefix + "jobs"]);
    return {
      id,
      shared: {
        group: "spares",
        mode: "shared",
        generation: 1,
        financeKeyHash: fingerprint(finance),
        invoiceKeyHash: fingerprint(invoice),
      },
    };
  });
  const completed = [];
  checkpoint({ ids, jobs, completed });
  // Bounded concurrency for the independent creates. Join all outstanding
  // requests on failure so the journal records every success.
  while (jobs.length) {
    const batch = jobs.slice(0, 3);
    const results = await Promise.allSettled(
      batch.map(async (command) => {
        await run(...command);
        completed.push(command);
        jobs.splice(jobs.indexOf(command), 1);
        checkpoint({ ids, jobs, completed });
      }),
    );
    const error = results.find((r) => r.status === "rejected");
    if (error) throw error.reason;
  }
  const dbs = await inventory();
  const unique = new Set(before.map((row) => row.uuid));
  for (const slot of slots) {
    for (const [kind, field] of [
      ["ledger", "databaseId"],
      ["invoicer", "invoiceDatabaseId"],
      ["budget", "budgetDatabaseId"],
    ]) {
      const name = "phooey-hosted-" + slot.id + "-" + kind;
      const matches = dbs.filter((row) => row.name === name);
      if (
        matches.length !== 1 ||
        !matches[0].uuid ||
        unique.has(matches[0].uuid)
      )
        throw Error("New database identity mismatch: " + name);
      slot[field] = matches[0].uuid;
      unique.add(matches[0].uuid);
    }
  }
  return slots;
}

// Only call with the freshly provisioned batch. Registration and activation
// are separate so a failed migration can never make a workspace bookable.
export async function initialize(slots, { run, readText, config }) {
  const tasks = [];
  for (const slot of slots) {
    const { id } = slot;
    if (!/^spare\d{3}$/.test(id)) throw Error("Invalid spare");
    for (const product of ["finance", "invoicer", "budget"]) {
      const name =
        product === "budget"
          ? "budget"
          : product === "finance"
            ? id
            : id + "-invoicer";
      const binding = product === "budget" ? "BUDGET_DB_" + id : "DB";
      const resource =
        product === "budget"
          ? slot.budgetDatabaseId
          : product === "finance"
            ? slot.databaseId
            : slot.invoiceDatabaseId;
      const db = JSON.parse(readText(name + ".json")).d1_databases.find(
        (d) => d.binding === binding,
      );
      if (
        db?.database_id !== resource ||
        db.database_name !==
          "phooey-hosted-" +
            id +
            "-" +
            (product === "finance" ? "ledger" : product)
      )
        throw Error("Migration target mismatch");
      tasks.push(async () => {
        const options = [binding, "--remote", "--config", config(name)];
        await run("d1", "migrations", "apply", ...options);
        const sql =
          product === "budget"
            ? "INSERT OR IGNORE INTO budget_identity(singleton,household) VALUES(1,'" +
              id +
              "'); SELECT household AS workspace,version FROM budget_identity WHERE singleton=1;"
            : readText(name + ".identity.sql");
        const row = JSON.parse(
          await run("d1", "execute", ...options, "--command", sql, "--json"),
        ).at(-1).results[0];
        if (
          row?.workspace !== id ||
          row.version !== 1 ||
          (product !== "budget" &&
            (row.product !== product || row.resource !== resource))
        )
          throw Error("Invalid identity " + name);
      });
    }
    tasks.push(async () => {
      const key = "phooey-hosted-" + id + "-files/.phooey-workspace-v1";
      const marker = readText(id + ".marker");
      if (marker !== "phooey-hosted-" + id + "-files:" + slot.databaseId)
        throw Error("Invalid marker");
      await run(
        "r2",
        "object",
        "put",
        key,
        "--remote",
        "--file",
        config(id).replace(/\.json$/, ".marker"),
      );
      if (
        (await run("r2", "object", "get", key, "--remote", "--pipe")) !== marker
      )
        throw Error("Bucket marker mismatch");
    });
  }
  while (tasks.length) {
    const results = await Promise.allSettled(
      tasks.splice(0, 3).map((task) => task()),
    );
    const error = results.find((r) => r.status === "rejected");
    if (error) throw error.reason;
  }
}
