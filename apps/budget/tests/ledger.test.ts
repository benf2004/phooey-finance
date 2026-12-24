import { describe, expect, it } from "vitest";
import { initial } from "../src/initial";
import type { Transaction } from "../src/model";
import { applyLedger } from "../src/server/ledger";
import { previewCSV } from "../src/server/imports";

function fixture() {
  const d = initial("2026-01-01");
  for (const id of ["checking", "savings"])
    applyLedger(d, {
      kind: "account",
      value: {
        id,
        name: id,
        currency: "USD",
        kind: "cash",
        balance: 15000,
        date: "2026-01-01",
      },
    });
  for (const id of ["food", "supplies"])
    applyLedger(d, { kind: "category", value: { id, name: id } });
  applyLedger(d, {
    kind: "rule",
    value: { id: "match", match: "MARKET", categoryId: "food" },
  });
  return d;
}
const buy: Transaction = {
  id: "purchase",
  accountId: "checking",
  amount: -10000,
  type: "expense",
  payee: "The Market",
  date: "2026-01-02",
};

describe("Manual household ledger", () => {
  it("rejects currencies that cannot be stored using hundredths", () => {
    const d = fixture();
    for (const currency of ["JPY", "BHD", "QQQ"]) {
      expect(() =>
        applyLedger(d, {
          kind: "account",
          value: { ...d.accounts[0], id: "unsupported", currency },
        }),
      ).toThrow();
    }
    expect(d.accounts).toHaveLength(2);
  });
  it("applies rules only when the incoming category was empty and preserves corrections", () => {
    const d = fixture();
    applyLedger(d, { kind: "transaction", value: buy });
    expect(d.transactions[0].categoryId).toBe("food");
    applyLedger(d, {
      kind: "transaction",
      value: { ...buy, categoryId: "supplies" },
    });
    expect(d.transactions).toHaveLength(1);
    expect(d.transactions[0].categoryId).toBe("supplies");
    applyLedger(d, {
      kind: "categorize",
      ids: ["purchase"],
      categoryId: "food",
    });
    expect(d.transactions[0].categoryId).toBe("food");
    expect(() =>
      applyLedger(d, {
        kind: "categorize",
        ids: ["purchase", "unknown"],
        categoryId: "supplies",
      }),
    ).toThrow();
    expect(d.transactions[0].categoryId).toBe("food");
  });

  it("prevents invalid references, forged provider metadata, and unbalanced allocations", () => {
    const d = fixture();
    const splits = [
      { amount: -7000, categoryId: "food" },
      { amount: -3000, categoryId: "supplies" },
    ];
    for (const value of [
      { ...buy, accountId: "unknown" },
      { ...buy, categoryId: "missing" },
      { ...buy, amount: 1.1 },
      { ...buy, date: "2026-02-29" },
      { ...buy, splits: splits.slice(1) },
      { ...buy, splits, amount: 10000 },
    ]) {
      expect(() => applyLedger(d, { kind: "transaction", value })).toThrow();
    }
    applyLedger(d, {
      kind: "transaction",
      value: {
        ...buy,
        splits,
        providerId: "bank",
        source: "simplefin",
        transferId: "pair",
      },
    });
    expect(d.transactions).toHaveLength(1);
    expect(d.transactions[0]).toMatchObject({ splits, source: "manual" });
    expect(d.transactions[0].categoryId).toBeUndefined();
    expect(d.transactions[0].providerId).toBeUndefined();
    expect(d.transactions[0].transferId).toBeUndefined();
  });
  it("moves between two separate accounts and deletes both linked transfer entries", () => {
    const d = fixture();
    const transfer = {
      kind: "transfer",
      date: buy.date,
      from: "checking",
      to: "savings",
      amount: 5000,
    } as const;
    expect(() => applyLedger(d, { ...transfer, to: "checking" })).toThrow();
    applyLedger(d, transfer);
    expect(d.transactions.map((t) => t.amount)).toEqual([-5000, 5000]);
    expect(d.transactions[0].transferId).toBe(d.transactions[1].transferId);
    applyLedger(d, {
      kind: "delete",
      entity: "transaction",
      id: d.transactions[0].id,
    });
    expect(d.transactions).toHaveLength(0);
  });
  it("matches the outgoing transfer to one scheduled occurrence and frees it on deletion", () => {
    const d = fixture();
    const occurrence = "save:" + buy.date;
    const payment = {
      kind: "transfer",
      from: "checking",
      to: "savings",
      date: buy.date,
      amount: 500,
      occurrence,
    } as const;
    d.bills.push({
      id: "save",
      name: "Save",
      due: buy.date,
      from: buy.date,
      accountId: "checking",
      mode: "scheduled",
      amount: -500,
    });
    expect(() => applyLedger(d, payment)).toThrow(/scheduled/);
    d.bills[0].toAccountId = "savings";
    applyLedger(d, payment);
    expect(d.transactions.map((t) => t.occurrence)).toEqual([
      occurrence,
      undefined,
    ]);
    expect(() => applyLedger(d, payment)).toThrow(/matched/);
    applyLedger(d, {
      kind: "delete",
      entity: "transaction",
      id: d.transactions[1].id,
    });
    applyLedger(d, payment);
    expect(d.transactions).toHaveLength(2);
  });
  it("posts a single reconciliation adjustment while excluding pending transactions", () => {
    const d = fixture();
    applyLedger(d, { kind: "transaction", value: buy });
    applyLedger(d, {
      kind: "transaction",
      value: { ...buy, id: "later", pending: true },
    });
    for (let i = 0; i < 2; i++)
      applyLedger(d, {
        kind: "reconcile",
        accountId: "checking",
        date: buy.date,
        balance: 5100,
      });
    expect(d.transactions).toHaveLength(3);
    expect(d.transactions[2]).toMatchObject({ type: "transfer", amount: 100 });
    expect(d.observations).toEqual([
      { accountId: "checking", date: buy.date, balance: 5100 },
    ]);
  });
  it("preserves signed expenses, previews errors and distinguishes possible duplicates", () => {
    const d = fixture();
    const csv =
      'Amount,Date,Payee,Category\r\n42.5,01/02/2026,"Market, A",\r\n42.50,01/02/2026,"Market, A",\r\n5.001,01/03/2026,Store,\r\n8,02/29/2026,Store,\r\n8,01/02/2026,Shop,Missing';
    const result = previewCSV(d, {
      text: csv,
      accountId: "checking",
      mapping: {
        date: 1,
        payee: 2,
        amount: 0,
        invert: true,
        category: 3,
        dateFormat: "mdy",
      },
    });
    expect(result.rows[0]).toMatchObject({
      payee: "Market, A",
      date: "2026-01-02",
      amount: -4250,
      categoryId: "food",
      duplicate: false,
    });
    expect(result.rows[1].duplicate).toBe(true);
    expect(result.rows.slice(2).every((r) => r.error)).toBe(true);
  });
});
