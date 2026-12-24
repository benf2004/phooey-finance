// Called only by the explicitly authorized hosted launcher, after it has
// verified the account and D1 names. Route changes are separate from deploy.
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { groupSecrets } from "./product-groups.mjs";

export async function prepareProducts({
  m,
  dir,
  read,
  writePrivate,
  wrangler,
  logo,
}) {
  if (!m.slots.some((s) => s.shared)) return null;
  const cfg = (name) => join(dir, name + ".json");
  const plan = await read(cfg("product.manifest")),
    keys = new Map();
  for (const slot of m.slots.filter((s) => s.shared)) {
    const id = slot.id,
      shared = slot.shared;
    const { ENCRYPTION_KEY: finance } = await read(cfg(id + "-finance-secret"));
    const { ADMIN_KEY: invoice } = await read(cfg(id + "-invoice-secret"));
    keys.set(id, { finance, invoice, shared });
    const query = `SELECT r.product,r.state,r.target,r.resource,r.generation,r.fingerprint,w.origin FROM product_routes r JOIN workspaces w ON w.id=r.workspace WHERE r.workspace='${id}'`;
    const rows = JSON.parse(
      wrangler(
        [
          "d1",
          "execute",
          "CONTROL",
          "--config",
          cfg("portal"),
          "--remote",
          "--command",
          query,
          "--json",
        ],
        true,
      ),
    ).at(-1).results;
    const next = plan.slots.find((s) => s.id === id);
    if (
      rows.length !== 2 ||
      rows.some((r) => {
        if (r.origin !== (slot.origin ?? "@" + id)) return true;
        const isFinance = r.product === "finance";
        const resource = isFinance ? slot.databaseId : slot.invoiceDatabaseId;
        const fingerprint = isFinance
          ? shared.financeKeyHash
          : shared.invoiceKeyHash;
        if (
          r.generation &&
          (r.resource !== resource || r.fingerprint !== fingerprint)
        )
          return true;
        if (r.state === "draining")
          return r.generation + 1 !== shared.generation;
        return (
          !["dedicated", "shared", "quarantined"].includes(r.state) ||
          r.target !== next[r.product] ||
          r.generation !== shared.generation
        );
      })
    )
      throw Error(
        "Drain and verify the planned generation for " +
          id +
          " before deployment.",
      );
    const marker = wrangler(
      [
        "r2",
        "object",
        "get",
        "phooey-hosted-" + id + "-files/.phooey-workspace-v1",
        "--remote",
        "--pipe",
        "--config",
        cfg("portal"),
      ],
      true,
    );
    if (marker !== (await readFile(join(dir, id + ".marker"), "utf8")))
      throw Error("Bucket identity mismatch for " + id);
  }
  for (const product of ["invoicer", "finance"]) {
    for (const file of plan[product]) {
      const values = groupSecrets(product, await read(cfg(file)), keys);
      if (product === "finance" && logo) values.LOGO_DEV_PUBLISHABLE_KEY = logo;
      await writePrivate(cfg(file + ".keys"), values);
    }
  }
  return plan;
}
