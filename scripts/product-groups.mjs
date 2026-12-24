// Compile only from the already validated resource manifest. Never discover
// deployments or read secrets here. Migration targets retain the DB alias.
import { resolve } from "node:path";
import { writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

export const fingerprint = (key) =>
  createHash("sha256").update(key).digest("hex");
export function groupSecrets(product, config, keys) {
  const result = {};
  for (const id of Object.keys(config.vars.MEMBERS)) {
    const { finance, invoice, shared } = keys.get(id);
    if (
      !/^[A-Za-z0-9+/]{43}=$/.test(finance) ||
      Buffer.from(finance, "base64").length !== 32 ||
      typeof invoice !== "string" ||
      invoice.length < 32 ||
      fingerprint(finance) !== shared.financeKeyHash ||
      fingerprint(invoice) !== shared.invoiceKeyHash
    )
      throw Error("Restore verified keys for " + id);
    const name = id.replaceAll("-", "_");
    if (product === "finance") result["ENCRYPTION_KEY_" + name] = finance;
    result["INVOICE_KEY_" + name] = invoice;
  }
  return result;
}

export async function configureProducts({ m, configs, root, out }) {
  const gateway = configs[0][1];
  const groups = new Map(),
    secrets = new Set(),
    files = [];
  const plan = { finance: [], invoicer: [], aliases: [], slots: [] };
  const selected = m.slots.filter((s) => s.shared !== undefined);
  if (!selected.length) return;
  if (!m.appOrigin)
    throw Error("Shared products require the canonical Finance origin.");
  gateway.vars.PRODUCT_ROUTES = true;
  const entries = new Map(configs.map((entry) => [entry[0], entry]));
  const bindings = new Set();
  for (const slot of selected) {
    const { id, shared: s, origin, databaseId, invoiceDatabaseId } = slot;
    if (
      !s ||
      !/^[a-z][a-z0-9-]{0,15}$/.test(s.group ?? "") ||
      !Number.isSafeInteger(s.generation) ||
      s.generation < 1 ||
      !["dedicated", "invoice", "shared"].includes(s.mode) ||
      !invoiceDatabaseId
    )
      throw Error("Invalid product group for " + id);
    for (const value of [s.financeKeyHash, s.invoiceKeyHash]) {
      if (!/^[a-f0-9]{64}$/.test(value) || secrets.has(value))
        throw Error("Missing or reused key fingerprint for " + id);
      secrets.add(value);
    }
    const name = id.replaceAll("-", "_");
    const targets = {};
    for (const product of ["invoicer", "finance"]) {
      const finance = product === "finance",
        key = finance ? id : id + "-invoicer";
      const entry = entries.get(key),
        old = entry[1];
      const grouped = s.mode === "shared" || (!finance && s.mode === "invoice");
      const target = grouped
        ? "phooey-group-" + product + "-" + s.group
        : old.name;
      targets[product] = target;
      const db = old.d1_databases.find((b) => b.binding === "DB");
      // Separate migration-only descriptors, never deploy these.
      entry[1] = {
        name: old.name,
        compatibility_date: old.compatibility_date,
        d1_databases: [db],
      };
      if (!groups.has(target)) {
        const file = "product." + target;
        const config = {
          name: target,
          main: resolve(
            root,
            "apps/account/src/" +
              (finance ? "finance" : "invoice") +
              "-group.ts",
          ),
          compatibility_date: old.compatibility_date,
          compatibility_flags: old.compatibility_flags,
          workers_dev: false,
          preview_urls: false,
          assets: { ...old.assets, run_worker_first: true },
          d1_databases: [gateway.d1_databases[0]],
          vars: {
            PRODUCT_TARGET: target,
            PRODUCT_MODE: grouped ? "shared" : "dedicated",
            MEMBERS: {},
            INVOICER_ORIGIN: m.invoicerOrigin || "",
            APP_ORIGIN: m.appOrigin,
          },
          observability: gateway.observability,
          limits: gateway.limits,
        };
        if (finance) {
          for (const field of [
            "APP_ORIGIN",
            "ACCOUNT_ORIGIN",
            "PORTAL_ORIGIN",
            "BUDGET_ORIGIN",
            "LOGO_DEV_PUBLISHABLE_KEY",
            "SOURCE_URL",
          ])
            if (old.vars[field]) config.vars[field] = old.vars[field];
          config.services = [
            { binding: "INVOICER", service: targets.invoicer },
          ];
          config.r2_buckets = [];
          config.queues = { producers: [], consumers: [] };
          config.triggers = { crons: ["*/5 * * * *"] };
          if (!grouped && origin) {
            config.vars.LEGACY_ORIGIN = origin;
            config.routes = old.routes;
            config.workers_dev = old.workers_dev;
          }
        }
        configs.push([file, config]);
        groups.set(target, config);
        plan[product].push(file);
      }
      const group = groups.get(target);
      if (Object.keys(group.vars.MEMBERS).length >= 24)
        throw Error(
          "Split product group " + target + " before adding more workspaces",
        );
      group.vars.MEMBERS[id] = s.generation;
      group.d1_databases.push({ ...db, binding: "DB_" + name });
      if (finance) {
        group.r2_buckets.push({
          ...old.r2_buckets[0],
          binding: "FILES_" + name,
        });
        group.queues.producers.push({
          ...old.queues.producers[0],
          binding: "JOBS_" + name,
        });
        group.queues.consumers.push(old.queues.consumers[0]);
        if (grouped) {
          const binding = "FINANCE_GROUP_" + s.group.replaceAll("-", "_");
          if (!bindings.has(binding)) {
            gateway.services.push({ binding, service: target });
            bindings.add(binding);
          }
        }
        if (grouped && old.workers_dev) {
          const alias = "alias." + id;
          configs.push([
            alias,
            {
              name: old.name,
              main: resolve(root, "apps/account/src/workspace-alias.ts"),
              compatibility_date: old.compatibility_date,
              workers_dev: true,
              preview_urls: false,
              vars: { ORIGIN: origin },
              services: [{ binding: "GATEWAY", service: gateway.name }],
            },
          ]);
          plan.aliases.push(alias);
        } else if (grouped && origin)
          (gateway.routes ??= []).push(...old.routes);
      }
      const identity = `INSERT INTO product_identity VALUES(1,'${product}','${id}','${db.database_id}',1) ON CONFLICT(singleton) DO UPDATE SET workspace=excluded.workspace,resource=excluded.resource;
SELECT product,workspace,resource,version FROM product_identity WHERE singleton=1;`;
      files.push([key + ".identity.sql", identity]);
    }
    const bucket = "phooey-hosted-" + id + "-files";
    files.push([id + ".marker", bucket + ":" + databaseId]);
    for (const phase of ["drain", "activate"]) {
      const values = [
        phase,
        id,
        // The legacy column is UNIQUE NOT NULL. A non-URL key reserves
        // that identity without ever registering a public hostname.
        origin ?? "@" + id,
        s.generation,
        s.mode === "shared" ? "shared" : "dedicated",
        s.mode === "dedicated" ? "dedicated" : "shared",
        targets.finance,
        targets.invoicer,
        databaseId,
        invoiceDatabaseId,
        s.financeKeyHash,
        s.invoiceKeyHash,
      ];
      const sql = values
        .map((v) =>
          typeof v === "number"
            ? String(v)
            : "'" + v.replaceAll("'", "''") + "'",
        )
        .join(",");
      files.push([
        id + "." + phase + ".sql",
        "INSERT INTO product_switch VALUES(" + sql + ");",
      ]);
    }
    plan.slots.push({ id, ...targets, generation: s.generation });
  }
  // Use an asset-only request on a private shared entry point.
  gateway.services.find((b) => b.binding === "INVOICER_ASSETS").service =
    plan.slots[0].invoicer;
  if (new Set(configs.map(([key]) => key)).size !== configs.length)
    throw Error("Conflicting configuration names");
  files.push(["product.manifest.json", JSON.stringify(plan, null, 2)]);
  for (const [file, body] of files)
    await writeFile(resolve(out, file), body, { mode: 0o600 });
}
