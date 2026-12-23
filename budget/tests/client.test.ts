import { it, expect } from "vitest";
import type { Data, Transaction } from "../src/model";
import {
  range,
  registerRows,
  selectedParts,
  amount,
  toCSV,
} from "../src/client/format";

it("shows dates in local calendar terms, with exclusive end dates", () => {
  expect(range({ start: "2024-02-01", end: "2024-03-01" })).toBe(
    "February 2024",
  );
  expect(range({ start: "2024-12-28", end: "2025-01-07" })).toBe(
    "Dec 28, 2024 – Jan 6, 2025",
  );
  expect(range({ start: "2024-03-10", end: "2024-03-11" })).toBe(
    "Mar 10, 2024",
  );
});
it("represents zero overrides and rejects zero-value purchases", () => {
  expect(amount("0.00", true)).toBe(0);
  expect(amount("1,001.21")).toBe(100121);
  expect(() => amount("0")).toThrow();
  expect(() => amount("-4.20")).toThrow();
  expect(() => amount("1.456")).toThrow();
});
it("links a period's spending to posted splits, keeping currency and exclusions intact", () => {
  const t: Transaction = {
    id: "a",
    accountId: "1",
    date: "2024-02-01",
    payee: "Paper",
    type: "expense",
    amount: -400,
    splits: [
      { categoryId: "home", amount: -150 },
      { categoryId: "office", amount: -250 },
    ],
  };
  const data: Data = {
    revision: 0,
    settings: {
      name: "Example",
      currency: "USD",
      timeZone: "UTC",
      schedule: { anchor: t.date, unit: "month", interval: 1 },
    },
    rules: [],
    observations: [],
    bills: [],
    targets: [],
    overrides: [],
    categories: [],
    accounts: [
      {
        id: "1",
        currency: "USD",
        balance: 0,
        date: t.date,
        kind: "cash",
        name: "Checking",
      },
      {
        id: "2",
        currency: "EUR",
        balance: 0,
        date: t.date,
        kind: "cash",
        name: "Savings",
      },
    ],
    transactions: [
      t,
      { ...t, id: "b", accountId: "2" },
      { ...t, id: "c", pending: true },
      { ...t, id: "d", date: "2024-01-31" },
      { ...t, id: "e", splits: undefined },
    ],
  };
  const query = {
    category: "home",
    start: t.date,
    end: "2024-02-29",
    currency: "USD",
    status: "posted",
  };
  expect(registerRows(data, query)).toEqual([t]);
  expect(selectedParts(t, query)).toEqual([
    { categoryId: "home", amount: -150 },
  ]);
  expect(selectedParts(t, { categoryIds: ["office", "food"] })).toEqual([
    { categoryId: "office", amount: -250 },
  ]);
  expect(selectedParts(t, { categoryIds: [""] })).toEqual([]);
  expect(
    registerRows(data, { ...query, category: "uncategorized" }).map(
      (x) => x.id,
    ),
  ).toEqual(["e"]);
  expect(registerRows(data, { ...query, sourceIds: [] })).toHaveLength(0);
  expect(registerRows(data, { ...query, search: "pap" })).toEqual([t]);
});
it("quotes spreadsheet fields and neutralizes formulas in payees", () => {
  expect(
    toCSV([
      ['Tea, "coffee"', -1.5],
      ["=4+1", 1],
    ]),
  ).toBe('"Tea, ""coffee""","-1.5"\r\n"\'=4+1","1"');
});

import {
  targetActions,
  transactionAction,
  schedulePreview,
  type Draft,
} from "../src/client/edits";
it("previews three contiguous intervals through the leap year boundary", () => {
  expect(
    schedulePreview({ unit: "month", interval: 1, anchor: "2024-01-31" }),
  ).toEqual([
    { start: "2024-01-31", end: "2024-02-29" },
    { start: "2024-02-29", end: "2024-03-31" },
    { start: "2024-03-31", end: "2024-04-30" },
  ]);
  expect(schedulePreview({ unit: "day", interval: 0, anchor: "" })).toEqual([]);
});
it("a temporary change leaves the existing rule alone", () => {
  expect(
    targetActions({
      id: "unused",
      category: { id: "food", name: "Groceries" },
      name: "Groceries",
      value: "0",
      temporary: true,
      rollover: false,
      period: { start: "2026-02-03", end: "2026-02-13" },
    }),
  ).toEqual([
    {
      kind: "override",
      value: { categoryId: "food", period: "2026-02-03", amount: 0 },
    },
  ]);
});
it("converts unsigned input into signed expense splits and refunds", () => {
  const draft: Draft = {
    id: "x",
    accountId: "checking",
    date: "2026-02-03",
    type: "expense",
    to: "",
    payee: "Grocery",
    note: "",
    value: "12",
    pending: false,
    categoryId: "",
    parts: [
      { categoryId: "food", value: "9" },
      { categoryId: "home", value: "3" },
    ],
  };
  expect(transactionAction(draft)).toMatchObject({
    kind: "transaction",
    value: { amount: -1200, splits: [{ amount: -900 }, { amount: -300 }] },
  });
  expect(transactionAction({ ...draft, type: "refund" })).toMatchObject({
    kind: "transaction",
    value: {
      type: "expense",
      amount: 1200,
      splits: [{ amount: 900 }, { amount: 300 }],
    },
  });
  expect(() => transactionAction({ ...draft, value: "11.99" })).toThrow();
  expect(
    transactionAction({ ...draft, type: "transfer", to: "savings" }),
  ).toEqual({
    kind: "transfer",
    date: draft.date,
    from: "checking",
    to: "savings",
    amount: 1200,
  });
});

import { moneyFlow } from "../src/client/flow";
it("reconciles Sankey income, refunds and shortfalls to the gross outflow", () => {
  const result = moneyFlow({
    start: "2025-01-01",
    end: "2025-01-31",
    income: 5000,
    expenses: 5200,
    net: -200,
    savingsRate: -4,
    categories: [
      { id: "a", name: "A", amount: 5500 },
      { id: "b", name: "B", amount: -300 },
    ],
    payees: [],
    transactions: [],
  });
  expect(result.incoming.map((r) => r.amount)).toEqual([5000, 300, 200]);
  expect(result.total).toBe(5500);
  expect(result.outgoing.map((r) => r.amount)).toEqual([5500]);
});

import { locationState } from "../src/client/identity";
it("opens invitations directly and only allows known app routes", () => {
  expect(locationState("#invite=example")).toMatchObject({
    invite: "example",
    demo: false,
  });
  expect(locationState("#demo/accounts")).toMatchObject({
    invite: "",
    page: "accounts",
    demo: true,
  });
  expect(locationState("#demo.evil/transactions")).toMatchObject({
    page: "budget",
    demo: false,
  });
  expect(locationState("#https://example.org")).toMatchObject({
    page: "budget",
    signIn: false,
  });
});
