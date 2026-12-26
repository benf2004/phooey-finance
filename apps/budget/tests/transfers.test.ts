import { describe, expect, it } from "vitest";
import { initial } from "../src/initial";
import { applyActions } from "../src/actions";
import { applyDemo } from "../src/api";
import { calculate } from "../src/engine";
import { backupEnvelope, planRestore } from "../src/backup";
import {
  autoMatchTransfers,
  originalTransferEntry,
  transferCandidates,
  transferMatches,
  unlinkPair,
} from "../src/transfers";
import type { Transaction, Data } from "../src/model";

const day = "2026-03-10";
const debit: Transaction = {
  accountId: "checking",
  id: "out",
  date: "2026-03-07",
  type: "expense",
  amount: -50000,
  categoryId: "groceries",
  payee: "Payment",
  tags: ["family"],
  review: false,
  source: "simplefin",
  providerId: "a",
};
const credit: Transaction = {
  accountId: "card",
  id: "in",
  date: day,
  type: "income",
  amount: 50000,
  payee: "Received",
  source: "csv",
  importId: "job",
  edited: true,
};
function household(...rows: Transaction[]): Data {
  const d = initial(day);
  d.accounts = ["checking", "card", "other", "eur"].map((id) => ({
    id,
    name: id,
    kind: id === "card" ? "credit" : "cash",
    date: "2026-03-01",
    balance: 70000,
    currency: id === "eur" ? "EUR" : "USD",
  }));
  d.categories = [{ id: "groceries", name: "Groceries" }];
  d.transactions = structuredClone(rows);
  return d;
}

describe("Budget transfer matching", () => {
  it("scans history once, keeps account balances and restores both original legs after reload", () => {
    const d = household(debit, credit);
    const before = calculate(d, day);
    expect(before.report).toMatchObject({ income: 50000, expenses: 50000 });
    expect(transferMatches(d).needsScan).toBe(true);
    applyActions(d, { kind: "matchTransfers" });
    const after = calculate(d, day);
    expect(after.report).toMatchObject({ income: 0, expenses: 0 });
    expect(after.balances).toEqual(before.balances);
    const loaded = JSON.parse(JSON.stringify(d)) as Data;
    expect(transferMatches(loaded, "in")).toMatchObject({
      needsScan: false,
      items: [
        { kind: "automatic", outgoing: "out", incoming: "in", canUnlink: true },
      ],
    });
    expect(autoMatchTransfers(loaded)).toBe(0);
    applyActions(loaded, { kind: "unlinkTransfer", left: "in", right: "out" });
    expect(loaded.transactions).toEqual([
      { ...debit, dismissed: ["in"] },
      credit,
    ]);
    expect(transferMatches(loaded).items).toEqual([]);
    expect(autoMatchTransfers(loaded)).toBe(0);
    expect(transferCandidates(loaded, "in")).toContain("out");
    applyActions(loaded, { kind: "linkTransfer", left: "out", right: "in" });
    expect(transferMatches(loaded).items[0].kind).toBe("manual");
  });

  it("matches an incoming manual payment but does not rewrite unrelated history in the same transaction", () => {
    const d = household(debit, credit, {
      ...debit,
      id: "other",
      amount: -2400,
    });
    applyActions(d, {
      kind: "transaction",
      value: {
        id: "new",
        date: day,
        accountId: "card",
        type: "income",
        amount: 2400,
        payee: "Payment",
      },
    });
    expect(d.transactions[0]).toEqual(debit);
    expect(transferMatches(d, "new").items[0].kind).toBe("automatic");
    expect(transferMatches(d).needsScan).toBe(true);
  });

  it("counts all alternatives on both sides, even dismissed ones, and evaluates a batch together", () => {
    const d = household(debit);
    applyActions(
      d,
      [credit, { ...credit, id: "rival" }].map((value) => ({
        kind: "transaction",
        value,
      })),
    );
    expect(transferMatches(d, "out").items).toHaveLength(2);
    expect(transferMatches(d).needsScan).toBe(false);
    applyActions(d, { kind: "dismissMatch", left: "in", right: "out" });
    expect(transferMatches(d).items.map((x) => x.incoming)).toEqual(["rival"]);
    expect(autoMatchTransfers(d)).toBe(0);
    const reverse = household(debit, credit, { ...debit, id: "another" });
    expect(transferMatches(reverse, "in").items).toHaveLength(2);
    expect(autoMatchTransfers(reverse)).toBe(0);
  });

  it("undoes a batch match with its existing bank partner and redoes the exact transfer", () => {
    const earlier = { ...credit, amount: 49500 };
    const d = household(debit, earlier);
    applyActions(d, { kind: "editRows", label: "Amount", rows: [credit] });
    const linked = structuredClone(d.transactions);
    expect(linked[0].transferOrigin?.automatic).toBe(true);
    expect(linked[1].transferId).toBe(linked[0].transferId);
    const loaded = JSON.parse(JSON.stringify(d)) as Data;
    const id = loaded.edits![0].id;
    applyActions(loaded, { kind: "undoRows", id });
    expect(loaded.transactions).toEqual([debit, earlier]);
    applyActions(loaded, { kind: "redoRows", id });
    expect(loaded.transactions).toEqual(linked);
    loaded.transactions[0].note = "Bank correction";
    expect(() => applyActions(loaded, { kind: "undoRows", id })).toThrow(
      /changed/,
    );
  });

  it("removes newly pasted legs on undo, including pairs split across batches", () => {
    for (const groups of [[[debit, credit]], [[debit], [credit]]]) {
      const d = household();
      applyActions(
        d,
        groups.map((rows) => ({ kind: "editRows", label: "Paste", rows })),
      );
      const linked = structuredClone(d.transactions);
      expect(linked[0].transferOrigin?.automatic).toBe(true);
      const ids = d.edits!.map((edit) => edit.id);
      for (const id of [...ids].reverse())
        applyActions(d, { kind: "undoRows", id });
      expect(d.transactions).toEqual([]);
      for (const id of ids) applyActions(d, { kind: "redoRows", id });
      expect(d.transactions).toEqual(linked);
    }
  });

  it("replays an unmatched paste without capturing a later payment", () => {
    const d = household();
    applyActions(d, { kind: "editRows", label: "Paste", rows: [credit] });
    const id = d.edits![0].id;
    applyActions(d, { kind: "undoRows", id });
    d.transactions.push(structuredClone(debit));
    applyActions(d, { kind: "redoRows", id });
    expect(d.transactions[0]).toEqual(debit);
    applyActions(d, { kind: "undoRows", id });
    expect(d.transactions).toEqual([debit]);
  });

  it("keeps a later, independent correction protected from batch undo", () => {
    const d = household(debit);
    applyActions(d, [
      { kind: "editRows", label: "Paste", rows: [credit] },
      { kind: "transaction", value: { ...credit, note: "Later edit" } },
    ]);
    expect(d.transactions[0].transferOrigin?.automatic).toBe(true);
    expect(() =>
      applyActions(d, { kind: "undoRows", id: d.edits![0].id }),
    ).toThrow(/changed/);
    expect(d.transactions[1].note).toBe("Later edit");
  });

  it("links a reinvested dividend only on request and restores both entries after backup", () => {
    const purchase = {
      ...debit,
      amount: -64,
      payee: "Reinvestment",
      date: day,
    };
    const dividend = {
      ...credit,
      accountId: purchase.accountId,
      amount: 64,
      payee: "Dividend",
    };
    const d = household(purchase, dividend);
    d.accounts = [d.accounts[0]];
    const before = calculate(d, day);
    expect(before.report).toMatchObject({ income: 64, expenses: 64 });
    expect(transferMatches(d)).toMatchObject({ needsScan: false, items: [] });
    expect(autoMatchTransfers(d)).toBe(0);
    expect(transferCandidates(d, "in")).toEqual(["out"]);
    expect(transferCandidates(d, "out")).toEqual(["in"]);

    applyActions(d, { kind: "linkTransfer", left: "in", right: "out" });
    const copy = planRestore(initial(day), backupEnvelope(d), "replace").next;
    const linked = calculate(copy, day);
    expect(linked.report).toMatchObject({ income: 0, expenses: 0 });
    expect(linked.balances).toEqual(before.balances);
    expect(transferMatches(copy).items).toEqual([
      { outgoing: "out", incoming: "in", kind: "manual", canUnlink: true },
    ]);
    applyActions(copy, { kind: "unlinkTransfer", left: "out", right: "in" });
    expect(copy.transactions).toEqual([
      { ...purchase, dismissed: ["in"] },
      { ...dividend, importId: undefined },
    ]);
  });

  it("rejects automatic links within a single account on restore", () => {
    const d = household(debit, credit);
    expect(autoMatchTransfers(d)).toBe(1);
    d.transactions[1].accountId = debit.accountId;
    expect(transferMatches(d).items[0].canUnlink).toBe(false);
    expect(() =>
      planRestore(initial(day), backupEnvelope(d), "replace"),
    ).toThrow(/matching sides/);
  });

  it("keeps manual FX and late links available while excluding them from automatic suggestions", () => {
    const d = household(
      debit,
      { ...credit, date: "2026-03-11" },
      { ...credit, id: "fx", amount: 48214, accountId: "eur" },
    );
    expect(transferMatches(d).items).toEqual([]);
    expect(transferCandidates(d, "out")).toEqual(["fx", "in"]);
    applyActions(d, { kind: "linkTransfer", left: "out", right: "fx" });
    expect(transferMatches(d, "fx").items[0]).toMatchObject({
      kind: "manual",
      canUnlink: true,
    });
  });

  it("protects pending, split, archived, refunded and funded entries and rejects self-links", () => {
    const d = household(debit, { ...credit, pending: true });
    expect(transferMatches(d).items).toEqual([]);
    applyActions(d, { kind: "resolvePending", id: "in" });
    expect(transferMatches(d).items[0].kind).toBe("automatic");
    for (const change of [
      { paymentId: "legs" },
      { refundOf: "refund" },
      { splits: [{ amount: -50000, categoryId: "groceries" }] },
      { accountId: credit.accountId, amount: -49999 },
    ]) {
      const blocked = household({ ...debit, ...change }, credit);
      expect(autoMatchTransfers(blocked)).toBe(0);
      expect(() =>
        applyActions(blocked, {
          kind: "linkTransfer",
          left: "in",
          right: "out",
        }),
      ).toThrow();
    }
    const archived = household(debit, credit);
    archived.accounts[0].archived = true;
    expect(autoMatchTransfers(archived)).toBe(0);
    expect(() =>
      applyActions(archived, { kind: "linkTransfer", left: "in", right: "in" }),
    ).toThrow();
    const refund = household(debit, credit, {
      ...credit,
      id: "refund",
      type: "expense",
      amount: 10,
      refundOf: "out",
    });
    expect(transferCandidates(refund, "in")).toEqual([]);
  });

  it("allows explicit pairing of marked transfers and restores their type from a backup", () => {
    const marked: Transaction = {
      ...debit,
      type: "transfer",
      categoryId: undefined,
    };
    const d = household(marked, credit);
    expect(autoMatchTransfers(d)).toBe(0);
    expect(transferCandidates(d, "in")).toEqual(["out"]);
    applyActions(d, { kind: "linkTransfer", left: "in", right: "out" });
    const archived = backupEnvelope(d);
    const restored = planRestore(initial(day), archived, "replace").next;
    expect(
      restored.transactions.find((t) => t.id === "out")?.transferOrigin?.type,
    ).toBe("transfer");
    applyActions(restored, {
      kind: "unlinkTransfer",
      left: "out",
      right: "in",
    });
    expect(restored.transactions.find((t) => t.id === "out")).toMatchObject({
      type: "transfer",
      amount: -50000,
    });
    expect(restored.transactions.every((t) => !t.transferId)).toBe(true);
    expect(restored.transactions.find((t) => t.id === "in")?.type).toBe(
      "income",
    );
  });

  it("keeps a synthetic reconciliation adjustment out of manual matching", () => {
    const d = household(credit);
    applyActions(d, {
      kind: "reconcile",
      accountId: "checking",
      balance: 20000,
      date: day,
    });
    const adjustment = d.transactions.find((t) => t.id !== "in")!;
    expect(adjustment.amount).toBe(-credit.amount);
    expect(transferCandidates(d, "in")).toEqual([]);
    expect(() =>
      applyActions(d, {
        kind: "linkTransfer",
        left: adjustment.id,
        right: "in",
      }),
    ).toThrow();
  });

  it("paginates suggestions and can independently surface direct transfers", () => {
    const d = household(
      debit,
      ...Array.from({ length: 102 }, (_, i) => ({ ...credit, id: "in" + i })),
    );
    applyActions(d, {
      kind: "transfer",
      date: day,
      amount: 2500,
      from: "checking",
      to: "other",
    });
    expect(transferMatches(d)).toMatchObject({ more: true, needsScan: false });
    expect(transferMatches(d, "", 100, "suggestion").items).toHaveLength(2);
    const explicit = transferMatches(d, "", 0, "manual").items[0];
    expect(explicit.canUnlink).toBe(true);
    const before = calculate(d, day);
    applyActions(d, {
      kind: "unlinkTransfer",
      left: explicit.outgoing,
      right: explicit.incoming,
    });
    expect(
      d.transactions.slice(-2).map((t) => [t.id, t.type, t.transferId]),
    ).toEqual([
      [explicit.outgoing, "transfer", undefined],
      [explicit.incoming, "transfer", undefined],
    ]);
    expect(calculate(d, day).balances).toEqual(before.balances);
    expect(() => applyActions(d, { kind: "matchTransfers" }, false)).toThrow(
      /import/,
    );
  });

  it("changes a native FX match without replacing any ledger entries", () => {
    const d = household(credit);
    applyActions(d, {
      kind: "transfer",
      from: "checking",
      to: "eur",
      date: day,
      amount: 50000,
      toAmount: 45678,
    });
    const [, payment, old] = d.transactions;
    const before = calculate(d, day);
    const [preview] = unlinkPair(d, payment, old);
    expect(preview.transferId).toBeUndefined();
    expect(payment.transferId).toBe(old.transferId);
    expect(originalTransferEntry(d, old)?.type).toBe("transfer");
    const next = applyDemo(d, [
      { kind: "unlinkTransfer", left: payment.id, right: old.id },
      { kind: "linkTransfer", left: payment.id, right: credit.id },
    ]);
    expect(next.transactions).toHaveLength(3);
    const [matched, outgoing, former] = next.transactions;
    expect(matched.transferId).toBeTruthy();
    expect(outgoing.transferId).toBe(matched.transferId);
    expect(outgoing.transferOrigin?.type).toBe("transfer");
    expect(former).toMatchObject({
      id: old.id,
      type: "transfer",
      amount: 45678,
    });
    expect(former.transferId).toBeUndefined();
    expect(calculate(next, day).balances).toEqual(before.balances);
  });

  it("adds a single transfer against an existing entry in one save", () => {
    const d = household(credit);
    const add = {
      kind: "transaction",
      value: {
        id: "new",
        type: "transfer",
        accountId: "checking",
        date: day,
        amount: -50000,
        payee: "Card payment",
      },
    } as const;
    const link = {
      kind: "linkTransfer",
      left: "new",
      right: credit.id,
    } as const;
    expect(() => applyDemo(d, [add, { ...link, right: "missing" }])).toThrow();
    expect(d.transactions).toEqual([credit]);
    const next = applyDemo(d, [add, link]);
    expect(next.transactions).toHaveLength(2);
    expect(transferMatches(next).items).toEqual([
      { outgoing: "new", incoming: credit.id, kind: "manual", canUnlink: true },
    ]);
    applyActions(next, {
      kind: "unlinkTransfer",
      left: "new",
      right: credit.id,
    });
    expect(next.transactions[0]).toMatchObject(credit);
    expect(next.transactions[1]).toMatchObject(add.value);
  });

  it("blocks unlinking protected entries and malformed pairs", () => {
    const d = household();
    applyActions(d, {
      kind: "transfer",
      from: "checking",
      to: "card",
      date: day,
      amount: 50000,
    });
    const [a, b] = d.transactions;
    const mutations: Partial<Transaction>[] = [
      { transferOrigin: { type: "expense", automatic: false } },
      { payee: "Balance adjustment" },
      { source: "csv" },
      { pending: true },
      { providerId: "provider" },
      { paymentId: "funded" },
      { refundOf: "purchase" },
      { occurrence: "bill:" + day },
      { splits: [{ amount: -50000, categoryId: "groceries" }] },
      { amount: -100 },
      { accountId: b.accountId },
      { type: "expense" },
    ];
    const extra = household(a, b, { ...b, id: "third" });
    const archived = household(a, b);
    archived.accounts[0].archived = true;
    for (const data of [
      extra,
      archived,
      ...mutations.map((m) => household({ ...a, ...m }, b)),
    ]) {
      expect(originalTransferEntry(data, b)).toBeUndefined();
      expect(transferMatches(data).items[0].canUnlink).toBe(false);
      expect(() =>
        applyActions(data, { kind: "unlinkTransfer", left: a.id, right: b.id }),
      ).toThrow();
    }
  });

  it("uses complete legacy match history and rejects partial or invalid snapshots", () => {
    const d = household(debit, credit);
    const link = {
      kind: "linkTransfer",
      left: debit.id,
      right: credit.id,
    } as const;
    applyActions(d, link);
    const [a, b] = d.transactions;
    a.transferOrigin!.type = "income";
    expect(() => unlinkPair(d, a, b)).toThrow();
    delete a.transferOrigin;
    expect(() => unlinkPair(d, a, b)).toThrow();
    delete b.transferOrigin;
    expect(unlinkPair(d, a, b)).toEqual([
      { ...debit, dismissed: [credit.id] },
      credit,
    ]);
    d.edits![0].before.pop();
    expect(() => unlinkPair(d, a, b)).toThrow();
  });
});

describe("Split and link", () => {
  const first = { ...credit, id: "a", amount: 12000, accountId: "checking" };
  const second = { ...credit, id: "b", amount: 30000 };
  const action = {
    kind: "splitTransfer" as const,
    id: "out",
    amount: -40000,
    parts: [
      { id: "a", amount: 12000 },
      { id: "b", amount: 28000 },
    ],
  };
  it("counts only uncovered amounts and restores the original records after a backup", () => {
    const d = household(debit, first, second);
    const before = calculate(d, day);
    applyActions(d, action);
    const after = calculate(d, day);
    expect(after.report).toMatchObject({ expenses: 10000, income: 2000 });
    expect(after.balances).toEqual(before.balances);
    expect(after.report.transactions.find((t) => t.id === "out")).toMatchObject(
      { amount: -10000, categoryId: "groceries" },
    );
    expect(transferMatches(d).items).toEqual([]);
    expect(() => applyActions(d, { kind: "trashRows", ids: ["a"] })).toThrow(
      /Unlink/,
    );
    expect(() =>
      applyActions(d, { kind: "unlinkTransfer", left: "out", right: "a" }),
    ).toThrow();
    const copy = planRestore(initial(day), backupEnvelope(d), "replace").next;
    expect(calculate(copy, day).report).toMatchObject({
      expenses: 10000,
      income: 2000,
    });
    applyActions(copy, {
      kind: "unlinkGroup",
      transferId: copy.transactions[0].transferId!,
    });
    expect(copy.transactions).toEqual([
      { ...debit, dismissed: ["a", "b"] },
      { ...first, importId: undefined },
      { ...second, importId: undefined },
    ]);
  });
  it("links a single grant to several expenses, with undo and redo", () => {
    const d = household(
      { ...debit, amount: -38000 },
      { ...debit, providerId: "b", id: "b", amount: -12000 },
      credit,
    );
    applyActions(d, {
      kind: "splitTransfer",
      id: "in",
      amount: 50000,
      parts: [
        { id: "out", amount: -38000 },
        { id: "b", amount: -12000 },
      ],
    });
    const id = d.edits![0].id;
    expect(calculate(d, day).report).toMatchObject({ income: 0, expenses: 0 });
    applyActions(d, { kind: "undoRows", id });
    expect(calculate(d, day).report).toMatchObject({
      income: 50000,
      expenses: 50000,
    });
    applyActions(d, { kind: "redoRows", id });
    expect(calculate(d, day).report).toMatchObject({ income: 0, expenses: 0 });
  });
  it("rejects duplicates, unbalanced, oversized, reversed, pending and cross-currency amounts", () => {
    for (const parts of [
      [{ id: "a", amount: 12000 }],
      [
        { id: "a", amount: 13000 },
        { id: "b", amount: 27000 },
      ],
      [
        { id: "b", amount: 20000 },
        { id: "b", amount: 20000 },
      ],
      [
        { id: "a", amount: -12000 },
        { id: "b", amount: 52000 },
      ],
    ]) {
      const d = household(debit, first, second);
      expect(() => applyActions(d, { ...action, parts })).toThrow();
      expect(d.transactions).toEqual([debit, first, second]);
    }
    for (const change of [
      { pending: true },
      { accountId: "eur" },
      { transferId: "other" },
      { amount: -12000, type: "expense" as const },
    ]) {
      expect(() =>
        applyActions(household(debit, { ...first, ...change }, second), action),
      ).toThrow();
    }
  });
});
