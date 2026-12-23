import { describe, it, expect } from "vitest";
import { initial } from "../src/initial";
import { applyActions } from "../src/actions";
import { calculate } from "../src/engine";
import { parseCurrency, inputFor } from "../src/currency";
import {
  valuation,
  portfolio,
  repayment,
  valueChange,
  paymentSchedule,
  type Asset,
} from "../src/wealth";
import { parseRates } from "../src/server/rates";
import { clearFinances } from "../src/reset";
import { pivot } from "../src/client/Insights";
import { reportCSV } from "../src/client/reports-data";
const date = "2026-02-01";
function setup() {
  const d = initial(date);
  d.accounts = [
    {
      id: "cash",
      name: "Checking",
      currency: "USD",
      date,
      kind: "cash",
      balance: 110000,
    },
    {
      id: "eu",
      name: "Broker",
      currency: "EUR",
      date,
      kind: "asset",
      balance: 0,
    },
  ];
  d.categories = [
    { id: "food", name: "Food" },
    { id: "other", name: "Other" },
  ];
  return d;
}
describe("Precision and valuations", () => {
  it("preserves scales through entry and exports", () => {
    for (const [code, v, n] of [
      ["JPY", "987", 987],
      ["USD", "98.10", 9810],
      ["BHD", "-9.007", -9007],
    ] as const) {
      expect(parseCurrency(v, code)).toBe(n);
      expect(inputFor(n, code)).toBe(v);
    }
    expect(parseCurrency(".30", "USD")).toBe(30);
    expect(() => parseCurrency("1.1", "JPY")).toThrow();
    expect(() => parseCurrency("4.125", "USD")).toThrow();
    const d = setup();
    applyActions(d, {
      kind: "account",
      value: {
        id: "yen",
        name: "JPY",
        date,
        balance: 500,
        currency: "JPY",
        precision: 0,
        kind: "cash",
      },
    });
    d.transactions.push({
      id: "s",
      date,
      amount: -120,
      accountId: "yen",
      type: "expense",
      payee: "Tea",
    });
    expect(
      reportCSV("Spending", d, calculate(d, date, { currency: "JPY" }))
        .flat()
        .some((v) => Math.abs(Number(v)) === 120),
    ).toBe(true);
  });
  it("keeps original cross-currency amounts, prices and FX independent", () => {
    const d = setup(),
      a: Asset = {
        id: "fund",
        name: "Fund",
        date,
        kind: "holding",
        cost: 100000,
        units: "10",
        currency: "EUR",
        accountId: "eu",
        alert: 10500,
      };
    applyActions(d, [
      {
        kind: "transfer",
        from: "cash",
        to: "eu",
        date,
        amount: 110000,
        toAmount: 100000,
      },
      { kind: "asset", value: a },
      {
        kind: "price",
        value: {
          id: "q",
          amount: 10000,
          assetId: "fund",
          date,
          source: "file",
        },
      },
    ]);
    const asOf = (day: string) =>
      portfolio(
        d,
        day,
        "USD",
        d.accounts.map(
          (ac) => calculate(d, day, { currency: ac.currency }).balances[0],
        ),
      ).total;
    expect(asOf(date)).toBe(null);
    applyActions(d, [
      {
        kind: "rate",
        value: {
          id: "1",
          date,
          from: "EUR",
          to: "USD",
          value: "1.1",
          source: "ecb",
        },
      },
      {
        kind: "rate",
        value: {
          id: "2",
          date: "2026-02-02",
          from: "EUR",
          to: "USD",
          value: "1.2",
          source: "ecb",
        },
      },
    ]);
    expect(asOf(date)).toBe(110000);
    expect(asOf("2026-02-02")).toBe(120000);
    expect(valuation(d, a, "2026-02-02").alert).toBe(false);
    expect(valuation(d, a, "2026-03-01").stale).toBe(true);
    applyActions(d, [
      {
        kind: "price",
        value: {
          id: "q2",
          amount: 9800,
          assetId: "fund",
          date: "2026-02-03",
          source: "manual",
        },
      },
      {
        kind: "price",
        value: {
          id: "q3",
          amount: 11000,
          assetId: "fund",
          date: "2026-02-04",
          source: "file",
        },
      },
    ]);
    expect(valueChange(d, a, date, "2026-02-04", "USD")).toMatchObject({
      fx: 10000,
      market: -2400,
      capital: 0,
      change: 7600,
    });
    expect(asOf("2026-02-04")).toBe(117600);
    expect(asOf(date)).toBe(110000);
    expect(calculate(d, date).report).toMatchObject({ income: 0, expenses: 0 });
    expect(
      parseRates(
        "<Cube time='2026-02-01'><Cube currency='USD' rate='1.2'/></Cube>",
        d,
      )[0],
    ).toMatchObject({ from: "EUR", to: "USD", date });
  });
  it("counts only interest as spending, and the full payment in cash", () => {
    const d = setup();
    d.transactions.push({
      accountId: "cash",
      type: "expense",
      id: "payment",
      amount: -60000,
      categoryId: "other",
      date,
      payee: "Car",
    });
    const loan: Asset = {
      id: "debt",
      kind: "loan",
      name: "Car loan",
      date,
      currency: "USD",
      cost: 100000,
      activity: [
        {
          id: "activity",
          kind: "repayment",
          amount: 60000,
          date,
          interest: 10000,
          transactionId: "payment",
        },
      ],
    };
    applyActions(d, { kind: "asset", value: loan });
    expect(valuation(d, loan, date).value).toBe(-50000);
    expect(calculate(d, date)).toMatchObject({
      cash: 50000,
      netWorth: 0,
      report: { expenses: 10000 },
    });
    expect(repayment(60000, 0, 12)).toBe(5000);
    expect(
      paymentSchedule({ ...loan, months: 12, annualRate: 4 }).reduce(
        (s, r) => s + r.principal,
        0,
      ),
    ).toBe(loan.cost);
  });
  it("matches pivots, net refunds, balances and activity exclusions", () => {
    const d = setup(),
      t = {
        accountId: "cash",
        date,
        type: "expense" as const,
        payee: "Market",
        categoryId: "food",
      };
    d.transactions = [
      {
        ...t,
        id: "a",
        categoryId: undefined,
        amount: -12000,
        splits: [
          { amount: -10000, categoryId: "food" },
          { amount: -2000, categoryId: "other" },
        ],
      },
      { ...t, id: "b", amount: 600 },
      { ...t, id: "c", amount: 400 },
      { ...t, id: "d", amount: -2500, pending: true },
      { ...t, id: "e", amount: -20000, type: "transfer" },
      { ...t, id: "f", amount: -200, excluded: true },
    ];
    const r = calculate(d, date);
    expect(r.report.expenses).toBe(11000);
    expect(r.cash).toBe(78800);
    const p = pivot(d, r, "category", "month");
    expect(p.grid.get("Food")!.get("2026-02")!.amount).toBe(9000);
    expect(p.grid.get("Other")!.get("2026-02")!.amount).toBe(2000);
    clearFinances(d);
    expect(d.categories).toHaveLength(2);
    expect(d.transactions).toHaveLength(0);
  });
});
import { reminders } from "../src/reminders";
it("uses stable reminders, suppresses matched or paused bills and ignores stale watch prices", () => {
  const d = setup();
  d.bills = [
    {
      id: "rent",
      due: date,
      name: "Rent",
      mode: "scheduled",
      accountId: "cash",
      amount: -30000,
      from: date,
      reminderDays: 3,
    },
  ];
  d.tags = [{ id: "receipt", name: "Receipt", reminder: date }];
  d.assets = [
    {
      id: "share",
      date,
      kind: "watch",
      name: "Fund",
      currency: "EUR",
      cost: 0,
      alert: 500,
    },
  ];
  d.prices = [
    { id: "quote", date, assetId: "share", source: "file", amount: 501 },
  ];
  expect(reminders(d, date).map((item) => item.id)).toEqual([
    "bill:rent:" + date,
    "tag:receipt:" + date,
    "price:share:quote",
  ]);
  d.transactions.push({
    id: "paid",
    accountId: "cash",
    type: "expense",
    amount: -30000,
    date,
    payee: "Rent",
    occurrence: "rent:" + date,
  });
  expect(reminders(d, date)).toHaveLength(2);
  expect(reminders(d, "2026-03-01")).toHaveLength(1);
  d.transactions = [];
  d.bills[0].paused = true;
  expect(reminders(d, date)).toHaveLength(2);
});
