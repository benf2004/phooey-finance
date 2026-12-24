import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteAccount } from "../apps/finance/src/server/accounts";
import type { AppEnv } from "../apps/finance/src/server/auth";
import { Ledger } from "../apps/finance/src/server/ledger";
import { sqlite } from "./fixtures/hosted";

let db: ReturnType<typeof sqlite>;
let ledger: Ledger;
const withdrawal = {
  account_id: "checking",
  amount: -50000,
  posted: "2026-12-31",
  description: "Card payment",
  type: "expense",
  category_id: "bills",
  reviewed: false,
};
const credit = {
  account_id: "card",
  amount: 50000,
  posted: "2027-01-02",
  description: "Payment received",
  type: "income",
  category_id: "sales",
  reviewed: true,
};
const csv = { auto: true, source: "csv" };

beforeEach(() => {
  db = sqlite("apps/finance/migrations");
  ledger = new Ledger(db as unknown as D1Database);
  db.raw.exec(`
    INSERT INTO accounts(id,name,kind) VALUES('checking','Checking','checking'),('card','Visa','credit');
    INSERT INTO categories(id,name,type) VALUES('bills','Bills','expense'),('sales','Sales','income');
  `);
});
afterEach(() => db.raw.close());

describe("transfer links", () => {
  it("restores both periods, preserves subsequent edits, and keeps an undone automatic pair dismissed", async () => {
    const a = await ledger.saveTransaction(withdrawal, csv);
    const b = await ledger.saveTransaction(credit);
    const balances = async () => ({
      expenses: (await ledger.report("2026-12-01", "2026-12-31")).groups.USD
        .expenses,
      income: (await ledger.report("2027-01-01", "2027-01-31")).groups.USD
        .income,
    });
    expect(await balances()).toEqual({ expenses: 50000, income: 50000 });
    const link = await ledger.linkTransfer(b.id, a.id, [1, 1], true);
    await expect(
      ledger.deleteCategory("bills", "delete-linked"),
    ).rejects.toThrow("in use");
    expect(await ledger.linkTransfer(a.id, b.id)).toEqual(link);
    expect(await balances()).toEqual({ expenses: 0, income: 0 });
    expect(
      (await ledger.transactions({ category: "uncategorized" })).total,
    ).toBe(0);
    expect(await ledger.transaction(a.id)).toMatchObject({
      ...link,
      type: "transfer",
      category_id: null,
      reviewed: 0,
      user_edited: 0,
      revision: 2,
    });
    expect(await ledger.transaction(b.id)).toMatchObject({
      ...link,
      type: "transfer",
      category_id: null,
      reviewed: 1,
      user_edited: 1,
      revision: 2,
    });
    expect(
      db.raw.prepare("SELECT automatic FROM transfer_links").all(),
    ).toEqual([{ automatic: 1 }, { automatic: 1 }]);
    await ledger.editTransactionField(
      a.id,
      { field: "notes", value: "Confirmed online" },
      2,
    );
    await ledger.editTransactionField(
      b.id,
      { field: "tags", value: ["Personal"] },
      2,
    );
    await ledger.unlinkTransfer(b.id, 3, 3);
    expect(await ledger.transaction(a.id)).toMatchObject({
      ...withdrawal,
      reviewed: 0,
      transfer_id: null,
      notes: "Confirmed online",
    });
    expect(await ledger.transaction(b.id)).toMatchObject({
      ...credit,
      reviewed: 1,
      transfer_id: null,
      tags: ["Personal"],
    });
    expect(await balances()).toEqual({ expenses: 50000, income: 50000 });
    expect(db.raw.prepare("SELECT * FROM transfer_links").all()).toHaveLength(
      0,
    );
    expect(
      db.raw.prepare("SELECT * FROM transfer_dismissals").all(),
    ).toHaveLength(1);
    await expect(
      ledger.linkTransfer(a.id, b.id, [4, 4], true),
    ).rejects.toMatchObject({ status: 409 });
    await ledger.linkTransfer(b.id, a.id, [4, 4]);
    expect(
      db.raw.prepare("SELECT * FROM transfer_dismissals").all(),
    ).toHaveLength(0);
  });

  it("blocks stale revisions on either side and refuses a newly ambiguous automatic match", async () => {
    const a = await ledger.saveTransaction(withdrawal);
    const b = await ledger.saveTransaction(credit);
    await ledger.editTransactionField(
      b.id,
      { field: "notes", value: "Checked" },
      1,
    );
    await expect(ledger.linkTransfer(a.id, b.id, [1, 1])).rejects.toMatchObject(
      { status: 409 },
    );
    await ledger.saveTransaction(credit);
    await expect(
      ledger.linkTransfer(a.id, b.id, [1, 2], true),
    ).rejects.toMatchObject({ status: 409 });
    expect((await ledger.transaction(a.id)).transfer_id).toBeNull();
    expect(db.raw.prepare("SELECT * FROM transfer_links").all()).toHaveLength(
      0,
    );
    const link = await ledger.linkTransfer(a.id, b.id, [1, 2]);
    await expect(ledger.unlinkTransfer(a.id, 2, 2)).rejects.toMatchObject({
      status: 409,
    });
    await expect(ledger.unlinkTransfer(b.id, 2, 2)).rejects.toMatchObject({
      status: 409,
    });
    expect(await ledger.transaction(b.id)).toMatchObject(link);
    expect(await ledger.transaction(a.id)).toMatchObject(link);
    await ledger.unlinkTransfer(b.id, 3, 2);
  });

  it("returns the automatic link when it wins a race with an unversioned manual request", async () => {
    const a = await ledger.saveTransaction(withdrawal);
    const b = await ledger.saveTransaction(credit);
    const batch = db.batch.bind(db);
    let automatic;
    vi.spyOn(db, "batch").mockImplementationOnce(async (statements) => {
      automatic = await ledger.linkTransfer(a.id, b.id, [1, 1], true);
      return batch(statements);
    });
    const result = await ledger.linkTransfer(b.id, a.id);
    expect(result).toEqual(automatic);
    expect(
      db.raw.prepare("SELECT id FROM audit WHERE action='transfer.link'").all(),
    ).toHaveLength(2);
  });

  it("rolls back both changes if the dismissal cannot be recorded", async () => {
    const a = await ledger.saveTransaction(withdrawal);
    const b = await ledger.saveTransaction(credit);
    const link = await ledger.linkTransfer(a.id, b.id);
    db.raw
      .exec(`CREATE TRIGGER block_dismissal BEFORE INSERT ON transfer_dismissals
       BEGIN SELECT RAISE(ABORT,'Synthetic dismissal error'); END;`);
    await expect(ledger.unlinkTransfer(a.id)).rejects.toThrow(
      "Synthetic dismissal error",
    );
    expect(await ledger.transaction(a.id)).toMatchObject({
      ...link,
      revision: 2,
    });
    expect(await ledger.transaction(b.id)).toMatchObject({
      ...link,
      revision: 2,
    });
    expect(db.raw.prepare("SELECT * FROM transfer_links").all()).toHaveLength(
      2,
    );
  });

  it("protects both classifications from full edits and rule application", async () => {
    const a = await ledger.saveTransaction(withdrawal, csv);
    const b = await ledger.saveTransaction(credit, csv);
    await ledger.linkTransfer(a.id, b.id);
    const data = { ...withdrawal, type: "transfer" };
    await expect(
      ledger.saveTransaction(data, { id: a.id, revision: 2 }),
    ).rejects.toThrow("Unlink");
    const rule = { name: "Payment", pattern: "payment", category_id: "bills" };
    const { id } = await ledger.saveRule(rule);
    expect((await ledger.previewRule(rule)).matches).toEqual([]);
    expect(await ledger.applyRule(id, [{ id: a.id, revision: 2 }])).toEqual({
      updated: 0,
    });
    expect(await ledger.transaction(a.id)).toMatchObject({
      type: "transfer",
      category_id: null,
    });
  });

  it("accepts a standalone transfer outside the automatic window but requires both sides to post", async () => {
    const a = await ledger.saveTransaction({
      ...withdrawal,
      type: "transfer",
      category_id: null,
    });
    const pending = await ledger.saveTransaction({ ...credit, pending: true });
    await expect(ledger.linkTransfer(a.id, pending.id)).rejects.toThrow("post");
    const b = await ledger.saveTransaction({ ...credit, posted: "2027-01-28" });
    await ledger.linkTransfer(a.id, b.id);
    await ledger.unlinkTransfer(a.id);
    expect(await ledger.transaction(a.id)).toMatchObject({
      type: "transfer",
      category_id: null,
    });
  });

  it("restores a surviving entry and lets it link again after account removal", async () => {
    const a = await ledger.saveTransaction(withdrawal, csv);
    const b = await ledger.saveTransaction(credit);
    await ledger.linkTransfer(a.id, b.id, [1, 1], true);
    await deleteAccount({ DB: ledger.db } as AppEnv, "card", {
      confirmation: "DELETE ACCOUNT",
    });
    expect(await ledger.transaction(a.id)).toMatchObject({
      type: "expense",
      category_id: "bills",
      transfer_id: null,
      reviewed: 0,
      revision: 3,
    });
    expect(db.raw.prepare("SELECT * FROM transfer_links").all()).toHaveLength(
      0,
    );
    const replacement = await ledger.saveAccount({
      name: "New card",
      kind: "credit",
    });
    const c = await ledger.saveTransaction({
      ...credit,
      account_id: replacement.id,
    });
    const link = await ledger.linkTransfer(a.id, c.id, [3, 1]);
    expect(await ledger.transaction(a.id)).toMatchObject(link);
  });

  it("flags missing or incompatible categories for review without losing the prior types", async () => {
    const a = await ledger.saveTransaction({ ...withdrawal, reviewed: true });
    const b = await ledger.saveTransaction(credit);
    await ledger.linkTransfer(a.id, b.id);
    db.raw.exec(
      "DELETE FROM categories WHERE id='bills'; UPDATE categories SET type='expense' WHERE id='sales';",
    );
    await ledger.unlinkTransfer(a.id);
    expect(await ledger.transaction(a.id)).toMatchObject({
      type: "expense",
      category_id: null,
      reviewed: 0,
    });
    expect(await ledger.transaction(b.id)).toMatchObject({
      type: "income",
      category_id: null,
      reviewed: 0,
    });
  });

  it("recovers legacy categories from the correct transfer audit, falling back to review if absent", async () => {
    const a = await ledger.saveTransaction(withdrawal);
    const b = await ledger.saveTransaction(credit);
    await ledger.linkTransfer(a.id, b.id);
    db.raw.exec("DELETE FROM transfer_links");
    db.raw
      .prepare("DELETE FROM audit WHERE entity_id=? AND action='transfer.link'")
      .run(b.id);
    await ledger.unlinkTransfer(a.id);
    expect(await ledger.transaction(a.id)).toMatchObject({
      type: "expense",
      category_id: "bills",
    });
    expect(await ledger.transaction(b.id)).toMatchObject({
      type: "income",
      category_id: null,
      reviewed: 0,
    });
  });
});
