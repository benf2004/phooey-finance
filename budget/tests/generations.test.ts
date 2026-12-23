import { describe, it, expect, afterEach } from "vitest";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import type { Data, Transaction } from "../src/model";
import { storage } from "../src/server/storage";
import { backfillPage } from "../src/server/generations";
import { clearFinances } from "../src/reset";
import { calculate } from "../src/engine";
import { initial } from "../src/initial";

const open: DatabaseSync[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});
const date = "2027-01-01";
function bank(n: number): Transaction {
  return {
    id: "t" + n,
    accountId: "bank",
    payee: "Store " + n,
    categoryId: "food",
    date,
    amount: -100 - n,
    type: "expense",
    source: n % 2 ? "simplefin" : "lunchflow",
    providerId: "tx-" + n,
  };
}
function populate(data: Data, count: number) {
  data.accounts = [
    {
      id: "bank",
      date,
      name: "Bank",
      kind: "cash",
      balance: 500000,
      currency: "USD",
    },
  ];
  data.categories = [{ id: "food", name: "Food" }];
  data.transactions = Array.from({ length: count }, (_, i) => bank(i));
}
function database(legacy = false) {
  const raw = new DatabaseSync(":memory:");
  open.push(raw);
  const path = new URL("../migrations/", import.meta.url);
  const scripts = readdirSync(path)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const apply = (s: string) => raw.exec(readFileSync(new URL(s, path), "utf8"));
  for (const s of scripts) if (!legacy || s < "0005") apply(s);
  raw.exec("INSERT INTO budget_identity VALUES(1,'h',1)");
  const upgrade = () =>
    scripts.filter((s) => s.startsWith("0005")).forEach(apply);
  const seen: string[] = [];
  function prepare(sql: string, params: SQLInputValue[] = []) {
    const stmt = raw.prepare(sql);
    function run() {
      seen.push(sql);
      const results = stmt.all(...params);
      return {
        results,
        meta: raw.prepare("SELECT changes() AS changes").get(),
      };
    }
    return {
      bind: (...values: SQLInputValue[]) => prepare(sql, values),
      first: async () => stmt.get(...params) ?? null,
      run: async () => run(),
      all: async () => run(),
      execute: run,
    };
  }
  const db = {
    prepare,
    async batch(stmts: { execute: () => unknown }[]) {
      raw.exec("BEGIN");
      try {
        const result = stmts.map((s) => s.execute());
        raw.exec("COMMIT");
        return result;
      } catch (e) {
        raw.exec("ROLLBACK");
        throw e;
      }
    },
  } as unknown as D1Database;
  const total = (sql: string) => raw.prepare(sql).get()?.n;
  return { db, raw, upgrade, total, seen };
}

describe("generation-backed Budget storage", () => {
  it("resumes a pre-migration household at its checkpoint, without changing signs, IDs or skipped payments", async () => {
    const { raw, db, upgrade, total } = database(true);
    const d = initial(date);
    populate(d, 710);
    d.categories.push({
      id: "g",
      name: "Groceries",
      parentId: "food",
      moves: [{ from: date, parentId: "food" }],
    });
    raw
      .prepare("INSERT INTO budget_settings VALUES(1,7,?)")
      .run(JSON.stringify(d.settings));
    raw.exec("INSERT INTO budget_bank_skips VALUES('bank','already-removed')");
    const put = raw.prepare("INSERT INTO budget_records VALUES(?,?,?)");
    for (const c of ["accounts", "categories", "transactions"] as const)
      for (const r of d[c]) put.run(c, r.id, JSON.stringify(r));
    upgrade();
    expect(await backfillPage(db, "h")).toBe(false);
    expect(total("SELECT backfill_cursor AS n FROM budget_generation")).toBe(
      500,
    );
    const household = storage(db, "h", "member");
    const result = await household.load();
    expect(result.revision).toBe(7);
    expect(result.transactions).toEqual(d.transactions);
    expect(result.categories).toEqual(d.categories);
    expect(calculate(result, date)).toEqual(calculate(d, date));
    expect(await backfillPage(db, "h")).toBe(true);
    expect(await household.load()).toEqual(result);
    expect(total("SELECT count(*) n FROM budget_bank_skips")).toBe(1);
    expect(total("SELECT count(*) n FROM budget_records_v4")).toBe(0);
    expect(total("SELECT count(*) n FROM budget_records")).toBe(713);
  });
  it("does not expose a staged replacement to readers; revoked access and lost jobs abort every change", async () => {
    const { db, total } = database();
    const active = storage(db, "h", "owner");
    const first = await active.load();
    populate(first, 2);
    await active.save(first);
    const denied = storage(db, "h", "editor", async () => {
      expect(total("SELECT count(DISTINCT ledger) n FROM budget_records")).toBe(
        2,
      );
      expect((await active.load()).transactions).toHaveLength(2);
      expect((await active.searchTransactions({})).count).toBe(2);
      return false;
    });
    const replacement = await denied.load();
    populate(replacement, 1100);
    await expect(denied.save(replacement, [], "restore")).rejects.toMatchObject(
      { status: 403 },
    );
    const stale = await active.load();
    populate(stale, 900);
    await expect(
      active.save(
        stale,
        [db.prepare("INSERT INTO budget_job_guards VALUES('expired',0)")],
        "restore",
      ),
    ).rejects.toThrow();
    expect(await active.load()).toEqual(first);
    expect(total("SELECT count(*) n FROM budget_commits")).toBe(1);
    expect(total("SELECT count(DISTINCT ledger) n FROM budget_records")).toBe(
      1,
    );
    expect(total("SELECT count(*) n FROM budget_bank_skips")).toBe(0);
  });
  it("rejects stale revisions and competing household writes and keeps the winning generation", async () => {
    const { db, total } = database();
    const active = storage(db, "h", "owner");
    const winner = await active.load();
    populate(winner, 10);
    const loser = storage(db, "h", "editor", async () => active.save(winner));
    const draft = await loser.load();
    populate(draft, 700);
    await expect(loser.save(draft)).rejects.toThrow();
    expect(await active.load()).toEqual(winner);
    expect(total("SELECT count(*) n FROM budget_records")).toBe(12);
    await expect(
      storage(db, "elsewhere", "member").searchTransactions(),
    ).rejects.toMatchObject({ status: 503 });
    const disabled = await active.load();
    await db.prepare("UPDATE budget_identity SET version=0").run();
    await expect(active.save(disabled)).rejects.toMatchObject({ status: 409 });
  });
  it("retries a committed change, preserves record versions and skips only removed bank transactions", async () => {
    const { db, total } = database();
    const active = storage(db, "h", "owner");
    const d = await active.load();
    populate(d, 1050);
    await active.save(d, [], "import", "once", "fingerprint");
    await active.save(d, [], "import", "once", "fingerprint");
    expect(d.revision).toBe(1);
    expect(
      total(
        "SELECT count(*) n FROM budget_changes WHERE collection='transactions'",
      ),
    ).toBe(1050);
    await expect(
      active.save(d, [], "import", "once", "mismatch"),
    ).rejects.toThrow(/key/);
    d.transactions = d.transactions.slice(500);
    d.transactions[0].note = "Retained after import";
    await active.save(d);
    expect(total("SELECT count(*) n FROM budget_bank_skips")).toBe(500);
    expect(
      total(
        "SELECT count(*) n FROM budget_records WHERE collection='transactions' AND record_version=2",
      ),
    ).toBe(1);
    expect(
      total(
        "SELECT count(*) n FROM budget_records WHERE collection='transactions' AND record_version=1",
      ),
    ).toBe(549);
    expect(total("SELECT count(*) n FROM budget_records")).toBe(552);
    d.transactions.pop();
    await active.save(d);
    expect(total("SELECT count(*) n FROM budget_bank_skips")).toBe(501);
    expect((await active.load()).transactions).toEqual(d.transactions);
    expect(
      total(
        "SELECT count(*) n FROM budget_changes WHERE collection='transactions' AND revision=2 AND result IS NULL",
      ),
    ).toBe(500);
  });
  it("validates staged totals before activation and clears any abandoned rows on reset", async () => {
    const { db, total, raw } = database();
    const active = storage(db, "h", "owner");
    const d = await active.load();
    populate(d, 1);
    await active.save(d);
    raw.exec(`CREATE TRIGGER damage_stage AFTER INSERT ON budget_records WHEN NEW.ledger<>'base' AND NEW.collection='transactions'
    BEGIN UPDATE budget_records SET body=json_set(body,'$.amount',1) WHERE rowid=NEW.rowid; END;`);
    populate(d, 10);
    await expect(active.save(d, [], "restore")).rejects.toThrow();
    const actual = await active.load();
    expect(actual.transactions).toHaveLength(1);
    raw.exec(
      "INSERT INTO budget_records(ledger,collection,record_id,body) VALUES('abandoned','categories','other','{}')",
    );
    clearFinances(actual);
    await active.save(actual, [
      db.prepare("DELETE FROM budget_bank_skips"),
      db.prepare("DELETE FROM budget_changes"),
      db.prepare("UPDATE budget_generation SET generation=generation+1"),
    ]);
    expect(
      total("SELECT count(*) n FROM budget_records WHERE ledger='abandoned'"),
    ).toBe(0);
    expect(total("SELECT count(*) n FROM budget_bank_skips")).toBe(0);
    expect(total("SELECT count(*) n FROM budget_changes")).toBe(0);
  });
  it("searches a bounded, stable page by date, account, currency, category and split without loading the full ledger", async () => {
    const { db, seen } = database();
    const active = storage(db, "h", "owner");
    const d = await active.load();
    populate(d, 610);
    d.categories.push({ id: "share", name: "Shared" });
    d.transactions[42] = {
      ...d.transactions[42],
      categoryId: undefined,
      splits: [
        { categoryId: "share", amount: -12 },
        { categoryId: "food", amount: -130 },
      ],
      date: "2027-01-05",
      note: "Urgent",
    };
    await active.save(d);
    seen.length = 0;
    const result = await active.searchTransactions({
      accountId: "bank",
      currency: "USD",
      start: "2027-01-02",
      end: "2027-01-05",
      categoryId: "share",
      search: "urgent",
    });
    expect(result.count).toBe(1);
    expect(result.items[0]).toMatchObject({
      id: "t42",
      recordVersion: 1,
      currency: "USD",
    });
    expect((await active.searchTransactions({ limit: 1 })).items[0].id).toBe(
      "t42",
    );
    const two = await active.searchTransactions({
      categoryId: "food",
      limit: 2,
    });
    expect(two.count).toBe(610);
    expect(two.items[1]).toEqual(
      (await active.searchTransactions({ offset: 1, limit: 1 })).items[0],
    );
    expect(
      (await active.searchTransactions({ currency: "CAD" })).items,
    ).toEqual([]);
    expect((await active.searchTransactions({ offset: 900 })).count).toBe(610);
    expect(seen.some((s) => s.includes("ORDER BY rowid"))).toBe(false);
    await expect(active.searchTransactions({ limit: 101 })).rejects.toThrow(
      /page size/,
    );
  });
});
