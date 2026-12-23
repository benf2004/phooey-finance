import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyActions } from "../src/actions";
import { registerRows, selectedParts } from "../src/client/format";
import { calculate } from "../src/engine";
import { envelopeSummary, runFunding } from "../src/envelopes";
import { initial } from "../src/initial";
import type { Data, Transaction } from "../src/model";
import {
  budgetConflicts,
  budgetOwnerIds,
  budgetOwners,
  calendarLocked,
  hasPlan,
  migrateBudgets,
  planQuery,
  spendingPlan,
  type BudgetAction,
} from "../src/named";

const dec = "2027-12-01",
  jan = "2028-01-01",
  feb = "2028-02-01",
  mar = "2028-03-01",
  today = "2028-01-18";
beforeEach(() => vi.useFakeTimers({ now: new Date(today + "T12:00:00Z") }));
afterEach(() => vi.useRealTimers());

function household() {
  const d = initial(jan);
  d.accounts = ["checking", "other", "savings"].map((id) => ({
    id,
    kind: "cash",
    balance: 100000,
    name: id,
    date: dec,
    currency: "USD",
  }));
  d.categories = [
    { id: "food", name: "Food" },
    { id: "g", name: "Groceries", parentId: "food" },
    { id: "d", name: "Dining", parentId: "food" },
    { id: "travel", name: "Vacation meals" },
    { id: "gifts", name: "Gifts" },
    { id: "rent", name: "Housing" },
  ];
  return d;
}
function purchase(
  id: string,
  amount: number,
  categoryId?: string,
  overrides: Partial<Transaction> = {},
): Transaction {
  return {
    id,
    categoryId,
    type: "expense",
    accountId: "checking",
    date: today,
    amount: -amount,
    payee: "Market",
    ...overrides,
  };
}
type NewBudget = Extract<BudgetAction, { kind: "budget" }>["value"];
const budget = (values: Partial<NewBudget> = {}): BudgetAction => ({
  kind: "budget",
  value: {
    id: "essentials",
    name: "Kitchen",
    categories: ["food"],
    amount: 45000,
    from: jan,
    rollover: false,
    ...values,
  },
});
const view = (d: Data, date = today) =>
  spendingPlan(d, calculate(d, date, { horizon: 1 }));
function vacation(d: Data) {
  applyActions(d, [
    {
      kind: "funding",
      value: { id: "household", accounts: ["checking"], days: 30 },
    },
    {
      kind: "envelope",
      value: {
        id: "trip",
        name: "Vacation",
        from: jan,
        categories: ["travel"],
        target: 100000,
      },
      opening: 20000,
    },
  ]);
}

describe("first plan and independent ownership", () => {
  it("uses the chosen current cycle after an import and protects the calendar after activation", () => {
    const d = household();
    d.transactions = [
      purchase("now", 9500, "g", { source: "csv", date: "2028-01-12" }),
      purchase("old", 3000, "g", { source: "csv", date: "2028-01-11" }),
    ];
    expect(hasPlan(d)).toBe(false);
    expect(calendarLocked(d)).toBe(false);
    applyActions(d, [
      {
        kind: "settings",
        value: {
          ...d.settings,
          schedule: { unit: "week", interval: 2, anchor: "2028-01-12" },
        },
      },
      budget({ amount: 30000, from: "2028-01-12", rollover: true }),
    ]);
    expect(calculate(d, today)).toMatchObject({
      period: { start: "2028-01-12", end: "2028-01-26" },
      planned: { target: 30000, spent: 9500, remaining: 20500, carry: 0 },
    });
    expect(d.transactions).toHaveLength(2);
    expect(calendarLocked(d)).toBe(true);
    expect(() =>
      applyActions(d, {
        kind: "settings",
        value: {
          ...d.settings,
          schedule: { unit: "month", interval: 1, anchor: jan },
        },
      }),
    ).toThrow(/preserve/);
  });
  it("counts actual weekly and custom dates, including a five-occurrence month, and keeps a temporary zero", () => {
    const d = household();
    applyActions(
      d,
      budget({
        amount: 5000,
        schedule: { anchor: jan, unit: "week", interval: 1 },
      }),
    );
    expect(view(d).budgets[0].target).toBe(25000);
    expect(view(d, feb).budgets[0].target).toBe(20000);
    applyActions(d, {
      kind: "override",
      value: { categoryId: "essentials", period: feb, amount: 0 },
    });
    expect(view(d, feb).budgets[0]).toMatchObject({
      target: 0,
      override: true,
    });
    expect(budgetOwnerIds(d, feb).get("d")).toBe("essentials");
    expect(view(d, mar).budgets[0].target).toBe(20000);
    applyActions(
      d,
      budget({
        from: mar,
        amount: 2500,
        schedule: { unit: "day", interval: 10, anchor: mar },
      }),
    );
    expect(view(d, mar).budgets[0].target).toBe(10000);
    expect(view(d).budgets[0].target).toBe(25000);
  });
  it("keeps a display name independent of the category and honors dated branch changes", () => {
    const d = household();
    d.transactions.push(purchase("x", 4800, "d"));
    const original = structuredClone(d.transactions);
    applyActions(d, budget({ categories: ["food", "rent"], rollover: true }));
    applyActions(
      d,
      budget({
        categories: ["food", "rent"],
        name: "Everyday",
        from: feb,
        rollover: true,
      }),
    );
    expect(budgetOwners(d, feb).get("d")).toBe("Everyday");
    expect(budgetOwnerIds(d, feb).get("rent")).toBe("essentials");
    expect(d.categories[0].name).toBe("Food");
    expect(d.transactions).toEqual(original);
    applyActions(d, {
      kind: "category",
      effective: feb,
      value: { id: "d", name: "Dining", parentId: "gifts" },
    });
    expect(budgetOwnerIds(d, jan).get("d")).toBe("essentials");
    expect(budgetOwnerIds(d, feb).has("d")).toBe(false);
    expect(view(d, feb).budgets[0].carry).toBe(40200);
    expect(() =>
      applyActions(
        structuredClone(d),
        budget({ id: "second", categories: ["g"] }),
      ),
    ).toThrow(/overlap/);
    vacation(d);
    expect(() =>
      applyActions(
        structuredClone(d),
        budget({ id: "second", categories: ["travel"] }),
      ),
    ).toThrow(/overlap/);
    applyActions(d, { kind: "endBudget", id: "essentials", from: mar });
    expect(view(d, mar).budgets).toHaveLength(0);
    expect(budgetOwnerIds(d, mar).has("g")).toBe(false);
  });
  it("treats an intentional one-time zero as a budget and lets it expire", () => {
    const d = household();
    applyActions(d, budget({ categories: ["gifts"], amount: 0, once: true }));
    d.transactions = [
      purchase("gift", 500, "gifts"),
      purchase("febgift", 600, "gifts", { date: feb }),
    ];
    expect(view(d).budgets[0]).toMatchObject({ target: 0, remaining: -500 });
    expect(view(d, feb).budgets).toHaveLength(0);
    expect(view(d, feb).outsideSpent).toBe(600);
  });
});

describe("Plan, spending reports and drill-downs", () => {
  it("routes each one of three portions once, preserves the complete register purchase and offsets linked refunds", () => {
    const d = household();
    applyActions(d, budget());
    vacation(d);
    const t = purchase("mixed", 10000, undefined, {
      splits: [
        { categoryId: "g", amount: -5000 },
        { categoryId: "travel", amount: -3000 },
        { categoryId: "gifts", amount: -2000 },
      ],
    });
    d.transactions = [t];
    const r = calculate(d, today);
    const plan = spendingPlan(d, r);
    expect(r).toMatchObject({
      planned: { spent: 5000 },
      envelopeSpent: 3000,
      outsideSpent: 2000,
      report: { expenses: 10000 },
    });
    expect(r.report.transactions).toHaveLength(1);
    expect(envelopeSummary(d, today).rows[0].balance).toBe(17000);
    const rows = [plan.budgets[0], plan.envelopes[0], plan.outside[0]];
    expect(rows.map((p) => p.spent)).toEqual([5000, 3000, 2000]);
    for (const row of rows) {
      const query = planQuery(d, r, row);
      expect(registerRows(d, query)).toEqual([t]);
      expect(selectedParts(t, query).map((p) => p.amount)).toEqual([
        -row.spent,
      ]);
    }
    expect(selectedParts(t, planQuery(d, r, rows))).toEqual(t.splits);
    d.transactions.push(
      purchase("refund", -1200, "travel", { refundOf: t.id, refundSplit: 1 }),
    );
    expect(view(d).envelopes[0].spent).toBe(1800);
    expect(envelopeSummary(d, today).rows[0].balance).toBe(18200);
    expect(calculate(d, today).report.expenses).toBe(8800);
  });
  it("separates household exclusions, budget-specific filters, net-zero activity and uncategorized cash", () => {
    const d = household();
    applyActions(d, [
      {
        kind: "plan",
        value: {
          id: "scope",
          type: "accounts",
          accounts: ["checking", "other"],
          period: jan,
        },
      },
      budget({ accounts: ["checking"] }),
    ]);
    d.transactions = [
      purchase("ok", 500, "g"),
      purchase("filtered", 600, "g", { accountId: "other" }),
      purchase("ignored", 700, "g", { accountId: "savings" }),
      purchase("unknown", 300),
      purchase("gift", 400, "gifts"),
      purchase("return", -400, "gifts", { refundOf: "gift" }),
      purchase("pending", 1000, "g", { pending: true }),
      purchase("skip", 1000, "g", { excluded: true }),
    ];
    const r = calculate(d, today),
      plan = spendingPlan(d, r);
    expect(r).toMatchObject({
      planned: { spent: 500 },
      outsideSpent: 900,
      report: { expenses: 2100 },
    });
    expect(plan.outside.find((o) => o.categoryId === "gifts")).toMatchObject({
      spent: 0,
      transactionIds: ["gift", "return"],
    });
    expect(plan.outside.find((o) => o.categoryId === "")).toMatchObject({
      spent: 300,
    });
    expect(
      plan.outside.find((o) => o.categoryId === "g")?.transactionIds,
    ).toEqual(["filtered"]);
    expect(plan.budgets[0].transactionIds).toEqual(["ok"]);
  });
  it("moves a corrected purchase and its undo between a budget and an envelope without changing cash", () => {
    const d = household();
    applyActions(d, budget());
    vacation(d);
    d.transactions = [purchase("meal", 3000, "g")];
    const balances = () => [
      view(d).budgets[0].remaining,
      envelopeSummary(d, today).held,
      calculate(d, today).cash,
    ];
    const [left, held, cash] = balances();
    applyActions(d, {
      kind: "categorize",
      ids: ["meal"],
      categoryId: "travel",
    });
    expect(balances()).toEqual([left + 3000, held - 3000, cash]);
    applyActions(d, { kind: "categorize", ids: ["meal"], categoryId: "g" });
    expect(balances()).toEqual([left, held, cash]);
  });
});

describe("legacy plans", () => {
  it("matches all versions, category branches, one-time overrides and inactive markers without materializing bill-only categories", () => {
    const d = household();
    d.targets = [
      {
        categoryId: "food",
        from: dec,
        amount: 45000,
        rollover: true,
        include: ["rent"],
        accounts: ["checking"],
      },
      {
        categoryId: "food",
        from: feb,
        amount: 50000,
        rollover: true,
        accounts: ["checking"],
      },
      {
        categoryId: "food",
        from: mar,
        amount: 0,
        rollover: false,
        inactive: true,
      },
      {
        categoryId: "travel",
        from: dec,
        amount: 0,
        inactive: true,
        rollover: false,
      },
    ];
    d.overrides = [{ categoryId: "gifts", period: dec, amount: 1200 }];
    d.transactions = [
      purchase("prior", 41000, "g", { date: dec }),
      purchase("dinner", 3000, "d"),
    ];
    d.bills = [
      {
        id: "hotel",
        name: "Hotel",
        from: jan,
        amount: -6500,
        accountId: "checking",
        categoryId: "travel",
        mode: "due",
        due: feb,
      },
    ];
    const dates = [dec, jan, feb, mar];
    const before = dates.map((day) => view(d, day));
    expect(migrateBudgets(d)).toEqual([]);
    expect(d.budgets?.map((b) => b.id)).toEqual(["food", "gifts"]);
    expect(view(d).budgets).toHaveLength(1);
    expect(view(d).budgets[0]).toMatchObject({
      target: 45000,
      carry: 4000,
      available: 49000,
    });
    expect(view(d, mar).budgets).toHaveLength(0);
    expect(dates.map((day) => view(d, day))).toEqual(before);
    const copy = structuredClone(d);
    expect(migrateBudgets(d)).toEqual([]);
    expect(d).toEqual(copy);
  });
  it("replays a weighted split, late correction, refund and later merge with unchanged history", () => {
    const d = household();
    d.targets = [
      { categoryId: "food", from: jan, amount: 60000, rollover: true },
    ];
    d.transactions = [purchase("first", 55000, "g")];
    expect(migrateBudgets(d)).toEqual([]);
    applyActions(d, {
      kind: "plan",
      value: {
        id: "split",
        type: "split",
        categoryId: "food",
        period: feb,
        lines: [
          { categoryId: "g", weight: 4000, amount: 45000 },
          { categoryId: "d", weight: 1000, amount: 15000 },
        ],
      },
    });
    const carry = () => view(d, feb).budgets.map((b) => [b.budgetId, b.carry]);
    expect(carry()).toEqual([
      ["g", 4000],
      ["d", 1000],
    ]);
    d.transactions.push(purchase("late", 1000, "d"));
    expect(carry()).toEqual([
      ["g", 3200],
      ["d", 800],
    ]);
    d.transactions.push(purchase("back", -1000, "d", { refundOf: "late" }));
    expect(carry()).toEqual([
      ["g", 4000],
      ["d", 1000],
    ]);
    applyActions(d, {
      kind: "plan",
      value: {
        id: "merge",
        type: "merge",
        categoryId: "food",
        period: mar,
        amount: 60000,
        lines: [
          { categoryId: "g", weight: 0, amount: 0 },
          { categoryId: "d", weight: 0, amount: 0 },
        ],
      },
    });
    expect(view(d, mar).budgets).toMatchObject([
      { budgetId: "food", carry: 65000 },
    ]);
    expect(carry()).toEqual([
      ["g", 4000],
      ["d", 1000],
    ]);
  });
  it("does not activate ambiguous conversions or automatically fund their envelopes", () => {
    const d = household();
    vacation(d);
    d.envelopes![0].schedule = { unit: "month", anchor: today, interval: 1 };
    d.envelopes![0].contribution = 1000;
    d.targets = [
      { categoryId: "food", from: jan, amount: 4000, rollover: false },
      { categoryId: "g", from: jan, amount: 2500, rollover: false },
    ];
    const before = structuredClone(d);
    expect(budgetConflicts(d).join()).toMatch(/overlap/);
    expect(migrateBudgets(d)).toHaveLength(1);
    expect(runFunding(d, today)).toBe(false);
    expect(d).toEqual(before);
  });
});
it("credits the original envelope after a subcategory changes budget branches", () => {
  const d = household();
  applyActions(d, budget());
  vacation(d);
  d.categories.push({ id: "coffee", name: "Coffee", parentId: "travel" });
  d.transactions = [
    purchase("takeout", 7500, undefined, {
      splits: [
        { categoryId: "g", amount: -2500 },
        { categoryId: "coffee", amount: -5000 },
      ],
    }),
    purchase("coffee-refund", -2000, "coffee", {
      date: feb,
      refundOf: "takeout",
      refundSplit: 1,
    }),
  ];
  applyActions(d, {
    kind: "category",
    effective: feb,
    value: { id: "coffee", name: "Coffee", parentId: "food" },
  });
  expect(budgetOwners(d, feb).get("coffee")).toBe("Kitchen");
  expect(calculate(d, feb)).toMatchObject({
    planned: { spent: 0 },
    outsideSpent: 0,
    envelopeSpent: -2000,
  });
  expect(view(d, feb).envelopes[0]).toMatchObject({
    spent: -2000,
    transactionIds: ["coffee-refund"],
  });
  expect(envelopeSummary(d, feb).held).toBe(17000);
});
