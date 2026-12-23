import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppEnv } from "../src/server/auth";
import { Ledger } from "../src/server/ledger";
import {
  runTransferScan,
  transferMessage,
  transferProgress,
} from "../src/server/transfer-scan";
import {
  dismissTransfer,
  transferCandidates,
  transferMatches,
} from "../src/server/transfers";
import { sqlite } from "./fixtures/hosted";

let db: ReturnType<typeof sqlite>, ledger: Ledger, env: AppEnv;
const send = vi.fn();
const accounts = `INSERT INTO accounts(id,name,currency) VALUES
  ('bank','Checking','USD'), ('card','Rewards Visa','USD'),
  ('other','Savings','USD'), ('euro','Travel','EUR');`;
beforeEach(() => {
  db = sqlite("migrations");
  db.raw.exec(accounts);
  send.mockReset();
  env = { DB: db, JOBS: { send } } as unknown as AppEnv;
  ledger = new Ledger(env.DB);
});
afterEach(() => db.raw.close());

function entry(id: string, account: string, amount: number, day = 10) {
  db.raw
    .prepare(
      `INSERT INTO transactions(id,account_id,posted,amount,type,description)
    VALUES(?,?,?,?,?,?)`,
    )
    .run(
      id,
      account,
      "2026-12-" + day,
      amount,
      amount < 0 ? "expense" : "income",
      id,
    );
}

it("queues history once and respects manual unlinks recorded before the migration", () => {
  const raw = new DatabaseSync(":memory:");
  try {
    const files = readdirSync("migrations")
      .filter((f) => f.endsWith(".sql"))
      .sort();
    for (const f of files.filter((f) => f < "0011"))
      raw.exec(readFileSync("migrations/" + f, "utf8"));
    raw.exec(
      accounts +
        `
      INSERT INTO transactions(id,account_id,amount,type,posted,description) VALUES
        ('a','bank',-100,'transfer','2026-02-02','a'),('b','card',100,'transfer','2026-02-03','b'),
        ('c','bank',-200,'expense','2026-02-04','c'),('d','card',200,'income','2026-02-04','d');
      INSERT INTO audit(id,actor,action,entity_id,before_json,after_json) VALUES
        ('1','user','transfer.link','a',NULL,'{"transfer_id":"p","other":"b"}'),
        ('2','user','transfer.link','b',NULL,'{"transfer_id":"p","other":"a"}'),
        ('3','user','transfer.unlink','b','{"transfer_id":"p"}',NULL);`,
    );
    raw.exec(readFileSync("migrations/0011_transfer_matching.sql", "utf8"));
    expect(raw.prepare("SELECT count(*) n FROM transfer_queue").get()).toEqual({
      n: 4,
    });
    expect(raw.prepare("SELECT * FROM transfer_dismissals").all()).toEqual([
      { first_id: "a", second_id: "b" },
    ]);
    expect(
      raw
        .prepare("SELECT outgoing_id,incoming_id FROM automatic_transfer_pairs")
        .all(),
    ).toEqual([{ outgoing_id: "c", incoming_id: "d" }]);
  } finally {
    raw.close();
  }
});

it("resumes a historical scan across checkpoints, including a counterpart outside the batch", async () => {
  entry("early", "bank", -50000);
  for (let i = 0; i < 205; i++) entry("x" + i, "bank", -500 - i);
  entry("late", "card", 50000, 13);
  for (let i = 0; i < 6; i++) {
    entry("a" + i, "bank", -100 - i);
    entry("b" + i, "other", 100 + i);
  }
  db.raw.exec("UPDATE transfer_scan SET lease_until=unixepoch()+90");
  await runTransferScan(env);
  expect((await transferProgress(env.DB)).remaining).toBe(219);
  db.raw.exec("UPDATE transfer_scan SET lease_until=0");
  await runTransferScan(env);
  expect((await ledger.transaction("early")).transfer_id).toBeTruthy();
  expect(send).toHaveBeenCalledWith({ jobId: transferMessage });
  for (let i = 0; i < 6; i++) await runTransferScan(env);
  expect((await transferProgress(env.DB)).remaining).toBe(0);
  const linked = await transferMatches(env.DB, { view: "linked" });
  expect(linked.items).toHaveLength(7);
  expect(linked.items.every((pair) => pair.kind === "automatic")).toBe(true);
  expect(
    db.raw
      .prepare("SELECT count(*) n FROM audit WHERE action='transfer.link'")
      .get(),
  ).toEqual({ n: 14 });
  expect(
    (await transferMatches(env.DB, { transaction_id: "late" })).items[0]
      .outgoing.id,
  ).toBe("early");
});

it("checks uniqueness in both directions, dismisses one pair and still permits an explicit link", async () => {
  entry("one", "bank", -200);
  entry("two", "other", -200, 11);
  entry("credit", "card", 200, 12);
  await runTransferScan(env);
  const page = await transferMatches(env.DB, { limit: 1 });
  expect(page.more).toBe(true);
  expect(page.items[0]).toMatchObject({
    kind: "suggestion",
    outgoing: { id: "two" },
    incoming: { id: "credit" },
  });
  expect(
    (await transferMatches(env.DB, { limit: 1, page: 2 })).items[0].outgoing.id,
  ).toBe("one");
  await expect(
    dismissTransfer(ledger, {
      first: "credit",
      second: "one",
      revisions: [2, 1],
    }),
  ).rejects.toThrow();
  await dismissTransfer(ledger, {
    first: "credit",
    second: "one",
    revisions: [1, 1],
  });
  db.raw.exec(
    "UPDATE transactions SET posted='2026-12-12',revision=2 WHERE id='two'",
  );
  await runTransferScan(env);
  const suggestions = await transferMatches(env.DB, {
    transaction_id: "credit",
  });
  expect(suggestions.items).toHaveLength(1);
  expect(suggestions.items[0]).toMatchObject({
    kind: "suggestion",
    outgoing: { id: "two" },
  });
  const candidates = await transferCandidates(env.DB, {
    transaction_id: "one",
    q: "vISA",
  });
  expect(candidates.items.map((item) => item.id)).toEqual(["credit"]);
  expect(candidates.items[0].dismissed).toBe(true);
  await ledger.linkTransfer("one", "credit", [1, 1]);
  expect((await transferMatches(env.DB, {})).items.map((p) => p.kind)).toEqual([
    "manual",
  ]);
  expect(
    (await transferMatches(env.DB, { transaction_id: "two" })).items,
  ).toEqual([]);
});

it("leaves tax payments for review and includes only eligible accounts and postings", async () => {
  entry("debit", "bank", -2500);
  entry("candidate", "card", 2500, 13);
  entry("same", "bank", 2500);
  entry("eur", "euro", 2500);
  entry("split", "card", 2500);
  entry("later", "card", 2500, 14);
  entry("pending", "card", 2500);
  entry("hidden", "other", 2500);
  db.raw.exec(`
    INSERT INTO tax_payments(id,year,jurisdiction,paid_on,amount,transaction_id)
      VALUES('tax',2026,'federal','2026-12-10',2500,'debit');
    INSERT INTO splits(id,transaction_id,amount,type) VALUES('s','split',2500,'income');
    UPDATE transactions SET pending=1 WHERE id='pending';
    UPDATE accounts SET archived=1 WHERE id='other';`);
  await runTransferScan(env);
  const all = await transferMatches(env.DB, {});
  expect(all.items).toHaveLength(1);
  expect(all.items[0]).toMatchObject({
    tax_payment: true,
    kind: "suggestion",
    incoming: { id: "candidate" },
  });
  const manual = await transferCandidates(env.DB, { transaction_id: "debit" });
  expect(manual.items.map((e) => e.id)).toEqual(["candidate", "later"]);
  expect(manual.items[0]).not.toHaveProperty("raw_json");
  expect(manual.items.every((item) => item.tax_payment)).toBe(true);
  const found = await transferMatches(env.DB, { view: "find" });
  expect(found.items.map((p) => p.incoming.id)).toEqual(["candidate", "later"]);
  expect(found.items.every((p) => p.tax_payment)).toBe(true);
});

it("filters a single saved transfer by account and search without widening eligibility", async () => {
  entry("payment", "bank", -123456);
  entry("statement credit", "card", 123456, 28);
  entry("deposit", "other", 123456, 27);
  entry("same account", "bank", 123456, 12);
  entry("wrong direction", "card", -123456, 12);
  entry("other currency", "euro", 123456, 12);
  db.raw.exec(
    "UPDATE transactions SET type='transfer' WHERE id IN ('payment','statement credit')",
  );
  const search = async (q: string, account_id?: string) => {
    const result = await transferCandidates(env.DB, {
      transaction_id: "payment",
      q,
      account_id,
    });
    return result.items.map((t) => t.id);
  };
  expect(await search("$1,234.56")).toEqual(["deposit", "statement credit"]);
  for (const q of ["", "viSA", "statement", "2026-12-28", "−1,234.56"]) {
    expect(await search(q, "card")).toEqual(["statement credit"]);
  }
  expect(await search("2026-12-28", "other")).toEqual([]);
  expect(await search("1234.56", "bank")).toEqual([]);
  expect(await search("1234.56", "euro")).toEqual([]);
  expect(await search("1234.57")).toEqual([]);
});

it("finds both sides across years by account, description, merchant, date or partial amount", async () => {
  entry("card payment", "bank", -123456);
  entry("posted credit", "card", 123456, 24);
  entry("unrelated", "card", 123457, 21);
  entry("other payment", "other", -9900, 18);
  entry("other credit", "card", 9900, 25);
  db.raw.exec(`
    UPDATE transactions SET merchant='River Bank',notes='Private notes' WHERE id='card payment';
    UPDATE transactions SET merchant='Northwind',posted='2027-01-24' WHERE id='posted credit';`);
  await runTransferScan(env);
  expect((await transferMatches(env.DB, {})).items).toEqual([]);
  for (const q of [
    "CheCKing",
    "card pay",
    "river",
    "2026-12-10",
    "posted cre",
    "NORTHWIND",
    "2027-01",
    " $1,234.56 ",
    "−1,234.5",
    "234.56",
    ".56",
    "1234",
  ]) {
    const result = await transferMatches(env.DB, { view: "find", q });
    expect(result, q).toMatchObject({
      more: false,
      items: [
        {
          kind: "suggestion",
          dismissed: false,
          tax_payment: false,
          outgoing: { id: "card payment", amount: -123456, revision: 1 },
          incoming: { id: "posted credit", amount: 123456, revision: 1 },
        },
      ],
    });
    expect(result.items[0].outgoing).not.toHaveProperty("notes");
    expect(result.items[0].incoming).not.toHaveProperty("raw_json");
  }
  const visa = await transferMatches(env.DB, { view: "find", q: "visa" });
  expect(visa.items.map((p) => p.outgoing.id)).toEqual([
    "other payment",
    "card payment",
  ]);
  expect(
    (await transferMatches(env.DB, { view: "find", q: "$1,234.57" })).items,
  ).toEqual([]);
  expect(
    (await transferMatches(env.DB, { view: "find", q: "Private notes" })).items,
  ).toEqual([]);
  expect((await ledger.transaction("card payment")).transfer_id).toBeNull();
});

it("pages one result per pair by date distance, with dismissed and unlinked matches last", async () => {
  entry("debit", "bank", -5000);
  entry("near", "card", 5000);
  entry("far", "card", 5000, 30);
  entry("middle", "other", 5000, 16);
  await dismissTransfer(ledger, {
    first: "near",
    second: "debit",
    revisions: [1, 1],
  });
  await runTransferScan(env);
  expect(
    (await transferMatches(env.DB, { view: "suggestions" })).items,
  ).toEqual([]);
  const first = await transferMatches(env.DB, {
    view: "find",
    limit: 2,
    q: "$50",
  });
  expect(first.more).toBe(true);
  expect(first.items.map((p) => p.incoming.id)).toEqual(["middle", "far"]);
  expect(first.items.every((p) => !p.dismissed)).toBe(true);
  const last = await transferMatches(env.DB, {
    view: "find",
    limit: 2,
    page: 2,
    q: "$50",
  });
  expect(last).toMatchObject({
    more: false,
    items: [{ incoming: { id: "near" }, dismissed: true }],
  });
  await ledger.linkTransfer("debit", "far", [1, 1]);
  expect((await transferMatches(env.DB, { view: "find" })).items).toEqual([]);
  await ledger.unlinkTransfer("far");
  const all = await transferMatches(env.DB, { view: "find", q: "" });
  expect(all.items.map((p) => [p.incoming.id, p.dismissed])).toEqual([
    ["middle", false],
    ["near", true],
    ["far", true],
  ]);
  expect((await transferMatches(env.DB, { view: "all" })).items).toEqual([]);
});

it("waits for incomplete files and rechecks the first chunk once a failed import is resumed", async () => {
  entry("debit", "bank", -600);
  entry("credit", "card", 600);
  db.raw.exec(`
    UPDATE transactions SET import_id='file',source='csv' WHERE id='credit';
    INSERT INTO jobs(id,kind,status,payload) VALUES('job','import','failed','{"importId":"file"}');`);
  await runTransferScan(env);
  expect((await ledger.transaction("debit")).transfer_id).toBeNull();
  db.raw.exec("UPDATE jobs SET status='queued'");
  await runTransferScan(env);
  expect(await transferProgress(env.DB)).toMatchObject({
    remaining: 1,
    waiting: true,
  });
  db.raw.exec("UPDATE jobs SET status='complete'");
  await runTransferScan(env);
  expect((await ledger.transaction("debit")).transfer_id).toBeTruthy();
});
