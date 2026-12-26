import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppEnv } from "../apps/finance/src/server/auth";
import worker from "../apps/finance/src/server/index";
import { Ledger } from "../apps/finance/src/server/ledger";
import {
  runTransferScan,
  transferMessage,
  transferProgress,
} from "../apps/finance/src/server/transfer-scan";
import {
  dismissTransfer,
  transferCandidates,
  transferMatches,
} from "../apps/finance/src/server/transfers";
import { sqlite } from "./fixtures/hosted";

let db: ReturnType<typeof sqlite>, ledger: Ledger, env: AppEnv;
const send = vi.fn();
const accounts = `INSERT INTO accounts(id,name,currency) VALUES
  ('bank','Checking','USD'), ('card','Rewards Visa','USD'),
  ('other','Savings','USD'), ('euro','Travel','EUR');`;
beforeEach(() => {
  db = sqlite("apps/finance/migrations");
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
    const files = readdirSync("apps/finance/migrations")
      .filter((f) => f.endsWith(".sql"))
      .sort();
    for (const f of files.filter((f) => f < "0011"))
      raw.exec(readFileSync("apps/finance/migrations/" + f, "utf8"));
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
    raw.exec(
      readFileSync(
        "apps/finance/migrations/0011_transfer_matching.sql",
        "utf8",
      ),
    );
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
  expect(manual.items.map((e) => e.id)).toEqual(["same", "candidate", "later"]);
  expect(manual.items[0]).not.toHaveProperty("raw_json");
  expect(manual.items.every((item) => item.tax_payment)).toBe(true);
  const found = await transferMatches(env.DB, { view: "find" });
  expect(found.items.map((p) => p.incoming.id)).toEqual([
    "same",
    "candidate",
    "later",
  ]);
  expect(found.items.every((p) => p.tax_payment)).toBe(true);
});

it("links a reinvested dividend in one account only on request", async () => {
  entry("dividend", "bank", 64);
  entry("reinvestment", "bank", -64);
  await runTransferScan(env);
  expect((await transferMatches(env.DB, {})).items).toEqual([]);
  await expect(
    ledger.linkTransfer("dividend", "reinvestment", [1, 1], true),
  ).rejects.toMatchObject({ status: 400 });
  const report = async () =>
    (await ledger.report("2026-12-01", "2026-12-31")).groups.USD;
  expect(await report()).toMatchObject({ income: 64, expenses: 64 });
  const found = await transferMatches(env.DB, { view: "find", q: "0.64" });
  expect(found.items).toMatchObject([
    { outgoing: { id: "reinvestment" }, incoming: { id: "dividend" } },
  ]);
  await ledger.linkTransfer("dividend", "reinvestment", [1, 1]);
  expect(await report()).toMatchObject({ income: 0, expenses: 0 });
  expect(
    (await transferMatches(env.DB, { view: "linked" })).items,
  ).toMatchObject([
    { kind: "manual", outgoing: { amount: -64 }, incoming: { amount: 64 } },
  ]);
  await ledger.unlinkTransfer("reinvestment", 2, 2);
  expect(await report()).toMatchObject({ income: 64, expenses: 64 });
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
  expect(await search("$1,234.56")).toEqual([
    "same account",
    "deposit",
    "statement credit",
  ]);
  for (const q of ["", "viSA", "statement", "2026-12-28", "−1,234.56"]) {
    expect(await search(q, "card")).toEqual(["statement credit"]);
  }
  expect(await search("2026-12-28", "other")).toEqual([]);
  expect(await search("1234.56", "bank")).toEqual(["same account"]);
  expect(await search("1234.56", "euro")).toEqual([]);
  expect(await search("1234.57")).toEqual([]);
});

it("browses posted transactions for a draft without saving or exposing hidden accounts", async () => {
  entry("credit", "card", 123456, 14);
  entry("debit", "other", -123456, 11);
  entry("same", "bank", 123456);
  entry("foreign", "euro", 123456);
  entry("pending", "card", 123456);
  entry("split", "card", 123456);
  entry("archived", "card", 123456);
  entry("paired", "card", 123456);
  entry("partner", "bank", -123456);
  await ledger.linkTransfer("paired", "partner");
  db.raw.exec(`
    INSERT INTO categories(id,name,type) VALUES ('cat','Business supplies','expense');
    UPDATE transactions SET category_id='cat',notes='Private note' WHERE id='debit';
    UPDATE transactions SET pending=1 WHERE id='pending';
    INSERT INTO splits(id,transaction_id,amount,type) VALUES('s','split',123456,'income');
    INSERT INTO accounts(id,name,archived) VALUES('hidden','Hidden',1);
    UPDATE transactions SET account_id='hidden' WHERE id='archived';`);
  const draft = {
    draft_account_id: "bank",
    draft_amount: "0",
    draft_posted: "2026-12-10",
  };
  const before = db.raw.prepare("SELECT total_changes() n").get();
  const search = async (filters: Record<string, string> = {}) =>
    (await transferCandidates(env.DB, { ...draft, ...filters })).items.map(
      (t) => t.id,
    );
  expect(await search()).toEqual(["same", "debit", "credit"]);
  expect(await search({ limit: "1", page: "2" })).toEqual(["debit"]);
  expect(await search({ draft_amount: "-123456" })).toEqual(["same", "credit"]);
  expect(await search({ draft_amount: "123456" })).toEqual(["debit"]);
  expect(await search({ account_id: "card", q: "$1,234.56" })).toEqual([
    "credit",
  ]);
  expect(await search({ exclude_id: "credit" })).toEqual(["debit"]);
  expect(await search({ exclude_id: "archived" })).toEqual([]);
  expect(await search({ draft_account_id: "hidden" })).toEqual([]);
  const { items } = await transferCandidates(env.DB, {
    ...draft,
    q: "SUPPLIES",
  });
  expect(items).toMatchObject([
    { id: "debit", category_name: "Business supplies" },
  ]);
  expect(items[0]).not.toHaveProperty("notes");
  expect(db.raw.prepare("SELECT total_changes() n").get()).toEqual(before);
});

const draftTransfer = {
  account_id: "bank",
  posted: "2026-12-10",
  amount: -4500,
  type: "transfer",
  description: "Card payment",
};
async function saveWithMatch(body: unknown, id = "", key = "draft") {
  const pending: Promise<unknown>[] = [];
  const origin = "https://finance.example.test";
  const response = await worker.fetch(
    new Request(origin + "/api/transactions" + (id ? "/" + id : ""), {
      method: id ? "PUT" : "POST",
      headers: {
        Origin: origin,
        "Idempotency-Key": key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }) as Parameters<typeof worker.fetch>[0],
    { ...env, hostedCustomer: "test" },
    {
      waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    } as unknown as ExecutionContext,
  );
  await Promise.all(pending);
  return response;
}

it("commits a chosen draft match before an automatic rival and retries without duplicating it", async () => {
  entry("near", "other", 4500, 11);
  entry("chosen", "card", 4500, 28);
  const input = { ...draftTransfer, match: { id: "chosen", revision: 1 } };
  const response = await saveWithMatch(input);
  expect(response.status).toBe(200);
  const saved = (await response.json()) as { id: string; revision: number };
  expect(saved.revision).toBe(2);
  expect(await (await saveWithMatch(input)).json()).toEqual(saved);
  expect(
    (await saveWithMatch({ ...input, match: { id: "near", revision: 1 } }))
      .status,
  ).toBe(409);
  expect((await ledger.transaction("near")).transfer_id).toBeNull();
  expect(
    (await transferMatches(env.DB, { view: "linked" })).items,
  ).toMatchObject([
    { kind: "manual", outgoing: { id: saved.id }, incoming: { id: "chosen" } },
  ]);
  expect(db.raw.prepare("SELECT count(*) n FROM transactions").get()).toEqual({
    n: 3,
  });
  expect((await transferProgress(env.DB)).remaining).toBe(0);
});

it.each(["bank", "card"])(
  "links an edited payment to a credit in %s and restores its category on unlink",
  async (account) => {
    entry("purchase", "bank", -1000);
    entry("credit", account, 4500);
    db.raw.exec(`
    INSERT INTO categories(id,name,type) VALUES ('cat','Supplies','expense');
    UPDATE transactions SET category_id='cat' WHERE id='purchase';`);
    const input = {
      transaction: draftTransfer,
      revision: 1,
      match: { id: "credit", revision: 1 },
    };
    expect((await saveWithMatch(input, "purchase")).status).toBe(200);
    expect(await ledger.transaction("purchase")).toMatchObject({
      type: "transfer",
      category_id: null,
      revision: 3,
      amount: -4500,
    });
    await ledger.unlinkTransfer("credit");
    expect(await ledger.transaction("purchase")).toMatchObject({
      type: "expense",
      category_id: "cat",
      amount: -4500,
    });
  },
);

it("keeps the direction of an existing income or expense when matching from a draft", async () => {
  entry("purchase", "bank", -4500);
  entry("credit", "card", 4500);
  entry("other debit", "other", -4500);
  entry("other credit", "other", 4500);
  for (const [id, amount, other] of [
    ["purchase", 4500, "other debit"],
    ["credit", -4500, "other credit"],
  ] as const) {
    const original = await ledger.transaction(id);
    const candidates = await transferCandidates(env.DB, {
      draft_account_id: original.account_id,
      draft_posted: draftTransfer.posted,
      draft_amount: 0,
      exclude_id: id,
    });
    expect(candidates.items.map((item) => item.id)).not.toContain(other);
    const result = await saveWithMatch(
      {
        transaction: {
          ...draftTransfer,
          account_id: original.account_id,
          amount,
        },
        revision: 1,
        match: { id: other, revision: 1 },
      },
      id,
    );
    expect(result.status).toBe(400);
    expect(await ledger.transaction(id)).toEqual(original);
  }
});

it("rejects invalid draft selections and rolls back a raced draft without any partial writes", async () => {
  entry("credit", "card", 4500);
  const input = { ...draftTransfer, match: { id: "credit", revision: 1 } };
  for (const invalid of [
    { pending: true },
    { account_id: "card", amount: -4499 },
    { account_id: "euro" },
    { amount: 4500 },
    { splits: [{ amount: -4500, category_id: null, type: "expense" }] },
    { match: { id: "credit" } },
  ])
    expect((await saveWithMatch({ ...input, ...invalid })).status).toBe(400);
  db.raw.exec(`CREATE TRIGGER race AFTER INSERT ON transactions BEGIN
    UPDATE transactions SET revision=revision+1 WHERE id='credit';
  END;`);
  expect((await saveWithMatch(input)).status).toBe(409);
  expect(db.raw.prepare("SELECT id,revision FROM transactions").all()).toEqual([
    { id: "credit", revision: 1 },
  ]);
  for (const table of [
    "transfer_links",
    "audit",
    "idempotency",
    "write_guards",
  ])
    expect(db.raw.prepare("SELECT count(*) n FROM " + table).get()).toEqual({
      n: 0,
    });
  db.raw.exec("DROP TRIGGER race");
  expect((await saveWithMatch(input)).status).toBe(200);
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

const portion = (id: string, amount: number) => ({ id, amount, revision: 1 });

it("matches a grant across expenses, including part of a larger payment in the same account", async () => {
  entry("train", "bank", -6543);
  entry("hotel", "card", -10000);
  entry("otherCurrency", "euro", -1000);
  entry("otherDeposit", "bank", 6000);
  db.raw
    .exec(`INSERT INTO categories(id,name,type) VALUES ('travel','Travel','expense');
    UPDATE transactions SET category_id='travel' WHERE id IN ('train','hotel')`);
  const grant = {
    ...draftTransfer,
    description: "Grant reimbursement",
    amount: 10000,
    type: "income",
    match: {
      amount: 10000,
      parts: [portion("train", 6543), portion("hotel", 3457)],
    },
  };
  const response = await saveWithMatch(grant);
  expect(response.status).toBe(200);
  const saved = (await response.json()) as { id: string };
  expect(await (await saveWithMatch(grant)).json()).toEqual(saved);
  const groups = await transferMatches(env.DB, { view: "linked" });
  expect(groups.items).toHaveLength(1);
  const members = groups.items[0].members!;
  expect(members).toHaveLength(3);
  expect(members.reduce((sum, m) => sum + m.allocated, 0)).toBe(0);
  for (const member of members)
    expect(
      (await transferMatches(env.DB, { transaction_id: member.id })).items[0]
        .members,
    ).toHaveLength(3);
  const hotel = await ledger.transaction("hotel");
  expect(hotel.amount).toBe(-10000);
  expect(hotel.splits).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: "transfer",
        amount: -3457,
        category_id: null,
      }),
      expect.objectContaining({
        type: "expense",
        amount: -6543,
        category_id: "travel",
      }),
    ]),
  );
  expect(
    (await ledger.transactions({ flow: "expense", category: "travel" }))
      .contributionTotal,
  ).toBe(-6543);
  await expect(
    ledger.saveTransaction(
      { ...hotel, reviewed: true, pending: false, splits: [] },
      hotel,
    ),
  ).rejects.toThrow("Unlink");
  await ledger.saveTransaction(
    { ...hotel, reviewed: true, pending: false, notes: "Retain" },
    hotel,
  );
  await expect(
    ledger.unlinkTransfer("train", undefined, undefined, members),
  ).rejects.toThrow("changed");
  const refreshed = (await transferMatches(env.DB, { transaction_id: "hotel" }))
    .items[0].members;
  await ledger.unlinkTransfer("train", undefined, undefined, refreshed);
  expect(await ledger.transaction("hotel")).toMatchObject({
    type: "expense",
    category_id: "travel",
    notes: "Retain",
    splits: [],
    transfer_id: null,
  });
  expect(await ledger.transaction(saved.id)).toMatchObject({
    type: "income",
    transfer_id: null,
  });
  const options = await transferCandidates(env.DB, {
    mode: "allocate",
    transaction_id: saved.id,
  });
  expect(options.items.map((t) => t.id).sort()).toEqual(["hotel", "train"]);
});

it("leaves the owner's share of a bill as spending and restores it after account removal", async () => {
  entry("bill", "bank", -9000);
  entry("friend1", "card", 3000);
  entry("friend2", "bank", 3000);
  const match = {
    amount: 6000,
    parts: [portion("friend1", 3000), portion("friend2", 3000)],
  };
  const response = await saveWithMatch(
    {
      transaction: { ...draftTransfer, amount: -9000 },
      revision: 1,
      match,
    },
    "bill",
  );
  expect(response.status).toBe(200);
  expect(
    (await ledger.transactions({ flow: "expense" })).contributionTotal,
  ).toBe(-3000);
  expect(
    (await ledger.transactions({ category: "uncategorized" })).items.map(
      (t) => t.id,
    ),
  ).toEqual(["bill"]);
  expect((await ledger.transactions({ flow: "income" })).total).toBe(0);
  expect(
    (await ledger.report("2026-12-01", "2026-12-31")).groups.USD,
  ).toMatchObject({ income: 0, expenses: 3000 });
  db.raw.exec("UPDATE accounts SET archived=1 WHERE id='card'");
  const hidden = (
    await transferMatches(env.DB, { transaction_id: "bill" })
  ).items[0].members!.find((m) => m.id === "friend1");
  expect(hidden?.hidden).toBeTruthy();
  expect(hidden).not.toHaveProperty("description");
  const { deleteAccount } = await import("../apps/finance/src/server/accounts");
  await deleteAccount(env, "card", { confirmation: "DELETE ACCOUNT" });
  expect(await ledger.transaction("bill")).toMatchObject({
    type: "expense",
    amount: -9000,
    splits: [],
    transfer_id: null,
  });
  expect(await ledger.transaction("friend2")).toMatchObject({
    type: "income",
    transfer_id: null,
  });
});

it("refuses unbalanced, duplicate, stale and ineligible allocations without writing a draft", async () => {
  entry("credit", "card", 2000);
  entry("foreign", "euro", 2000);
  entry("pending", "bank", 2000);
  db.raw.exec("UPDATE transactions SET pending=1 WHERE id='pending'");
  entry("debit", "bank", -1000);
  for (const match of [
    { amount: 1000, parts: [portion("credit", 999)] },
    { amount: 1000, parts: [portion("credit", 500), portion("credit", 500)] },
    { amount: 2001, parts: [portion("credit", 2001)] },
    { amount: 1000, parts: [{ ...portion("credit", 1000), revision: 2 }] },
    ...["foreign", "debit", "pending"].map((id) => ({
      amount: 1000,
      parts: [portion(id, 1000)],
    })),
  ])
    expect([400, 409]).toContain(
      (await saveWithMatch({ ...draftTransfer, match })).status,
    );
  expect((await ledger.transactions()).total).toBe(4);
  expect((await ledger.transaction("credit")).transfer_id).toBeNull();
});

it("rolls back the entire group if one allocation changes during the save", async () => {
  entry("a", "bank", 2000);
  entry("b", "other", 3500);
  db.raw.exec(`CREATE TRIGGER concurrent_edit AFTER INSERT ON transactions BEGIN
    UPDATE transactions SET revision=revision+1 WHERE id='b';
  END;`);
  const response = await saveWithMatch({
    ...draftTransfer,
    match: { amount: 4500, parts: [portion("a", 2000), portion("b", 2500)] },
  });
  expect(response.status).toBe(409);
  expect((await ledger.transactions()).total).toBe(2);
  for (const id of ["a", "b"])
    expect(await ledger.transaction(id)).toMatchObject({
      revision: 1,
      transfer_id: null,
      splits: [],
      history: [],
    });
  expect(db.raw.prepare("SELECT * FROM transfer_links").all()).toHaveLength(0);
});
