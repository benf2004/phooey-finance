// Build only the private Cron Worker config from a completed reserve journal.
import assert from "node:assert/strict";
import fs from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fingerprint } from "./product-groups.mjs";

export function capacityConfig(manifest, guard) {
  assert.equal(
    fingerprint(JSON.stringify(manifest)),
    guard.manifestHash,
    "Manifest drift",
  );
  assert.equal(manifest.controlDatabaseId, guard.control);
  assert.equal(
    manifest.budgetSourceUrl,
    "https://github.com/benf2004/phooey-finance/tree/" + guard.sha,
  );
  const slots = manifest.slots.filter((s) => s.shared?.group === "spares");
  const ids = manifest.cloudReserve;
  assert(
    Array.isArray(ids) &&
      ids.length &&
      ids.length <= slots.length &&
      slots.length <= 12,
  );
  assert.equal(new Set(ids).size, ids.length);
  const reserve = ids.map((id) => {
    const s = slots.find((s) => s.id === id);
    assert(
      /^spare\d{3}$/.test(id) &&
        s &&
        !s.origin &&
        s.shared.generation === 1 &&
        s.shared.mode === "shared",
    );
    return {
      id,
      ledger: s.databaseId,
      invoices: s.invoiceDatabaseId,
      financeHash: s.shared.financeKeyHash,
      invoiceHash: s.shared.invoiceKeyHash,
    };
  });
  return {
    name: "phooey-workspace-capacity",
    main: fileURLToPath(
      new URL("../deployment/workspace-capacity/worker.ts", import.meta.url),
    ),
    compatibility_date: "2026-11-10",
    workers_dev: false,
    preview_urls: false,
    observability: { enabled: true },
    triggers: { crons: ["52 1,7,13,19 * * *"] },
    d1_databases: [
      {
        binding: "CONTROL",
        database_name: "phooey-hosted-control",
        database_id: guard.control,
      },
    ],
    vars: { RESERVE: reserve, EXPECTED_WORKSPACES: manifest.slots.length },
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [, , dir, output] = process.argv;
  assert(
    dir && output,
    "Pass the private state directory and a new private config path",
  );
  const pool = join(dir, "spare-pool");
  for (const file of ["pending.json", "lock"])
    assert(!fs.existsSync(join(pool, file)), "Unfinished staging run");
  const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
  const config = capacityConfig(
    read(join(dir, "resources.json")),
    read(join(pool, "active.json")),
  );
  fs.writeFileSync(output, JSON.stringify(config, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx",
  });
}
