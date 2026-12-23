import { describe, expect, it, vi, afterEach } from "vitest";
import { applyDemo } from "../src/api";
import { calculate } from "../src/engine";
import { envelopeSummary } from "../src/envelopes";
import { initial } from "../src/initial";
import { quickCategory } from "../src/client/ledger-amount";
import { splitBalance } from "../src/client/edits";
import { planQuery, spendingPlan } from "../src/named";
import { registerRows, selectedParts } from "../src/client/format";
import type { Transaction } from "../src/model";

const date = "2026-12-10";
const purchase: Transaction = {
  id: "buy",
  date,
  accountId: "bank",
  amount: -2500,
  type: "expense",
  payee: "City Bikes",
  categoryId: "bike",
};
function sample() {
  const data = initial(date);
  data.categories = ["bike", "bus", "trip", "dinner"].map((id) => ({
    id,
    name: id,
  }));
  data.accounts = [
    {
      id: "bank",
      kind: "cash",
      balance: 150000,
      date: "2026-11-30",
      name: "Bank",
      currency: "USD",
    },
  ];
  data.transactions = [{ ...purchase }];
  return data;
}

afterEach(() => vi.useRealTimers());

describe("quick corrections", () => {
  it("keeps split, linked, reviewed and transfer records in the full editor", () => {
    const data = sample();
    expect(quickCategory(data, purchase)).toBe(true);
    const complex: Partial<Transaction>[] = [
      { amount: 300 },
      { review: true },
      { type: "transfer" },
      { transferId: "other" },
      { paymentId: "payment" },
      { refundOf: "original" },
      { occurrence: "fixed" },
      {
        splits: [
          { categoryId: "bike", amount: -1000 },
          { categoryId: "bus", amount: -1500 },
        ],
      },
    ];
    for (const entry of complex)
      expect(quickCategory(data, { ...purchase, ...entry })).toBe(false);
    const linked = sample();
    linked.transactions.push({
      ...purchase,
      id: "refund",
      amount: 500,
      refundOf: "buy",
    });
    expect(quickCategory(linked, purchase)).toBe(false);
  });

  it("recalculates shared limits, rollover, envelope funds, outside spending and category totals on Undo", () => {
    vi.useFakeTimers({ now: new Date(date + "T12:00:00Z") });
    const from = "2026-12-01";
    const data = applyDemo(sample(), [
      {
        kind: "budget",
        value: {
          id: "commute",
          name: "Getting around",
          amount: 10000,
          from,
          rollover: true,
          categories: ["bike", "bus"],
        },
      },
      {
        kind: "funding",
        value: { id: "household", accounts: ["bank"], days: 30 },
      },
      {
        kind: "envelope",
        value: {
          id: "vacation",
          name: "Travel",
          categories: ["trip"],
          from,
          target: 100000,
        },
        opening: 15000,
      },
    ]);
    const check = (d: typeof data) => {
      const current = calculate(d, date);
      return [
        current.planned?.remaining,
        calculate(d, "2027-01-01").planned?.carry,
        envelopeSummary(d, date).held,
        current.outsideSpent,
        current.report.categories.find((c) => c.amount === 2500)?.id,
      ];
    };
    expect(check(data)).toEqual([7500, 7500, 15000, 0, "bike"]);
    for (const [categoryId, totals] of [
      ["bus", [7500, 7500, 15000, 0]],
      ["trip", [10000, 10000, 12500, 0]],
      ["dinner", [10000, 10000, 15000, 2500]],
    ] as const) {
      const changed = applyDemo(data, {
        kind: "categorize",
        ids: [purchase.id],
        categoryId,
      });
      expect(check(changed)).toEqual([...totals, categoryId]);
      const undone = applyDemo(changed, {
        kind: "undoRows",
        id: changed.edits!.at(-1)!.id,
      });
      expect(check(undone)).toEqual(check(data));
    }
  });

  it("displays just the contributing part and keeps the source receipt intact", () => {
    const data = sample();
    data.targets = [
      { categoryId: "bike", amount: 5000, from: "2026-12-01", rollover: false },
    ];
    data.transactions = [
      {
        ...purchase,
        categoryId: undefined,
        splits: [
          { categoryId: "bike", amount: -1000 },
          { categoryId: "dinner", amount: -1500 },
        ],
      },
    ];
    const result = calculate(data, date);
    const query = planQuery(data, result, spendingPlan(data, result).budgets);
    const [entry] = registerRows(data, query);
    expect(selectedParts(entry, query)).toEqual([
      { categoryId: "bike", amount: -1000 },
    ]);
    expect(entry.amount).toBe(-2500);
    expect(registerRows(data, { ...query, category: "dinner" })).toEqual([]);
  });
});

describe("assigning the remainder", () => {
  it.each([
    ["USD", "25", "10", "15", 1500],
    ["JPY", "25", "10", "15", 15],
    ["KWD", "1.234", "0.111", "1.123", 1123],
  ] as const)(
    "uses %s precision",
    (currency, value, first, last, remaining) => {
      const parts = [
        { value: first, categoryId: "bike" },
        { value: "", categoryId: "bus" },
      ];
      const balance = () => splitBalance({ value, parts }, currency);
      expect(balance()).toEqual({ empty: 1, remaining, valid: false });
      parts[1].value = last;
      expect(balance()).toEqual({ empty: -1, remaining: 0, valid: true });
      parts[1].categoryId = "";
      expect(balance().valid).toBe(false);
      parts[1].value = "-1";
      expect(balance().remaining).toBeNull();
    },
  );
});
