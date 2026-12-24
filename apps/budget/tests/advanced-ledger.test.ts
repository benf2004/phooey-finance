import { describe, it, expect } from "vitest";
import { initial } from "../src/initial";
import type { Transaction, Rule } from "../src/model";
import { applyLedger, previewRun } from "../src/server/ledger";
import { annotate } from "../src/server/categorization";
import {
  previewPaste,
  parseRange,
  clipboardCell,
  defaults,
  settingsFor,
  cellText,
  lockedCell,
  rowFromDraft,
} from "../src/client/sheet";
import { gridDestination } from "../../../packages/shared/grid";
import { applyActions } from "../src/actions";
const day = "2026-03-04";
const purchase: Transaction = {
  id: "r",
  type: "expense",
  payee: "Market",
  amount: -12000,
  date: day,
  accountId: "cash",
};
function household() {
  const d = initial(day);
  for (const [id, currency, precision] of [
    ["cash", "USD", 2],
    ["card", "USD", 2],
    ["jp", "JPY", 0],
    ["bh", "BHD", 3],
  ] as const) {
    applyLedger(d, {
      kind: "account",
      value: {
        id,
        currency,
        precision,
        balance: 0,
        date: day,
        name: id,
        groupId: "pocket",
        kind: "cash",
      },
    });
  }
  d.categories = ["Food", "Home", "Transport"].map((name) => ({
    name,
    id: name,
  }));
  return d;
}
describe("Budget ledger extensions", () => {
  it("resolves aliases, stores original bank text, preserves manual defaults and updates merged references", () => {
    const d = household();
    d.categories[0].defaultTags = ["Groceries"];
    applyLedger(d, {
      kind: "payee",
      value: {
        id: "store",
        name: "Market",
        aliases: ["Store #"],
        categoryId: "Food",
        location: "Main",
        tags: ["Local"],
      },
    });
    const t = { ...purchase, payee: "Store # 76", tags: ["Manual"] };
    annotate(d, t);
    expect(t).toMatchObject({
      payee: "Market",
      payeeId: "store",
      rawPayee: "Store # 76",
      categoryId: "Food",
      tags: ["Manual", "Local", "Groceries"],
      location: "Main",
    });
    d.transactions.push(t);
    applyLedger(d, {
      kind: "payee",
      value: { id: "main", name: "Main Market", aliases: ["MAIN-MKT"] },
    });
    applyLedger(d, { kind: "mergePayees", from: "store", to: "main" });
    expect(d.payees).toHaveLength(1);
    expect(d.transactions[0]).toMatchObject({
      payee: "Main Market",
      payeeId: "main",
      rawPayee: "Store # 76",
    });
    expect(d.payees![0].aliases).toEqual(["MAIN-MKT", "Market", "Store #"]);
  });
  it("orders and pauses rules, offers exact replacements, and undoes only those selected", () => {
    const d = household();
    const a: Rule = {
      id: "a",
      match: "market",
      categoryId: "Food",
      setNote: "Farmers",
      groupId: "pocket",
      day: 4,
      source: "manual",
      minAmount: 6000,
      maxAmount: 14000,
    };
    const b: Rule = { id: "b", match: "mark", categoryId: "Home" };
    applyActions(d, [
      { kind: "rule", value: a },
      { kind: "rule", value: b },
      { kind: "moveRule", id: "b", direction: -1 },
      { kind: "transaction", value: purchase },
    ]);
    expect(d.transactions[0].categoryId).toBe("Home");
    applyLedger(d, { kind: "rule", value: { ...b, paused: true } });
    applyLedger(d, {
      kind: "transaction",
      value: { ...purchase, id: "second" },
    });
    expect(d.transactions[1]).toMatchObject({
      categoryId: "Food",
      ruleFields: { categoryId: "a", note: "a" },
    });
    applyLedger(d, {
      kind: "transaction",
      value: {
        ...purchase,
        id: "third",
        categoryId: "Transport",
        note: "My note",
      },
    });
    expect(d.transactions[2]).toMatchObject({
      categoryId: "Transport",
      note: "My note",
    });
    const changes = previewRun(d, a);
    expect(changes.map((c) => c.before.id)).toEqual(["r", "third"]);
    applyLedger(d, { kind: "applyRule", ruleId: "a", ids: ["third"] });
    expect(d.transactions[2]).toEqual(changes[1].after);
    expect(d.transactions[0].categoryId).toBe("Home");
    applyLedger(d, { kind: "undoRows", id: d.edits![0].id });
    expect(d.transactions[2]).toEqual(changes[1].before);
  });
  it("allocates a $120 receipt once and links repeated split refunds", () => {
    const d = household();
    const value = {
      ...purchase,
      splits: [
        { categoryId: "Food", amount: -8000, note: "Dinner", tags: ["Meals"] },
        { categoryId: "Home", amount: -2000 },
        { categoryId: "Transport", amount: -2000 },
      ],
    };
    applyLedger(d, {
      kind: "fundPayment",
      value,
      payments: [
        { accountId: "cash", amount: 7000 },
        { accountId: "card", amount: 5000 },
      ],
    });
    expect(d.transactions.map((t) => t.amount)).toEqual([-7000, -5000]);
    expect(d.transactions[0].paymentId).toBe(d.transactions[1].paymentId);
    expect(d.transactions[1].splits![0]).toMatchObject({
      amount: -1000,
      note: "Dinner",
      tags: ["Meals"],
    });
    for (const amount of [600, 400])
      applyLedger(d, {
        kind: "transaction",
        value: {
          ...purchase,
          id: "ref" + amount,
          amount,
          refundOf: "r",
          refundSplit: 0,
        },
      });
    const all = d.transactions.flatMap(
      (t) => t.splits ?? [{ categoryId: t.categoryId, amount: t.amount }],
    );
    expect(all.reduce((sum, s) => sum + s.amount, 0)).toBe(-11000);
    expect(
      all
        .filter((s) => s.categoryId === "Food")
        .reduce((sum, s) => sum + s.amount, 0),
    ).toBe(-7000);
    expect(() =>
      applyLedger(d, {
        kind: "transaction",
        value: {
          ...purchase,
          id: "huge",
          amount: 8000,
          refundOf: "r",
          refundSplit: 0,
        },
      }),
    ).toThrow(/exceed/);
    expect(() =>
      applyLedger(d, { kind: "delete", id: "r", entity: "transaction" }),
    ).toThrow(/refund/);
    applyLedger(d, { kind: "trashRows", ids: ["r", "ref600", "ref400"] });
    expect(d.transactions).toHaveLength(0);
    applyLedger(d, { kind: "restoreRows", id: d.trash![0].id });
    expect(d.transactions).toHaveLength(4);
  });
  it("requires explicit exchange legs and keeps their original scales", () => {
    const d = household();
    const transfer = {
      kind: "transfer" as const,
      from: "jp",
      to: "bh",
      date: day,
      amount: 3600,
    };
    expect(() => applyLedger(d, transfer)).toThrow(/BHD/);
    const entry = rowFromDraft(
      d,
      undefined,
      { payee: "Exchange", accountId: "bh", type: "Income", amount: "9.123" },
      day,
    );
    applyLedger(d, { ...transfer, toAmount: entry.amount });
    expect(d.transactions.map((t) => t.amount)).toEqual([-3600, 9123]);
    expect(() =>
      rowFromDraft(
        d,
        undefined,
        { payee: "X", accountId: "jp", amount: "1.25" },
        day,
      ),
    ).toThrow(/decimal/);
    applyLedger(d, {
      kind: "delete",
      id: d.transactions[1].id,
      entity: "transaction",
    });
    expect(d.trash![0].rows).toHaveLength(2);
  });
  it("links existing bank legs without inserting movements and restores both sides", () => {
    const d = household();
    d.transactions = [
      { ...purchase, providerId: "abc", source: "simplefin" },
      {
        ...purchase,
        id: "in",
        amount: 12000,
        type: "income",
        accountId: "card",
        providerId: "xyz",
        source: "lunchflow",
      },
    ];
    const original = structuredClone(d.transactions);
    applyLedger(d, { kind: "linkTransfer", left: "r", right: "in" });
    expect(d.transactions).toHaveLength(2);
    expect(d.transactions.every((t) => t.type === "transfer")).toBe(true);
    applyLedger(d, { kind: "undoRows", id: d.edits![0].id });
    expect(d.transactions).toEqual([
      { ...original[0], dismissed: ["in"] },
      original[1],
    ]);
    applyLedger(d, { kind: "redoRows", id: d.edits![0].id });
    expect(d.transactions.every((t) => t.type === "transfer")).toBe(true);
  });
});
describe("Spreadsheet", () => {
  it("upgrades just the untouched column order, preserving sort, view and deliberate custom layouts", () => {
    const legacy = {
      columns: [
        "date",
        "payee",
        "type",
        "accountId",
        "categoryId",
        "amount",
        "tags",
        "note",
      ],
      sort: "payee",
      reverse: false,
      grid: true,
    };
    expect(settingsFor(null)).toMatchObject({
      columns: [
        "date",
        "categoryId",
        "amount",
        "baseAmount",
        "accountId",
        "payee",
        "note",
        "tags",
      ],
      sort: "date",
      reverse: true,
    });
    const next = settingsFor(JSON.stringify(legacy));
    expect(next).toMatchObject({ ...legacy, columns: defaults.columns });
    for (const custom of [
      { ...legacy, columns: legacy.columns.slice(0, 6) },
      { ...next, columns: legacy.columns },
    ])
      expect(settingsFor(JSON.stringify(custom))).toMatchObject(custom);
  });
  it("copies computed values, blocks base amount edits, and preserves paste positions across that column", () => {
    const d = household();
    expect(lockedCell(undefined, "baseAmount")).toBe(true);
    expect(lockedCell(purchase, "baseAmount")).toBe(true);
    expect(cellText(d, purchase, "baseAmount")).toBe("-120.00");
    expect(cellText(d, { ...purchase, accountId: "jp" }, "baseAmount")).toBe(
      "",
    );
    for (const original of [undefined, purchase]) {
      const values = ["", "-2.50", "800.00"].map((base) => [
        day,
        "Food",
        "-2.50",
        base,
        "cash",
        "Cafe",
        "Tea",
        "Work",
      ]);
      const rows = original ? [original, original, original] : [];
      const result = previewPaste(d, rows, defaults.columns, values, day);
      for (const row of result.slice(0, 2)) {
        expect(row.value).toMatchObject({
          amount: -250,
          payee: "Cafe",
          note: "Tea",
          tags: ["Work"],
        });
        expect(row.value).not.toHaveProperty("baseAmount");
      }
      expect(result[2].error).toMatch(/calculated/);
      expect(result[2].value).toBeUndefined();
    }
  });
  it("preserves blank cells and row positions, repairs errors and confirms one reversible change", () => {
    const d = household();
    const lines = Array.from({ length: 20 }, (_, i) => [
      day,
      "Shop " + i,
      "",
      "Food",
      "-1.00",
    ]);
    lines[2][0] = "2026-02-30";
    lines[8][3] = "Missing";
    lines[15][4] = "bad";
    const draft = parseRange(
      lines.map((a) => a.join("\t")).join("\r\n") + "\r\n",
    );
    expect(draft[4][2]).toBe("");
    const preview = previewPaste(
      d,
      [],
      ["date", "payee", "note", "categoryId", "amount"],
      draft,
      day,
    );
    expect(
      preview.map((row, i) => (row.error ? i : -1)).filter((i) => i >= 0),
    ).toEqual([2, 8, 15]);
    expect(d.transactions).toHaveLength(0);
    const rows = preview.flatMap((p) => (p.value ? [p.value] : []));
    applyActions(d, { kind: "editRows", label: "Paste", rows });
    expect(d.transactions).toHaveLength(17);
    const id = d.edits![0].id;
    applyActions(d, { kind: "undoRows", id });
    expect(d.transactions).toHaveLength(0);
    applyActions(d, { kind: "redoRows", id });
    expect(d.transactions).toHaveLength(17);
    d.transactions[1].note = "Concurrent edit";
    expect(() => applyActions(d, { kind: "undoRows", id })).toThrow(/changed/);
    expect(d.transactions[1].note).toBe("Concurrent edit");
  });
  it("stages more than 250 rows, applies one grouped command and rejects invalid batches atomically", () => {
    const d = household();
    const rows = Array.from({ length: 375 }, (_, i) => ({
      ...purchase,
      id: "p" + i,
    }));
    expect(() =>
      applyActions(d, {
        kind: "editRows",
        rows: [...rows, { ...purchase, amount: 0 }],
        label: "Paste",
      }),
    ).toThrow();
    expect(d.transactions).toHaveLength(0);
    applyActions(d, { kind: "editRows", rows, label: "Paste" });
    expect(d.transactions).toHaveLength(375);
    applyActions(d, { kind: "undoRows", id: d.edits![0].id });
    expect(d.transactions).toHaveLength(0);
  });
  it("rejects protected edits, preserves bank identity, and refuses unpaired transfers", () => {
    const d = household();
    const bank: Transaction = {
      ...purchase,
      providerId: "bank",
      source: "lunchflow",
    };
    d.transactions = [bank];
    expect(() => rowFromDraft(d, bank, { amount: "-0.01" }, day)).toThrow(
      /protected/,
    );
    expect(() => rowFromDraft(d, purchase, { type: "Transfer" }, day)).toThrow(
      /both accounts/,
    );
    const value = rowFromDraft(d, bank, { payee: "Correction" }, day);
    applyLedger(d, { kind: "editRows", rows: [value], label: "Payee" });
    expect(d.transactions[0]).toMatchObject({
      providerId: "bank",
      payee: "Correction",
      rawPayee: "Market",
    });
    expect(clipboardCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(clipboardCell("-2.45")).toBe("-2.45");
    expect(
      gridDestination(
        [{ id: "1" }, { id: "2" }],
        [{ key: "a" }, { key: "b" }],
        { row: "1", column: "b" },
        0,
        1,
        true,
      ),
    ).toEqual({ row: "2", column: "a" });
  });
});
