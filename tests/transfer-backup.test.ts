import { readFile, readdir } from "node:fs/promises";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { AppEnv } from "../apps/finance/src/server/auth";
import { backup, restore } from "../apps/finance/src/server/files";
import { Ledger } from "../apps/finance/src/server/ledger";
import { resetData } from "../apps/finance/src/server/reset";

let mf: Miniflare, env: AppEnv, ledger: Ledger;
beforeEach(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: "export default { fetch() { return new Response() } }",
      d1Databases: { DB: "transfers" },
    }),
  );
  env = await mf.getBindings<AppEnv>();
  ledger = new Ledger(env.DB);
  for (const file of (await readdir("apps/finance/migrations")).sort())
    await env.DB.exec(
      (await readFile("apps/finance/migrations/" + file, "utf8")).replaceAll(
        "\n",
        " ",
      ),
    );
  await env.DB.exec(
    `INSERT INTO accounts(id,name,kind) VALUES ('bank','Checking','checking'),('cc','Card','credit');
    INSERT INTO categories(id,name,type) VALUES ('office','Office','expense');
    INSERT INTO transactions(id,account_id,posted,amount,description,type,transfer_id) VALUES
      ('a','bank','2026-03-01',-5000,'Payment','transfer','linked'),
      ('b','cc','2026-03-02',5000,'Received','transfer','linked'),
      ('c','bank','2026-03-15',-700,'Purchase','expense',NULL),
      ('d','cc','2026-03-15',700,'Refund','income',NULL);
    INSERT INTO transfer_links(transaction_id,transfer_id,original_type,original_category_id,automatic) VALUES
      ('a','linked','expense','office',1),('b','linked','income',NULL,1);
    INSERT INTO transfer_dismissals(first_id,second_id) VALUES ('c','d');`.replaceAll(
      "\n",
      " ",
    ),
  );
});

afterEach(async () => {
  await mf.dispose();
});

it("preserves transfer decisions and original categories across a backup and restore", async () => {
  const snapshot = await backup(ledger);
  expect(snapshot.tables.transfer_links).toHaveLength(2);
  expect(snapshot.tables).not.toHaveProperty("transfer_queue");
  await env.DB.exec("DELETE FROM transactions");
  await restore(ledger, snapshot);
  const { tables } = await backup(ledger);
  expect(tables.transfer_links).toEqual(snapshot.tables.transfer_links);
  expect(tables.transfer_dismissals).toEqual([
    { first_id: "c", second_id: "d" },
  ]);
  await ledger.unlinkTransfer("b");
  expect(await ledger.transaction("a")).toMatchObject({
    type: "expense",
    category_id: "office",
    transfer_id: null,
  });
});

it("restores a same-account pair only with two manual link records", async () => {
  await env.DB.exec("UPDATE transactions SET account_id='bank' WHERE id='b'");
  const automatic = await backup(ledger);
  await env.DB.exec("UPDATE transfer_links SET automatic=0");
  const manual = await backup(ledger);
  await env.DB.exec("DELETE FROM transactions");
  await expect(restore(ledger, automatic)).rejects.toThrow(
    "Invalid transfer pair",
  );
  delete automatic.tables.transfer_links;
  await expect(restore(ledger, automatic)).rejects.toThrow(
    "Invalid transfer pair",
  );
  await restore(ledger, manual);
  await ledger.unlinkTransfer("b");
  expect(await ledger.transaction("a")).toMatchObject({
    account_id: "bank",
    type: "expense",
    category_id: "office",
  });
  expect(await ledger.transaction("b")).toMatchObject({
    account_id: "bank",
    type: "income",
  });
});

it("restores a backup even when a category was removed while the transfer was linked", async () => {
  await env.DB.exec(
    "DELETE FROM categories WHERE id='office'; UPDATE transactions SET reviewed=1 WHERE id='a';",
  );
  const snapshot = await backup(ledger);
  await env.DB.exec("DELETE FROM transactions");
  await restore(ledger, snapshot);
  await ledger.unlinkTransfer("a");
  expect(await ledger.transaction("a")).toMatchObject({
    type: "expense",
    category_id: null,
    transfer_id: null,
    reviewed: 0,
  });
});

it("recovers unlinked pairs from older backups while retaining legacy pending transfers", async () => {
  await env.DB.exec(
    `UPDATE transactions SET pending=1 WHERE id='a';
     INSERT INTO audit(id,actor,action,entity_id,before_json,after_json) VALUES
      ('1','user','transfer.link','c','{"type":"expense"}','{"transfer_id":"old","other":"d"}'),
      ('2','user','transfer.link','d','{"type":"income"}','{"transfer_id":"old","other":"c"}'),
      ('3','user','transfer.unlink','d','{"transfer_id":"old"}',NULL);`.replaceAll(
      "\n",
      " ",
    ),
  );
  const snapshot = await backup(ledger);
  delete snapshot.tables.transfer_links;
  delete snapshot.tables.transfer_dismissals;
  await env.DB.exec("DELETE FROM transactions; DELETE FROM audit;");
  await restore(ledger, snapshot);
  expect(await ledger.transaction("a")).toMatchObject({
    transfer_id: "linked",
    pending: 1,
  });
  const { tables } = await backup(ledger);
  expect(tables.transfer_dismissals).toEqual([
    { first_id: "c", second_id: "d" },
  ]);
});

it("rejects partial links and dangling dismissals before writing any rows", async () => {
  const snapshot = await backup(ledger);
  await env.DB.exec("DELETE FROM transactions");
  const partial = structuredClone(snapshot);
  partial.tables.transfer_links!.pop();
  await expect(restore(ledger, partial)).rejects.toThrow(
    "Invalid transfer pair",
  );
  snapshot.tables.transfer_dismissals = [
    { first_id: "a", second_id: "missing" },
  ];
  await expect(restore(ledger, snapshot)).rejects.toThrow(
    "Invalid transfer dismissal",
  );
  expect((await ledger.transactions()).total).toBe(0);
});

it.each([
  ["transactions", "DELETE TRANSACTIONS"],
  ["everything", "RESET EVERYTHING"],
])(
  "clears all transfer state when resetting %s",
  async (scope, confirmation) => {
    await env.DB.exec(
      "UPDATE transfer_scan SET version=5,lease_until=9999999999",
    );
    await resetData(env, { scope, confirmation }, "keep");
    expect(
      await env.DB.prepare(
        "SELECT version,lease_until FROM transfer_scan",
      ).first(),
    ).toEqual({ version: 6, lease_until: 0 });
    for (const table of [
      "transfer_links",
      "transfer_dismissals",
      "transfer_queue",
    ])
      expect(await env.DB.prepare(`SELECT 1 FROM ${table}`).first()).toBeNull();
  },
);

it("round trips partial reimbursements and rejects an imbalanced group", async () => {
  await ledger.saveTransaction(
    {
      account_id: "bank",
      posted: "2026-05-10",
      amount: 500,
      type: "income",
      description: "Reimbursement",
    },
    { match: { amount: 500, parts: [{ id: "c", revision: 1, amount: 500 }] } },
  );
  const snapshot = await backup(ledger);
  const invalid = structuredClone(snapshot);
  const rows = invalid.tables.transfer_links as { allocated: number }[];
  rows.find((l) => l.allocated === 500)!.allocated = 499;
  await env.DB.exec("DELETE FROM transactions");
  await expect(restore(ledger, invalid)).rejects.toThrow("Invalid transfer");
  await restore(ledger, snapshot);
  expect((await ledger.transaction("c")).splits).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: "expense", amount: -200 }),
      expect.objectContaining({ type: "transfer", amount: -500 }),
    ]),
  );
});
