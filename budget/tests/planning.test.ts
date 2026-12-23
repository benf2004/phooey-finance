import { describe, it, expect } from "vitest";
import { applyActions } from "../src/actions";
import { calculate } from "../src/engine";
import { initial, starterCategories } from "../src/initial";
import type { Data, Bill, Target, Transaction } from "../src/model";
import { pathAt, splitCarry, validateTargets } from "../src/planning";
import {
  matchScheduled,
  runScheduled,
  dueDates,
  repeatSuggestions,
  plannedAmount,
} from "../src/planned-postings";
import { goalScenario, projectSummary } from "../src/trackers";
const jan = "2027-01-01",
  feb = "2027-02-01",
  mar = "2027-03-01";
function household() {
  const data = initial(jan);
  data.accounts = [
    {
      id: "bank",
      name: "Everyday",
      date: jan,
      kind: "cash",
      balance: 100000,
      currency: "USD",
    },
    {
      id: "card",
      name: "Card",
      date: jan,
      kind: "credit",
      balance: 0,
      currency: "USD",
    },
  ];
  data.categories = [
    { id: "food", name: "Food" },
    { id: "g", name: "Groceries", parentId: "food" },
    { id: "d", name: "Dining", parentId: "food" },
    { id: "home", name: "Household" },
  ];
  return data;
}
function purchase(
  c: string,
  amount: number,
  overrides: Partial<Transaction> = {},
): Transaction {
  return {
    id: crypto.randomUUID(),
    accountId: "bank",
    amount: -amount,
    payee: "Market",
    date: "2027-01-03",
    categoryId: c,
    type: "expense",
    ...overrides,
  };
}
function target(
  categoryId: string,
  amount: number = 15000,
  args: Partial<Target> = {},
): Target {
  return { categoryId, from: jan, rollover: true, amount, ...args };
}
function split(data: Data, a = 45000, b = 15000) {
  applyActions(data, {
    kind: "plan",
    value: {
      type: "split",
      categoryId: "food",
      period: feb,
      id: "switch",
      lines: [
        { categoryId: "g", weight: a, amount: 45000 },
        { categoryId: "d", weight: b, amount: 15000 },
      ],
    },
  });
}
function result(data: Data, date: string = jan) {
  return calculate(data, date, { horizon: 1 });
}
function row(data: Data, date: string, id: string) {
  return result(data, date).rows.find((r) => r.categoryId === id)!;
}
const bill: Bill = {
  id: "sub",
  name: "Market",
  accountId: "bank",
  categoryId: "food",
  amount: -6000,
  due: jan,
  from: jan,
  mode: "scheduled",
  repeat: { unit: "month", interval: 1, anchor: jan },
  autoStart: jan,
  autoPost: true,
};

describe("hierarchy and allocation", () => {
  it("offers only eight branches and two subcategories, without mutating existing households", () => {
    expect(initial().categories).toHaveLength(0);
    const starter = starterCategories();
    expect(starter.filter((c) => !c.parentId)).toHaveLength(8);
    expect(starter.filter((c) => !!c.parentId)).toHaveLength(2);
    expect(starter.every((c) => c.icon)).toBe(true);
    expect(pathAt(starter, starter[2].id)).toBe("Food › Groceries");
  });
  it("uses each split once, offsets refunds, preserves historical ownership and recomputes corrections", () => {
    const d = household();
    d.targets = [target("food")];
    d.transactions = [
      purchase("g", 8000),
      purchase("", 4000, {
        categoryId: undefined,
        splits: [
          { categoryId: "d", amount: -2000 },
          { categoryId: "home", amount: -2000 },
        ],
      }),
      purchase("g", -1000),
    ];
    expect(result(d)).toMatchObject({ spent: 11000, remaining: 4000 });
    expect(row(d, jan, "food")).toMatchObject({ spent: 9000, remaining: 6000 });
    expect(row(d, jan, "d")).toMatchObject({
      spent: 0,
      directSpent: 2000,
      coveredBy: "food",
    });
    expect(row(d, feb, "food").carry).toBe(6000);
    const before = result(d);
    applyActions(d, {
      kind: "category",
      value: { id: "d", name: "Dining", parentId: "home" },
      effective: mar,
    });
    expect(result(d)).toEqual(before);
    expect(pathAt(d.categories, "d", jan)).toBe("Food › Dining");
    expect(pathAt(d.categories, "d", mar)).toBe("Household › Dining");
    d.transactions.push(purchase("d", 1500));
    expect(row(d, feb, "food").carry).toBe(4500);
  });
  it("rejects cycles, four levels, overlapping branches and duplicate ownership through custom groups", () => {
    const d = household();
    applyActions(d, {
      kind: "category",
      value: { id: "v", name: "Vegetables", parentId: "g" },
    });
    expect(() =>
      applyActions(d, {
        kind: "category",
        value: { id: "x", name: "Peas", parentId: "v" },
      }),
    ).toThrow(/three/);
    expect(() =>
      applyActions(d, {
        kind: "category",
        value: { id: "food", name: "Food", parentId: "g" },
        effective: jan,
      }),
    ).toThrow(/parent|three/);
    d.targets = [target("food"), target("d")];
    expect(() => validateTargets(d)).toThrow(/overlap/);
    d.targets = [target("food"), target("home", 10000, { include: ["g"] })];
    expect(() => validateTargets(d)).toThrow(/overlap/);
  });
  it("keeps direct purchases on unfunded parents and off-target accounts outside funded totals", () => {
    const d = household();
    d.targets = [target("g", 10000, { accounts: ["bank"] })];
    d.transactions = [
      purchase("g", 2500),
      purchase("g", 900, { accountId: "card" }),
      purchase("food", 300),
      purchase("d", 200, { excluded: true }),
    ];
    expect(result(d).spent).toBe(3700);
    expect(row(d, jan, "g").spent).toBe(2500);
    expect(row(d, jan, "food")).toMatchObject({ unplanned: true, spent: 300 });
    expect(row(d, jan, "$outside").spent).toBe(900);
    d.accounts[1].excluded = true;
    expect(result(d).spent).toBe(2800);
  });
  it("counts each custom group exactly once and lets editors restrict, trash and restore a plan", () => {
    const d = household();
    d.targets = [target("home", 10000, { include: ["food"] })];
    d.transactions = [
      purchase("g", 1000),
      purchase("home", 2000, { accountId: "card" }),
    ];
    expect(row(d, jan, "home").spent).toBe(3000);
    applyActions(d, {
      kind: "plan",
      value: {
        id: "filter",
        type: "accounts",
        accounts: ["bank"],
        period: jan,
      },
    });
    expect(result(d).spent).toBe(1000);
    expect(result(d).report.expenses).toBe(3000);
    applyActions(d, {
      kind: "plan",
      value: { id: "trash", type: "trash", period: feb },
    });
    expect(result(d).target).toBe(0);
    applyActions(d, { kind: "removePlanning", entity: "plans", id: "trash" });
    expect(result(d).target).toBe(10000);
    expect(d.transactions).toHaveLength(2);
  });
});

describe("dated targets and transfers", () => {
  it("keeps the original account filter when a one-time limit is split", () => {
    const d = household();
    applyActions(d, {
      kind: "budget",
      value: {
        id: "food-limit",
        name: "Food",
        from: jan,
        amount: 60000,
        once: true,
        rollover: false,
        categories: ["food"],
        accounts: ["bank"],
      },
    });
    split(d);
    d.transactions = [
      purchase("g", 900, { date: feb, accountId: "card" }),
      purchase("d", 500, { date: feb }),
    ];
    expect(result(d, feb)).toMatchObject({
      planned: { target: 60000, spent: 500 },
      outsideSpent: 900,
    });
    expect(d.plans?.[0]).toMatchObject({ categoryId: "food-limit" });
  });
  it("checks one-time account filters before merging sibling limits", () => {
    const d = household();
    d.targets = [
      target("g", 4000, { once: true, rollover: false, accounts: ["bank"] }),
      target("d", 1000, { accounts: ["card"] }),
    ];
    expect(() =>
      applyActions(d, {
        kind: "plan",
        value: {
          type: "merge",
          id: "merge",
          period: feb,
          categoryId: "food",
          amount: 5000,
          lines: [
            { categoryId: "g", weight: 0, amount: 0 },
            { categoryId: "d", weight: 0, amount: 0 },
          ],
        },
      }),
    ).toThrow(/same accounts/);
  });
  it("distributes available carry by target weights, supports edit and replay, merges only once", () => {
    const d = household();
    d.targets = [target("food", 60000)];
    d.transactions = [purchase("food", 55000)];
    const equal = structuredClone(d);
    split(equal);
    expect(row(equal, feb, "g").carry).toBe(3750);
    expect(row(equal, feb, "d").carry).toBe(1250);
    split(d, 4000, 1000);
    expect(row(d, feb, "g").carry).toBe(4000);
    expect(row(d, feb, "d").carry).toBe(1000);
    d.transactions.push(purchase("d", 1000));
    expect(row(d, feb, "g").carry).toBe(3200);
    expect(row(d, feb, "d").carry).toBe(800);
    d.transactions.push(purchase("g", -1000));
    applyActions(d, {
      kind: "plan",
      value: {
        type: "merge",
        id: "merge",
        period: mar,
        categoryId: "food",
        amount: 60000,
        lines: [
          { categoryId: "g", weight: 0, amount: 0 },
          { categoryId: "d", weight: 0, amount: 0 },
        ],
      },
    });
    expect(result(d, mar).carry).toBe(65000);
    expect(row(d, mar, "food").carry).toBe(65000);
    expect(result(d, mar).target).toBe(60000);
  });
  it("preserves deficits only on request and distributes cents deterministically", () => {
    const d = household();
    d.targets = [target("food", 1000, { deficit: true })];
    d.transactions = [purchase("food", 1101)];
    split(d, 1, 1);
    expect(row(d, feb, "g").carry).toBe(-51);
    expect(row(d, feb, "d").carry).toBe(-50);
    expect(splitCarry(2, [1, 1, 1])).toEqual([1, 1, 0]);
    expect(() => splitCarry(100, [0, 0])).toThrow(/choose/i);
  });
  it("moves discretionary funds by priority without changing income and rejects a cycle", () => {
    const d = household();
    d.targets = [
      target("home", 10000),
      target("g", 1000, { coverFrom: "home", priority: 2 }),
      target("d", 1000, { coverFrom: "home", priority: 1 }),
    ];
    d.transactions = [purchase("g", 9000), purchase("d", 9000)];
    expect(row(d, jan, "g").remaining).toBe(-6000);
    expect(row(d, jan, "d").remaining).toBe(0);
    expect(result(d).remaining).toBe(-6000);
    applyActions(d, {
      kind: "plan",
      value: {
        type: "move",
        source: "home",
        destination: "g",
        amount: 5000,
        period: jan,
        id: "move",
      },
    });
    expect(row(d, jan, "d").remaining).toBe(-3000);
    expect(result(d).report.income).toBe(0);
    d.targets[0].coverFrom = "g";
    expect(() => validateTargets(d)).toThrow(/loop/);
  });
  it("keeps bill savings on their original category when splitting the discretionary carry", () => {
    const d = household();
    d.targets = [target("food", 60000)];
    d.bills = [
      {
        ...bill,
        categoryId: "d",
        mode: "spread",
        due: "2027-03-14",
        repeat: undefined,
      },
    ];
    d.transactions = [purchase("food", 55000)];
    split(d);
    expect(row(d, feb, "g").carry).toBe(3750);
    expect(row(d, feb, "d").carry).toBe(3250);
    expect(result(d, feb).carry).toBe(7000);
  });
  it("retains a reserve across a calendar change, rounding the last cent, clearing a matched payment once", () => {
    const d = household();
    d.settings.history = [d.settings.schedule];
    d.settings.schedule = { unit: "week", interval: 2, anchor: feb };
    d.bills = [
      {
        ...bill,
        mode: "spread",
        amount: -10000,
        due: "2027-02-17",
        repeat: undefined,
      },
    ];
    expect(
      [jan, feb, "2027-02-15"].map((date) => result(d, date).target),
    ).toEqual([3333, 3333, 3334]);
    d.transactions = [
      purchase("food", 10000, {
        date: "2027-02-16",
        occurrence: "sub:2027-02-17",
      }),
    ];
    const r = calculate(d, "2027-02-16");
    expect(r.spent).toBe(10000);
    expect(r.forecast.events).toHaveLength(0);
    expect(r.remaining).toBe(0);
    expect(result(d, mar).carry).toBe(0);
  });
  it("refills to a cap and spreads a balance goal over periods", () => {
    const d = household();
    d.targets = [
      target("food", 10000, { strategy: "refill" }),
      target("home", 10000, { strategy: "balance", by: mar }),
    ];
    d.transactions = [purchase("g", 2000)];
    expect(row(d, feb, "food").target).toBe(2000);
    expect(row(d, mar, "food").target).toBe(0);
    expect([jan, feb, mar].map((date) => row(d, date, "home").target)).toEqual([
      3333, 3333, 3334,
    ]);
  });
});

describe("scheduled payments and trackers", () => {
  it("posts once, reconciles CSV then bank import and permits reversal without reposting", () => {
    const d = household();
    d.bills = [{ ...bill }];
    expect(runScheduled(d, jan)).toBe(1);
    expect(runScheduled(d, jan)).toBe(0);
    expect(result(d).forecast.events).toHaveLength(0);
    d.transactions.push(
      purchase("food", 6000, { date: jan, source: "csv", importId: "import" }),
    );
    expect(matchScheduled(d)).toBe(1);
    expect(d.transactions).toHaveLength(1);
    d.transactions.push(
      purchase("food", 6000, {
        date: jan,
        source: "simplefin",
        providerId: "posted",
      }),
    );
    expect(matchScheduled(d)).toBe(1);
    expect(d.transactions).toHaveLength(1);
    expect(d.transactions[0]).toMatchObject({
      occurrence: "sub:" + jan,
      providerId: "posted",
      importId: "import",
    });
    expect(result(d).spent).toBe(6000);
    expect(result(d).forecast.events).toHaveLength(0);
    applyActions(d, { kind: "revertOccurrence", billId: "sub", date: jan });
    expect(runScheduled(d, jan)).toBe(0);
    expect(d.transactions[0].occurrence).toBeUndefined();
    expect(result(d).forecast.events).toHaveLength(1);
  });
  it("skips, pauses, resumes and changes one payment or later amounts under stable dates", () => {
    const b = {
      ...bill,
      skipped: [jan],
      pauses: [{ start: feb, end: mar }],
      changed: [{ date: mar, amount: -2000 }],
      versions: [{ from: feb, amount: -7000 }],
    };
    expect(dueDates(b, jan, "2027-05-01")).toEqual([mar, "2027-04-01"]);
    expect(plannedAmount(b, jan)).toBe(-6000);
    expect(plannedAmount(b, mar)).toBe(-2000);
    expect(plannedAmount(b, "2027-04-01")).toBe(-7000);
    const d = household();
    d.bills = [b];
    expect(runScheduled(d, mar)).toBe(1);
    expect(d.transactions[0]).toMatchObject({ date: mar, amount: -2000 });
    expect(result(d, jan).forecast.events).toHaveLength(0);
  });
  it("suggests repeat payments without adding them and keeps trackers independent of ledger totals", () => {
    const d = household();
    d.transactions = [jan, feb, mar].map((date) =>
      purchase("g", 6000, { date, tags: ["Trip"] }),
    );
    expect(repeatSuggestions(d)[0]).toMatchObject({
      due: "2027-04-01",
      amount: -6000,
    });
    const before = result(d);
    const summary = projectSummary(d, {
      name: "Trip",
      id: "trip",
      limit: 12000,
      match: "trip",
      entries: [d.transactions[0].id],
      start: jan,
      end: "2027-01-31",
      lines: [{ categoryId: "food", limit: 8000 }],
    });
    expect(summary.entries).toHaveLength(1);
    expect(summary.left).toBe(6000);
    expect(summary.lines[0].left).toBe(2000);
    const g = {
      id: "goal",
      name: "Laptop",
      due: mar,
      target: 10000,
      balance: 1000,
      contribution: 3000,
    };
    expect(goalScenario(d, [], g, jan)).toMatchObject({
      finish: mar,
      required: 3000,
      needed: 9000,
    });
    expect(goalScenario(d, [], { ...g, contribution: 4500 }, jan).finish).toBe(
      feb,
    );
    expect(result(d)).toEqual(before);
  });
});

describe("planning currency and repayment integrity", () => {
  it("accepts zero and three decimal planning currencies without rescaling saved minor units", () => {
    for (const [currency, precision, units] of [
      ["JPY", 0, 300],
      ["KWD", 3, 300001],
    ] as const) {
      const data = initial(jan);
      applyActions(data, [
        { kind: "settings", value: { ...data.settings, currency } },
        {
          kind: "account",
          value: {
            id: "bank",
            kind: "cash",
            date: jan,
            balance: units,
            currency,
            precision,
            name: "Bank",
          },
        },
        { kind: "category", value: { id: "food", name: "Food" } },
        { kind: "target", value: target("food", units) },
        { kind: "transaction", value: purchase("food", 1) },
      ]);
      expect(result(data).remaining).toBe(units - 1);
      expect(result(data, feb).carry).toBe(units - 1);
    }
    const data = initial(jan);
    expect(() =>
      applyActions(data, {
        kind: "settings",
        value: { ...data.settings, currency: "BAD" },
      }),
    ).toThrow();
  });
  it("rejects edits that would leave a linked repayment inconsistent", () => {
    const data = household();
    const transaction = purchase("home", 1000, { id: "payment", date: jan });
    data.transactions = [transaction];
    data.assets = [
      {
        id: "loan",
        kind: "loan",
        name: "Loan",
        date: jan,
        currency: "USD",
        cost: 20000,
        activity: [
          {
            id: "repayment",
            transactionId: "payment",
            kind: "repayment",
            date: jan,
            amount: 1000,
            interest: 100,
          },
        ],
      },
    ];
    expect(() =>
      applyActions(data, {
        kind: "transaction",
        value: { ...transaction, amount: -999 },
      }),
    ).toThrow(/Match/);
  });
});

it("a one-time target covers a branch for its period only", () => {
  const data = household();
  applyActions(data, {
    kind: "override",
    value: { categoryId: "food", period: jan, amount: 10000 },
  });
  data.transactions = [purchase("g", 2000), purchase("g", 500, { date: feb })];
  expect(row(data, jan, "food")).toMatchObject({
    target: 10000,
    spent: 2000,
    remaining: 8000,
  });
  expect(row(data, feb, "food")).toMatchObject({ spent: 0, target: 0 });
  expect(row(data, feb, "g")).toMatchObject({ spent: 500, unplanned: true });
  expect(() =>
    applyActions(data, { kind: "target", value: target("d") }),
  ).toThrow(/overlap/);
});
